# Cluster New-o2｜Chat × AI 能力供應模塊封裝 — PRD 50 交付報告

- **分支**：`feat/chat-ai-prd50-encapsulation`
- **基準 Commit（`origin/main`）**：`485adda6d07cebc67b71ce63518e35fca636d77f`
- **範圍守則**：僅涵蓋 Chat 與 AI 能力供應模塊封裝、背景執行、DB02 v14 權威解耦、`/database` 供應商與參數註冊、擴充 API 清單註冊與 UI 錨點／語系／著色盤修復。未變更 WPS、LPS、VLI、MCP、Collab、Note 既有背景執行範圍，未刪除 DB0，且 `database-plugin/migrations/001-*.sql` 至 `013-*.sql` 保持位元組不變。

---

## 1. 階段提交與 PRD 01–50 追溯矩陣

| 階段 | 提交 | PRD 範圍 | 核心檔案與符號 | 驗證狀態 |
|---|---|---|---|---|
| **S1** | `6220f74` | PRD 01–06（基準稽核、統一錯誤與 Trace 契約） | [`modules/chat/ai-error-contract.mjs`](../modules/chat/ai-error-contract.mjs)（`SUBMISSION_STATES`、`ERROR_STAGES`、`redactDiagnostic`、`normalizeAiError`、`buildTraceContext`、`safeAuditDispatch`）、[`docs/CHAT-AI-PRD50-BASELINE.md`](./CHAT-AI-PRD50-BASELINE.md) | 本地單元測試 |
| **S2** | `87dee32` | PRD 07–14（sAPI／mAPI 契約、可攜 Chat Service、擴充 API 清單） | [`modules/chat/ai-task-contract.mjs`](../modules/chat/ai-task-contract.mjs)、[`modules/chat/ai-transport.mjs`](../modules/chat/ai-transport.mjs)、[`modules/chat/chat-service.mjs`](../modules/chat/chat-service.mjs)、[`modules/chat/linker.mjs`](../modules/chat/linker.mjs)（`backgroundMode`／`WAITING_FOREGROUND`）、[`modules/extensions/api-registry.mjs`](../modules/extensions/api-registry.mjs)（`chat.message.read` 保留 `1.0.0`→啟用 `1.1.0`＋28 個 Chat/AI mAPI）、[`ui/workspace.js`](../ui/workspace.js) | 本地單元測試＋Playwright UI |
| **S3** | `aaa37f6` | PRD 15–19（DB0 解耦 Port 與 DB02 v14 權威表／RPC） | [`database-plugin/migrations/014-chat-ai-authority.sql`](../database-plugin/migrations/014-chat-ai-authority.sql)（16 個 `SECURITY DEFINER` RPC、`ORDER BY ord` 單調分頁）、[`backend/src/plugins/chat-repository.mjs`](../backend/src/plugins/chat-repository.mjs)、[`backend/src/plugins/database/provider.mjs`](../backend/src/plugins/database/provider.mjs)（`neonChatAiAdapter`）、[`backend/src/plugins/database/index.mjs`](../backend/src/plugins/database/index.mjs)（`chatAiStore`）、[`backend/src/plugins/database/registry.mjs`](../backend/src/plugins/database/registry.mjs)（`DB02=14`） | 本地 PG16 實測＋`cp01-verify.mjs` |
| **S4** | `9fa0ccc` | PRD 20–25（Model／Metering／Runtime sAPI、Cloudflare 原生執行器與 GCP 備援） | [`backend/src/plugins/ai-model-provider.mjs`](../backend/src/plugins/ai-model-provider.mjs)、[`backend/src/plugins/ai-metering.mjs`](../backend/src/plugins/ai-metering.mjs)、[`backend/src/plugins/ai-credential.mjs`](../backend/src/plugins/ai-credential.mjs)、[`backend/src/plugins/cloudflare-chat-agent.mjs`](../backend/src/plugins/cloudflare-chat-agent.mjs)（`ChatTaskAgent`）、[`backend/src/plugins/ai-runtime-provider.mjs`](../backend/src/plugins/ai-runtime-provider.mjs)、[`services/ai-runtime-gcp/server.mjs`](../services/ai-runtime-gcp/server.mjs)、[`services/ai-runtime-gcp/Dockerfile`](../services/ai-runtime-gcp/Dockerfile) | 本地單元測試＋Loopback HTTP Failover |
| **S5** | `2f8b1db` | PRD 26–31（`/database` 供應商、參數註冊與即時設定快取） | [`backend/src/plugins/chat-admin-registration.mjs`](../backend/src/plugins/chat-admin-registration.mjs)（`openai`、`cloudflare`、`google` 無重複 `neon`；10 可調／2 唯讀／2 敏感遮罩參數；5s TTL `getEffectiveChatConfig`；`recordChatProviderObservation`）、[`backend/src/plugins/admin-catalog-api.mjs`](../backend/src/plugins/admin-catalog-api.mjs) | 本地單元測試＋Playwright `/database` UI |
| **S6** | `e7e333f` | PRD 32–43（四層背景任務 API、BYOK 同意加密、斷線不取消、錨點／`<details>`／零重載著色盤與語系切換） | [`backend/src/plugins/chat-api.mjs`](../backend/src/plugins/chat-api.mjs)（`task.submit`／`status`／`events`／`stream`／`pause`／`resume`／`cancel`／`inject`）、[`modules/chat/panel.html`](../modules/chat/panel.html)（`captureViewAnchor`／`restoreViewAnchor`、`openActivityDetails`／`openMessageDetails`、`reconnectBackgroundTask`、`clusterChatTheme`）、[`modules/chat/ai-transport.mjs`](../modules/chat/ai-transport.mjs)（`priorEvents`）、[`modules/chat/ai-chat-interface/task.mjs`](../modules/chat/ai-chat-interface/task.mjs) | 本地單元測試＋Playwright 串流／語系／著色盤 UI |
| **S7** | *本提交* | PRD 44–50（PG16／Playwright 回歸測試、微基準與交付文件） | [`backend/test/chat-ai-prd50.test.mjs`](../backend/test/chat-ai-prd50.test.mjs)、[`tests/chat_prd50_ui.py`](../tests/chat_prd50_ui.py)、[`scripts/chat-ai-prd50-benchmark.mjs`](../scripts/chat-ai-prd50-benchmark.mjs)、[`.github/workflows/checks.yml`](../.github/workflows/checks.yml)、[`docs/CHAT-AI-PRD50-DELIVERY.md`](./CHAT-AI-PRD50-DELIVERY.md) | 本地＋GitHub Actions CI |

