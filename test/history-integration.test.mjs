import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { HistoryStore } from '../dist/history/store.js';
import { Collector } from '../dist/history/collector.js';
import { DesktopReaderError } from '../dist/history/desktop.js';
import { parseExport, PARSER_VERSION } from '../dist/history/importer.js';

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'history-integration-'));
  const store = new HistoryStore(join(dir, 'history.sqlite'));
  const account = store.createAccount('Synthetic account');
  const conversation = store.createConversation(account.id, 'Same name', 'synthetic-chat');
  const other = store.createConversation(account.id, 'Same name', 'other-chat');
  return { dir, store, account, conversation, other, close() { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('actual stdio MCP transport uses configured identity and observes live revocation', async () => {
  const f = fixture();
  const bytes = Buffer.from('2026/01/01\n08:00\tAlex\tfirst\n08:00\tAlex\tsecond\n08:01\tAlex\tthird\n');
  f.store.confirmImport(f.store.previewImport(f.conversation.id, { bytes, fileName: 'synthetic.txt', hash: createHash('sha256').update(bytes).digest('hex'), parserVersion: PARSER_VERSION, timeZone: 'UTC', ...parseExport(bytes, 'UTC') }).id);
  const credential = f.store.createClient('Synthetic client');
  f.store.setGrant(credential.id, f.conversation.id, true);
  const transport = new StdioClientTransport({ command: process.execPath, args: [resolve('dist/history/index.js'), 'mcp'], env: { ...process.env, LINE_HISTORY_HOME: f.dir, LINE_HISTORY_CLIENT_TOKEN: credential.token }, stderr: 'pipe' });
  transport.stderr?.resume();
  const client = new Client({ name: 'synthetic-integration', version: '1' });
  try {
    await client.connect(transport);
    const listed = await client.listTools();
    assert.equal(listed.tools.length, 5);
    assert.ok(listed.tools.every(t => t.annotations.readOnlyHint));
    const conversations = JSON.parse((await client.callTool({ name: 'history_list_conversations' })).content[0].text);
    assert.deepEqual(conversations.items.map(c => c.id), [f.conversation.id]);
    const response = await client.callTool({ name: 'history_search', arguments: { conversationId: f.conversation.id, limit: 1 } });
    const first = JSON.parse(response.content[0].text); assert.equal(first.items[0].text, 'first'); assert.ok(first.nextCursor);
    const forbidden = await client.callTool({ name: 'history_search', arguments: { conversationId: f.other.id } });
    assert.equal(forbidden.isError, true);
    const spoof = await client.callTool({ name: 'history_search', arguments: { clientId: credential.id } });
    assert.equal(spoof.isError, true);
    f.store.setGrant(credential.id, f.conversation.id, false);
    const revoked = await client.callTool({ name: 'history_search', arguments: { limit: 1, cursor: first.nextCursor, conversationId: f.conversation.id } });
    assert.equal(revoked.isError, true);
    const hidden = JSON.parse((await client.callTool({ name: 'history_list_conversations' })).content[0].text);
    assert.equal(hidden.items.length, 0);
    f.store.revokeClient(credential.id);
    assert.equal((await client.callTool({ name: 'history_health' })).isError, true);
  } finally { await client.close(); f.close(); }
});

test('collector catches late messages, retries failures, stops invalid identities and resumes explicitly', async () => {
  const f = fixture();
  f.store.setCollected(f.conversation.id, true);
  const source = f.store.configureSource(f.account.id, 'native-account');
  let reads = 0, failure = null, rows = [];
  const reader = { async read(ids) { reads++; assert.deepEqual(ids, ['synthetic-chat']); if (failure) throw new DesktopReaderError(failure); return { accountId: 'native-account', acquiredAt: new Date().toISOString(), version: 'synthetic-v1', checkpoint: 'checkpoint-' + reads, conversations: [{ nativeChatId: ids[0], name: 'Same name', messages: rows }] }; } };
  const collector = new Collector(f.store, reader, 10);
  const msg = (id, timestamp) => ({ ordinal: 0, nativeId: id, sender: 'Alex', senderId: 'synthetic-sender', timestamp, timeText: null, timePrecision: 'millisecond', timeZone: 'UTC', contentType: 'text', text: id, raw: id, issues: [] });
  try {
    rows = [msg('new', 200)]; await collector.tick();
    rows = [msg('old-arrived-late', 100), { ...msg('new', 200), ordinal: 1 }]; await collector.tick();
    const principal = f.store.authenticate(f.store.createClient('reader').token); f.store.setGrant(principal.id, f.conversation.id, true);
    assert.equal(f.store.coverage(principal).conversations[0].count, 2);
    failure = 'SNAPSHOT_BUSY'; await collector.tick();
    assert.equal(f.store.sources()[0].state, 'retry');
    const checkpoint = f.store.sources()[0].checkpoint;
    failure = 'KEY_UNAVAILABLE'; await collector.tick();
    assert.equal(f.store.sources()[0].state, 'stopped'); assert.equal(f.store.sources()[0].checkpoint, checkpoint);
    const stoppedReads = reads; failure = null; await collector.tick(); assert.equal(reads, stoppedReads);
    f.store.resumeSource(source.id); await collector.tick(); assert.equal(f.store.sources()[0].state, 'active');
    failure = 'SOURCE_AMBIGUOUS'; await collector.tick(); assert.equal(f.store.sources()[0].state, 'stopped');
    f.store.resumeSource(source.id); failure = null; f.store.setCollected(f.conversation.id, false); await collector.tick(); assert.equal(reads, stoppedReads + 2);
  } finally { f.close(); }
});

for (const change of ['add', 'remove', 'delete']) {
  test(`collector retries an in-flight selection ${change} without committing stale history`, async () => {
    const f = fixture();
    f.store.setCollected(f.conversation.id, true);
    if (change !== 'add') f.store.setCollected(f.other.id, true);
    f.store.configureSource(f.account.id, 'native-account');
    let reads = 0, releaseRead, readStarted;
    const waiting = new Promise(resolve => { releaseRead = resolve; });
    const started = new Promise(resolve => { readStarted = resolve; });
    const reader = { async read(ids) {
      reads++;
      if (reads === 1) { readStarted(); await waiting; }
      return { accountId: 'native-account', acquiredAt: new Date().toISOString(), version: 'synthetic-v1',
        checkpoint: 'checkpoint-' + reads, conversations: ids.map(nativeChatId => ({ nativeChatId, name: 'Synthetic', messages: [{
          ordinal: 0, nativeId: 'message-' + nativeChatId, sender: 'Alex', senderId: 'synthetic-sender',
          timestamp: 100, timeText: null, timePrecision: 'millisecond', timeZone: 'UTC', contentType: 'text',
          text: 'Synthetic message', raw: 'Synthetic message', issues: [],
        }] })) };
    } };
    const collector = new Collector(f.store, reader);
    try {
      const pending = collector.tick();
      await started;
      if (change === 'delete') f.store.deleteConversation(f.other.id);
      else f.store.setCollected(f.other.id, change === 'add');
      releaseRead();
      await pending;
      assert.equal(f.store.sources()[0].state, 'retry');
      assert.equal(f.store.sources()[0].errorCode, 'COLLECTION_CHANGED');
      assert.equal(f.store.sources()[0].checkpoint, null);
      assert.equal(f.store.sources()[0].lastSuccess, null);
      assert.equal(f.store.adminCoverage().conversations.reduce((n, c) => n + c.count, 0), 0);
      await collector.tick();
      assert.equal(reads, 2);
      assert.equal(f.store.sources()[0].state, 'active');
      assert.equal(f.store.sources()[0].errorCode, null);
      assert.equal(f.store.sources()[0].checkpoint, 'checkpoint-2');
      assert.equal(f.store.adminCoverage().conversations.reduce((n, c) => n + c.count, 0), change === 'add' ? 2 : 1);
    } finally { releaseRead(); f.close(); }
  });
}

test('a genuinely incomplete requested snapshot still stops the source and does not auto-resume', async () => {
  const f = fixture();
  f.store.setCollected(f.conversation.id, true);
  const source = f.store.configureSource(f.account.id, 'native-account');
  let reads = 0;
  const reader = { async read(ids) {
    reads++; assert.deepEqual(ids, ['synthetic-chat']);
    return { accountId: 'native-account', acquiredAt: new Date().toISOString(), version: 'synthetic-v1',
      checkpoint: 'must-not-commit', conversations: [] };
  } };
  const collector = new Collector(f.store, reader);
  try {
    await collector.tick();
    assert.equal(f.store.sources()[0].state, 'stopped');
    assert.equal(f.store.sources()[0].errorCode, 'INCOMPLETE_SNAPSHOT');
    assert.equal(f.store.sources()[0].checkpoint, null);
    assert.equal(f.store.adminCoverage().conversations[0].count, 0);
    await collector.tick();
    assert.equal(reads, 1);
    assert.equal(f.store.sources()[0].id, source.id);
  } finally { f.close(); }
});

test('snapshot request identities must be unique and valid before any history is committed', () => {
  const f = fixture();
  f.store.setCollected(f.conversation.id, true);
  const source = f.store.configureSource(f.account.id, 'native-account');
  const snapshot = { accountId: 'native-account', acquiredAt: new Date().toISOString(), version: 'synthetic-v1',
    checkpoint: 'invalid-request', conversations: [{ nativeChatId: 'synthetic-chat', name: 'Synthetic', messages: [] }] };
  try {
    for (const ids of [['synthetic-chat', 'synthetic-chat'], [''], [' '], ['x'.repeat(257)], [123], 'synthetic-chat']) {
      assert.throws(() => f.store.applySnapshot(source.id, snapshot, undefined, ids), error => error.code === 'INVALID_SNAPSHOT');
    }
    assert.equal(f.store.sources()[0].checkpoint, null);
    assert.equal(f.store.adminCoverage().conversations[0].count, 0);
  } finally { f.close(); }
});
