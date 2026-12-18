// Behavioral checks for the shipped local page script, using a minimal DOM.
// These do not claim browser rendering or native file-picker acceptance.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createContext, runInContext, Script } from 'node:vm';
import { HTML, JS } from '../dist/history/ui.js';

class Element {
  constructor(tag = 'div') { this.tag = tag; this.children = []; this.value = ''; this.checked = false; this.hidden = false; this.listeners = new Map(); this.fields = []; this.ownText = ''; }
  set textContent(value) { this.ownText = String(value); this.children = []; }
  get textContent() { return this.ownText + this.children.map(child => child.textContent ?? String(child)).join(''); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.ownText = ''; this.children = [...children]; }
  addEventListener(name, listener) { this.listeners.set(name, listener); }
  querySelector(tag) { return descendants(this).find(child => child.tag === tag) ?? null; }
  reset() { this.fields = []; }
}
function descendants(element) { return element.children.flatMap(child => child instanceof Element ? [child, ...descendants(child)] : []); }

const batch = (id, conversationId, overrides = {}) => ({ id, conversationId, count: 1, state: 'preview', parserVersion: 'synthetic/1', timeZone: 'Asia/Taipei', sample: [], issues: [], issueCount: 0, duplicateCandidates: [], ...overrides });

function page(customFetch) {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) {
      const element = new Element(id.endsWith('Form') ? 'form' : 'div');
      if (element.tag === 'form') element.append(new Element('button'));
      elements.set(id, element);
    }
    return elements.get(id);
  };
  const data = { accounts: [], conversations: [], coverage: [], clients: [], sources: [], batches: [] };
  const catalog = { accountId: 'native-account', version: 'synthetic/1', conversations: [] };
  const requests = [];
  const context = createContext({
    document: { getElementById: get, createElement: tag => new Element(tag), createTextNode: text => ({ textContent: text }), querySelectorAll: () => [] },
    Option: class extends Element { constructor(text, value) { super('option'); this.textContent = text; this.value = value; } },
    FormData: class { constructor(form) { this.fields = form.fields; } [Symbol.iterator]() { return this.fields[Symbol.iterator](); } },
    location: { reload() {} }, confirm: () => true,
    btoa: text => Buffer.from(text, 'latin1').toString('base64'),
    fetch: async (path, options) => {
      requests.push({ path, options });
      const response = await customFetch?.(path, options);
      return { ok: response?.ok ?? true, json: async () => response?.value ?? (path === '/api/desktop/discover' ? catalog : data) };
    },
    __state: data,
  });
  new Script(JS).runInContext(context);
  runInContext('state = __state', context);
  const call = (name, ...args) => { context.__args = args; return runInContext(`${name}(...__args)`, context); };
  const ready = new Promise(resolve => setImmediate(resolve));
  return { get, data, catalog, requests, context, call, ready };
}

test('the local management page opens and loads state without an administrator login', async () => {
  const p = page();
  await p.ready;
  assert.match(HTML, /<div id="workspace">/);
  assert.doesNotMatch(HTML, /id="(?:login|loginForm|logout|token)"|admin\.token/);
  assert.deepEqual(p.requests.map(request => request.path), ['/api/state', '/api/desktop/discover', '/api/state']);
  assert.equal(p.requests.some(request => request.path.endsWith('/collection') || request.path === '/api/sync'), false);
  assert.ok(HTML.indexOf('<section id="conversations">') < HTML.indexOf('<section id="imports">'));
  assert.match(HTML, /<details id="advancedSetup"/);
  assert.equal(Object.hasOwn(p.requests[0].options.headers, 'Authorization'), false);
  assert.match(p.get('conversationList').textContent, /直接在上方 LINE 清單勾選/);
  assert.match(p.get('nativeConversationList').textContent, /尚未提供任何對話/);
  assert.match(p.get('clients').textContent, /建立 client 後/);
  // Mutations keep their JSON request format without adding a management token.
  await p.call('api', 'accounts', { label: 'Synthetic Account' });
  assert.equal(p.requests.at(-1).options.headers['Content-Type'], 'application/json');
  assert.equal(Object.hasOwn(p.requests.at(-1).options.headers, 'Authorization'), false);
});