---

## 2. Cloudflare AI 原生能力與解耦決策摘要

- **預設主執行環境**：`ChatTaskAgent` SQLite-backed Durable Object（相容 Cloudflare Agents SDK `onStart` / `onRequest` / `onAlarm` / `alarm` 生命週期與 Hibernating WebSockets），無需將大型 `agents` 套件（14.5 MB）靜態打包進 `backend/package.json`，避免干擾純 Node 22 測試與 Worker 啟動 CPU 上限。
- **權威狀態邊界**：**DB02 v14** 為跨供應商唯一權威任務狀態、事件序號、租約／Fence 與單次配額結算來源；Durable Object SQLite 僅保存局部執行暫存與 Alarm 狀態，終止即清除。
- **可選能力**：Cloudflare AI Gateway（`CHAT_AI_GATEWAY_URL` 白名單驗證 `gateway.ai.cloudflare.com`）；Workers AI（`CHAT_WORKERS_AI_ENABLED=1`，明確宣告 `exactTokenCount: false` 並拒絕不安全的精確配額路徑）。
- **獨立備援**：`services/ai-runtime-gcp/server.mjs`（Google Cloud Run）透過標準化 Runtime sAPI 接入，與 Cloudflare 控制面完全解耦；`SUBMITTED`／`UNKNOWN` 狀態嚴禁盲目重送。

---

## 3. 微基準實測結果（本地 VM — 非正式環境 SLA）

執行命令：`node scripts/chat-ai-prd50-benchmark.mjs`（環境：`node v22.23.5` / `linux-x64`）

| 指標 | 實測數值 | 說明 |
|---|---|---|
| SSE UTF-8 分割解碼（10,000 frames / 650 KB） | **426,921 events/sec**（26.46 MB/s，23.42 ms） | `createSseEventDecoder` |
| 事件批次寫入放大（400 deltas，`batchSize=8` vs `1`） | **400 → 50 次寫入（8x 降幅）** | 降低 DB02 / Neon 寫入次數 |
| 游標重放延遲（5,000 歷史事件，200 次查詢） | **P50: 0.166 ms / P95: 0.657 ms** | `sliceTaskEvents`（修正位置參數後實測） |
| 錯誤正規化與密鑰遮罩（5,000 次） | **272,767 ops/sec**（18.33 ms，heap delta +56,576 B） | `redactDiagnostic` + `normalizeAiError` |

---

## 4. 正式環境部署與維運 Runbook

### 4.1 DB02 v14 遷移
在配置 `DATABASE_URL_3` 與維護者連線後執行（不得於未驗證備份下直上正式庫）：
```bash
node backend/scripts/database-plugin-migrate.mjs --cluster DB02 --target v14
```
驗證 `cluster_db_plugin.node_identity.schema_version = 14`，並以 `node backend/scripts/cp01-verify.mjs` 確認角色 ACL 與 RPC 簽章。

