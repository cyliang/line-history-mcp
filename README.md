# LINE History

[English](README.en.md) · [精簡設計](docs/design.md) · [安裝與操作](docs/operations.md) · [安全邊界](SECURITY.md)

`line-history-mcp` 是 macOS 上的本機 LINE 歷史資料服務。保存指定對話、
匯入手機匯出的文字紀錄，並讓不同 MCP client 查詢各自獲准的對話。
不依賴特定 Agent 平台、角色、財務系統或外部模型服務。

這是初版 MVP；原生讀取使用非官方 LINE schema，真實 LINE 版本、登入狀態
與 macOS 授權仍需使用者同意後另行驗證。合成測試不代表真實資料驗收。

- **唯讀 LINE**：沿用上游原生 LINE Reader／解密程式，讀取驗證後的本機
  DB／WAL 快照；不操作螢幕、OCR、傳訊、傳檔、下載或透過 UI 回補。
- **自己的 SQLite**：只收集指定對話；保存訊息 ID、原始來源、修訂、匯入
  批次、時間精度、時區與缺漏，不把 Desktop 當成全部歷史的唯一權威。
- **文字歷史匯入**：建立歷史對話、上傳 `.txt`、預覽後確認、重匯冪等及
  批次撤回。保留多行、附件占位與不支援內容；疑似重複保留歧義。
- **本機管理頁**：直接開啟、不需登入，僅 loopback 監聽；自動顯示 LINE
  對話清單，勾選即可持續同步，並管理匯入批次、client 授權與涵蓋資訊。
- **持續收集**：一般程式完成全選定範圍的增量合併，支援晚到歷史、修訂、
  重啟、原子 checkpoint、失敗重試與失效停止；不呼叫 LLM。
- **MCP ACL**：獨立 client 憑證、穩定對話 ID 授權；所有查詢與分頁受同樣
  ACL 約束，撤權使後續讀取及舊游標失效。

## 快速開始

Node 22.13+ 與 npm。純文字匯入不需要 LINE、Python 或螢幕操作權限。

```sh
npm ci
npm run build
node dist/history/index.js init
node dist/history/index.js serve
```

開啟 `http://127.0.0.1:3210` 即可使用管理頁，不需輸入管理憑證。
管理介面信任能連到此本機服務的使用者與程式；MCP client 仍需各自的
憑證與對話授權。服務保留 Host／Origin 檢查，不提供遠端管理入口。

LINE Desktop 來源已設定時，管理頁會自動載入本機對話清單；直接勾選
「持續同步」即可。必要的帳號、來源及對話關聯會自動建立，不需手動建立
或綁定。未勾選的對話不會加入自建 DB，取消勾選會停止收集並保留既有歷史。

手機文字匯入可使用已保存的對話；若電腦沒有該對話，可在進階操作中建立
帳號與歷史對話，再選檔預覽、確認匯入。第一版支援 UTF-8 或
UTF-16LE BOM，日期標頭 `YYYY/MM/DD`／`YYYY.MM.DD`，以及
`HH:mm<TAB>發話者<TAB>內容`。目前只有合成格式驗證；其他匯出格式保留為
不支援紀錄，不能宣稱已完成手機實檔相容性驗證。不直接解析 iCloud 備份。

要持續讀 LINE Desktop，請另依[來源設定說明](docs/operations.md#optional-line-desktop-source)
安裝原生 helper 與 Python 依賴，使用已有且有效的金鑰，再在管理頁勾選
要持續同步的對話。**首次金鑰擷取可能涉及重新登入並讓
原本 LINE 登出；本專案不會自動執行這些步驟。**

本機讀取成功不等於雲端已同步或歷史完整。若登出仍留下可讀的相同 DB，
本版無法證明目前登入狀態；可觀測的帳號／金鑰／schema 失效則停止來源。

## MCP

管理頁建立 client、保存其獨立憑證，再勾選可讀對話。設定範例：

```json
{
  "command": "node",
  "args": ["/absolute/path/line-history-mcp/dist/history/index.js", "mcp"],
  "env": { "LINE_HISTORY_CLIENT_TOKEN": "<client-credential>" }
}
```

| 工具 | 功能 |
| --- | --- |
| `history_health` | 獲准來源健康、最後成功時間與未知涵蓋狀態 |
| `history_list_conversations` | 分頁列出獲准對話 |
| `history_search` | 依對話、日期及文字查詢 |
| `history_read` | 指定訊息與有限前後文 |
| `history_coverage` | 獲准對話筆數、觀測範圍與缺漏 |

每頁上限 100、前後文各上限 20。回傳穩定引用與來源關聯；不提供匯入、
授權管理、任意 SQL／主機路徑、金鑰或全帳號 export。沒有 embeddings。
同一 OS 使用者的 shell 可直接存取 DB；ACL 是服務端查詢邊界，詳見
[SECURITY.md](SECURITY.md)。

## 開發與驗證

```sh
npm test
npm run test:snapshot
# 安裝 .venv 與 requirements-reader.txt 後：
npm run test:reader
# macOS 合成 LaunchServices 完整流程：
npm run test:launchservices
# 本機套件安裝驗證（會向 npm 取得執行期依賴）：
npm run test:package
npm audit
npm pack --dry-run
```

所有測試使用合成資料。測試範圍、真實流程的未驗證事項見
[驗證說明](docs/testing.md)。保留資料／刪除／備份及還原方式見
[操作指南](docs/operations.md#retention-deletion-and-backup)。

## 上游與授權

衍生自 [andrew54068/line-cua-mcp](https://github.com/andrew54068/line-cua-mcp)，
保留 Git 歷史、MIT [LICENSE](LICENSE) 與 [NOTICE](NOTICE)。上游 UI 原始碼
留在版本庫以方便合併，預設建置與套件產物只包含獨立 DB-only 入口。
`package-lock.json`／npm 是本產品的依賴來源；原 `yarn.lock` 僅保留作上游參考。
更新須經 fetch、檢查、merge、衝突處理及驗證，再另行部署，見
[upstream 更新指南](docs/upstream.md)。

本專案與 LINE／NAVER 無關。僅用於有權存取的帳號與資料；以 MIT 授權
AS IS 提供，沒有完整性或相容性保證。
