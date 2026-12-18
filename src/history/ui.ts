// Self-contained local administration assets. No network dependencies or telemetry.
export const HTML = `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>LINE History</title><link rel="stylesheet" href="/app.css"><script src="/app.js" defer></script></head>
<body><header><a class="brand" href="/">LINE <strong>History</strong></a><span class="local">本機歷史資料庫</span></header>
<main><div id="notice" role="status" aria-live="polite"></div>
<div id="workspace">
<div class="intro"><div><h1>你的對話，你的保存範圍。</h1><p>電腦只提供本機已同步資料；匯入的文字紀錄可保留更早的歷史。</p></div><button id="refresh">重新整理</button></div>
<nav aria-label="管理項目"><a href="#conversations">LINE 對話</a><a href="#imports">歷史匯入</a><a href="#access">存取授權</a></nav>
<section id="conversations"><div class="section-title"><h2>LINE 對話</h2><button id="discover" class="secondary">重新讀取清單</button></div>
<p>勾選要持續同步的對話，即會自動完成來源設定。取消勾選會停止後續收集，已保存的歷史仍保留。</p>
<div class="catalog-toolbar"><label>搜尋對話<input id="chatFilter" type="search" placeholder="輸入對話名稱" autocomplete="off"></label><span id="desktopCount" class="hint"></span></div>
<p id="desktopStatus" class="hint" role="status" aria-live="polite">正在讀取 LINE 本機對話清單…</p>
<div id="desktopPagination" class="catalog-pagination" role="group" aria-label="LINE 對話分頁" hidden><span id="desktopPageInfo" class="hint" aria-live="polite"></span><div class="actions"><button id="desktopPrevious" class="secondary" type="button">上一頁</button><button id="desktopNext" class="secondary" type="button">下一頁</button></div></div>
<div id="nativeConversationList" class="rows"></div>
<div class="section-title"><h3>同步健康</h3><button id="sync">立即同步指定對話</button></div><p class="hint">勾選後約 60 秒內開始同步，也可按上方按鈕立即執行。成功讀取本機資料不代表雲端已同步或歷史完整。</p><div id="sources" class="rows"></div>
<details class="panel"><summary>已保存的對話與資料管理</summary><p class="hint">清單暫時不可用或已切換 LINE 帳號時，仍可在此停止既有對話的收集。刪除只影響 LINE History 保存的資料。</p><div id="conversationList" class="rows"></div></details></section>
<section id="imports"><div class="section-title"><h2>歷史匯入</h2><span>先預覽，再確認</span></div>
<div class="split"><form id="importForm" class="panel"><label>歸屬對話<select name="conversationId" class="conversationOptions" required></select></label><label>聊天文字檔<input name="file" type="file" accept=".txt,text/plain" required></label><label>匯出紀錄的時區<input name="timeZone" value="Asia/Taipei" required></label><p class="hint">先勾選 LINE 對話，即可在此匯入較早的文字紀錄。電腦沒有的對話可使用下方進階設定建立。支援日期標頭＋24 小時制 Tab 分隔格式，最大 10 MB。</p><button>預覽匯入</button></form>
<div id="preview" class="panel"><p class="empty">選擇文字檔與歸屬對話後，這裡會顯示日期範圍、內容抽樣與解析問題。</p></div></div>
<h3>匯入批次</h3><div id="batches" class="rows"></div>
<details id="advancedSetup" class="panel"><summary>文字匯入與既有歷史對應的進階設定</summary><p class="hint">只用於建立電腦沒有的歷史對話，或明確連結先前匯入的紀錄。一般 LINE 同步只需勾選上方清單。</p>
<div class="split"><form id="accountForm" class="panel compact"><h3>建立帳號分類</h3><label>帳號標籤<input name="label" placeholder="例如：我的 LINE" required maxlength="200"></label><button>建立帳號</button></form>
<form id="conversationForm" class="panel compact"><h3>建立歷史對話</h3><label>帳號<select name="accountId" class="accountOptions" required></select></label><label>對話名稱<input name="name" required maxlength="200"></label><button>建立對話</button></form></div>
<div id="desktop" hidden><p id="nativeAccount" class="id"></p><form id="connectForm"><label>綁定既有帳號<select name="accountId" class="accountOptions" required></select></label><button>連接來源</button></form><form id="linkForm"><label>既有歷史對話<select name="conversationId" class="conversationOptions" required></select></label><label>對應本機對話<select name="nativeChatId" id="nativeChatId" required></select></label><button>綁定對話</button></form></div></details></section>
<section id="access"><div class="section-title"><h2>存取授權</h2><span>依穩定對話 ID 授權</span></div><form id="clientForm" class="inline"><label>Client 名稱<input name="label" required maxlength="200"></label><button>建立 client 憑證</button></form><div id="credential" class="panel" hidden></div><div id="clients" class="rows"></div><p class="hint">每個 client 使用獨立憑證。撤權會使後續查詢與既有分頁游標失效；已傳出的資料無法收回。同一 macOS 使用者的主機檔案存取不受此 ACL 限制。</p></section>
</div></main><footer>LINE History · 獨立開源專案，與 LINE 無關</footer></body></html>`;

