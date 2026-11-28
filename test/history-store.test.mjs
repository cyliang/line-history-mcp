// Synthetic service tests: no LINE, keychain, helper or UI interaction.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawn, spawnSync } from 'node:child_process';
import { HistoryStore } from '../dist/history/store.js';

const temp = mkdtempSync(join(tmpdir(), 'line-history-store-'));
const path = join(temp, 'history.sqlite');
let store = new HistoryStore(path);
const p = (ordinal, text, timestamp = 1700000000000, extra = {}) => ({ ordinal, sender: 'Synthetic Sender', senderId: null,
  timestamp, timeText: '2023/11/14 22:13', timePrecision: 'minute', timeZone: 'Etc/UTC', contentType: 'text', text,
  raw: text, issues: [], ...extra });
function imported(conversationId, messages, name = 'synthetic.txt') {
  const bytes = Buffer.from(JSON.stringify(messages));
  return store.previewImport(conversationId, { bytes, fileName: name, hash: createHash('sha256').update(bytes).digest('hex'),
    parserVersion: 'synthetic-1', timeZone: 'Etc/UTC', messages, issues: [] });
}
function error(fn, code) { assert.throws(fn, e => e.code === code); }
// Hold a write lock while another service process begins an operation. The
// operation must re-check mutable authority after obtaining its transaction.
async function raceWrite(action, mutate) {
  const moduleUrl = new URL('../dist/history/store.js', import.meta.url).href;
  const code = `import {HistoryStore} from ${JSON.stringify(moduleUrl)};
    const store = new HistoryStore(${JSON.stringify(path)});
    process.stdout.write('READY\\n'); process.stdin.once('data', () => {
      try { ${action}; console.log('ACTION_COMPLETED'); }
      catch (error) { console.log('ACTION_REJECTED:' + error.code); }
      store.close();
    });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['pipe', 'pipe', 'ignore'] });
  let output = '';
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.stdout.on('data', chunk => { output += String(chunk); if (output.includes('READY')) resolve(); });
  });
  const blocker = new DatabaseSync(path);
  try {
    blocker.exec('BEGIN IMMEDIATE'); child.stdin.end('go');
    await new Promise(resolve => setTimeout(resolve, 150));
    mutate(blocker); blocker.exec('COMMIT');
    await new Promise(resolve => child.once('close', resolve));
  } finally { blocker.close(); child.kill(); }
  return output;
}
try {
  const account = store.createAccount('Synthetic account');
  const one = store.createConversation(account.id, 'Same name', 'native-one');
  const two = store.createConversation(account.id, 'Same name', 'native-two');
  const historical = store.createConversation(account.id, 'History only');
  const client = store.createClient('Reader');
  const otherClient = store.createClient('Other reader');
  const principal = store.authenticate(client.token);
  store.setGrant(client.id, one.id, true);
  store.setGrant(client.id, historical.id, true);
  assert.deepEqual(store.clients().find(c => c.id === client.id).conversationIds.sort(), [one.id, historical.id].sort());
  error(() => store.authenticate('fake-but-long-enough-credential'), 'UNAUTHORIZED');
  assert.deepEqual(store.listConversations(principal).items.map(c => c.id).sort(), [one.id, historical.id].sort());
  assert.equal(store.listConversations(store.authenticate(otherClient.token)).items.length, 0);

  const first = imported(one.id, [p(0, 'start'), p(1, 'duplicate'), p(2, 'duplicate'), p(3, 'end\nsecond line', 1700000060000)]);
  assert.equal(first.state, 'preview');
  assert.equal(store.search(principal).items.length, 0, 'preview does not make data queryable');
  assert.equal(store.originalFile(first.id).bytes.length > 0, true);
  store.confirmImport(first.id);
  assert.equal(store.confirmImport(first.id).state, 'confirmed');
  assert.equal(imported(one.id, [p(0, 'start'), p(1, 'duplicate'), p(2, 'duplicate'), p(3, 'end\nsecond line', 1700000060000)]).id, first.id);
  assert.equal(store.search(principal).items.length, 4, 'same file is idempotent');
  assert.deepEqual(store.search(principal).items.map(m => m.text), ['start', 'duplicate', 'duplicate', 'end\nsecond line'], 'same-time records retain import order');
  const ordered = store.search(principal).items;
  const middleContext = store.readMessage(principal, ordered[1].id, 1, 1);
  assert.equal(middleContext.before[0].text, 'start');
  assert.equal(middleContext.after[0].id, ordered[2].id, 'same-time context follows source order');
  assert.equal(store.search(principal, { text: 'duplicate' }).items.length, 2, 'same-minute identical text retains both messages');
  assert.equal(store.search(principal, { text: 'second line' }).items[0].text, 'end\nsecond line');

  const secret = imported(two.id, [p(0, 'SECRET-OTHER-CONVERSATION')]); store.confirmImport(secret.id);
  const secretId = store.search(store.authenticate(otherClient.token)).items[0]?.id;
  assert.equal(secretId, undefined);
  error(() => store.search(principal, { conversationId: two.id }), 'NOT_FOUND_OR_FORBIDDEN');
  error(() => store.coverage(principal, two.id), 'NOT_FOUND_OR_FORBIDDEN');
  store.setGrant(otherClient.id, two.id, true);
  const secretMessage = store.search(store.authenticate(otherClient.token)).items[0];
  error(() => store.readMessage(principal, secretMessage.id, 10, 10), 'NOT_FOUND_OR_FORBIDDEN');
  assert.equal(JSON.stringify(store.search(principal)).includes('SECRET-'), false);
  assert.equal(JSON.stringify(store.coverage(principal)).includes(two.id), false);

  let page = store.search(principal, { conversationId: one.id, limit: 1 });
  const ids = [page.items[0].id];
  while (page.nextCursor) { page = store.search(principal, { conversationId: one.id, limit: 1, cursor: page.nextCursor }); ids.push(...page.items.map(m => m.id)); }
  assert.equal(new Set(ids).size, 4);
  assert.equal(ids.length, 4, 'ties use a stable second ordering key');
  const cursor = store.search(principal, { limit: 1 }).nextCursor;
  const hiddenUpdate = imported(two.id, [p(0, 'HIDDEN-NEW-ACTIVITY'), p(1, 'unparsed synthetic', null, { contentType: 'unsupported', timePrecision: 'unknown' })]);
  store.confirmImport(hiddenUpdate.id);
  assert.equal(store.search(principal, { limit: 1, cursor }).items[0].id, ids[1], 'unauthorized conversation updates preserve scoped cursor');
  const hiddenCoverage = store.adminCoverage().conversations.find(c => c.id === two.id);
  assert.equal(hiddenCoverage.count, 3);
  assert.equal(hiddenCoverage.unsupported, 1);
  assert.equal(hiddenCoverage.unknownTime, 1);
  error(() => store.search(principal, { limit: 1, cursor: cursor.slice(0, -3) + 'abc' }), 'INVALID_CURSOR');
  error(() => store.search(principal, { text: 'different-query', limit: 1, cursor }), 'STALE_CURSOR');
  error(() => store.search(store.authenticate(otherClient.token), { limit: 1, cursor }), 'STALE_CURSOR');
  error(() => store.search(principal, { limit: 101 }), 'INVALID_LIMIT');
  const contexts = store.readMessage(principal, ids[1], 20, 20);
  assert.equal(contexts.before.length + contexts.after.length, 3);
  assert.equal(contexts.before.every(m => m.conversationId === one.id), true);
  error(() => store.readMessage(principal, ids[0], 21, 0), 'INVALID_CONTEXT_LIMIT');

  store.setGrant(client.id, one.id, false);
  error(() => store.search(principal, { limit: 1, cursor }), 'STALE_CURSOR');
  error(() => store.readMessage(principal, ids[0]), 'NOT_FOUND_OR_FORBIDDEN');
  assert.equal(store.search(principal).items.length, 0);
  store.setGrant(client.id, one.id, true);

  const overlap = imported(one.id, [p(0, 'start'), p(1, 'duplicate'), p(2, 'duplicate'), p(3, 'end\nsecond line', 1700000060000), p(4, 'new')]);
  assert.equal(overlap.duplicateCandidates.length, 6, 'each repeated candidate retained with ordered context evidence');
  assert.equal(overlap.duplicateCandidates.every(c => c.action === 'retained_separately'), true);
  store.confirmImport(overlap.id);
  assert.equal(store.search(principal).items.length, 9);
  store.withdrawImport(overlap.id);
  assert.equal(store.search(principal).items.length, 4);
  assert.equal(store.batches().find(b => b.id === overlap.id).state, 'withdrawn');
  assert.ok(store.originalFile(overlap.id).bytes.length, 'withdrawal retains original for audit until explicit deletion');
  store.deleteBatch(overlap.id);
  error(() => store.originalFile(overlap.id), 'BATCH_NOT_FOUND');
  store.linkConversation(historical.id, 'historical-native');
  error(() => store.linkConversation(historical.id, 'different-native'), 'CONVERSATION_ALREADY_BOUND');

  // Stale administrative decisions must be revalidated after acquiring the
  // write transaction, just like source collection and lease fencing.
  const adminRaceConversation = store.createConversation(account.id, 'Concurrent import');
  const adminRaceBatch = imported(adminRaceConversation.id, [p(0, 'concurrent synthetic')]);
  const confirmRace = await raceWrite(`store.confirmImport(${JSON.stringify(adminRaceBatch.id)})`, db => {
    db.prepare("UPDATE batches SET state='withdrawn' WHERE id=?").run(adminRaceBatch.id);
  });
  assert.match(confirmRace, /ACTION_REJECTED:BATCH_NOT_PREVIEWED/);
  assert.equal(store.adminBatch(adminRaceBatch.id).state, 'withdrawn');
  const raceBytes = store.originalFile(adminRaceBatch.id).bytes;
  const raceInput = { fileName: 'synthetic.txt', hash: createHash('sha256').update(raceBytes).digest('hex'), parserVersion: 'synthetic-1', timeZone: 'Etc/UTC', messages: [p(0, 'concurrent synthetic')], issues: [] };
  const previewRace = await raceWrite(`store.previewImport(${JSON.stringify(adminRaceConversation.id)}, { ...${JSON.stringify(raceInput)}, bytes: Buffer.from(${JSON.stringify(Buffer.from(raceBytes).toString('base64'))},'base64') })`, db => {
    db.prepare("UPDATE batches SET state='confirmed' WHERE id=?").run(adminRaceBatch.id);
  });
  assert.match(previewRace, /ACTION_COMPLETED/);
  assert.equal(store.adminBatch(adminRaceBatch.id).state, 'confirmed', 'stale reimport cannot reopen a concurrently confirmed batch');
  const bindRace = await raceWrite(`store.linkConversation(${JSON.stringify(adminRaceConversation.id)}, 'stale-binding')`, db => {
    db.prepare("UPDATE conversations SET native_chat_id='concurrent-binding' WHERE id=?").run(adminRaceConversation.id);
  });
  assert.match(bindRace, /ACTION_REJECTED:CONVERSATION_ALREADY_BOUND/);
  assert.equal(store.adminConversations().find(c => c.id === adminRaceConversation.id).nativeChatId, 'concurrent-binding');
  store.deleteConversation(adminRaceConversation.id);

  const atomicDeleteConversation = store.createConversation(account.id, 'Atomic deletion');
  const atomicDeleteBatch = imported(atomicDeleteConversation.id, [p(0, 'atomic-delete-message')]); store.confirmImport(atomicDeleteBatch.id);
  const deleteFault = new DatabaseSync(path);
  deleteFault.exec(`CREATE TRIGGER synthetic_delete_fault BEFORE DELETE ON batches WHEN OLD.id='${atomicDeleteBatch.id}'
    BEGIN SELECT RAISE(ABORT,'synthetic delete failure'); END`);
  assert.throws(() => store.deleteBatch(atomicDeleteBatch.id));
  assert.equal(store.adminBatch(atomicDeleteBatch.id).state, 'confirmed', 'failed deletion does not leave a separately committed withdrawal');
  assert.ok(store.originalFile(atomicDeleteBatch.id).bytes.length);
  assert.equal(deleteFault.prepare('SELECT count(*) AS n FROM observations WHERE batch_id=?').get(atomicDeleteBatch.id).n, 1);
  deleteFault.exec('DROP TRIGGER synthetic_delete_fault'); deleteFault.close(); store.deleteConversation(atomicDeleteConversation.id);

  const source = store.configureSource(account.id, 'native-account');
  store.setCollected(one.id, true);
  const snapshot = (checkpoint, messages, accountId = 'native-account') => ({ accountId, version: 'synthetic-schema-1',
    acquiredAt: new Date().toISOString(), checkpoint, conversations: [{ nativeChatId: 'native-one', name: 'Same name', messages }] });
  const optOutRace = await raceWrite(`store.applySnapshot(${JSON.stringify(source.id)}, ${JSON.stringify(snapshot('must-not-commit-after-optout', []))})`, db => {
    db.prepare('UPDATE conversations SET collected=0 WHERE id=?').run(one.id);
  });
  assert.match(optOutRace, /ACTION_REJECTED:COLLECTION_CHANGED/);
  assert.equal(store.sources()[0].checkpoint, null);
  store.setCollected(one.id, true);
  const priorLease = store.claimSource(source.id, 'old-worker');
  const failureRace = await raceWrite(`store.recordSourceFailure(${JSON.stringify(source.id)}, 'DECRYPT_FAILED', true, ${JSON.stringify(priorLease)})`, db => {
    db.prepare("UPDATE sources SET lease_token='replacement-worker-token',lease_until=? WHERE id=?").run(Date.now() + 300000, source.id);
  });
  assert.match(failureRace, /ACTION_REJECTED:SOURCE_LEASE_LOST/);
  assert.equal(store.sources()[0].state, 'active');
  assert.equal(store.sources()[0].errorCode, null);
  store.releaseSource(source.id, 'replacement-worker-token');
  const native = p(0, 'native text', 1700001000000, { nativeId: 'native-message', timePrecision: 'millisecond' });
  const lease = store.claimSource(source.id, 'synthetic-worker');
  assert.ok(lease);
  assert.equal(store.claimSource(source.id, 'different-worker'), null);
  error(() => store.applySnapshot(source.id, snapshot('cp-1', [native]), 'wrong-lease'), 'SOURCE_LEASE_LOST');
  store.applySnapshot(source.id, snapshot('cp-1', [native]), lease);
  const beforeLate = store.search(principal).items.length;
  const nativeStored = store.search(principal, { text: 'native text' }).items[0];
  assert.equal(nativeStored.sources.length, 1);
  store.applySnapshot(source.id, snapshot('cp-2', [native]), lease);
  assert.equal(store.search(principal, { text: 'native text' }).items[0].sources.length, 1, 're-reading native ID does not duplicate provenance');
  const late = p(0, 'late old text', 1600000000000, { nativeId: 'late-native', timePrecision: 'millisecond' });
  store.applySnapshot(source.id, snapshot('cp-3', [late, { ...native, ordinal: 1 }]), lease);
  assert.equal(store.search(principal).items.length, beforeLate + 1, 'late historical message before prior maximum timestamp is collected');
  assert.equal(store.search(principal, { text: 'late old text' }).items.length, 1);
  const unchangedAfterLate = store.readMessage(principal, nativeStored.id).message;
  assert.equal(unchangedAfterLate.sources.length, 1, 'ordinal shift from late insertion is not a content revision');
  assert.equal(unchangedAfterLate.sources[0].lastSeenOrdinal, 1);
  store.applySnapshot(source.id, snapshot('cp-4', [{ ...native, text: 'native revised', raw: 'native revised' }, late]), lease);
  const revised = store.search(principal, { text: 'native revised' }).items[0];
  assert.equal(revised.id, nativeStored.id);
  assert.equal(revised.sources.length, 2, 'revisions keep both original observations');
  assert.equal(revised.sources.filter(s => s.current).length, 1);
  store.applySnapshot(source.id, snapshot('cp-5', []), lease);
  assert.equal(store.search(principal).items.length, beforeLate + 1, 'source absence does not delete history');
  assert.equal(store.readMessage(principal, nativeStored.id).message.visibility, 'not_visible');
  assert.equal(store.sources()[0].checkpoint, 'cp-5');
  assert.equal(store.coverage(principal, one.id).conversations[0].currentlyNotVisibleInDesktop, 2);

  // A native ID supplied by a verified importer can retain a second source for
  // the same message; normal phone text without IDs remains a separate candidate.
  const supporting = imported(one.id, [{ ...native, ordinal: 0 }]); store.confirmImport(supporting.id);
  assert.equal(store.readMessage(principal, nativeStored.id).message.sources.length, 3);
  store.withdrawImport(supporting.id);
  assert.equal(store.readMessage(principal, nativeStored.id).message.sources.length, 2, 'batch withdrawal keeps native-supported record');
  error(() => store.applySnapshot(source.id, snapshot('wrong-account', [native], 'other-account'), lease), 'ACCOUNT_CHANGED');
  assert.equal(store.sources()[0].checkpoint, 'cp-5');
  error(() => store.applySnapshot(source.id, { ...snapshot('bad-partial', [native]), conversations: [] }, lease), 'INCOMPLETE_SNAPSHOT');
  assert.equal(store.sources()[0].checkpoint, 'cp-5');

  // Trigger a real database write failure after prior inserts have succeeded:
  // verify both rows and checkpoint roll back together.
  const fault = new DatabaseSync(path);
  fault.exec(`CREATE TRIGGER synthetic_fault BEFORE INSERT ON observations WHEN json_extract(NEW.payload,'$.text')='FAIL_AFTER_INSERT'
    BEGIN SELECT RAISE(ABORT,'synthetic failure'); END`);
  const preFailureCount = store.search(principal).items.length;
  assert.throws(() => store.applySnapshot(source.id, snapshot('must-not-commit', [
    p(0, 'would insert', 1700001100000, { nativeId: 'new-first' }),
    p(1, 'FAIL_AFTER_INSERT', 1700001100001, { nativeId: 'new-second' }),
  ]), lease));
  assert.equal(store.search(principal).items.length, preFailureCount);
  assert.equal(store.sources()[0].checkpoint, 'cp-5');
  fault.exec('DROP TRIGGER synthetic_fault'); fault.close();
  store.recordSourceFailure(source.id, 'KEY_UNAVAILABLE', true, lease);
  store.releaseSource(source.id, lease);
  assert.equal(store.sources()[0].state, 'stopped');
  assert.equal(store.claimSource(source.id, 'worker'), null);
  error(() => store.applySnapshot(source.id, snapshot('not-allowed', [])), 'SOURCE_STOPPED');
  error(() => store.recordSourceFailure(source.id, 'READER_FAILED', false), 'SOURCE_STOPPED');
  store.resumeSource(source.id);
  store.applySnapshot(source.id, snapshot('resumed', [native]));

  store.close();
  const interrupted = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync(process.argv[1]);
    db.exec("BEGIN IMMEDIATE");
    db.prepare("UPDATE sources SET checkpoint='interrupted-uncommitted'").run();
    db.prepare("INSERT INTO messages(id,conversation_id,native_id,sort_time) VALUES('interrupted-message',?,NULL,123)").run(process.argv[2]);
    process.kill(process.pid, 'SIGKILL');
  `, path, one.id], { encoding: 'utf8' });
  assert.equal(interrupted.signal, 'SIGKILL');
  store = new HistoryStore(path);
  assert.equal(store.sources()[0].checkpoint, 'resumed', 'killed transaction does not commit checkpoint');
  const recovered = new DatabaseSync(path);
  assert.equal(recovered.prepare("SELECT count(*) AS n FROM messages WHERE id='interrupted-message'").get().n, 0);
  recovered.close();
  const backup = join(temp, 'backup.sqlite'); store.backup(backup);
  error(() => store.backup(backup), 'BACKUP_DESTINATION_EXISTS');
  assert.equal(statSync(backup).mode & 0o777, 0o600);
  store.close(); store = new HistoryStore(path);
  assert.equal(store.sources()[0].checkpoint, 'resumed');
  assert.equal(store.search(store.authenticate(client.token)).items.length, preFailureCount);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const copied = new HistoryStore(backup);
  assert.equal(copied.search(copied.authenticate(client.token)).items.length, preFailureCount); copied.close();

  // Bound each kind of client collection and each variable-sized message
  // projection while retaining the full original evidence in storage.
  for (let i = 0; i < 3; i++) {
    const a = store.createAccount('Health page ' + i), c = store.createConversation(a.id, 'Health page conversation ' + i);
    store.configureSource(a.id, 'health-native-' + i); store.setGrant(client.id, c.id, true);
  }
  let coveragePage = store.coverage(principal, undefined, { limit: 2 }), coverageIds = [];
  do {
    assert.ok(coveragePage.conversations.length <= 2); coverageIds.push(...coveragePage.conversations.map(c => c.id));
    coveragePage = coveragePage.nextCursor ? store.coverage(principal, undefined, { limit: 2, cursor: coveragePage.nextCursor }) : null;
  } while (coveragePage);
  assert.equal(coverageIds.length, 5); assert.equal(new Set(coverageIds).size, 5); assert.equal(coverageIds.includes(two.id), false);
  let healthPage = store.health(principal, { limit: 1 }), healthIds = [];
  do {
    assert.ok(healthPage.sources.length <= 1); healthIds.push(...healthPage.sources.map(s => s.id));
    healthPage = healthPage.nextCursor ? store.health(principal, { limit: 1, cursor: healthPage.nextCursor }) : null;
  } while (healthPage);
  assert.equal(healthIds.length, 4); assert.equal(new Set(healthIds).size, 4);
  error(() => store.health(principal, { limit: 101 }), 'INVALID_LIMIT');
  error(() => store.coverage(principal, undefined, { limit: 101 }), 'INVALID_LIMIT');
  const coverageCursor = store.coverage(principal, undefined, { limit: 1 }).nextCursor;
  error(() => store.health(principal, { limit: 1, cursor: coverageCursor }), 'STALE_CURSOR');

  const bounded = store.createConversation(account.id, 'Bounded response'); store.setGrant(client.id, bounded.id, true);
  const hugeText = 'x'.repeat(20001), boundedBatch = imported(bounded.id, [p(0, hugeText), p(1, 'repeat')]); store.confirmImport(boundedBatch.id);
  for (let i = 0; i < 21; i++) store.confirmImport(imported(bounded.id, [p(0, 'repeat', 1700000000000, { raw: 'separate-evidence-' + i })]).id);
  const longMessage = store.search(principal, { conversationId: bounded.id, text: 'x' }).items[0];
  assert.equal(longMessage.text.length, 16000); assert.equal(longMessage.originalLength, 20001); assert.equal(longMessage.textTruncated, true);
  assert.equal(store.adminBatch(boundedBatch.id).sample[0].text.length, 16000);
  assert.ok(Buffer.from(store.originalFile(boundedBatch.id).bytes).toString().includes(hugeText));
  const repeated = store.search(principal, { conversationId: bounded.id, text: 'repeat' }).items[0];
  assert.equal(repeated.duplicateCandidates.length, 20); assert.equal(repeated.duplicateCandidatesTruncated, true);
  const summary = store.batches({ summary: true }).find(b => b.id === boundedBatch.id);
  assert.equal(summary.count, 2); assert.equal('sample' in summary, false); assert.equal('issues' in summary, false); assert.equal('duplicateCandidates' in summary, false);
  for (let i = 0; i < 25; i++) store.applySnapshot(source.id, snapshot('revision-' + i, [{ ...native, text: 'revision-' + i, raw: 'revision-' + i }]));
  const revisedBounded = store.readMessage(principal, nativeStored.id).message;
  assert.equal(revisedBounded.sources.length, 20); assert.equal(revisedBounded.sourcesTruncated, true); assert.equal(revisedBounded.sources[0].current, true);

  const existingPrincipal = store.authenticate(client.token);
  store.revokeClient(client.id);
  error(() => store.authenticate(client.token), 'UNAUTHORIZED');
  error(() => store.search(existingPrincipal), 'UNAUTHORIZED');
  error(() => store.listConversations(existingPrincipal), 'UNAUTHORIZED');
  error(() => store.coverage(existingPrincipal), 'UNAUTHORIZED');
  error(() => store.health(existingPrincipal), 'UNAUTHORIZED');
  store.deleteConversation(one.id);
  assert.equal(store.batches().some(b => b.conversationId === one.id), false);
  console.log('LINE History store: ACL, revocation, pagination, provenance, idempotency, overlap, late history, revisions, fencing, rollback, restart and withdrawal passed.');
} finally { store.close(); rmSync(temp, { recursive: true, force: true }); }