const nativeCatalog = () => ({ accountId: 'native-account', version: 'synthetic/1', conversations: [
  { nativeChatId: 'native-first', name: 'Same Name', conversationId: null, collected: false },
  { nativeChatId: 'native-second', name: 'Same Name', conversationId: null, collected: false },
] });
const checks = p => descendants(p.get('nativeConversationList')).filter(e => e.tag === 'input');
const savedChat = (nativeChatId, enabled) => ({ id: 'saved-' + nativeChatId, accountId: 'saved-account', name: 'Same Name', nativeChatId, collected: enabled });

test('retry time and private diagnostic history are distinct from current source health', async () => {
  const p = page();
  await p.ready;
  const source = { id: 'test', state: 'retry', errorCode: 'HELPER_LAUNCH_FAILED', nextRetryAt: '2026-01-01T00:01:00Z',
    failures: [{ at: '2026-01-01T00:00:00Z', code: 'HELPER_LAUNCH_FAILED', count: 2,
      diagnostic: { stage: 'open', exitCode: 1, domain: 'NSOSStatusErrorDomain', domainCode: -10827 } }] };
  p.data.sources.push(source);
  await p.call('refresh');
  assert.match(p.get('sources').textContent, /等待重試.*連續失敗 2 次.*預計重試/);
  assert.match(p.get('sources').textContent, /open 結束碼 1.*NSOSStatusErrorDomain -10827/);
  assert.doesNotMatch(p.get('sources').textContent, /恢復來源並重試/);
  Object.assign(source, { state: 'active', errorCode: null, nextRetryAt: null });
  await p.call('refresh');
  assert.match(p.get('sources').textContent, /可同步.*最近失敗紀錄.*HELPER_LAUNCH_FAILED/);
  assert.doesNotMatch(p.get('sources').textContent, /等待重試|預計重試|連續失敗/);
});

test('native chats load directly and same-name selection uses stable IDs without manual setup or another discovery', async () => {
  let p;
  p = page((path, options) => {
    if (path === '/api/desktop/discover') return { value: nativeCatalog() };
    if (path === '/api/desktop/collection') {
      const request = JSON.parse(options.body), conversation = savedChat(request.nativeChatId, request.enabled);
      p.data.accounts.push({ id: 'saved-account', nativeId: request.nativeAccountId, label: 'My LINE' });
      p.data.conversations.push(conversation);
      return { value: { conversation } };
    }
  });
  await p.ready;
  assert.equal(checks(p).length, 2);
  assert.ok(checks(p).every(check => check.checked === false));
  assert.match(p.get('nativeConversationList').textContent, /native-first/);
  assert.match(p.get('nativeConversationList').textContent, /native-second/);
  const selected = checks(p)[1]; selected.checked = true;
  await selected.onchange();
  const writes = p.requests.filter(request => request.path === '/api/desktop/collection');
  assert.deepEqual(JSON.parse(writes[0].options.body), { nativeAccountId: 'native-account', nativeChatId: 'native-second', enabled: true });
  assert.deepEqual(checks(p).map(check => check.checked), [false, true]);
  assert.equal(p.requests.filter(request => request.path === '/api/desktop/discover').length, 1);
  assert.equal(p.requests.some(request => ['/api/accounts', '/api/conversations', '/api/desktop/connect', '/api/sync'].includes(request.path)), false);
});

test('a rejected native checkbox write restores the original selection', async () => {
  const p = page(path => path === '/api/desktop/discover' ? { value: nativeCatalog() }
    : path === '/api/desktop/collection' ? { ok: false, value: { error: 'ACCOUNT_CHANGED' } } : undefined);
  await p.ready;
  const check = checks(p)[0]; check.checked = true;
  await check.onchange();
  assert.equal(check.checked, false);
  assert.ok(checks(p).every(value => value.checked === false && !value.disabled));
  assert.match(p.get('notice').textContent, /本機 LINE 帳號與綁定帳號不同/);
});

test('refreshing the native list reloads selections changed by another page', async () => {
  const external = { accounts: [], conversations: [], coverage: [], clients: [], sources: [], batches: [] };
  const p = page(path => path === '/api/desktop/discover' ? { value: nativeCatalog() }
    : path === '/api/state' ? { value: structuredClone(external) } : undefined);
  await p.ready;
  assert.deepEqual(checks(p).map(check => check.checked), [false, false]);
  external.accounts.push({ id: 'saved-account', nativeId: 'native-account', label: 'My LINE' });
  external.conversations.push(savedChat('native-second', true));
  await p.get('discover').onclick();
  assert.deepEqual(checks(p).map(check => check.checked), [false, true]);
  external.conversations[0].collected = false;
  await p.get('discover').onclick();
  assert.deepEqual(checks(p).map(check => check.checked), [false, false]);
  assert.equal(p.requests.filter(request => request.path === '/api/desktop/discover').length, 3);
  assert.equal(p.requests.some(request => request.path.endsWith('/collection')), false);
});

