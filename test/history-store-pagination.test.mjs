import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HistoryStore } from '../dist/history/store.js';

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'history-pagination-')), path = join(directory, 'history.sqlite');
  const store = new HistoryStore(path), account = store.createAccount('Synthetic account');
  const conversation = store.createConversation(account.id, 'Synthetic conversation', 'native-chat'); store.setCollected(conversation.id, true);
  const source = store.configureSource(account.id, 'native-account'), client = store.createClient('Synthetic client'); store.setGrant(client.id, conversation.id, true);
  const principal = store.authenticate(client.token);
  const message = (nativeId, text, timestamp, ordinal) => ({ nativeId, text, timestamp, ordinal, sender: 'Synthetic', senderId: 'synthetic-sender',
    timeText: null, timeZone: timestamp === null ? null : 'UTC', timePrecision: timestamp === null ? 'unknown' : 'millisecond', contentType: 'text', raw: text, issues: [] });
  const rows = [message('u1','U:first',null,0), message('k1','K:first',100,1), message('u2','U:second',null,2),
    message('k2','K:second',100,3), message('negative','K:negative',-50,4), message('last','K:last',300,5)];
  let version = 0;
  const snapshot = (messages = rows) => ({ accountId: 'native-account', version: 'synthetic-v1', checkpoint: 'snapshot-' + (++version),
    acquiredAt: new Date(1700000000000 + version * 60000).toISOString(), conversations: [{ nativeChatId: 'native-chat', name: 'Synthetic', messages }] });
  store.applySnapshot(source.id, snapshot());
  return { store, principal, source, conversation, client, rows, snapshot, path,
    close() { store.close(); rmSync(directory, { recursive: true, force: true }); } };
}

test('null-first pages and contexts retain time/insertion order across both timestamp boundaries', () => {
  const f = fixture();
  try {
    const expected = ['U:first','U:second','K:negative','K:first','K:second','K:last'];
    for (const limit of [1,2,3,4,6]) {
      let cursor, items = [];
      do {
        const page = f.store.search(f.principal, { conversationId: f.conversation.id, limit, cursor });
        items.push(...page.items); cursor = page.nextCursor;
      } while (cursor);
      assert.deepEqual(items.map(m => m.text), expected);
      assert.equal(new Set(items.map(m => m.id)).size, expected.length);
    }
    const items = f.store.search(f.principal).items;
    for (let i=0;i<items.length;i++) {
      const context = f.store.readMessage(f.principal, items[i].id, 20, 20);
      assert.deepEqual(context.before.map(m => m.text), expected.slice(0,i));
      assert.deepEqual(context.after.map(m => m.text), expected.slice(i+1));
      const limited = f.store.readMessage(f.principal, items[i].id, 1, 1);
      assert.deepEqual(limited.before.map(m => m.text), expected.slice(Math.max(0,i-1),i));
      assert.deepEqual(limited.after.map(m => m.text), expected.slice(i+1,i+2));
    }
    assert.deepEqual(f.store.search(f.principal,{ from:0,to:100 }).items.map(m=>m.text), ['K:first','K:second']);
    const unknownFirst = f.store.search(f.principal,{ text:'U:',limit:1 });
    assert.deepEqual(f.store.search(f.principal,{ text:'U:',limit:1,cursor:unknownFirst.nextCursor }).items.map(m=>m.text), ['U:second']);
  } finally { f.close(); }
});

test('heartbeat/ordinal-only observations preserve cursors; edits, visibility, late arrivals and revocation invalidate them', () => {
  const f = fixture();
  try {
    const options = { conversationId:f.conversation.id,limit:2 };
    let cursor = f.store.search(f.principal,options).nextCursor;
    f.store.applySnapshot(f.source.id,f.snapshot());
    assert.equal(f.store.search(f.principal,{...options,cursor}).items[0].text,'K:negative');
    f.store.applySnapshot(f.source.id,f.snapshot([...f.rows].reverse().map((p,ordinal)=>({...p,ordinal}))));
    assert.equal(f.store.search(f.principal,{...options,cursor}).items[0].text,'K:negative');
    const revised = f.rows.map(p=>p.nativeId==='k1'?{...p,text:'K:edited',raw:'K:edited'}:p);
    f.store.applySnapshot(f.source.id,f.snapshot(revised));
    assert.throws(()=>f.store.search(f.principal,{...options,cursor}),e=>e.code==='STALE_CURSOR');
    cursor=f.store.search(f.principal,options).nextCursor;
    const absent = revised.filter(p=>p.nativeId!=='last'); f.store.applySnapshot(f.source.id,f.snapshot(absent));
    assert.throws(()=>f.store.search(f.principal,{...options,cursor}),e=>e.code==='STALE_CURSOR');
    cursor=f.store.search(f.principal,options).nextCursor; f.store.applySnapshot(f.source.id,f.snapshot(absent));
    assert.equal(f.store.search(f.principal,{...options,cursor}).items[0].text,'K:negative','unchanged absence does not repeatedly invalidate');
    assert.equal(f.store.coverage(f.principal).conversations[0].count,6,'source absence still preserves history');
    f.store.applySnapshot(f.source.id,f.snapshot(revised));
    assert.throws(()=>f.store.search(f.principal,{...options,cursor}),e=>e.code==='STALE_CURSOR');
    cursor=f.store.search(f.principal,options).nextCursor;
    f.store.applySnapshot(f.source.id,f.snapshot([...revised,{...revised[0],nativeId:'late',text:'K:late older',raw:'K:late older',timestamp:-100,ordinal:6}]));
    assert.throws(()=>f.store.search(f.principal,{...options,cursor}),e=>e.code==='STALE_CURSOR');
    cursor=f.store.search(f.principal,options).nextCursor; f.store.setGrant(f.client.id,f.conversation.id,false);
    assert.throws(()=>f.store.search(f.principal,{...options,cursor}),e=>e.code==='NOT_FOUND_OR_FORBIDDEN');
  } finally { f.close(); }
});

test('scoped page/context plans use existing time index without sorting an entire conversation', () => {
  const f = fixture(), statements = [], original = DatabaseSync.prototype.prepare;
  try {
    DatabaseSync.prototype.prepare=function(sql) {
      const statement=original.call(this,sql);
      if(sql.startsWith('SELECT m.id')) {
        const all=statement.all.bind(statement);
        statement.all=(...args)=>{statements.push({sql,args});return all(...args)};
      }
      return statement;
    };
    const first=f.store.search(f.principal,{conversationId:f.conversation.id,limit:2});
    f.store.search(f.principal,{conversationId:f.conversation.id,limit:2,cursor:first.nextCursor});
    const numeric=f.store.search(f.principal,{conversationId:f.conversation.id,from:0,limit:1});
    f.store.search(f.principal,{conversationId:f.conversation.id,from:0,limit:1,cursor:numeric.nextCursor});
    f.store.readMessage(f.principal,numeric.items[0].id,2,2);
  } finally { DatabaseSync.prototype.prepare=original; }
  const diagnostic=new DatabaseSync(f.path);
  try {
    assert.ok(statements.length>=6);
    for(const {sql,args} of statements) {
      const plan=diagnostic.prepare('EXPLAIN QUERY PLAN '+sql).all(...args);
      assert.ok(plan.some(row=>row.detail.includes('messages_order')),'conversation time index is available');
      assert.equal(plan.some(row=>row.parent===0 && row.detail.includes('TEMP B-TREE')),false,'no outer full-history sort');
    }
  } finally { diagnostic.close(); f.close(); }
});
