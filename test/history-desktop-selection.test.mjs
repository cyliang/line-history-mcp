// Synthetic checkbox-selection tests. No LINE, helper or Keychain access.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { HistoryStore } from '../dist/history/store.js';

function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'line-history-selection-'));
  const path = join(folder, 'history.sqlite');
  const store = new HistoryStore(path), inspect = new DatabaseSync(path);
  t.after(() => { inspect.close(); store.close(); rmSync(folder, { recursive: true, force: true }); });
  const count = table => inspect.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
  return { store, inspect, count };
}

function addHistory(store, conversationId) {
  const bytes = Buffer.from('synthetic prior history');
  const messages = [0, 1].map(ordinal => ({ ordinal, sender: 'Synthetic Sender', timestamp: 1700000000000 + ordinal,
    timeText: '2023/11/14 22:13', timePrecision: 'minute', timeZone: 'Etc/UTC', contentType: 'text',
    text: `Synthetic message ${ordinal}`, raw: `Synthetic message ${ordinal}`, issues: [] }));
  const batch = store.previewImport(conversationId, { bytes, fileName: 'synthetic.txt',
    hash: createHash('sha256').update(bytes).digest('hex'), parserVersion: 'synthetic/1',
    timeZone: 'Etc/UTC', messages, issues: [] });
  store.confirmImport(batch.id);
  return batch;
}

test('a checkbox creates only the selected stable identity and repeated requests reuse it', t => {
  const { store, count } = fixture(t);
  assert.equal(store.setDesktopCollected('native-account', 'absent-chat', null, false), null);
  for (const table of ['accounts', 'sources', 'conversations']) assert.equal(count(table), 0);
  const selected = store.setDesktopCollected('native-account', 'native-chat', 'Same name', true);
  assert.equal(selected.collected, true);
  assert.equal(store.accounts()[0].nativeId, 'native-account');
  assert.equal(store.sources()[0].accountId, selected.accountId);
  const repeated = store.setDesktopCollected('native-account', 'native-chat', 'New display label', true);
  assert.deepEqual(repeated, selected, 'native identity reuses history and preserves its existing label');
  for (const table of ['accounts', 'sources', 'conversations']) assert.equal(count(table), 1);
  const sameName = store.setDesktopCollected('native-account', 'other-native-chat', 'Same name', true);
  assert.notEqual(sameName.id, selected.id);
  const otherAccount = store.setDesktopCollected('other-native-account', 'native-chat', 'Same name', true);
  assert.notEqual(otherAccount.id, selected.id);
  assert.notEqual(otherAccount.accountId, selected.accountId);
  assert.equal(count('accounts'), 2);
  assert.equal(count('sources'), 2);
  assert.equal(count('conversations'), 3);
  assert.equal(count('messages'), 0, 'selection itself does not import messages');
  assert.equal(count('grants'), 0, 'selection does not grant client access');
});

test('unchanged selections retain cursors; disabling and re-enabling retain history and grants', t => {
  const { store, inspect, count } = fixture(t);
  const selected = store.setDesktopCollected('native-account', 'native-chat', 'Selected', true);
  const client = store.createClient('Synthetic Reader');
  store.setGrant(client.id, selected.id, true);
  const principal = store.authenticate(client.token);
  const batch = addHistory(store, selected.id);
  const first = store.search(principal, { limit: 1 });
  const version = inspect.prepare('SELECT data_version FROM clients WHERE id=?').get(client.id).data_version;
  store.setDesktopCollected('native-account', 'native-chat', 'Ignored label', true);
  assert.equal(inspect.prepare('SELECT data_version FROM clients WHERE id=?').get(client.id).data_version, version);
  assert.equal(store.search(principal, { limit: 1, cursor: first.nextCursor }).items.length, 1);

  const disabled = store.setDesktopCollected('native-account', 'native-chat', null, false);
  assert.equal(disabled.id, selected.id);
  assert.equal(disabled.collected, false);
  const disabledVersion = inspect.prepare('SELECT data_version FROM clients WHERE id=?').get(client.id).data_version;
  assert.equal(disabledVersion, version + 1);
  store.setDesktopCollected('native-account', 'native-chat', null, false);
  assert.equal(inspect.prepare('SELECT data_version FROM clients WHERE id=?').get(client.id).data_version, disabledVersion);
  assert.equal(store.search(principal).items.length, 2);
  assert.equal(store.batches()[0].id, batch.id);
  assert.deepEqual(store.clients()[0].conversationIds, [selected.id]);
  assert.equal(store.setDesktopCollected('native-account', 'native-chat', 'Changed again', true).id, selected.id);
  assert.equal(count('conversations'), 1);
  assert.equal(count('messages'), 2);
});

