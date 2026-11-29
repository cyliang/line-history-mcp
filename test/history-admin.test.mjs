import assert from 'node:assert/strict';
import { request } from 'node:http';
import test from 'node:test';
import { createAdminServer } from '../dist/history/admin.js';
import { HistoryStore } from '../dist/history/store.js';
import { HISTORY_TOOLS, invokeHistoryTool } from '../dist/history/mcp.js';

async function fixture(t) {
  const store = new HistoryStore(':memory:');
  let discoveries = 0, syncs = 0;
  const server = createAdminServer(store, {
    discover: async () => { discoveries++; return { accountId: 'synthetic-native-account', version: 'synthetic/1', conversations: [] }; },
  }, { tick: async () => { syncs++; } });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  async function call(path, data, options = {}) {
    const bytes = options.raw === undefined ? data === undefined ? undefined : Buffer.from(JSON.stringify(data)) : Buffer.from(options.raw);
    const headers = {
      Host: `127.0.0.1:${port}`,
      ...(bytes ? { 'Content-Type': 'application/json', 'Content-Length': bytes.length } : {}),
      ...options.headers,
    };
    return new Promise(resolve => {
      const req = request({ hostname: '127.0.0.1', port, path, agent: false, method: options.method ?? (bytes === undefined ? 'GET' : 'POST'), headers }, res => {
        const parts = [];
        res.on('data', part => parts.push(part));
        res.on('end', () => {
          const text = Buffer.concat(parts).toString();
          let value;
          try { value = JSON.parse(text); } catch { value = text; }
          resolve({ status: res.statusCode, value, headers: res.headers });
        });
        res.on('error', error => resolve({ networkError: error.code }));
      });
      req.setTimeout(5000, () => req.destroy(new Error('test request timeout')));
      req.on('error', error => resolve({ networkError: error.code ?? error.message }));
      req.end(bytes);
    });
  }
  return { store, call, port, discoveries: () => discoveries, syncs: () => syncs };
}

