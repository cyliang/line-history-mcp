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
      return { ok: response?.ok ?? true, json: async () => response?.value ?? data };
    },
    __state: data,
  });
  new Script(JS).runInContext(context);
  runInContext('state = __state', context);
  const call = (name, ...args) => { context.__args = args; return runInContext(`${name}(...__args)`, context); };
  const ready = new Promise(resolve => setImmediate(resolve));
  return { get, data, requests, context, call, ready };
}

test('the local management page opens and loads state without an administrator login', async () => {
  const p = page();
  await p.ready;
  assert.match(HTML, /<div id="workspace">/);
  assert.doesNotMatch(HTML, /id="(?:login|loginForm|logout|token)"|admin\.token/);
  assert.deepEqual(p.requests.map(request => request.path), ['/api/state']);
  assert.equal(Object.hasOwn(p.requests[0].options.headers, 'Authorization'), false);
  assert.match(p.get('conversationList').textContent, /先建立帳號分類與對話/);
  assert.match(p.get('clients').textContent, /建立 client 後/);
  // Mutations keep their JSON request format without adding a management token.
  await p.call('api', 'accounts', { label: 'Synthetic Account' });
  assert.equal(p.requests[1].options.headers['Content-Type'], 'application/json');
  assert.equal(Object.hasOwn(p.requests[1].options.headers, 'Authorization'), false);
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
