// Synthetic persistence/lifecycle regressions. No LINE data or credentials.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { parseExport, PARSER_VERSION } from '../dist/history/importer.js';
import { DatabaseSync } from 'node:sqlite';
import { HistoryStore } from '../dist/history/store.js';

const moduleUrl = new URL('../dist/history/store.js', import.meta.url).href;
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'history-restart-'));
  return { path: join(directory, 'history.sqlite'), cleanup: () => rmSync(directory, { recursive: true, force: true }) };
}
function childProgram(code) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['pipe', 'pipe', 'ignore'] });
  let output = '';
  const waiters = [];
  child.stdout.on('data', chunk => {
    output += String(chunk);
    for (const waiter of waiters) if (output.includes(waiter.marker)) waiter.resolve();
  });
  const closed = new Promise(resolve => child.once('close', resolve));
  return { child, closed, output: () => output, wait(marker, milliseconds = 5000) {
    if (output.includes(marker)) return Promise.resolve(true);
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), milliseconds);
      waiters.push({ marker, resolve: () => { clearTimeout(timer); resolve(true); } });
    });
  } };
}

test('existing v1 store opens and reads while another process owns the write lock', async () => {
  const f = fixture(); const initial = new HistoryStore(f.path);
  initial.createAccount('Synthetic account'); initial.close();
  const blocker = new DatabaseSync(f.path);
  const originalKey = blocker.prepare("SELECT value FROM meta WHERE key='cursor_key'").get().value;
  const c = childProgram(`import {HistoryStore} from ${JSON.stringify(moduleUrl)};
    console.log('BOOT'); process.stdin.once('data', () => {
      const store = new HistoryStore(${JSON.stringify(f.path)});
      console.log('OPENED:' + store.accounts().length); store.close();
    });`);
  let locked = false;
  try {
    assert.ok(await c.wait('BOOT')); blocker.exec('BEGIN IMMEDIATE'); locked = true;
    c.child.stdin.end('go');
    const openedBeforeRelease = await c.wait('OPENED:1', 1000);
    blocker.exec('COMMIT'); locked = false; await c.closed;
    assert.equal(openedBeforeRelease, true, 'opening an existing store must not wait for a schema/key write');
    assert.equal(blocker.prepare("SELECT value FROM meta WHERE key='cursor_key'").get().value, originalKey);
  } finally { if (locked) blocker.exec('ROLLBACK'); c.child.kill(); blocker.close(); f.cleanup(); }
});

test('incompatible existing v1 schemas and signing secrets fail clearly without repair', () => {
  for (const corruption of ['missing-table', 'missing-key', 'invalid-key']) {
    const f = fixture(); const initial = new HistoryStore(f.path); initial.close();
    const db = new DatabaseSync(f.path);
    try {
      if (corruption === 'missing-table') db.exec('DROP TABLE candidate_links');
      else if (corruption === 'missing-key') db.exec("DELETE FROM meta WHERE key='cursor_key'");
      else db.exec("UPDATE meta SET value='not-a-signing-key' WHERE key='cursor_key'");
      assert.throws(() => new HistoryStore(f.path), e => e.code === (corruption === 'missing-table' ? 'UNSUPPORTED_STORE_SCHEMA' : 'STORE_CORRUPT'));
      if (corruption === 'missing-table') assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='candidate_links'").get().n, 0);
      else if (corruption === 'missing-key') assert.equal(db.prepare("SELECT count(*) AS n FROM meta WHERE key='cursor_key'").get().n, 0);
      else assert.equal(db.prepare("SELECT value FROM meta WHERE key='cursor_key'").get().value, 'not-a-signing-key');
    } finally { db.close(); f.cleanup(); }
  }
});