test('selection identities cannot collide when their component IDs contain separators', async () => {
  const p = page(); await p.ready;
  assert.notEqual(p.call('selectionKey', 'native:account', 'chat'), p.call('selectionKey', 'native', 'account:chat'));
});

test('a saved native selection stays selected if its following state refresh fails', async () => {
  let saved = false;
  const p = page((path, options) => {
    if (path === '/api/desktop/discover') return { value: nativeCatalog() };
    if (path === '/api/desktop/collection') {
      saved = true; const request = JSON.parse(options.body);
      return { value: { conversation: savedChat(request.nativeChatId, request.enabled) } };
    }
    if (path === '/api/state' && saved) return { ok: false, value: { error: 'OPERATION_FAILED' } };
  });
  await p.ready;
  const check = checks(p)[0]; check.checked = true;
  await check.onchange();
  assert.equal(checks(p)[0].checked, true);
  assert.match(p.get('notice').textContent, /同步選擇已儲存/);
  assert.equal(p.requests.filter(request => request.path === '/api/desktop/discover').length, 1);
});

test('concurrent native selections ignore an older state response', async () => {
  let p, writes = 0, releaseOlderState;
  const olderState = new Promise(resolve => { releaseOlderState = resolve; });
  p = page((path, options) => {
    if (path === '/api/desktop/discover') return { value: nativeCatalog() };
    if (path === '/api/desktop/collection') {
      writes++; const request = JSON.parse(options.body), conversation = savedChat(request.nativeChatId, request.enabled);
      if (!p.data.accounts.length) p.data.accounts.push({ id: 'saved-account', nativeId: request.nativeAccountId });
      p.data.conversations.push(conversation);
      return { value: { conversation } };
    }
    if (path === '/api/state' && writes === 1) return olderState;
  });
  await p.ready;
  const [first, second] = checks(p);
  first.checked = true; const firstWrite = first.onchange();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(first.disabled, true);
  const stale = structuredClone(p.data);
  second.checked = true; await second.onchange();
  releaseOlderState({ value: stale }); await firstWrite;
  assert.deepEqual(checks(p).map(check => check.checked), [true, true]);
  assert.ok(checks(p).every(check => !check.disabled));
});

test('discovery errors leave text import and saved conversation controls available for stopping collection', async () => {
  const p = page(path => path === '/api/desktop/discover' ? { ok: false, value: { error: 'SOURCE_ACCESS_DENIED' } } : undefined);
  p.data.accounts.push({ id: 'old-account', nativeId: 'another-native-account' });
  p.data.conversations.push({ id: 'old-conversation', accountId: 'old-account', name: 'Saved History', nativeChatId: 'old-native-chat', collected: true });
  await p.ready;
  assert.match(p.get('desktopStatus').textContent, /macOS 拒絕讀取 LINE 資料/);
  assert.equal(p.get('discover').disabled, false);
  assert.equal(checks(p).length, 0);
  assert.ok(p.get('importForm').listeners.has('submit'));
  const saved = descendants(p.get('conversationList')).find(e => e.tag === 'input');
  assert.equal(saved.checked, true);
  saved.checked = false; await saved.onchange();
  const request = p.requests.find(request => request.path === '/api/conversations/old-conversation/collection');
  assert.deepEqual(JSON.parse(request.options.body), { enabled: false });
});

