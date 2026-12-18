import assert from 'node:assert/strict';
import { request } from 'node:http';
import test from 'node:test';
import { createAdminServer } from '../dist/history/admin.js';
import { HistoryStore } from '../dist/history/store.js';
import { HISTORY_TOOLS, invokeHistoryTool } from '../dist/history/mcp.js';

async function fixture(t, readDiscovery = async () => ({ accountId: 'synthetic-native-account', version: 'synthetic/1', conversations: [] })) {
  const store = new HistoryStore(':memory:');
  let discoveries = 0;
  const syncs = [];
  const server = createAdminServer(store, {
    discover: async () => { discoveries++; return readDiscovery(); },
  }, { tick: async options => { syncs.push(options); } });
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
  return { store, call, port, discoveries: () => discoveries, syncs };
}

test('management sync requests an immediate pass and shows sanitized retry history', async t => {
  const { store, call, syncs } = await fixture(t);
  const account = store.createAccount('Synthetic account');
  const source = store.configureSource(account.id, 'synthetic-native-account');
  store.recordSourceFailure(source.id, 'HELPER_LAUNCH_FAILED', false, undefined,
    { stage: 'spawn', errno: 13, stderr: 'private-path' });
  const { value } = await call('/api/state');
  assert.deepEqual(value.sources[0].failures[0].diagnostic, { stage: 'spawn', errno: 13 });
  assert.ok(value.sources[0].nextRetryAt);
  assert.equal((await call('/api/sync', {})).status, 200);
  assert.deepEqual(syncs, [{ manual: true }]);
});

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

const nativeList = () => ({ accountId: 'synthetic-native-account', version: 'synthetic/1', conversations: [
  { nativeChatId: 'native-one', name: 'Same Name' },
  { nativeChatId: 'native-two', name: 'Same Name' },
  { nativeChatId: 'native-unselected', name: 'Unselected' },
] });
const selection = (nativeChatId, enabled = true) => ({ nativeAccountId: 'synthetic-native-account', nativeChatId, enabled });

test('discovery only lists native chats and direct selection creates stable selected records', async t => {
  const f = await fixture(t, async () => nativeList());
  const discovered = await f.call('/api/desktop/discover', {});
  assert.equal(discovered.status, 200);
  assert.equal(discovered.value.accountId, 'synthetic-native-account');
  assert.deepEqual(discovered.value.conversations.map(c => [c.nativeChatId, c.conversationId, c.collected]), [
    ['native-one', null, false], ['native-two', null, false], ['native-unselected', null, false],
  ]);
  assert.equal(f.store.accounts().length, 0);
  assert.equal(f.store.sources().length, 0);
  assert.equal(f.store.adminConversations().length, 0, 'listing must not persist unselected conversations');
  const first = await f.call('/api/desktop/collection', selection('native-one'));
  assert.equal(first.status, 200, JSON.stringify(first.value));
  assert.equal(first.value.conversation.name, 'Same Name');
  assert.equal(first.value.conversation.collected, true);
  assert.equal(first.value.conversation.nativeChatId, 'native-one');
  assert.equal(f.store.accounts().length, 1);
  assert.equal(f.store.sources().length, 1);
  assert.equal(f.store.accounts()[0].nativeId, 'synthetic-native-account');
  assert.equal(f.store.adminConversations().length, 1);
  assert.equal(f.discoveries(), 1, 'selection reuses the recent trusted discovery');
  const repeat = await f.call('/api/desktop/collection', selection('native-one'));
  assert.equal(repeat.status, 200);
  assert.equal(repeat.value.conversation.id, first.value.conversation.id);
  const second = await f.call('/api/desktop/collection', selection('native-two'));
  assert.equal(second.status, 200);
  assert.notEqual(second.value.conversation.id, first.value.conversation.id, 'equal names do not merge identities');
  assert.equal(second.value.conversation.accountId, first.value.conversation.accountId);
  assert.equal(f.store.sources().length, 1);
  assert.equal(f.store.adminConversations().length, 2);
  assert.equal(f.store.adminConversations().some(c => c.nativeChatId === 'native-unselected'), false);
  const refreshed = await f.call('/api/desktop/discover', {});
  assert.equal(refreshed.status, 200);
  const saved = refreshed.value.conversations.filter(c => c.collected);
  assert.deepEqual(saved.map(c => c.conversationId).sort(), [first.value.conversation.id, second.value.conversation.id].sort());
});

