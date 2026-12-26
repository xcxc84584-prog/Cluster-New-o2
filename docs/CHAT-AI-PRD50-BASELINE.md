# Chat × AI 能力供應模塊封裝 — S1 可觀測基線與 Cloudflare 原生執行評估

- **基準 Commit**：`485adda6d07cebc67b71ce63518e35fca636d77f`（PR #134）
- **對應規格**：`PRD50-i1ph3v.md`（PRD 01–06）+ `PRD50 補充修正｜Cloudflare AI 原生執行能力`
- **範圍聲明**：僅涵蓋 Chat 聊天室與 AI 能力供應模塊；不改動 WPS / LPS / VLI / MCP / Collab / Note 的背景執行或資料結構，不刪除 DB0。

---

## 1. 完整調用鏈盤點（PRD 01）

| 層級 | 檔案與符號 | 行號（基準） | 瀏覽器限定 | 同步／異步 | 資料權威 | 權限／安全檢查 |
|---|---|---|---|---|---|---|
| Host Shell | `ui/workspace.js` `openChat` / `chatRequest` | L595–663 | 是 | 異步 | Host 記憶體／cookie | 同源 session、`account.id` 綁定 |
| Chat UI | `modules/chat/panel.html` `clusterChatInit` / `executeRun` / `clusterChatTheme` / `clusterChatDispose` | L307, L769–845, L2554–2700, L3151–3186 | 是 | 異步 | UI ViewState | `actor` 範圍、虛擬滾動 |
| Local Runtime | `modules/chat/local-task-runtime.mjs` `createLocalTaskRuntime` | L1–60 | 是 | 異步 | 分頁內（隨頁面關閉中止） | 僅跨視圖可見性，不跨 Document |
| Room Replica | `modules/chat/room-replica.mjs` | L1–45 | 是 | 異步 | BroadcastChannel 通知 | 實資料仍在本地加密 IndexedDB |
| Local Storage | `modules/chat/storage.mjs` `openChatStore` | L39+ | 是 | 異步 | IndexedDB（actor-scoped） | `navigator.locks`、附件／歷史隔離 |
| MindMap 共用 | `modules/mind-map-note/cli.mjs` | L7, L24 | 是 | 異步 | 複用 `openChatStore` | 依賴 roomId 範圍 |
| Chat Linker | `modules/chat/linker.mjs` `createChatLinker` | L11–382 | 否（僅 `performance.now`） | 異步 | 依注入 checkpoint | `ROUND_READY`/`TOOL_READY`/`PAUSED` 邊界、工具授權 |
| Model Client | `modules/chat/ai-chat-interface/task.mjs` `requestModel` | L3–53 | 否 | 異步 | 無 | 固定 `op:'stream'`，需補強 SSE 防護 |
| Extension Host | `modules/extensions/api-registry.mjs` `createApiRegistry` / `registerCoreExtensionApis` | L136–270, L624–731 | 否 | 異步 | Extension Storage | RWXD、liveAuthorizer、`chat.message.read@1.0.0`（reserved） |
| Extension UI | `modules/extensions/panel.mjs` / `runtime.mjs` | L249–284 | 是 | 異步 | Host bridge | `askConsent`、owner 隔離 |
| Worker Router | `backend/src/index.mjs` `makeWorker` | L65–156 | 否 | 異步 | DB00/DB02 | Origin/Cookie/STATIC 白名單 |
| Chat API | `backend/src/plugins/chat-api.mjs` `chatRoute` | L1–961 | 否 | 異步 | `db.*Chat*`（DB00） | `request.signal` 連動模型、下游斷線 `UNKNOWN_OUTCOME` |
| Legacy Store | `backend/src/google-store.mjs` | L21, L74–85 | 否 | 異步 | DB00（`O2_DATABASE_URL`） | `cluster_o2_chat.*` RPC、worker role |
| Collab Caller | `backend/src/plugins/collab-api.mjs` | L36, L209, L230 | 否 | 異步 | 透過 `chatRoute` 呼叫 | 獨立 collabBudget（本次不動） |
| DB Plugin | `backend/src/plugins/database/index.mjs` / `registry.mjs` / `state-plane.mjs` / `scheduler.mjs` | DB01=5, DB02=13, DB03=5 | 否 | 異步 | DB02 權威狀態／permit | `db02.state` permit、fence |
| Admin Catalog | `backend/src/plugins/admin-catalogs.mjs` / `admin-catalog-api.mjs` | L1–251 | 否 | 異步 | isolate Map + DB02 v13 snapshot | 管理員 session + 同源；ID 限小寫；語系 `zh-TW` |
| Log Contract | `backend/src/log-contract.mjs` | L73–90 | 否 | 異步 | DB00 `cluster_o2_log` | 脫敏事件、稽核不可遺失 |

