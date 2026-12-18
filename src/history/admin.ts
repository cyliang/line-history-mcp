import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { HistoryStore } from './store.js';
import type { DesktopReader } from './desktop.js';
import type { Collector } from './collector.js';
import { parseExport, PARSER_VERSION } from './importer.js';
import { errorCode } from './config.js';
import { HTML, CSS, JS } from './ui.js';
import { DesktopCatalog } from './desktop-catalog.js';

const short = z.string().min(1).max(200);
const requestLimit = 16 * 1024 * 1024;

async function body(req: IncomingMessage): Promise<unknown> {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new Error('JSON_REQUIRED');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > requestLimit) throw new Error('REQUEST_TOO_LARGE');
    chunks.push(Buffer.from(chunk));
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('INVALID_JSON'); }
}

function json(res: ServerResponse, status: number, value: unknown): void {
  const encoded = JSON.stringify(value);
  if (Buffer.byteLength(encoded) > 4 * 1024 * 1024) {
    res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end('{"error":"RESPONSE_LIMIT"}'); return;
  }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(encoded);
}

export function createAdminServer(store: HistoryStore, reader: Pick<DesktopReader, 'discover'>, collector: Pick<Collector, 'tick'>) {
  const catalog = new DesktopCatalog(store, reader);
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const address = req.socket.localAddress;
    const expected = `127.0.0.1:${req.socket.localPort}`;
    if (address !== '127.0.0.1' || req.headers.host !== expected || (req.headers.origin && req.headers.origin !== `http://${expected}`)) {
      json(res, 403, { error: 'ORIGIN_DENIED' }); return;
    }
    if (!req.url?.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) { json(res, 400, { error: 'INVALID_PATH' }); return; }
    let path: string;
    try { path = new URL(req.url, `http://${expected}`).pathname; }
    catch { json(res, 400, { error: 'INVALID_PATH' }); return; }
    if (req.method === 'GET' && ['/', '/app.css', '/app.js'].includes(path)) {
      res.setHeader('Content-Type', path === '/' ? 'text/html; charset=utf-8' : path.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8');
      res.end(path === '/' ? HTML : path.endsWith('.css') ? CSS : JS); return;
    }
    // Local management deliberately has no login. Preserve browser-origin
    // protections; native local processes are within the trusted boundary.
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      json(res, 403, { error: 'ORIGIN_DENIED' }); return;
    }
    try {
      if (!path.startsWith('/api/')) throw new Error('NOT_FOUND');
      if (req.method === 'GET' && path === '/api/state') {
        json(res, 200, { accounts: store.accounts(), conversations: store.adminConversations(), coverage: store.adminCoverage().conversations, clients: store.clients(), batches: store.batches({ summary: true }), sources: store.sources() }); return;
      }
      if (req.method === 'GET' && /^\/api\/imports\/[^/]+$/.test(path)) {
        json(res, 200, store.adminBatch(path.split('/')[3])); return;
      }
      if (req.method === 'DELETE') {
        const [, kind, id] = path.split('/').slice(1);
        if (!id || path.split('/').length !== 4) throw new Error('NOT_FOUND');
        if (kind === 'conversations') store.deleteConversation(id);
        else if (kind === 'imports') store.deleteBatch(id);
        else if (kind === 'clients') store.revokeClient(id);
        else throw new Error('NOT_FOUND');
        json(res, 200, { ok: true }); return;
      }
      if (req.method !== 'POST') throw new Error('NOT_FOUND');
      const data = await body(req);
      let result: unknown;
      if (path === '/api/accounts') {
        const a = z.object({ label: short }).strict().parse(data); result = store.createAccount(a.label);
      } else if (path === '/api/conversations') {
        const a = z.object({ accountId: short, name: short }).strict().parse(data); result = store.createConversation(a.accountId, a.name);
      } else if (path === '/api/clients') {
        result = store.createClient(z.object({ label: short }).strict().parse(data).label);
      } else if (path === '/api/grants') {
        const a = z.object({ clientId: short, conversationId: short, enabled: z.boolean() }).strict().parse(data);
        store.setGrant(a.clientId, a.conversationId, a.enabled); result = { ok: true };
      } else if (path === '/api/imports/preview') {
        const a = z.object({ conversationId: short, fileName: short, contentBase64: z.string().max(14_000_000), timeZone: short }).strict().parse(data);
        if (!a.fileName.toLowerCase().endsWith('.txt') || a.contentBase64.length % 4 !== 0) throw new Error('INVALID_TEXT_FILE');
        const bytes = Buffer.from(a.contentBase64, 'base64');
        // Buffer's decoder is deliberately permissive. A canonical round trip
        // rejects invalid symbols/padding without a repeated-group regular
        // expression whose stack can overflow on otherwise valid large files.
        if (bytes.toString('base64') !== a.contentBase64) throw new Error('INVALID_TEXT_FILE');
        if (!bytes.length || bytes.length > 10 * 1024 * 1024) throw new Error('FILE_SIZE_LIMIT');
        const parsed = parseExport(bytes, a.timeZone);
        result = store.previewImport(a.conversationId, { bytes, fileName: a.fileName.replace(/^.*[\\/]/, ''), hash: createHash('sha256').update(bytes).digest('hex'), parserVersion: PARSER_VERSION, timeZone: a.timeZone, messages: parsed.messages, issues: parsed.issues });
      } else if (path === '/api/desktop/discover') {
        z.object({}).strict().parse(data); result = await catalog.list();
      } else if (path === '/api/desktop/collection') {
        const nativeId = z.string().min(1).max(256);
        const a = z.object({ nativeAccountId: nativeId, nativeChatId: nativeId, enabled: z.boolean() }).strict().parse(data);
        result = { conversation: await catalog.setCollection(a.nativeAccountId, a.nativeChatId, a.enabled) };
      } else if (path === '/api/desktop/connect') {
        const a = z.object({ accountId: short, nativeAccountId: short }).strict().parse(data);
        store.bindAccount(a.accountId, a.nativeAccountId); result = store.configureSource(a.accountId, a.nativeAccountId);
      } else if (path === '/api/sync') {
        z.object({}).strict().parse(data); await collector.tick({ manual: true }); result = { ok: true };
      } else {
        const parts = path.split('/');
        if (parts.length !== 5) throw new Error('NOT_FOUND');
        const kind = parts[2], id = parts[3], action = parts[4];
        if (kind === 'imports' && id && action === 'confirm') { z.object({}).strict().parse(data); result = store.confirmImport(id); }
        else if (kind === 'imports' && id && action === 'withdraw') { z.object({}).strict().parse(data); result = store.withdrawImport(id); }
        else if (kind === 'conversations' && id && action === 'collection') {
          store.setCollected(id, z.object({ enabled: z.boolean() }).strict().parse(data).enabled); result = { ok: true };
        } else if (kind === 'conversations' && id && action === 'link') {
          store.linkConversation(id, z.object({ nativeChatId: short }).strict().parse(data).nativeChatId); result = { ok: true };
        } else if (kind === 'sources' && id && action === 'resume') { z.object({}).strict().parse(data); store.resumeSource(id); result = { ok: true }; }
        else throw new Error('NOT_FOUND');
      }
      json(res, 200, result);
    } catch (error) {
      const code = error instanceof z.ZodError ? 'INVALID_ARGUMENTS' : errorCode(error);
      json(res, code === 'NOT_FOUND' ? 404 : 400, { error: code });
    }
  });
}
