// Synthetic sources only. No installed helper, LINE history, or Keychain.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { Collector } from '../dist/history/collector.js';
import { DesktopReaderError } from '../dist/history/desktop.js';
import { HistoryStore } from '../dist/history/store.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'history-retry-'));
  const path = join(dir, 'history.sqlite');
  const store = new HistoryStore(path);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const account = store.createAccount('Synthetic account');
  const chat = store.createConversation(account.id, 'Synthetic chat', 'chat');
  store.setCollected(chat.id, true);
  const source = store.configureSource(account.id, 'native-account');
  return { dir, path, store, chat, source };
}
function snapshot(checkpoint) {
  return { accountId: 'native-account', acquiredAt: new Date().toISOString(), version: 'v1', checkpoint,
    conversations: [{ nativeChatId: 'chat', name: 'Synthetic', messages: [] }] };
}

test('scheduled helper retries survive restart, cap at 15 min and reset after recovery', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
  const { store, path, source } = fixture(t);
  store.applySnapshot(source.id, snapshot('old'));
  const success = store.sources()[0].lastSuccess;
  let reads = 0;
  let failure = 'HELPER_LAUNCH_FAILED';
  const reader = { async read() {
    reads++;
    if (failure) throw new DesktopReaderError(failure, { stage: 'open', exitCode: 1 });
    return snapshot('recovered');
  } };
  const initial = new Collector(store, reader);
  await initial.tick();
  const restarted = new HistoryStore(path);
  t.after(() => restarted.close());
  const collector = new Collector(restarted, reader);
  for (const [i, minutes] of [1, 2, 4, 8, 15, 15].entries()) {
    const s = restarted.sources()[0];
    assert.equal(s.state, 'retry');
    assert.equal(s.lastSuccess, success);
    assert.equal(s.checkpoint, 'old');
    assert.equal(s.failures[0].count, i + 1);
    assert.equal(s.failures[0].at, s.lastAttempt);
    assert.equal(Date.parse(s.nextRetryAt) - Date.now(), minutes * 60_000);
    t.mock.timers.tick(minutes * 60_000 - 1);
    await initial.tick();
    assert.equal(reads, i + 1);
    assert.equal(store.sources()[0].lastAttempt, s.lastAttempt);
    t.mock.timers.tick(1);
    failure = i === 5 ? null : i % 2 ? 'HELPER_LAUNCH_FAILED' : 'HELPER_TIMEOUT';
    await collector.tick();
    assert.equal(reads, i + 2);
  }
  const recovered = store.sources()[0];
  assert.equal(recovered.state, 'active');
  assert.equal(recovered.errorCode, null);
  assert.equal(recovered.nextRetryAt, null);
  assert.equal(recovered.failures.length, 6);
  assert.equal(recovered.checkpoint, 'recovered');
  failure = 'HELPER_LAUNCH_FAILED';
  await collector.tick();
  assert.equal(store.sources()[0].failures[0].count, 1);
  assert.equal(Date.parse(store.sources()[0].nextRetryAt), Date.now() + 60_000);
});

test('manual passes bypass only backoff, never a lease, a stopped source or an unselected chat', async t => {
  const { store, source, chat } = fixture(t);
  let reads = 0;
  const collector = new Collector(store, { async read() {
    reads++;
    throw new DesktopReaderError(reads === 1 ? 'HELPER_LAUNCH_FAILED' : 'SOURCE_ACCESS_DENIED');
  } });
  await collector.tick();
  const lease = store.claimSource(source.id, 'other', 60_000, true);
  assert.ok(lease);
  await collector.tick({ manual: true });
  assert.equal(reads, 1);
  store.releaseSource(source.id, lease);
  await collector.tick({ manual: true });
  assert.equal(store.sources()[0].state, 'stopped');
  assert.equal(store.sources()[0].nextRetryAt, null);
  await collector.tick({ manual: true });
  assert.equal(reads, 2);
  store.resumeSource(source.id);
  store.setCollected(chat.id, false);
  await collector.tick();
  assert.equal(reads, 2);
  assert.equal(store.sources()[0].failures.length, 2);
});