### 4.2 Cloudflare Worker 綁定與 Secret **名稱清單**（不包含任何實值）
- **Durable Object Binding**：`CHAT_TASK_AGENT`（`class_name = "ChatTaskAgent"`，`migrations` 使用 SQLite storage）
- **Feature Flags / Env Vars**：
  - `CHAT_DB02_ENABLED`（`'1'` 啟用 DB02 v14 權威儲存；設 `'0'` 為即時回滾開關）
  - `CHAT_CLOUDFLARE_AGENT_ENABLED`（`'1'` 啟用 `ChatTaskAgent` 背景執行）
  - `CHAT_AI_GATEWAY_URL`（選填，限 `https://gateway.ai.cloudflare.com/v1/<account>/<gateway>`）
  - `CHAT_WORKERS_AI_ENABLED`（選填，`'1'` 啟用可選 Workers AI；不提供精確 Token 計數）
  - `CHAT_GCP_RUNTIME_URL`（選填，獨立 Google Cloud Run HTTPS URL）
- **Secrets（僅透過平台 Secret 管理注入）**：
  - `O2_FLOW_KEY`（BYOK 背景任務 AES-GCM-256 加密金鑰，64-hex）
  - `OPENAI_API_KEY`（或既有相容別名 `O2_CHAT_WEB_KEY`）
  - `CHAT_AI_GATEWAY_TOKEN`（選填）
  - `CHAT_GCP_RUNTIME_TOKEN`（選填，與 Cloud Run 容器一致）

### 4.3 Google Cloud Run 備援部署
```bash
docker build -f services/ai-runtime-gcp/Dockerfile -t <registry>/cluster-ai-runtime-gcp:<tag> .
```
部署時注入 `CHAT_GCP_RUNTIME_TOKEN`、`DATABASE_URL_3`（若啟用直連 DB02）與 `PORT=8080`，於 `/database` 參數頁面將 `chat.ai.runtime_standby_enabled` 設為 `true`。

### 4.4 Kill Switches、回滾與對帳
1. **停止新背景任務分發**：設定 `CHAT_CLOUDFLARE_AGENT_ENABLED=0` 或於 `/database` 將 `chat.ai.runtime_standby_enabled=false`。
2. **DB02 切回 DB00（僅緊急回滾）**：設定 `CHAT_DB02_ENABLED=0`。切回前先暫停背景分發並確認無 `IN_FLIGHT` 任務，使用 `backfillChatUsageSnapshot()` 進行用量對帳（不會進行雙寫或覆蓋）。
3. **不確定結果處置**：`SUBMITTED`／`UNKNOWN` 任務由 `chat_task_sweep` 隔離為 `UNKNOWN_OUTCOME` 並保留預留額度，不自動退款亦不盲目重送。

---

## 5. 已驗證 vs 未於正式環境驗證範圍

- **本地與 CI 已驗證**（依本次實際執行結果填報，未通過或未執行者不得宣稱為已驗證）：
  - S1–S7 單元、整合、安全（AES-GCM AAD、密鑰遮罩、跨帳號 404、DB02 Fail-Closed、無 DB00 Fallback）。
  - Disposable PostgreSQL 16：DB02 v14 遷移、`42501` 直接讀表阻擋、雙連線 `chat_task_claim` 競爭、過期 Fence 拒絕、`ORDER BY ord` 單調事件分頁、單次結算、`UNKNOWN_OUTCOME` 額度保留、`chat_task_sweep`、既有同步 `op: 'stream'` 相容轉接、`cp01-verify.mjs`。
  - Loopback HTTP Google Cloud Run 備援伺服器與防震盪冷卻 Failover。
  - Playwright Chromium：`tests/chat_prd50_ui.py`（30 次著色盤切換零重建、6 語系串流中切換錨點／`<details>`／草稿游標保留、`/database` 供應商／參數遮罩、擴充 API 清單 `chat.message.read@1.1.0`）及既有回歸套件。
- **尚未於真實正式環境驗證（`UNMEASURED`）**：
  - 真實 Cloudflare 帳戶部署之 SQLite Durable Object Alarm（15 分鐘上限）與 Hibernating WebSockets 實機長連線。
  - 真實 Neon 正式庫 v14 遷移、冷啟動延遲與帳單寫入配額消耗。
  - 真實 Cloudflare AI Gateway / Workers AI 帳戶金鑰與正式流量代理。
  - 真實 Google Cloud Run 備援容器與正式網路延遲／跨雲故障切換演練。