test('selection rejects unobserved identities and submitted names without persisting state', async t => {
  const f = await fixture(t, async () => nativeList());
  const forged = await f.call('/api/desktop/collection', { ...selection('native-one'), name: 'Client-supplied name' });
  assert.equal(forged.status, 400);
  assert.equal(forged.value.error, 'INVALID_ARGUMENTS');
  assert.equal(f.discoveries(), 0);
  const otherAccount = await f.call('/api/desktop/collection', { ...selection('native-one'), nativeAccountId: 'different-account' });
  assert.equal(otherAccount.status, 400);
  assert.equal(otherAccount.value.error, 'ACCOUNT_CHANGED');
  const missingChat = await f.call('/api/desktop/collection', selection('missing-chat'));
  assert.equal(missingChat.status, 400);
  assert.equal(missingChat.value.error, 'CHAT_UNAVAILABLE');
  for (const payload of [{ ...selection('native-one'), enabled: 'true' }, { ...selection('native-one'), nativeAccountId: '' }]) {
    assert.equal((await f.call('/api/desktop/collection', payload)).value.error, 'INVALID_ARGUMENTS');
  }
  assert.equal(f.store.accounts().length, 0);
  assert.equal(f.store.sources().length, 0);
  assert.equal(f.store.adminConversations().length, 0);
});

test('unchecking works while the source is unavailable and preserves saved history and grants', async t => {
  let unavailable = false;
  const f = await fixture(t, async () => {
    if (unavailable) throw Object.assign(new Error('private native diagnostics'), { code: 'SOURCE_ACCESS_DENIED' });
    return nativeList();
  });
  const selected = (await f.call('/api/desktop/collection', selection('native-one'))).value.conversation;
  const source = f.store.sources()[0], client = f.store.createClient('Synthetic Reader');
  f.store.setGrant(client.id, selected.id, true);
  f.store.applySnapshot(source.id, {
    accountId: 'synthetic-native-account', version: 'synthetic/1', acquiredAt: '2026-01-01T00:00:00.000Z', checkpoint: 'synthetic-checkpoint',
    conversations: [{ nativeChatId: 'native-one', name: 'Same Name', messages: [{
      ordinal: 0, nativeId: 'synthetic-message', sender: 'Alex', senderId: 'synthetic-sender', timestamp: 1767225600000,
      timeText: '2026-01-01T00:00:00.000Z', timePrecision: 'millisecond', timeZone: 'UTC', contentType: 'text',
      text: 'Saved synthetic history', raw: 'Saved synthetic history', issues: [],
    }] }],
  });
  unavailable = true;
  const callsBeforeDisable = f.discoveries();
  const disabled = await f.call('/api/desktop/collection', selection('native-one', false));
  assert.equal(disabled.status, 200, JSON.stringify(disabled.value));
  assert.equal(disabled.value.conversation.id, selected.id);
  assert.equal(disabled.value.conversation.collected, false);
  assert.equal(f.discoveries(), callsBeforeDisable, 'disabling must not need a working source');
  assert.equal(f.store.search(f.store.authenticate(client.token)).items[0].text, 'Saved synthetic history');
  assert.deepEqual(f.store.clients()[0].conversationIds, [selected.id]);
  assert.equal(f.store.sources().length, 1);
  assert.equal((await f.call('/api/desktop/collection', selection('native-one', false))).value.conversation.id, selected.id);
  assert.equal((await f.call('/api/desktop/collection', selection('never-selected', false))).value.conversation, null);
  assert.equal(f.store.adminConversations().length, 1);
});

test('source failure leaves direct selection empty and returns a fixed diagnostic code', async t => {
  const f = await fixture(t, async () => { throw Object.assign(new Error('/private/synthetic-native-secret'), { code: 'KEY_UNAVAILABLE' }); });
  const result = await f.call('/api/desktop/collection', selection('native-one'));
  assert.equal(result.status, 400);
  assert.deepEqual(result.value, { error: 'KEY_UNAVAILABLE' });
  assert.equal(f.store.accounts().length, 0);
  assert.equal(f.store.sources().length, 0);
  assert.equal(f.store.adminConversations().length, 0);
  assert.equal((await f.call('/api/desktop/collection', selection('native-one', false))).value.conversation, null);
  assert.equal(f.discoveries(), 1);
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