test('only bounded, sanitized reader diagnostics persist locally after success and stay out of MCP', async t => {
  const { store, source, dir, chat } = fixture(t);
  const python = join(dir, 'synthetic-reader');
  writeFileSync(python, `#!/bin/sh
cat >/dev/null
echo 'PRIVATE_SYNTHETIC' >&2
echo '{"code":"HELPER_LAUNCH_FAILED","diagnostic":{"stage":"open","exitCode":1,"domain":"NSOSStatusErrorDomain","domainCode":-10827,"stderr":"PRIVATE_SYNTHETIC"}}'
exit 1
`, { mode: 0o700 });
  const env = { ...process.env, LINE_HISTORY_HOME: dir, LINE_HISTORY_PYTHON: python };
  const cli = command => JSON.parse(execFileSync(process.execPath, ['dist/history/index.js', command], { env, encoding: 'utf8' }));
  for (let i = 0; i < 10; i++) store.recordSourceFailure(source.id, 'SNAPSHOT_BUSY', false);
  cli('sync');
  cli('sync');
  const failed = cli('status').sources[0];
  assert.equal(failed.failures.length, 10);
  assert.equal(failed.failures[0].count, 2);
  assert.deepEqual(failed.failures[0].diagnostic, { stage: 'open', exitCode: 1, domain: 'NSOSStatusErrorDomain', domainCode: -10827 });
  assert.equal(JSON.stringify(failed).includes('PRIVATE_SYNTHETIC'), false);
  store.applySnapshot(source.id, snapshot('recovered'));
  const status = cli('status').sources[0];
  assert.equal(status.nextRetryAt, null);
  assert.deepEqual(status.failures, failed.failures);
  const principal = store.authenticate(store.createClient('reader').token);
  store.setGrant(principal.id, chat.id, true);
  const health = store.health(principal).sources[0];
  assert.equal(health.state, 'active');
  assert.equal('failures' in health, false);
  assert.equal('nextRetryAt' in health, false);
  const reader = { async read() { throw new DesktopReaderError('PRIVATE_SYNTHETIC', { stage: 'PRIVATE_SYNTHETIC' }); } };
  await new Collector(store, reader).tick();
  assert.equal(store.sources()[0].errorCode, 'OPERATION_FAILED');
  assert.equal(JSON.stringify(store.sources()).includes('PRIVATE_SYNTHETIC'), false);
  assert.equal(new DesktopReaderError('HELPER_TIMEOUT', { stage: 'open', errno: 'PRIVATE_SYNTHETIC' }).diagnostic, undefined);
});

test('failure history and source transition roll back together on a metadata write fault', t => {
  const { store, source, path } = fixture(t);
  const db = new DatabaseSync(path);
  try {
    db.exec("CREATE TRIGGER reject_failure BEFORE INSERT ON meta WHEN NEW.key LIKE 'source_failures:%' BEGIN SELECT RAISE(ABORT,'fault'); END");
    assert.throws(() => store.recordSourceFailure(source.id, 'HELPER_LAUNCH_FAILED', false));
    assert.deepEqual(store.sources()[0], source);
  } finally { db.close(); }
});

test('a waiting source does not delay another source or block recovery with unreadable optional metadata', async t => {
  const { store, path, source } = fixture(t);
  const second = store.createAccount('Another account');
  const chat = store.createConversation(second.id, 'Another chat', 'second');
  store.setCollected(chat.id, true);
  store.configureSource(second.id, 'second-account');
  const reads = [];
  const collector = new Collector(store, { async read([id]) {
    reads.push(id);
    if (id === 'chat') throw new DesktopReaderError('HELPER_LAUNCH_FAILED');
    return { ...snapshot('second-ok'), accountId: 'second-account',
      conversations: [{ nativeChatId: id, name: 'Other', messages: [] }] };
  } });
  await collector.tick();
  await collector.tick();
  assert.deepEqual(reads, ['chat', 'second', 'second']);
  assert.equal(store.sources()[1].checkpoint, 'second-ok');
  const db = new DatabaseSync(path);
  try {
    db.prepare('UPDATE meta SET value=? WHERE key=?').run('invalid', 'source_failures:' + source.id);
  } finally { db.close(); }
  await collector.tick();
  assert.deepEqual(reads, ['chat', 'second', 'second', 'chat', 'second']);
  assert.equal(store.sources()[0].failures.length, 1);
});