test('local management opens without login and never returns client credentials', async t => {
  const f = await fixture(t);
  const client = f.store.createClient('Synthetic Client');
  assert.equal((await f.call('/')).status, 200);
  const response = await f.call('/api/state');
  assert.equal(response.status, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.match(response.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal(JSON.stringify(response.value).includes(client.token), false);
  assert.equal(JSON.stringify(response.value).includes('token_hash'), false);
  assert.equal((await f.call('/api/state', undefined, { headers: { Authorization: 'Bearer unused-legacy-admin-token' } })).status, 200);
  assert.throws(() => f.store.authenticate('unused-legacy-admin-token'), /UNAUTHORIZED/);
});

test('Host and Origin checks reject browser cross-origin operations before reader invocation', async t => {
  const f = await fixture(t);
  for (const headers of [
    { Host: 'attacker.example' },
    { Host: `localhost:${f.port}` },
    { Origin: 'https://attacker.example' },
    { Origin: 'null' },
    { 'Sec-Fetch-Site': 'cross-site' },
  ]) {
    const result = await f.call('/api/desktop/discover', {}, { headers });
    assert.equal(result.status, 403);
    assert.equal(result.value.error, 'ORIGIN_DENIED');
  }
  assert.equal(f.discoveries(), 0);
  assert.equal((await f.call('/api/desktop/discover', {}, { headers: { Origin: `http://127.0.0.1:${f.port}` } })).status, 200);
  assert.equal(f.discoveries(), 1);
});

test('browser cross-site API reads and writes are blocked while opening the page remains available', async t => {
  const f = await fixture(t);
  const headers = { 'Sec-Fetch-Site': 'cross-site' };
  assert.equal((await f.call('/', undefined, { headers })).status, 200);
  assert.equal((await f.call('/api/state', undefined, { headers })).status, 403);
  assert.equal((await f.call('/api/accounts', { label: 'Rejected account' }, { headers })).status, 403);
  assert.equal(f.store.accounts().length, 0);
  const preflight = await f.call('/api/accounts', undefined, {
    method: 'OPTIONS', headers: { Origin: 'https://attacker.example', 'Access-Control-Request-Method': 'POST' },
  });
  assert.equal(preflight.status, 403);
  assert.equal(preflight.headers['access-control-allow-origin'], undefined);
  assert.equal((await f.call('/api/accounts', { label: 'Local account' }, {
    headers: { Origin: `http://127.0.0.1:${f.port}`, 'Sec-Fetch-Site': 'same-origin' },
  })).status, 200);
});

test('invalid management inputs fail without private diagnostics or state writes', async t => {
  const f = await fixture(t);
  const account = f.store.createAccount('Synthetic Account');
  const conversation = f.store.createConversation(account.id, 'Synthetic Conversation');
  const base = { conversationId: conversation.id, fileName: 'export.txt', timeZone: 'Asia/Taipei', contentBase64: Buffer.from('2024/01/02\n09:10\tAlex\thi\n').toString('base64') };
  const invalid = [
    { ...base, fileName: 'export.sqlite' },
    { ...base, contentBase64: '%%%not-base64%%%' },
    { ...base, contentBase64: 'Zh==' },
    { ...base, contentBase64: 'Zg==\n' },
    { ...base, contentBase64: Buffer.from([0xff]).toString('base64') },
    { ...base, timeZone: '/private/synthetic-secret-timezone' },
    { ...base, clientId: 'forged-client' },
  ];
  for (const input of invalid) {
    const response = await f.call('/api/imports/preview', input);
    assert.equal(response.status, 400);
    assert.match(response.value.error, /^[A-Z_]+$/);
    assert.equal(JSON.stringify(response.value).includes('/private/'), false);
  }
  assert.equal((await f.call('/api/accounts', undefined, { raw: '{invalid' })).value.error, 'INVALID_JSON');
  for (const contentType of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=synthetic']) {
    assert.equal((await f.call('/api/accounts', { label: 'Rejected account' }, { headers: { 'Content-Type': contentType } })).value.error, 'JSON_REQUIRED');
  }
  assert.equal(f.store.accounts().length, 1, 'form-compatible request types cannot mutate local management state');
  assert.equal(f.store.batches().length, 0);
});

test('large canonical text uploads remain valid within the advertised file limit', async t => {
  const f = await fixture(t);
  const account = f.store.createAccount('Synthetic Account');
  const conversation = f.store.createConversation(account.id, 'Synthetic Conversation');
  const source = Buffer.from('2024/01/02\n09:10\tAlex\t' + 'x'.repeat(8 * 1024 * 1024) + '\n');
  const preview = await f.call('/api/imports/preview', { conversationId: conversation.id, fileName: 'large-synthetic.txt', timeZone: 'Asia/Taipei', contentBase64: source.toString('base64') });
  assert.equal(preview.status, 200, JSON.stringify(preview.value));
  assert.equal(preview.value.count, 1);
  assert.equal(preview.value.sample[0].textTruncated, true);
  assert.equal(f.store.originalFile(preview.value.id).bytes.length, source.length);
});

test('malformed request targets and non-API mutation aliases do not execute operations', async t => {
  const f = await fixture(t);
  assert.equal((await f.call('http://[')).status, 400);
  assert.equal((await f.call('//attacker.example/api/state')).status, 400);
  const account = f.store.createAccount('Synthetic Account');
  const conversation = f.store.createConversation(account.id, 'Synthetic Conversation');
  for (const path of [`/other/conversations/${conversation.id}`, `/api/conversations/${conversation.id}/extra`]) {
    assert.equal((await f.call(path, undefined, { method: 'DELETE' })).status, 404);
  }
  assert.equal(f.store.adminConversations().length, 1);
  assert.equal((await f.call('/api/state')).status, 200);
});

test('preview, confirm, repeat, withdraw and delete share the persistent import rules', async t => {
  const f = await fixture(t);
  const a = await f.call('/api/accounts', { label: 'Synthetic Account' });
  assert.equal(a.status, 200);
  const c = await f.call('/api/conversations', { accountId: a.value.id, name: 'Same Name' });
  assert.equal(c.status, 200);
  const clientResponse = await f.call('/api/clients', { label: 'Reader Client' });
  const client = clientResponse.value;
  assert.equal((await f.call('/api/grants', { clientId: client.id, conversationId: c.value.id, enabled: true })).status, 200);
  const principal = f.store.authenticate(client.token);
  const input = { conversationId: c.value.id, fileName: 'synthetic.txt', timeZone: 'Asia/Taipei',
    contentBase64: Buffer.from('2024/01/02\n09:10\tAlex\tone\nsecond line\n09:10\tAlex\tone\n').toString('base64') };
  const preview = await f.call('/api/imports/preview', input);
  assert.equal(preview.status, 200);
  assert.equal(preview.value.state, 'preview');
  assert.equal(preview.value.count, 2);
  assert.equal(f.store.search(principal).items.length, 0);
  assert.equal((await f.call(`/api/imports/${preview.value.id}/confirm`, {})).value.state, 'confirmed');
  const messages = f.store.search(principal).items;
  assert.equal(messages.length, 2);
  assert.ok(messages.some(message => message.text === 'one\nsecond line'));
  const repeat = await f.call('/api/imports/preview', input);
  assert.equal(repeat.value.id, preview.value.id);
  assert.equal(repeat.value.state, 'confirmed');
  assert.equal(f.store.search(principal).items.length, 2);
  const state = (await f.call('/api/state')).value;
  assert.deepEqual(state.clients[0].conversationIds, [c.value.id]);
  assert.equal((await f.call(`/api/imports/${preview.value.id}/withdraw`, {})).value.state, 'withdrawn');
  assert.equal(f.store.search(principal).items.length, 0);
  assert.equal(f.store.originalFile(preview.value.id).bytes.length > 0, true);
  assert.equal((await f.call(`/api/imports/${preview.value.id}`, undefined, { method: 'DELETE' })).status, 200);
  assert.equal(f.store.batches().length, 0);
  assert.throws(() => f.store.originalFile(preview.value.id), /BATCH_NOT_FOUND/);
});

test('oversized JSON is bounded and the management server remains available', async t => {
  const f = await fixture(t);
  const result = await f.call('/api/accounts', undefined, { raw: '{"label":"' + 'x'.repeat(17 * 1024 * 1024) + '"}' });
  assert.ok(result.networkError || result.status === 400 || result.status === 413);
  const state = await f.call('/api/state');
  assert.equal(state.status, 200, JSON.stringify(state));
  assert.equal(f.store.accounts().length, 0);
});

test('MCP exports only read tools and rejects client identity or management injection', async t => {
  const f = await fixture(t);
  const client = f.store.createClient('Synthetic Client');
  assert.deepEqual(HISTORY_TOOLS.map(tool => tool.name).sort(), [
    'history_coverage', 'history_health', 'history_list_conversations', 'history_read', 'history_search',
  ]);
  assert.ok(HISTORY_TOOLS.every(tool => tool.annotations.readOnlyHint));
  assert.throws(() => invokeHistoryTool(f.store, client.token, 'history_search', { clientId: 'other-principal' }));
  assert.throws(() => invokeHistoryTool(f.store, client.token, 'history_import', {}), /UNKNOWN_TOOL/);
  assert.throws(() => invokeHistoryTool(f.store, 'unregistered-client-credential', 'history_health', {}), /UNAUTHORIZED/);
  f.store.revokeClient(client.id);
  assert.throws(() => invokeHistoryTool(f.store, client.token, 'history_health', {}), /UNAUTHORIZED/);
});