export const CSS = `:root{color-scheme:light;--ink:#153a35;--muted:#58736d;--paper:#f3f8f7;--line:#d3e2de;--green:#087f5b;--wash:#dff3eb;--white:#fff;--alert:#a33528}*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.65 -apple-system,BlinkMacSystemFont,"PingFang TC",sans-serif}header{display:flex;align-items:center;gap:22px;padding:20px max(5vw,20px);border-bottom:1px solid var(--line);background:var(--white)}.brand{font:500 24px/1.2 "Avenir Next",sans-serif;color:var(--green);text-decoration:none;letter-spacing:-1px}.brand strong{color:var(--ink);font-weight:650}.local{font-size:12px;letter-spacing:.1em;color:var(--muted)}main{max-width:1150px;padding:30px 26px 50px;margin:auto}h1{font:600 clamp(25px,3vw,36px)/1.4 "Avenir Next","PingFang TC",sans-serif;letter-spacing:-.025em;margin:0 0 12px}h2{font-size:23px;margin:0}h3{font-size:16px;margin:16px 0 10px}p{margin:8px 0 16px}.hint,.empty{color:var(--muted);font-size:13px}.intro{display:flex;align-items:center;gap:20px;justify-content:space-between;margin:25px 0}.intro p{color:var(--muted)}nav{display:flex;gap:28px;border-bottom:2px solid var(--green);padding:14px 0}nav a{color:var(--ink);text-decoration:none;font-weight:600}section{scroll-margin-top:15px;margin:35px 0 55px}.section-title{display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;gap:16px}.section-title>span{color:var(--muted);font-size:12px}.split{display:grid;grid-template-columns:1fr 1fr;gap:20px}.panel{background:var(--white);border:1px solid var(--line);border-radius:12px;padding:22px}.compact h3{margin-top:0}label{display:block;font-size:13px;font-weight:600;margin:0 0 14px}input,select,button{font:inherit}input,select{display:block;width:100%;padding:9px 11px;color:var(--ink);background:white;border:1px solid #aac5bc;border-radius:6px;margin-top:5px}input[type=checkbox]{display:inline-block;width:auto;margin:0 8px 0 0}input[type=file]{font-size:13px}button{border:1px solid var(--green);border-radius:7px;background:var(--green);color:white;font-size:13px;font-weight:600;padding:9px 15px;cursor:pointer}button:disabled{opacity:.6;cursor:wait}button.secondary{background:white;color:var(--green)}button.danger{background:white;color:var(--alert);border-color:#dfb8ae}.rows{margin:12px 0 24px}.row{padding:17px 4px;border-bottom:1px solid var(--line)}.row-title{display:flex;gap:12px;justify-content:space-between;align-items:start}.row-title strong{font-size:16px}.row p{margin:4px 0 10px}.actions{display:flex;gap:8px;flex-wrap:wrap}.tag{display:inline-block;border-radius:4px;background:var(--wash);padding:2px 7px;font-size:12px;margin:0 6px 6px 0}.id,code,pre{font:12px/1.6 ui-monospace,SFMono-Regular,monospace;overflow-wrap:anywhere}.id{color:var(--muted)}pre{white-space:pre-wrap;max-height:260px;overflow:auto;background:var(--paper);padding:13px;border-radius:6px}details{margin:22px 0}summary{cursor:pointer;font-weight:600}details form{margin:18px 0}.catalog-pagination{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.catalog-toolbar{display:flex;align-items:end;gap:20px}.catalog-toolbar label{flex:1;max-width:450px}.catalog-toolbar>span{margin-bottom:22px}
.catalog-row{display:grid;grid-template-columns:minmax(0,1fr) auto;grid-template-areas:"title actions" "id actions";column-gap:24px;row-gap:2px;padding:8px 4px}
.catalog-row>.row-title{grid-area:title;display:block;min-width:0}
.catalog-row>.row-title strong{display:block;font-size:15px;line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.catalog-row>.id{grid-area:id;min-width:0;margin:0;font-size:11px;line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.catalog-row>.actions{grid-area:actions;align-items:center;margin:0}
.catalog-row .actions label{display:inline-flex;align-items:center;min-height:32px;margin:0;white-space:nowrap;cursor:pointer}
.inline{display:flex;align-items:end;gap:15px}.inline label{flex:1;margin:0}#notice:not(:empty){background:var(--wash);padding:12px 18px;border-radius:8px;margin-bottom:20px}#desktopStatus.error{color:var(--alert)}#notice.error{color:var(--alert);background:#fff0eb}#preview{border-top:4px solid var(--green)}footer{border-top:1px solid var(--line);text-align:center;color:var(--muted);font-size:12px;padding:22px}a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,summary:focus-visible{outline:3px solid #30a5a1;outline-offset:3px}[hidden]{display:none!important}@media(max-width:680px){main{padding:20px 16px}.split{grid-template-columns:1fr}.intro{display:block}.section-title{align-items:start}.local{display:none}.inline{display:block}.inline button{margin-top:12px}.row-title{display:block}.actions{margin-top:12px}nav{gap:22px}.catalog-row{grid-template-areas:"title title" "id actions";column-gap:12px}.catalog-row>.id{align-self:center}}`;

