#!/usr/bin/env node
import { join, resolve } from 'node:path';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { HistoryStore } from './store.js';
import { DesktopReader } from './desktop.js';
import { Collector } from './collector.js';
import { createAdminServer } from './admin.js';
import { serveMcp } from './mcp.js';
import { parseExport, PARSER_VERSION } from './importer.js';
import { adminCredential, errorCode, initialize, stateDirectory } from './config.js';

const help = `LINE History 0.1.0
Usage: line-history <command>
  init                         Initialize private local storage and admin credential
  serve [port]                 Loopback management UI + background collector (default 3210)
  sync                         Reconcile selected conversations once
  source-inspect               Report fixed source-directory metadata counts (no keys/contents)
  mcp                          Credential-bound, query-only MCP stdio
  account-create <label>       Create a text-history account
  conversation-create <accountId> <name>
  client-create <label>        Print a new client credential once (save privately)
  grant <clientId> <conversationId> <on|off>
  client-revoke <clientId>
  import-preview <conversationId> <file.txt> <IANA-timezone>
  import-confirm <batchId>
  import-withdraw <batchId>
  status                       Administrative source and batch summaries
  backup <destination.sqlite>  Consistent private SQLite backup (must not exist)
Environment: LINE_HISTORY_HOME, LINE_HISTORY_CLIENT_TOKEN (mcp only), LINE_HISTORY_PYTHON.
No command captures a LINE key or changes LINE login/session/UI.
`;

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === '--help' || command === 'help') { process.stdout.write(help); return; }
  const directory = stateDirectory();
  // Trusted local setup diagnostic. It never initializes application state,
  // requests a key, collects messages, or accepts a host path.
  if (command === 'source-inspect') {
    if (args.length) throw new Error('INVALID_ARGUMENTS');
    process.stdout.write(JSON.stringify(await new DesktopReader().inspectSource(), null, 2) + '\n');
    return;
  }
  if (command === 'init') {
    const config = initialize(directory);
    const store = new HistoryStore(config.dbPath); store.close();
    process.stdout.write(`Initialized LINE History.\nState: ${directory}\nAdmin credential file: ${config.tokenPath}\nRun line-history serve, then enter the credential in the local page.\n`);
    return;
  }
  // MCP never initializes an empty store or administrative credential.
  if (command !== 'mcp') adminCredential(directory);
  if (command === 'mcp' && !process.env.LINE_HISTORY_CLIENT_TOKEN) throw new Error('CLIENT_CREDENTIAL_REQUIRED');
  const dbPath = join(directory, 'history.sqlite');
  if (command === 'mcp' && (!existsSync(dbPath) || !lstatSync(dbPath).isFile() || lstatSync(dbPath).isSymbolicLink())) throw new Error('INITIALIZE_FIRST');
  const store = new HistoryStore(dbPath);
  const out = (value: unknown) => process.stdout.write(JSON.stringify(value, null, 2) + '\n');
  const required = (index: number) => { if (!args[index]) throw new Error('ARGUMENT_REQUIRED'); return args[index]; };
  const collector = new Collector(store, new DesktopReader());
  let keepOpen = false;
  try {
    switch (command) {
      case 'serve': {
        const port = Number(args[0] ?? 3210);
        if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('INVALID_PORT');
        const server = createAdminServer(store, adminCredential(directory), new DesktopReader(), collector);
        await new Promise<void>((accept, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', accept); });
        server.requestTimeout = 30_000;
        server.headersTimeout = 10_000;
        collector.start(); keepOpen = true;
        process.stdout.write(`LINE History management: http://127.0.0.1:${port}\n`);
        const stop = () => { server.close(() => { void collector.stop().then(() => { store.close(); process.exit(0); }); }); server.closeIdleConnections(); };
        process.once('SIGINT', stop); process.once('SIGTERM', stop);
        break;
      }
      case 'mcp': {
        const server = await serveMcp(store, process.env.LINE_HISTORY_CLIENT_TOKEN!); keepOpen = true;
        server.onclose = () => store.close();
        for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void server.close().then(() => process.exit(0)); });
        break;
      }
      case 'sync': await collector.tick(); out(store.sources()); break;
      case 'account-create': out(store.createAccount(required(0))); break;
      case 'conversation-create': out(store.createConversation(required(0), required(1))); break;
      case 'client-create': out(store.createClient(required(0))); break;
      case 'client-revoke': store.revokeClient(required(0)); out({ ok: true }); break;
      case 'grant': {
        const enabled = required(2); if (!['on', 'off'].includes(enabled)) throw new Error('INVALID_GRANT');
        store.setGrant(required(0), required(1), enabled === 'on'); out({ ok: true }); break;
      }
      case 'import-preview': {
        const path = resolve(required(1)); if (!path.toLowerCase().endsWith('.txt')) throw new Error('INVALID_TEXT_FILE');
        const info = lstatSync(path); if (!info.isFile() || info.size > 10 * 1024 * 1024) throw new Error('FILE_SIZE_LIMIT');
        const bytes = readFileSync(path); if (!bytes.length || bytes.length > 10 * 1024 * 1024) throw new Error('FILE_SIZE_LIMIT');
        const timeZone = required(2), parsed = parseExport(bytes, timeZone);
        out(store.previewImport(required(0), { bytes, fileName: path.split(/[\\/]/).at(-1)!, hash: createHash('sha256').update(bytes).digest('hex'), parserVersion: PARSER_VERSION, timeZone, messages: parsed.messages, issues: parsed.issues })); break;
      }
      case 'import-confirm': out(store.confirmImport(required(0))); break;
      case 'import-withdraw': out(store.withdrawImport(required(0))); break;
      case 'status': out({
        accountCount: store.accounts().length,
        conversations: store.adminConversations().map(({ id, collected }) => ({ id, collected })),
        sources: store.sources().map(({ id, state, lastSuccess, lastAttempt, errorCode }) => ({ id, state, lastSuccess, lastAttempt, errorCode })),
        batches: store.batches({ summary: true }).map(({ id, state, count, issueCount, candidateCount }) => ({ id, state, count, issueCount, candidateCount })),
      }); break;
      case 'backup': store.backup(resolve(required(0))); out({ ok: true }); break;
      default: throw new Error('UNKNOWN_COMMAND');
    }
  } finally { if (!keepOpen) store.close(); }
}

main().catch(error => { process.stderr.write(`LINE History: ${errorCode(error)}\n`); process.exitCode = 1; });
