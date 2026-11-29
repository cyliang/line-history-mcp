import assert from 'node:assert/strict';
import test from 'node:test';
import { DesktopCatalog } from '../dist/history/desktop-catalog.js';
import { HistoryStore } from '../dist/history/store.js';

const discovery = () => ({ accountId: 'native-account', version: 'synthetic/1', conversations: [
  { nativeChatId: 'native-one', name: 'Same name' }, { nativeChatId: 'native-two', name: 'Same name' },
] });

test('catalog reads persist nothing and selections reuse short-lived trusted discovery', async t => {
  const store = new HistoryStore(':memory:'); t.after(() => store.close());
  let reads = 0;
  const catalog = new DesktopCatalog(store, { discover: async () => { reads++; return discovery(); } });
  const list = await catalog.list();
  assert.deepEqual(list.conversations.map(c => [c.conversationId, c.collected]), [[null, false], [null, false]]);
  assert.equal(store.accounts().length, 0); assert.equal(store.sources().length, 0);
  assert.equal(store.adminConversations().length, 0);
  const first = await catalog.setCollection('native-account', 'native-one', true);
  const second = await catalog.setCollection('native-account', 'native-two', true);
  assert.notEqual(first.id, second.id);
  assert.equal(reads, 1, 'checkboxes do not copy the full Desktop DB again');
  await catalog.setCollection('native-account', 'native-one', false);
  assert.equal(reads, 1);
  const refreshed = await catalog.list();
  assert.equal(reads, 2, 'explicit list refresh observes the source again');
  assert.deepEqual(refreshed.conversations.map(c => [c.conversationId, c.collected]), [[first.id, false], [second.id, true]]);
});

test('expired discovery rechecks account and chat identity before any selection write', async t => {
  const store = new HistoryStore(':memory:'); t.after(() => store.close());
  let time = 100, reads = 0, observed = discovery();
  const catalog = new DesktopCatalog(store, { discover: async () => { reads++; return structuredClone(observed); } }, () => time);
  await catalog.list();
  time += 60_000; observed.accountId = 'different-account';
  await assert.rejects(catalog.setCollection('native-account', 'native-one', true), /ACCOUNT_CHANGED/);
  assert.equal(reads, 2); assert.equal(store.accounts().length, 0);
  await assert.rejects(catalog.setCollection('different-account', 'unknown-chat', true), /CHAT_UNAVAILABLE/);
  assert.equal(store.accounts().length, 0);
  const selected = await catalog.setCollection('different-account', 'native-one', true);
  assert.equal(store.accounts()[0].nativeId, 'different-account');
  assert.equal(store.adminConversations().length, 1);
  assert.equal(selected.collected, true);
});

test('a failed refresh invalidates old discovery but cannot prevent stopping collection', async t => {
  const store = new HistoryStore(':memory:'); t.after(() => store.close());
  let failure = false, reads = 0;
  const catalog = new DesktopCatalog(store, { discover: async () => {
    reads++; if (failure) throw new Error('KEY_UNAVAILABLE'); return discovery();
  } });
  await catalog.list();
  const selected = await catalog.setCollection('native-account', 'native-one', true);
  failure = true;
  await assert.rejects(catalog.list(), /KEY_UNAVAILABLE/);
  await assert.rejects(catalog.setCollection('native-account', 'native-two', true), /KEY_UNAVAILABLE/);
  const beforeDisable = reads;
  assert.equal((await catalog.setCollection('native-account', 'native-one', false)).id, selected.id);
  assert.equal(await catalog.setCollection('unseen-account', 'unseen-chat', false), null);
  assert.equal(reads, beforeDisable);
  assert.equal(store.adminConversations().length, 1);
  assert.equal(store.adminConversations()[0].collected, false);
});

test('concurrent list and selection requests share the same pending source read', async t => {
  const store = new HistoryStore(':memory:'); t.after(() => store.close());
  let release, reads = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const catalog = new DesktopCatalog(store, { discover: async () => { reads++; return gate; } });
  const first = catalog.list(), second = catalog.list();
  const selecting = catalog.setCollection('native-account', 'native-one', true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 1); assert.equal(store.accounts().length, 0);
  release(discovery());
  await Promise.all([first, second, selecting]);
  assert.equal(store.adminConversations().length, 1);
});

test('ambiguous or invalid reader identities never become selectable rows', async t => {
  const store = new HistoryStore(':memory:'); t.after(() => store.close());
  for (const observed of [
    { ...discovery(), accountId: '' },
    { ...discovery(), conversations: [{ nativeChatId: 'one', name: 'First' }, { nativeChatId: 'one', name: 'Second' }] },
    { ...discovery(), conversations: [{ nativeChatId: 'one', name: { untrusted: 'label' } }] },
  ]) {
    const catalog = new DesktopCatalog(store, { discover: async () => observed });
    await assert.rejects(catalog.list(), /INVALID_SOURCE_DISCOVERY/);
    await assert.rejects(catalog.setCollection('native-account', 'one', true), /INVALID_SOURCE_DISCOVERY/);
  }
  assert.equal(store.accounts().length, 0); assert.equal(store.adminConversations().length, 0);
});