---

## 2. 既有缺陷與風險基線（PRD 02）

| 編號 | 情境 | 源碼根因 | 重現方式 | 風險等級 |
|---|---|---|---|---|
| D-01 | 關閉／刷新所有網頁後文字任務中斷 | `panel.html:3183` `localTaskRuntime.close()` 與 `chat-api.mjs:809` `request.signal` 綁定模型呼叫 | 送出後關分頁／abort HTTP | 極高 |
| D-02 | 純色盤切換造成整串訊息重繪與滾動跳動 | `panel.html:3174` `clusterChatTheme()` 無條件 `rowThemeEpoch++` 與 `localize()` → `renderMessages()` | 生成中切換全域色盤 | 高 |
| D-03 | 非虛擬模式與長工具區塊切換語言後定位遺失 | `panel.html:844` 僅在 `isVirtual || wasVirtual` 時恢復 anchor，且未記錄 `<details>` 展開／草稿游標 | 非虛擬長列表展開工具後切換語言 | 高 |
| D-04 | Chat/AI 直接依賴 DB00 `cluster_o2_chat` SQL | `google-store.mjs:74–85` + `index.mjs:116` 注入 `openDb()` | 斷開舊 Chat schema 即無法執行 | 極高 |
| D-05 | 擴充模組 `chat.message.read` 停留在 `reserved:true` | `api-registry.mjs:703` 無正式 minor 升級機制與 Chat/AI mAPI | 呼叫 `registry.dispatch('chat.message.read', {})` 回 `API_NOT_IMPLEMENTED` | 高 |
| D-06 | `/database` 供應商／參數註冊目錄為空 | `admin-catalog-api.mjs` 未於啟動時註冊 Chat/AI Provider 與有效參數 | 登入 `/database` 查無 OpenAI/Cloudflare/Google 服務 | 高 |
| D-07 | 錯誤／日誌未完全共用標準化脫敏與有界重試契約 | `chat-api.mjs` 部分 settlement `catch` 靜默吞掉、缺乏統一 `submissionState` 契約 | 故障注入 429/逾時/斷流/日誌寫入失敗 | 高 |

> **註**：上述缺陷為靜態源碼審查結果，後續各階段（S2–S7）將以自動化單元測試、真實 PostgreSQL 16 整合測試與 Playwright Chromium 測試驗證。正式環境線上表現目前標示 **UNMEASURED**。

---

## 3. 效能與資源基線（PRD 03）

固定基準測試由 S7 的 `scripts/chat-ai-prd50-benchmark.mjs`（deterministic mock，與真實付費 Provider 分離）產出，量測指標涵蓋：
- SSE 解碼吞吐與 UTF-8 跨 chunk 正確性（req/s、P50/P95）。
- 事件寫入：逐 delta 寫入 vs 批次 flush 的 SQL round-trips 比。
- `chat_task_events` 游標重播 P50/P95 延遲。
- UI 色盤切換：完整重建 DOM vs 局部 CSS token 更新的耗時與節點變動數。
- 多輪切換後的 JS heap delta。

---

## 4. Cloudflare AI 原生能力官方限制與成本評估（2026-12 查核）

依據 Cloudflare 官方文件（2026 年 12 月版本）：

