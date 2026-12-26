# Extension AI 文件

Extension 透過既有 API Registry 宣告所需權限。系統的模組授權、操作政策和當前登入帳戶同時適用。選檔、解讀文字和搜尋在使用者裝置上執行。雲端模型只有在模組明確提出且使用者核准預覽後，才會收到指定摘錄。

## 模組接口

| API | 輸入 | 結果 |
| --- | --- | --- |
| `ai.document.select` | `{}` | 在可信宿主開啟多選檔案介面，回傳每檔的 `documentId`、名稱、格式及大小。 |
| `ai.document.search` | `{documentId, query}` | 在本機全文進行區分大小寫的字面搜尋。PDF 回傳符合的頁碼，UTF-8 文字文件回傳出現次數。 |
| `ai.document.release` | `{documentId}` | 釋放該文件的本機引用。 |
| `ai.task.submit` 1.1 | 既有文字任務欄位，另加 `documentMode: "cloud"` 和 `documents` | 顯示摘錄預覽。允許後提交原有 Web 任務，沿用狀態、事件、結果、取消及用量接口。 |

文件支援 PDF、TXT、Markdown、CSV、TSV、JSON、JSONL、XML 及 LOG。每檔上限為 20 MiB（20,971,520 bytes），同時選入的文件受既有 Chat 32 MiB 暫存上限約束。文字走 UTF-8 分塊讀取。PDF 使用既有 PDF.js 資產、範圍讀取及文字串流，掃描式 PDF 需要另行 OCR。目前文件引用保留 30 分鐘，綁定帳戶、模組安裝版本和授權 revision，並隨 Host 關閉釋放。

## 範例

```js
const api = window.ClusterExtension;
const {items} = await api.invoke("ai.document.select", {});
const file = items[0];
const found = await api.invoke("ai.document.search", {
  documentId: file.documentId,
  query: "年度預算",
});

const selection = file.format === "pdf"
  ? {documentId: file.documentId, page: found.matchingPages[0] ?? 1}
  : {documentId: file.documentId, query: "年度預算"};

const task = await api.invoke("ai.task.submit", {
  roomId: "budget-review",
  idempotencyKey: "budget-review-v1",
  messages: [{role: "user", content: "請整理這段資料中的預算重點。"}],
  documentMode: "cloud",
  documents: [selection],
});
```

一次可選最多四段摘錄，每段最多 8 KiB UTF-8，並受既有 Worker 任務請求上限約束。PDF 使用頁碼，文字接受查詢字串或個別 byte range。預覽後的摘錄會隨既有任務事件與模型請求流轉，原始檔案保留本機。這一批交付對應 PRD116、120、122、123、124 的文件處理與授權部分。閉頁後的 WPS 執行權移交、雲端原檔快照、本機模型、Office 二進位解析與整份文件的單次雲端推論尚未接入。

## 驗收

- Node 測試使用 20 MiB Markdown，覆蓋跨 chunk、跨 UTF-8 字元邊界的搜尋、多文件、超限拒絕、模組與重裝隔離，以及撤銷時取消外送。
- Chromium 測試以可信宿主同時選擇 20 MiB PDF 和 CSV，驗證本機搜尋、拒絕時零提交，以及批准後請求內容與預覽一致。雲端請求由測試 fixture 接收。
- 既有 Chat 附件、Stream 傳輸與 Extension Registry 通過定向回歸。