export const JS = String.raw`
let state = {}, discovered = null, previewId = null, previewRequest = 0;
let stateReady = false, stateRequest = 0, discoveryRequest = 0, mutationEpoch = 0, desktopLoading = false, desktopError = '';
const desktopPageSize = 15;
let desktopPage = 0;
const collectionWrites = new Map(), confirmedSelections = new Map();
const $ = id => document.getElementById(id);
const node = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
function notice(text, error = false) { $('notice').textContent = text; $('notice').className = error ? 'error' : ''; }
const errorLabels = {
  INVALID_TIME_ZONE: '無法辨識時區，請填寫 Asia/Taipei 等 IANA 時區名稱。',
  INVALID_TEXT_ENCODING: '檔案編碼無效，請使用 UTF-8 或帶有 BOM 的 UTF-16LE 文字檔。',
  UNSUPPORTED_TEXT_ENCODING: '無法辨識文字編碼，請重新匯出 UTF-8 或帶有 BOM 的 UTF-16LE 文字檔。',
  UNSUPPORTED_ENCODING_UTF16BE: '此檔案使用 UTF-16BE，請轉存為 UTF-8 或帶有 BOM 的 UTF-16LE。',
  INVALID_TEXT_FILE: '請選擇有效的 .txt 聊天匯出檔。', FILE_SIZE_LIMIT: '請選擇非空白且不超過 10 MB 的文字檔。',
  IMPORT_FILE_TOO_LARGE: '文字檔過大，請縮小檔案後再預覽。',
  EMPTY_IMPORT: '沒有可匯入的記錄，請檢查文字格式。原始檔仍可在刪除批次前保留。',
  BATCH_NOT_FOUND: '此批次已刪除，請重新整理批次列表。', BATCH_NOT_PREVIEWED: '批次狀態已變更，請重新開啟批次確認。',
  ACCOUNT_CHANGED: '本機 LINE 帳號與綁定帳號不同，請檢查來源並處理後再恢復同步。',
  SOURCE_DIRECTORY_MISSING: '找不到目前 reader 支援的 LINE 資料目錄，請確認此 Mac 的 LINE Desktop 版本與資料位置。',
  SOURCE_DATABASE_MISSING: '來源目錄可讀，但找不到支援的主資料庫。請確認 LINE Desktop 的本機資料已建立。',
  SOURCE_ACCESS_DENIED: 'macOS 拒絕讀取 LINE 資料。請檢查 LINE Reader 的資料存取權限，再手動重試。',
  HELPER_LAUNCH_FAILED: 'LINE Reader 啟動時發生錯誤。若持續失敗，請檢查安裝與 macOS 執行權限。',
  KEY_UNAVAILABLE: '尚無可用的 LINE 資料庫金鑰，請先完成來源設定。手機文字匯入仍可使用。',
  DECRYPT_FAILED: 'LINE 資料庫金鑰無法解密目前來源，請檢查金鑰與登入帳號。',
  HELPER_TIMEOUT: 'LINE Reader 逾時，請確認是否有待回應的系統提示。',
  CHAT_UNAVAILABLE: '這個對話已不在目前的 LINE 清單，請重新讀取清單。',
  RESPONSE_LIMIT: '資料量超過一次顯示上限，請縮小管理資料範圍後重試。',
  OPERATION_FAILED: '操作未完成，請重新整理並檢查來源狀態或檔案格式。',
};
async function api(path, data, method = data === undefined ? 'GET' : 'POST') {
  const res = await fetch('/api/' + path, { method, headers: data === undefined ? {} : { 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) });
  const value = await res.json(); if (!res.ok) throw new Error(value.error || 'REQUEST_FAILED'); return value;
}
function action(parent, title, work, cls = 'secondary') {
  const b = node('button', title, cls); b.type = 'button'; b.onclick = () => run(work, b); parent.append(b); return b;
}
async function run(work, button) { if (button) button.disabled = true; try { await work(); } catch (e) { notice('無法完成：' + (errorLabels[e.message] || e.message), true); } finally { if (button) button.disabled = false; } }
function options(selector, items) {
  document.querySelectorAll(selector).forEach(select => { const old = select.value; select.replaceChildren(); select.append(new Option('請選擇', '')); items.forEach(item => select.append(new Option(item.name || item.label, item.id))); if (items.some(i => i.id === old)) select.value = old; });
}
const pretty = value => JSON.stringify(value, null, 2);
const stateLabel = value => ({ preview: '待確認', confirmed: '已匯入', withdrawn: '已撤回', active: '可同步', stopped: '已停止', retry: '等待重試' })[value] || value;
function row(parent, title, subtitle) {
  const e = node('div', undefined, 'row'), head = node('div', undefined, 'row-title');
  head.append(node('strong', title)); e.append(head); if (subtitle) e.append(node('p', subtitle, 'id')); parent.append(e); return e;
}
function empty(parent, text) { if (!parent.children.length) parent.append(node('p', text, 'empty')); }
function date(value) { return value === null || value === undefined ? '未知' : new Date(value).toLocaleString(); }
function clearPreview() { previewId = null; $('preview').replaceChildren(node('p', '選擇文字檔或批次後，這裡會顯示匯入預覽。', 'empty')); }
async function openBatch(id) { const request = ++previewRequest, batch = await api('imports/' + id); if (request === previewRequest) showPreview(batch); }
const selectionKey = (accountId, chatId) => JSON.stringify([accountId, chatId]);
const shortId = value => value.length > 22 ? value.slice(0, 10) + '…' + value.slice(-8) : value;
function savedDesktopConversation(accountId, nativeChatId) {
  const account = (state.accounts || []).find(a => a.nativeId === accountId);
  return account && (state.conversations || []).find(c => c.accountId === account.id && c.nativeChatId === nativeChatId);
}
function desktopSelection(accountId, chat) {
  const key = selectionKey(accountId, chat.nativeChatId), confirmed = confirmedSelections.get(key);
  if (collectionWrites.has(key)) return collectionWrites.get(key);
  if (confirmed) return confirmed.collected;
  const saved = savedDesktopConversation(accountId, chat.nativeChatId);
  return saved ? Boolean(saved.collected) : stateReady ? false : Boolean(chat.collected);
}
function renderDesktop() {
  const list = $('nativeConversationList'); list.replaceChildren();
  $('discover').disabled = desktopLoading;
  $('desktopStatus').className = desktopError ? 'hint error' : 'hint';
  $('desktopStatus').textContent = desktopLoading ? '正在讀取 LINE 本機對話清單…' : desktopError;
  if (!discovered) {
    $('desktopCount').textContent = '';
    $('desktopPagination').hidden = true;
    $('desktopPageInfo').textContent = '';
    $('desktopPrevious').disabled = $('desktopNext').disabled = true;
    if (!desktopLoading && !desktopError) list.append(node('p', '尚無本機對話清單，請按「重新讀取清單」。', 'empty'));
    return;
  }
  const accountId = discovered.accountId, chats = discovered.conversations;
  const query = $('chatFilter').value.trim().toLowerCase();
  const matching = chats.filter(c => !query || (c.name || '未命名對話').toLowerCase().includes(query));
  const pageCount = Math.max(1, Math.ceil(matching.length / desktopPageSize));
  desktopPage = Math.max(0, Math.min(desktopPage, pageCount - 1));
  const start = desktopPage * desktopPageSize, visible = matching.slice(start, start + desktopPageSize);
  $('desktopCount').textContent = chats.length + ' 個對話 · ' + chats.filter(c => desktopSelection(accountId, c)).length + ' 個持續同步' + (query ? ' · 找到 ' + matching.length + ' 個' : '');
  $('desktopPagination').hidden = matching.length === 0;
  $('desktopPageInfo').textContent = matching.length ? '顯示 ' + (start + 1) + '–' + (start + visible.length) + ' / ' + matching.length + ' 個 · 第 ' + (desktopPage + 1) + ' / ' + pageCount + ' 頁' : '';
  $('desktopPrevious').disabled = desktopLoading || desktopPage === 0;
  $('desktopNext').disabled = desktopLoading || desktopPage >= pageCount - 1;
  if (!desktopLoading && !desktopError) $('desktopStatus').textContent = '清單來自這台 Mac 已同步的 LINE 資料。只會保存你勾選的對話。';
  visible.forEach(chat => {
    const key = selectionKey(accountId, chat.nativeChatId), selected = desktopSelection(accountId, chat);
    const e = row(list, chat.name || '未命名對話', 'LINE · ' + shortId(chat.nativeChatId)); e.className = 'row catalog-row';
    e.querySelector('strong').title = chat.name || '未命名對話';
    const controls = node('div', undefined, 'actions'), label = node('label'), check = node('input');
    check.type = 'checkbox'; check.checked = selected; check.disabled = desktopLoading || collectionWrites.has(key);
    check.onchange = () => run(async () => {
      if (collectionWrites.has(key)) return;
      const enabled = check.checked;
      collectionWrites.set(key, enabled); check.disabled = true;
      try {
        const result = await api('desktop/collection', { nativeAccountId: accountId, nativeChatId: chat.nativeChatId, enabled });
        mutationEpoch++;
        const collected = Boolean(result.conversation && result.conversation.collected);
        confirmedSelections.set(key, { collected, conversationId: result.conversation ? result.conversation.id : null });
        chat.collected = collected; chat.conversationId = result.conversation ? result.conversation.id : null;
        try {
          await refresh();
          notice(collected ? '已啟用持續同步。可按「立即同步指定對話」開始收集。' : '已停止持續同步，已保存的歷史仍保留。');
        } catch {
          notice('同步選擇已儲存，但頁面狀態更新失敗，請重新整理。', true);
        }
      } catch (error) {
        check.checked = selected;
        throw error;
      } finally {
        collectionWrites.delete(key); renderDesktop();
      }
    });
    label.append(check, document.createTextNode('持續同步')); controls.append(label); e.append(controls);
  });
  empty(list, chats.length ? '沒有符合搜尋條件的對話。' : '本機 LINE 尚未提供任何對話。');
}
async function loadDesktop() {
  const request = ++discoveryRequest;
  desktopLoading = true; desktopError = ''; renderDesktop();
  try {
    const result = await api('desktop/discover', {});
    if (request !== discoveryRequest) return;
    if (!result || typeof result.accountId !== 'string' || !Array.isArray(result.conversations)) throw new Error('INVALID_SOURCE_DISCOVERY');
    if (discovered?.accountId !== result.accountId) desktopPage = 0;
    discovered = result;
    $('desktop').hidden = false;
    $('nativeAccount').textContent = '本機帳號：' + discovered.accountId;
    $('nativeChatId').replaceChildren(...discovered.conversations.map(c => new Option((c.name || '未命名對話') + ' · ' + shortId(c.nativeChatId), c.nativeChatId)));
    // A separate tab may have changed selections while this page was open.
    // Refresh the small application state after discovery; this does not
    // request another LINE snapshot or persist unselected catalog entries.
    try { await refresh(); }
    catch {
      if (request === discoveryRequest) {
        stateReady = false;
        notice('LINE 清單已載入，但保存狀態更新失敗，請重新整理。', true);
      }
    }
  } catch (error) {
    if (request !== discoveryRequest) return;
    discovered = null; $('desktop').hidden = true;
    desktopError = '無法讀取 LINE 清單：' + (errorLabels[error.message] || error.message) + ' 可按「重新讀取清單」重試。';
  } finally {
    if (request === discoveryRequest) { desktopLoading = false; renderDesktop(); }
  }
}
async function refresh() {
  const request = ++stateRequest, epoch = mutationEpoch, next = await api('state');
  if (request !== stateRequest || epoch !== mutationEpoch) return;
  state = next; stateReady = true; confirmedSelections.clear(); options('.accountOptions', state.accounts); options('.conversationOptions', state.conversations.map(c => ({ ...c, name: c.name + ' · ' + c.id.slice(0, 8) })));
  if (previewId && !state.batches.some(b => b.id === previewId)) clearPreview();
  $('conversationList').replaceChildren(); state.conversations.forEach(c => {
    const e = row($('conversationList'), c.name, c.id + (c.nativeChatId ? ' · LINE ' + c.nativeChatId : ' · 尚未綁定電腦對話'));
    const coverage = (state.coverage || []).find(v => v.id === c.id);
    if (coverage) e.append(node('p', coverage.count + ' 筆 · ' + date(coverage.oldest) + ' — ' + date(coverage.newest), 'hint'), node('p', '本機來源目前不可見：' + coverage.currentlyNotVisibleInDesktop + ' · 時間不明：' + coverage.unknownTime + ' · 不支援內容：' + coverage.unsupported, 'hint'));
    const controls = node('div', undefined, 'actions');
    const label = node('label'), check = node('input'); check.type = 'checkbox'; check.checked = c.collected; check.disabled = !c.nativeChatId;
    check.onchange = () => run(async () => { try { await api('conversations/' + c.id + '/collection', { enabled: check.checked }); } catch (error) { check.checked = c.collected; throw error; } await refresh(); });
    label.append(check, document.createTextNode('持續同步')); controls.append(label);
    action(controls, '刪除此對話資料', async () => { if (confirm('刪除此對話、匯入原檔、紀錄與授權？此動作無法復原。')) { await api('conversations/' + c.id, undefined, 'DELETE'); await refresh(); } }, 'danger'); e.append(controls);
  }); empty($('conversationList'), '尚未保存對話。請直接在上方 LINE 清單勾選要持續同步的對話。');
  $('batches').replaceChildren(); state.batches.forEach(b => {
    const e = row($('batches'), b.fileName, b.id); e.append(node('span', stateLabel(b.state), 'tag'), node('span', (b.count || 0) + ' 筆', 'tag'));
    if (b.range) e.append(node('p', date(b.range.from) + ' — ' + date(b.range.to), 'hint'));
    const controls = node('div', undefined, 'actions');
    if (b.state === 'confirmed') action(controls, '撤回此批次', async () => { if (confirm('撤回此批次的訊息來源？原檔仍保留至你另行刪除。')) { const withdrawn = await api('imports/' + b.id + '/withdraw', {}); await refresh(); if (previewId === b.id) showPreview(withdrawn); notice('已撤回批次。'); } });
    action(controls, '檢視批次', async () => openBatch(b.id));
    action(controls, '刪除批次與原檔', async () => { if (confirm('刪除批次、其訊息來源及不再被引用的原檔？')) { await api('imports/' + b.id, undefined, 'DELETE'); await refresh(); } }, 'danger'); e.append(controls);
  }); empty($('batches'), '尚未匯入文字檔。預覽資料會保留為待確認批次。');
  $('sources').replaceChildren(); state.sources.forEach(s => {
    const e = row($('sources'), stateLabel(s.state), s.id); e.append(node('p', '最後成功：' + date(s.lastSuccess) + (s.errorCode ? ' · ' + s.errorCode : '')));
    if (s.errorCode && errorLabels[s.errorCode]) e.append(node('p', errorLabels[s.errorCode], 'hint'));
    if (s.nextRetryAt) e.append(node('p', '連續失敗 ' + s.failures[0].count + ' 次 · 預計重試：' + date(s.nextRetryAt)));
    if (s.failures?.length) {
      const details = node('details');
      details.append(node('summary', '最近失敗紀錄（' + s.failures.length + '）'));
      const stages = { spawn: '呼叫 open', open: '等待 open', result: '等待結果', helper: 'LINE Reader 回報', reader: '讀取程序' };
      for (const failure of s.failures) {
        const d = failure.diagnostic;
        const info = [date(failure.at), failure.code];
        if (d) {
          info.push(stages[d.stage]);
          if (d.exitCode != null) info.push('open 結束碼 ' + d.exitCode);
          if (d.errno != null) info.push('errno ' + d.errno);
          if (d.domain) info.push(d.domain + ' ' + d.domainCode);
        }
        details.append(node('p', info.join(' · '), 'hint'));
      }
      e.append(details);
    }
    if (s.state === 'stopped') action(e, '恢復來源並重試', async () => { await api('sources/' + s.id + '/resume', {}); await api('sync', {}); await refresh(); });
  }); empty($('sources'), '勾選 LINE 對話後會自動建立同步來源。手機文字匯入也可獨立使用。');
  $('clients').replaceChildren(); state.clients.forEach(c => {
    const e = row($('clients'), c.label + (c.active ? '' : '（已停用）'), c.id);
    state.conversations.forEach(conv => {
      const label = node('label'), check = node('input'); check.type = 'checkbox'; check.disabled = !c.active;
      check.checked = (c.conversationIds || []).includes(conv.id);
      check.onchange = () => run(async () => { try { await api('grants', { clientId: c.id, conversationId: conv.id, enabled: check.checked }); } catch (error) { check.checked = (c.conversationIds || []).includes(conv.id); throw error; } await refresh(); notice('已更新授權。'); });
      label.append(check, document.createTextNode(conv.name + ' · ' + conv.id.slice(0, 8))); e.append(label);
    });
    if (c.active) action(e, '停用 client 憑證', async () => { await api('clients/' + c.id, undefined, 'DELETE'); await refresh(); });
  }); empty($('clients'), '建立 client 後，勾選允許讀取的對話。預設無任何權限。');
  renderDesktop();
}
function showPreview(b) {
  previewId = b.id; const p = $('preview'); p.replaceChildren(node('h3', '匯入預覽'), node('p', (b.count || 0) + ' 筆 · ' + stateLabel(b.state)));
  const conversation = (state.conversations || []).find(c => c.id === b.conversationId);
  p.append(node('p', '歸屬對話：' + (conversation ? conversation.name : '名稱目前不可用')), node('p', b.conversationId, 'id'), node('p', '批次：' + b.id + ' · Parser：' + b.parserVersion + ' · 時區：' + b.timeZone, 'hint'));
  if (b.range) p.append(node('p', date(b.range.from) + ' — ' + date(b.range.to)));
  p.append(node('h3', '內容抽樣'));
  (b.sample || []).forEach(m => { const e = node('div', undefined, 'row'); e.append(node('strong', m.sender || '發話者不明'), node('p', (m.timeText || '時間不明') + ' · ' + (m.timeZone || '時區不明'), 'hint'), node('pre', m.text === null ? '此內容無可用文字' : m.text)); if (m.contentType === 'unsupported') e.append(node('p', '未解析內容：保留原文，未推定發話者或時間。', 'hint')); if (m.textTruncated) e.append(node('p', '長訊息僅顯示前段；完整原文已保存。', 'hint')); if (m.metadataTruncated) e.append(node('p', '發話者、時間或解析問題較長，僅顯示前段；完整欄位已保存。', 'hint')); p.append(e); });
  p.append(node('h3', '解析問題'));
  const problemLabels = { invalid_date_or_time: '日期或時間無效', invalid_date_header: '日期標頭無效', ambiguous_date_header: '日期行缺少可確認的訊息邊界，已保留為未解析內容並停止沿用日期', ambiguous_local_time: '日光節約時間造成時間不唯一', nonexistent_local_time: '此當地時間不存在', missing_date_header: '缺少日期標頭', missing_sender: '缺少發話者', unsupported_record_format: '不支援的訊息格式', unparsed_line: '無法辨識此行', no_supported_message_records: '未找到支援的訊息格式；確認後只保存未解析內容', DUPLICATE_CANDIDATES_CAPPED: '重複候選超過上限，僅顯示前 1000 筆；所有訊息仍保留' };
  (b.issues || []).forEach(value => { const raw = typeof value === 'string' ? value : value.code; const parts = /^line_(\d+):(.+)$/.exec(raw); p.append(node('p', (parts ? '第 ' + parts[1] + ' 行：' : '') + (problemLabels[parts ? parts[2] : raw] || raw), 'hint')); });
  if (!(b.issues || []).length) p.append(node('p', '未發現解析問題。', 'hint'));
  if (b.issuesTruncated) p.append(node('p', '解析問題較多，此處只顯示前 200 筆。', 'hint'));
  const candidates = b.duplicateCandidates || [];
  p.append(node('h3', '重複候選'), node('p', candidates.length ? candidates.length + ' 組疑似重疊，確認匯入後仍保留各筆紀錄。' : '未找到重複候選；這不代表歷史完整。', 'hint'));
  if (candidates.length) { const details = node('details'); details.append(node('summary', '查看順序、上下文與來源比對'), node('pre', pretty(candidates))); p.append(details); }
  if (b.state === 'preview' && b.count > 0) action(p, b.issueCount > 0 ? '確認匯入並保留解析問題' : '確認匯入', async () => { const confirmed = await api('imports/' + b.id + '/confirm', {}); await refresh(); if (previewId === b.id) showPreview(confirmed); notice('已確認匯入。可在批次列表查看或撤回。'); }, '');
  else if (b.state === 'preview') p.append(node('p', '沒有可匯入的記錄，請檢查文字格式。此批次可在列表刪除。', 'hint'));
}
function form(id, work) { $(id).addEventListener('submit', event => { event.preventDefault(); const f = event.currentTarget; run(() => work(Object.fromEntries(new FormData(f)), f), f.querySelector('button')); }); }
$('refresh').onclick = () => Promise.all([run(refresh), loadDesktop()]);
$('chatFilter').oninput = () => { desktopPage = 0; renderDesktop(); };
$('desktopPrevious').onclick = () => { if (!$('desktopPrevious').disabled) { desktopPage--; renderDesktop(); } };
$('desktopNext').onclick = () => { if (!$('desktopNext').disabled) { desktopPage++; renderDesktop(); } };
form('accountForm', async (a, f) => { await api('accounts', a); f.reset(); await refresh(); });
form('conversationForm', async (a, f) => { await api('conversations', a); f.reset(); await refresh(); });
form('clientForm', async (a, f) => { const c = await api('clients', a); const box = $('credential'); box.hidden = false; box.replaceChildren(node('strong', '此憑證只顯示一次，請妥善保存'), node('pre', c.token)); f.reset(); await refresh(); });
form('importForm', async a => { if (!a.file.size || a.file.size > 10 * 1024 * 1024) throw new Error('FILE_SIZE_LIMIT'); const request = ++previewRequest, bytes = new Uint8Array(await a.file.arrayBuffer()); let binary = ''; for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192)); const b = await api('imports/preview', { conversationId: a.conversationId, fileName: a.file.name, contentBase64: btoa(binary), timeZone: a.timeZone }); await refresh(); if (request === previewRequest) showPreview(b); notice(b.state === 'confirmed' ? '這份檔案已匯入，重複預覽不會新增紀錄。' : '預覽已完成，尚未加入查詢結果。'); });
$('discover').onclick = loadDesktop;
form('connectForm', async a => { if (!discovered) return; await api('desktop/connect', { accountId: a.accountId, nativeAccountId: discovered.accountId }); await refresh(); notice('已連接來源。綁定對話並啟用持續同步後才會收集。'); });
form('linkForm', async a => { await api('conversations/' + a.conversationId + '/link', { nativeChatId: a.nativeChatId }); await refresh(); notice('已綁定對話，可勾選持續同步。'); });
$('sync').onclick = () => run(async () => { await api('sync', {}); await refresh(); notice('同步檢查已完成，請查看來源健康。'); }, $('sync'));
void Promise.all([run(refresh), loadDesktop()]);
`;