| 能力 | 關鍵限制（Free / Paid） | 計費模式（官方摘要） | 本專案選型決策 |
|---|---|---|---|
| **Agents SDK**（建構於 SQLite DO） | 單一物件儲存 10 GB（Paid）/ 1 GB（Free 單物件）、單列 SQLite 8 MB；Active CPU 預設 30s（Paid 可調至 5m）；單步 wall time 無上限；npm `agents@0.38.1` unpacked 約 14.5 MB | 繼承 Workers 與 Durable Objects 計費 | **採用（主要 AI Runtime 生命週期契約）**：於 Adapter 封裝相容 SQLite DO `ChatTaskAgent`，不於 `backend/package.json` 靜態引入 14.5 MB 依賴，避免破壞 Node 22 測試與 1s Worker 啟動限制 |
| **Durable Objects (SQLite)** | Free: 100K req/日、13K GB-s/日、5M row reads/日、100K row writes/日、5 GB/帳號；Paid: 1M req/月（+$0.15/M）、400K GB-s/月（+$12.50/M）、25B reads、50M writes；Alarm wall time 15 分鐘 | 僅在非休眠／執行時計算 duration；Hibernating WebSocket 不計閒置 duration | **採用（執行狀態與即時通知）**：以 `alarm()` 脫離 HTTP 生命週期驅動任務，以 SQLite 存局部暫存／快取，權威狀態寫入 DB02 |
| **Workflows** | Free: 100K exec/日、3,000 steps/日、10 ms CPU/step、100 併發；Paid: 500K steps/月、30s–5m CPU | 2026/08 起計費 step 與 storage | **不納入本輪主路徑**：與 DB02 `scheduler.mjs` + SQLite DO 職責重疊，且 Free 方案僅 10 ms CPU/step 不適合長 SSE 串流解析 |
| **AI Gateway** | 免費 DLP；Unified Billing 儲值另收 5% 手續費；BYOK 直傳不強制儲值；支援 OpenAI Responses API 代理、限流與 Spend Limits | 透過 Workers Logs（2026/09 後建立）記錄 | **可選代理（預設關閉）**：`CHAT_AI_GATEWAY_URL` 存在時透明代理，保留 BYOK 與直連供應商能力 |
| **Queues** | 需 Workers Paid（按 64 KB 訊息讀寫刪計次）；Consumer wall time 15 分鐘 | 付費方案為主 | **不納入本輪主路徑**：與 DB02 durable job queue 及 DO alarm 重疊 |
| **Workers AI** | Free: 10,000 Neurons/日；Paid: $0.011 / 1,000 Neurons；部分模型需付費 | 依模型 Neuron 計費 | **可選模型供應商（預設關閉）**：不取代 OpenAI Responses；實作 Adapter 時明確標示 `exactTokenCount: false` |
| **Google Cloud Run（獨立備援）** | Free Tier（us-central1）: 180K–240K vCPU-s/月、360K–450K GiB-s/月、2M req/月；支援最長 60 分鐘 HTTP/SSE | Scale-to-zero 按用量計費 | **採用（獨立備援 Runtime Adapter）**：不依賴 Cloudflare DNS/HTTP 控制路徑，直連 DB02 接管安全 checkpoint |

---

## 5. DB0 殘餘依賴清單（PRD 15 / 19 透明揭露）

| 依賴項 | 所屬模組 | 本輪狀態 | 移除／解除條件 |
|---|---|---|---|
| `db.session(hash)` / OAuth 登入 | Auth 模組（DB00） | **過渡保留** | 待全系統 Auth 遷移至 DB02 state-plane（不在 PRD 50 範圍） |
| `db.recordSystemEvent` / `db.systemLogs` | Log 模組（DB00） | **過渡保留** | 待全域 Log 寫入端遷移（不在 PRD 50 範圍） |
| `db.admin.*` | `/database` 管理員登入（DB00） | **過渡保留** | 既有管理員隔離 session 契約，本次不改動 |
| `db.*Chat*`（配額／輪次／取消／sweep） | **Chat/AI（本輪範圍）** | **S3 起解耦** | 透過 `chat-repository.mjs` 切換至 DB02 v14（`CHAT_DB02_ENABLED=1`），DB0 outage 下若 Auth/Log 仍依賴 DB0，系統登入仍會受影響，不宣稱全系統 DB0 免疫 |