test('preview identifies its stable target and exposes unsupported/truncated evidence', async () => {
  const p = page();
  await p.ready;
  p.data.conversations.push({ id: 'conversation-a', name: 'Same Name' }, { id: 'conversation-b', name: 'Same Name' });
  p.call('showPreview', batch('batch-a', 'conversation-b', {
    issueCount: 1, issues: ['no_supported_message_records'],
    sample: [{ sender: null, timeText: null, timeZone: null, contentType: 'unsupported', text: 'unparsed synthetic evidence', metadataTruncated: true }],
  }));
  const preview = p.get('preview');
  assert.match(preview.textContent, /conversation-b/);
  assert.match(preview.textContent, /batch-a/);
  assert.match(preview.textContent, /synthetic\/1/);
  assert.match(preview.textContent, /Asia\/Taipei/);
  assert.match(preview.textContent, /未解析內容/);
  assert.match(preview.textContent, /完整欄位已保存/);
  assert.match(preview.textContent, /確認匯入並保留解析問題/);
  p.call('showPreview', batch('empty-batch', 'conversation-a', { count: 0 }));
  assert.equal(descendants(preview).filter(e => e.tag === 'button').length, 0);
  assert.match(preview.textContent, /沒有可匯入的記錄/);
});

test('a stale confirmation handler retains its own batch identity and current preview', async () => {
  const a = batch('batch-a', 'conversation-a'), b = batch('batch-b', 'conversation-b');
  const p = page((path) => path === '/api/imports/batch-a/confirm' ? { value: { ...a, state: 'confirmed' } } : undefined);
  await p.ready;
  p.data.conversations.push({ id: a.conversationId, name: 'Conversation A' }, { id: b.conversationId, name: 'Conversation B' });
  p.data.batches.push(a, b);
  p.call('showPreview', a);
  const oldButton = descendants(p.get('preview')).find(e => e.tag === 'button');
  p.call('showPreview', b);
  await oldButton.onclick();
  assert.equal(p.requests.find(request => request.path.endsWith('/confirm')).path, '/api/imports/batch-a/confirm');
  assert.match(p.get('preview').textContent, /Conversation B/);
  assert.equal(p.requests.some(r => r.path === '/api/imports/batch-b/confirm'), false);
});

test('the most recently requested batch wins when preview fetches finish out of order', async () => {
  let releaseA;
  const pendingA = new Promise(resolve => { releaseA = resolve; });
  const p = page(path => path.endsWith('batch-a') ? pendingA : path.endsWith('batch-b') ? { value: batch('batch-b', 'conversation-b') } : undefined);
  await p.ready;
  const first = p.call('openBatch', 'batch-a');
  await p.call('openBatch', 'batch-b');
  releaseA({ value: batch('batch-a', 'conversation-a') });
  await first;
  assert.match(p.get('preview').textContent, /conversation-b/);
  assert.doesNotMatch(p.get('preview').textContent, /conversation-a/);
});

test('idempotent reimport reports already-imported state accurately', async () => {
  const confirmed = batch('existing-batch', 'conversation-a', { state: 'confirmed' });
  const p = page(path => path === '/api/imports/preview' ? { value: confirmed } : undefined);
  await p.ready;
  p.data.batches.push(confirmed);
  const bytes = Buffer.from('synthetic text');
  const form = p.get('importForm');
  form.fields = [['conversationId', 'conversation-a'], ['timeZone', 'Asia/Taipei'], ['file', { name: 'synthetic.txt', size: bytes.length, arrayBuffer: async () => bytes }]];
  form.listeners.get('submit')({ preventDefault() {}, currentTarget: form });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(p.get('notice').textContent, /這份檔案已匯入/);
  assert.doesNotMatch(p.get('notice').textContent, /尚未加入/);
  assert.equal(descendants(p.get('preview')).filter(e => e.tag === 'button').length, 0);
});

test('failed grant and collection writes restore controls and show actionable errors', async () => {
  const p = page(path => path === '/api/state' ? undefined : { ok: false, value: { error: 'ACCOUNT_CHANGED' } });
  await p.ready;
  p.data.conversations.push({ id: 'conversation-a', accountId: 'account-a', name: 'Synthetic Conversation', nativeChatId: 'native-a', collected: false });
  p.data.clients.push({ id: 'client-a', label: 'Synthetic Client', active: true, conversationIds: [] });
  await p.call('refresh');
  for (const id of ['clients', 'conversationList']) {
    const check = descendants(p.get(id)).find(e => e.tag === 'input');
    check.checked = true;
    await check.onchange();
    assert.equal(check.checked, false);
  }
  assert.match(p.get('notice').textContent, /本機 LINE 帳號與綁定帳號不同/);
  await runInContext("run(() => { throw new Error('INVALID_TIME_ZONE'); })", p.context);
  assert.match(p.get('notice').textContent, /Asia\/Taipei/);
});