test('existing native bindings are reused without guessing by display name or resuming stopped sources', t => {
  const { store, count } = fixture(t);
  const account = store.createAccount('Existing account', 'native-account');
  const textOnly = store.createConversation(account.id, 'Same name');
  const bound = store.createConversation(account.id, 'Custom label', 'native-bound-chat');
  const source = store.configureSource(account.id, 'native-account');
  store.recordSourceFailure(source.id, 'KEY_UNAVAILABLE', true);
  const reused = store.setDesktopCollected('native-account', 'native-bound-chat', 'Native label', true);
  assert.equal(reused.id, bound.id);
  assert.equal(reused.name, 'Custom label');
  assert.equal(store.sources()[0].id, source.id);
  assert.equal(store.sources()[0].state, 'stopped');
  assert.equal(store.sources()[0].errorCode, 'KEY_UNAVAILABLE');
  const selected = store.setDesktopCollected('native-account', 'new-native-chat', 'Same name', true);
  assert.notEqual(selected.id, textOnly.id);
  assert.equal(store.adminConversations().find(c => c.id === textOnly.id).nativeChatId, null);
  assert.equal(count('accounts'), 1);
  assert.equal(count('sources'), 1);
  assert.equal(count('conversations'), 3);
});

test('turning collection off never creates a missing source, while enabling rejects source identity conflict', t => {
  const { store, inspect, count } = fixture(t);
  const account = store.createAccount('Existing account', 'native-account');
  assert.equal(store.setDesktopCollected('native-account', 'absent-chat', null, false), null);
  const bound = store.createConversation(account.id, 'Bound', 'native-chat');
  store.setCollected(bound.id, true);
  assert.equal(store.setDesktopCollected('native-account', 'native-chat', null, false).collected, false);
  assert.equal(count('sources'), 0);
  store.setDesktopCollected('native-account', 'native-chat', 'Bound', true);
  assert.equal(count('sources'), 1);
  inspect.prepare('UPDATE sources SET native_account_id=? WHERE account_id=?').run('conflicting-account', account.id);
  assert.throws(() => store.setDesktopCollected('native-account', 'new-chat', 'New', true), error => error.code === 'ACCOUNT_CHANGED');
  assert.equal(count('conversations'), 1);
  assert.equal(store.sources()[0].nativeAccountId, 'conflicting-account');
  assert.equal(store.setDesktopCollected('native-account', 'native-chat', null, false).collected, false,
    'stopping an existing collection remains possible even while its source requires repair');
});

test('selection failures atomically roll back newly created account, source and conversation', t => {
  const { store, inspect, count } = fixture(t);
  inspect.exec("CREATE TRIGGER reject_selection BEFORE UPDATE OF collected ON conversations BEGIN SELECT RAISE(ABORT,'synthetic selection failure'); END;");
  assert.throws(() => store.setDesktopCollected('native-account', 'native-chat', 'Selected', true), /synthetic selection failure/);
  for (const table of ['accounts', 'sources', 'conversations']) assert.equal(count(table), 0);
  inspect.exec('DROP TRIGGER reject_selection');
  assert.equal(store.setDesktopCollected('native-account', 'native-chat', 'Selected', true).collected, true);
});

test('invalid identities and metadata cannot create partial selections; blank labels have an explicit fallback', t => {
  const { store, count } = fixture(t);
  for (const args of [
    ['', 'native-chat', 'Name', true], [' ', 'native-chat', 'Name', true],
    [123, 'native-chat', 'Name', true], ['native-account', 123, 'Name', true],
    ['native-account', 'x'.repeat(257), 'Name', true], ['native-account', 'native-chat', 'Name', 1],
    ['native-account', 'native-chat', 'x'.repeat(501), true], ['native-account', 'native-chat', {}, true],
  ]) assert.throws(() => store.setDesktopCollected(...args));
  for (const table of ['accounts', 'sources', 'conversations']) assert.equal(count(table), 0);
  assert.equal(store.setDesktopCollected('native-account', 'null-name', null, true).name, '未命名對話');
  assert.equal(store.setDesktopCollected('native-account', 'blank-name', '  ', true).name, '未命名對話');
});