test('foreign/future databases are rejected before changing their journal mode or data', () => {
  for (const version of [0, 2]) {
    const f = fixture(); const db = new DatabaseSync(f.path);
    try {
      db.exec(`CREATE TABLE unrelated_data(value TEXT); INSERT INTO unrelated_data VALUES('synthetic'); PRAGMA user_version=${version}`);
      assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'delete');
      assert.throws(() => new HistoryStore(f.path), e => e.code === 'UNSUPPORTED_STORE_SCHEMA');
      assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'delete');
      assert.equal(db.prepare('SELECT value FROM unrelated_data').get().value, 'synthetic');
      assert.equal(db.prepare('PRAGMA user_version').get().user_version, version);
    } finally { db.close(); f.cleanup(); }
  }
});

test('compatible incomplete v0 initialization recovers, and a killed schema transaction rolls back', () => {
  const f = fixture();
  try {
    const prior = new DatabaseSync(f.path); prior.exec('CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)'); prior.close();
    const recovered = new HistoryStore(f.path); const account = recovered.createAccount('Recovered'); recovered.close();
    const reopened = new HistoryStore(f.path); assert.equal(reopened.accounts()[0].id, account.id); reopened.close();
  } finally { f.cleanup(); }
  const killed = fixture();
  try {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import {DatabaseSync} from 'node:sqlite'; import {HistoryStore} from ${JSON.stringify(moduleUrl)};
      const original = DatabaseSync.prototype.exec;
      DatabaseSync.prototype.exec = function(sql) {
        if (sql.includes('CREATE TABLE IF NOT EXISTS meta')) {
          original.call(this, sql.slice(0, sql.indexOf('CREATE TABLE IF NOT EXISTS accounts')));
          process.kill(process.pid, 'SIGKILL');
        }
        return original.call(this, sql);
      };
      new HistoryStore(${JSON.stringify(killed.path)});
    `], { encoding: 'utf8' });
    assert.equal(result.signal, 'SIGKILL');
    const db = new DatabaseSync(killed.path);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='meta'").get().n, 0, 'partial schema creation was rolled back'); db.close();
    const restarted = new HistoryStore(killed.path); restarted.createAccount('Restarted'); restarted.close();
  } finally { killed.cleanup(); }
});

test('grant waits recheck revocation and source binding waits reuse the winning identity', async () => {
  const f = fixture(); const store = new HistoryStore(f.path), blocker = new DatabaseSync(f.path);
  const account = store.createAccount('Synthetic'), conversation = store.createConversation(account.id, 'Synthetic');
  const client = store.createClient('Synthetic reader');
  async function race(action, mutate) {
    const c = childProgram(`import {HistoryStore} from ${JSON.stringify(moduleUrl)}; const store=new HistoryStore(${JSON.stringify(f.path)});
      console.log('READY'); process.stdin.once('data',()=>{try{${action};console.log('ACTION_COMPLETED')}catch(e){console.log('ACTION_REJECTED:'+e.code)}store.close()});`);
    let locked = false;
    try {
      assert.ok(await c.wait('READY')); blocker.exec('BEGIN IMMEDIATE'); locked = true; c.child.stdin.end('go');
      await new Promise(resolve => setTimeout(resolve, 150)); mutate(); blocker.exec('COMMIT'); locked = false;
      await c.closed; return c.output();
    } finally { if (locked) blocker.exec('ROLLBACK'); c.child.kill(); }
  }
  try {
    const grant = await race(`store.setGrant(${JSON.stringify(client.id)},${JSON.stringify(conversation.id)},true)`, () => {
      blocker.prepare('UPDATE clients SET active=0,acl_version=acl_version+1 WHERE id=?').run(client.id);
    });
    assert.match(grant, /ACTION_REJECTED:CLIENT_NOT_FOUND/);
    assert.equal(blocker.prepare('SELECT count(*) AS n FROM grants WHERE client_id=?').get(client.id).n, 0);
    const binding = await race(`store.configureSource(${JSON.stringify(account.id)},'other-native-account')`, () => {
      blocker.prepare("UPDATE accounts SET native_id='winning-native-account' WHERE id=?").run(account.id);
      blocker.prepare("INSERT INTO sources(id,account_id,native_account_id) VALUES('winning-source',?,'winning-native-account')").run(account.id);
    });
    assert.match(binding, /ACTION_REJECTED:ACCOUNT_CHANGED/);
    assert.equal(store.sources()[0].nativeAccountId, 'winning-native-account');
  } finally { blocker.close(); store.close(); f.cleanup(); }
});

test('large imported sender and public source metadata stay bounded while raw evidence survives', () => {
  const f = fixture(); const store = new HistoryStore(f.path);
  try {
    const account = store.createAccount('Synthetic'), conversation = store.createConversation(account.id, 'Synthetic', 'synthetic-native-chat');
    const client = store.createClient('Synthetic reader'); store.setGrant(client.id, conversation.id, true);
    const principal = store.authenticate(client.token), giantSender = 'S'.repeat(4 * 1024 * 1024 + 128);
    const bytes = Buffer.from('2026/01/01 (' + 'D'.repeat(2048) + ')\n08:00\t' + giantSender + '\thi\n');
    const parsed = parseExport(bytes, 'UTC');
    const preview = store.previewImport(conversation.id, { bytes, fileName: 'synthetic.txt', hash: createHash('sha256').update(bytes).digest('hex'), parserVersion: PARSER_VERSION, timeZone: 'UTC', ...parsed });
    assert.ok(JSON.stringify(preview).length < 10000, 'large sender no longer persists a batch and then exceeds the preview response limit');
    assert.equal(preview.sample[0].sender.length, 512);
    assert.equal(preview.sample[0].originalLengths.sender, giantSender.length);
    assert.equal(preview.sample[0].timeText.length, 512);
    assert.equal(preview.sample[0].metadataTruncated, true);
    store.confirmImport(preview.id);
    const imported = store.search(principal).items[0];
    assert.equal(imported.sender.length, 512); assert.equal(imported.originalLengths.sender, giantSender.length);
    assert.equal(imported.metadataTruncated, true);
    assert.deepEqual(Buffer.from(store.originalFile(preview.id).bytes), bytes);

    const source = store.configureSource(account.id, 'synthetic-account'); store.setCollected(conversation.id, true);
    const p = { ordinal: 0, nativeId: 'N'.repeat(2048), sender: 'Synthetic sender', senderId: 'I'.repeat(2048),
      timestamp: 1234, timeText: 'T'.repeat(2048), timePrecision: 'millisecond', timeZone: 'Z'.repeat(512), contentType: 'C'.repeat(512),
      text: 'source metadata', raw: 'synthetic original record', issues: Array.from({length:150},()=> 'Q'.repeat(300)) };
    store.applySnapshot(source.id, { accountId: 'synthetic-account', version: 'V'.repeat(300), acquiredAt: new Date().toISOString(), checkpoint: 'synthetic-checkpoint',
      conversations: [{ nativeChatId: 'synthetic-native-chat', name: 'Synthetic', messages: [p] }] });
    const message = store.search(principal, { text: 'source metadata' }).items[0];
    assert.equal(message.nativeId.length, 512); assert.equal(message.senderId.length, 512);
    assert.equal(message.timeText.length, 512); assert.equal(message.timeZone.length, 200); assert.equal(message.contentType.length, 200);
    assert.equal(message.issues.length, 100); assert.ok(message.issues.every(issue => issue.length === 200));
    assert.equal(message.issueCount, 150); assert.equal(message.issuesTruncated, true); assert.equal(message.metadataTruncated, true);
    assert.equal(message.originalLengths.nativeId, 2048); assert.equal(message.originalLengths.timeText, 2048);
    assert.equal(message.sources[0].reference.length, 512); assert.equal(message.sources[0].version.length, 200);
    assert.equal(message.sources[0].metadataTruncated, true);
    const raw = new DatabaseSync(f.path);
    const retained = JSON.parse(raw.prepare('SELECT payload FROM observations WHERE source_id=?').get(source.id).payload);
    assert.equal(retained.nativeId.length, 2048); assert.equal(retained.senderId.length, 2048); assert.equal(retained.issues.length, 150);
    const originalSender = JSON.parse(raw.prepare("SELECT payload FROM observations WHERE kind='text'").get().payload).sender;
    assert.equal(originalSender.length, giantSender.length); raw.close();
  } finally { store.close(); f.cleanup(); }
});
