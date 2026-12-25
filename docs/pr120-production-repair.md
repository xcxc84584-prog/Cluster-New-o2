# PR #120 正式環境錯誤修復報告與部署說明

基準版本：`origin/main` = `52a6c3cd710f6f1cb350fad246344ded46ee3403`（PR #120）  
修復分支：`fix/pr120-production-repair`  
`APP_VERSION`：維持 `'V41'`（沿用 PR #118–#120 慣例）

> 證據聲明：本文件嚴格區分 **LOCAL_FIXTURE**（本地 Node/Docker PG16 測試）、**GitHub CI**（Actions 四項自動化作業）與 **Production（UNMEASURED，尚未部署且未執行授權付費 BYOK 實測）**。未實測項目不得標記為通過。

---

## 1. 原始正式環境事件與根因對照

原始 log 證據（2026-12-25）：329 events、21 ERROR、30 次 `MODEL_USAGE` 合計 354,915 Tokens（主會話 294,498 Tokens）。

| 症狀 | 根因定位 | 修復摘要 | 驗證狀態 |
|---|---|---|---|
| Imagine 回傳 `RESPONSE_METADATA_LIMIT` | `modules/imagine/image-stream.mjs` 以同一錯誤碼混淆 Provider JSON metadata（以 UTF-16 `.length` 與無結構堆疊掃描器計算）與 Worker→Browser `stream-v1` manifest 長度標頭。 | 拆分為 `PROVIDER_METADATA_LIMIT` 與 `BINARY_MANIFEST_LIMIT`；改寫為嚴格 JSON structural path (`$.data[i].b64_json`) 串流解析器、精確 UTF-8 位元組計量、區分 `PROVIDER_UNEXPECTED_CONTENT_TYPE` / `PROVIDER_URL_OUTPUT_UNSUPPORTED` / `DUPLICATE_IMAGE_FIELD` / `INVALID_IMAGE_FIELD_TYPE`，並於 `backend/src/log-contract.mjs` 新增嚴格白名單純量診斷欄位。 | `LOCAL_FIXTURE` 通過；真實 Provider 線上回傳 bytes 仍為 **UNMEASURED** |
| `AI_TASK_BUSY` 導致協作卡死 | `db/009_ai_profile.sql` 的 `begin_ai_round` 限制每 Actor 最多 4 個 `READY`/`IN_FLIGHT` `ai_tasks`。第二輪 preflight 拒絕發生於 `beginChatRound` 前，導致第一輪 `READY` 槽位滯留至逾時；`agent-executor.mjs` 亦缺少 `WAITING_RESOURCE` 佇列退避。 | 新增 `COLLAB_ADMISSION_POLICY`（保留 1 席給外層 Chat，Collab 上限 3）；新增 `db/022_collab_repair.sql` 的 `settle_ready_chat_work()` 僅回收已確認未提交/已結算之 `READY` 槽位；`agent-executor.mjs` 實作 per-actor scheduler、指數退避 + jitter + wakeup 佇列。 | `LOCAL_FIXTURE` 與 PG16 DB022 驗證中（見 CI） |
| 累計 Token 顯示被洗成 `null` | `modules/chat/linker.mjs` 的 `finally` 無條件呼叫 `addUsage(roundUsage)`；當 pre-submit 失敗時 `roundUsage === null` 會覆寫既有累計值。 | 新增 `PRE_SUBMIT_MODEL_ERRORS` 與 `recordMissingUsage(roundError)`，區分 `CONFIRMED` / `NOT_SUBMITTED` / `UNKNOWN`，保護 `confirmedTotalTokens`。 | `LOCAL_FIXTURE` 通過（T10 / T21） |
| Root/Main 預算耗盡無法續行 | `collab-browser-runtime.mjs` 過去於 `!a.parent` 提早返回，且 `tree.mjs` 從未回收已終態確認子節點的未使用額度。 | 新增 `isAgentBudgetReclaimable` / `reclaimUnusedBudgetInPlace` / `reclaimSettledChildrenInPlace` / `assertBudgetConservation`，在父節點（含 Root/Main）top-up 與 `complete` 時自動回收已確認結算子樹餘額，嚴禁回收 `UNKNOWN_OUTCOME` / `pendingModel` / `SUBMITTED` 圖片 / 存活兄弟節點之 reserve。 | `LOCAL_FIXTURE` 通過（T12–T14） |
| 停止/取消 `RUNNING` 任務陷入 409 死胡同 | `collab-api.mjs` 在任務仍為 `RUNNING` 時直接丟出 `409 COLLAB_RECONCILIATION_REQUIRED`。 | 改為協作式 `requestStopTree` / `requestCancelTask` / `requestTerminateAgent`（回傳 HTTP 200 `cancelRequested: true`），搭配 `reconcile` 隔離未知提交或確認取消；使用 post-commit `r.state` 的 `fence`/`generation` 回收 `READY` 槽位。 | `LOCAL_FIXTURE` 通過（T16–T17） |
| 工具目錄重複查詢與參數錯誤診斷不足 | `command.list` 未預設精簡分頁且缺少 task-level 重複查詢抑制；`MODE_NOT_IMPLEMENTED` 與 `PLUGIN_INVALID_ARGUMENTS` 缺安全結構化診斷。 | `modules/wps/index.mjs` 支援 `catalogRevision`、scoped 子 Agent 過濾與最小名稱 compact 索引（保留全部已授權命令可發現，省略 `usage`/描述，分頁查詢預設 30 筆）；`linker.mjs` 去重相同 `command.list` 查詢；`registry.mjs` / `gateway.mjs` 補充不含原始敏感值的安全診斷欄位。 | `LOCAL_FIXTURE` 通過（T19–T20） |

---

## 2. PRD-01 至 PRD-18 完成狀態

| PRD | 內容 | 狀態 | 備註 |
|---|---|---|---|
| PRD-01 | Imagine 故障根因定位 | PARTIAL | 已分離解析層與傳輸層錯誤碼並補齊安全診斷；真實線上 Provider JSON 原始 bytes 尚未抓取（**UNMEASURED**）。 |
| PRD-02 | 嚴格 JSON structural path 串流解析與 UTF-8 計量 | DONE | `modules/imagine/image-stream.mjs`（T01–T05）。 |
| PRD-03 | Stream Backpressure 中止與資源釋放 | DONE | `createImagineBinaryResponse` / `readImagineBinaryResponse` 含 abort listener 與單次 `onClose`（T06）。 |
| PRD-04 | 圖片提交邊界、發布回滾與稽核診斷 | DONE | `onSubmitted` 移至 `fetch` 前；`log-contract.mjs` 白名單保存安全診斷；`publishBatch` 回滾並輸出 `persistent_staging: false` receipt（T07）。 |
| PRD-05 | 統一 Actor 4 席 Admission 與 `WAITING_RESOURCE` 排隊 | DONE | `COLLAB_ADMISSION_POLICY.outerChatReserve = 1`；`chat-api.mjs` 動態 `maxActive`；`agent-executor.mjs` 排隊退避（T08/T09/T11）。 |
| PRD-06 | `READY` 槽位安全回收（DB022） | DONE | `db/022_collab_repair.sql` `settle_ready_chat_work()`，絕不動 `IN_FLIGHT` / `UNKNOWN_OUTCOME` / `SUBMITTED` pendingModel（T10/T23）。 |
| PRD-07 | 協作式取消/停止/終止與 Reconciliation | DONE | HTTP 200 cooperative cancel + post-commit `fence`/`generation` 結算 + `reconcile` 隔離未知提交（T16/T17）。 |
| PRD-08 | `runtime.run` 非阻塞與 `collect` 狀態精確性 | DONE | `collabCompleted`、`treeState`、`executionStatus`、`remainingTaskIds`、`unconfirmedTaskIds`、`waitingResourceCount`（T16/T17）。 |
| PRD-09 | 累計 Token Meter 保護 | DONE | `confirmedTotalTokens` 不被 pre-submit 錯誤或斷流洗成 `null`；UI 未知用量顯示 `+ TOKEN (Unknown)`（T10/T21）。 |
| PRD-10 | 並行子樹 top-up CAS 與父保留保護 | DONE | `PARENT_PENDING_MODEL` 可延後 429；維持 `tree.tokenBudget` 守恆與 parent reserve（T12）。 |
| PRD-11 | 已結算終態子樹餘額回收（含 Root/Main） | DONE | `reclaimSettledChildrenInPlace` + 冪等重放 + 禁止回收未知 reserve（T13/T14）。 |
| PRD-12 | 工具目錄精簡、版本化與重複抑制 | DONE | `catalogRevision`、最小名稱 compact 索引（保留全量授權命令可發現，分頁查詢預設 30 筆）、scoped 過濾、重複查詢抑制（T20）。 |
| PRD-13 | `runtime.create` 原子冪等與 `UNKNOWN_OUTCOME` 恢復 | DONE | DB022 partial unique index + actor advisory lock + `REPLAYED:<treeId>` + `IDEMPOTENCY_CONFLICT`（T15/T23）。 |
| PRD-14 | CLI/Plugin 安全參數診斷與能力對齊 | DONE | `registry.mjs` 與 `gateway.mjs` 僅回報安全路徑/欄位名稱/reason code，不洩漏旗標值或 payload（T19）。 |
| PRD-15 | 統一事件鏈、失敗分類與 Partial Failure UI | DONE | `panel.html` 新增六語系 `PARTIAL_FAILURE` 狀態；`log-contract.mjs` 白名單診斷；heartbeat 節流（1st, every 5th, errors）。 |
| PRD-16 | 時間自主延長維持與 DB 相容性 | DONE | 保留 DB021 `renewableTime` 契約；DB022 補充 `cancelRequested` 禁止推進 `deadline`。外層 generic Chat 仍受 browser session / Profile `taskMs` 限制（未宣告全分頁關閉後端化）。 |
| PRD-17 | 資源消耗量測與十二條標準稽核 | DONE (Local) / UNMEASURED (Prod) | 本地 fixture 已實測（見第 4 節）；Cloudflare/Neon 線上數據為 **UNMEASURED**。 |
| PRD-18 | CI、發布與正式環境重驗 | PARTIAL | 四項 CI 待 PR 驗證；正式環境部署、`/health`、asset hash 與授權 BYOK 端到端重驗尚未執行（**UNMEASURED**）。 |

---

## 3. DB022 (`db/022_collab_repair.sql`) Owner 執行與回退說明

### 3.1 適用範圍與安全邊界
- **新增物件**：
  - Partial unique index：`cluster_o2_collab_runtime.runtime_receipt_create_op_idx (actor_id, operation_id) WHERE revision = 0`
  - 更新函式：`cluster_o2_collab_runtime.commit_session_tree(text,text,integer,uuid,text,jsonb,text)`（保留 DB021 所有驗證，新增跨模式 `pg_advisory_xact_lock('o2-create:' || actor)`、建立重放返回 `'REPLAYED'` 或 `'REPLAYED:<existing_tree>'`、以及 `cancelRequested` 時禁止推進 `deadline`）
  - 新增函式：`cluster_o2_collab_runtime.settle_ready_chat_work(text,text,text,text,bigint,bigint,uuid,integer,text)`（`SECURITY DEFINER SET search_path=pg_catalog,pg_temp`）
  - 新增函式：`cluster_o2_collab_runtime.repair_version()`（回傳 `1`）
- **權限保證**：零新增資料表、零直接 table/schema grant 給 `cluster_o2_google_worker` 或 `PUBLIC`；僅授予上述三個函式 `EXECUTE` 權限予 `cluster_o2_google_worker`。
- **向下相容**：未套用 DB022 前，`backend/src/google-store.mjs` 的 `settleCollabReadyChatWork()` 會安全偵測 `42883` 並回傳 `false`，`collabRoute` 的 `status` 會回報 `repairReady: false`，不影響既有 DB021 功能。

### 3.2 Owner 部署步驟
前置條件：已依序套用 `db/001` 至 `db/021_collab_renewable_time.sql`。

```bash
psql "$DATABASE_OWNER_URL" -v ON_ERROR_STOP=1 -f db/022_collab_repair.sql
```

### 3.3 唯讀驗證 SQL
```sql
SELECT cluster_o2_collab_runtime.renewable_time_version() AS db021_v,
       cluster_o2_collab_runtime.repair_version() AS db022_v;

SELECT indexname FROM pg_indexes
 WHERE schemaname = 'cluster_o2_collab_runtime'
   AND indexname = 'runtime_receipt_create_op_idx';

-- 確認 Worker 無直接資料表權限
SELECT has_table_privilege('cluster_o2_google_worker', 'cluster_o2_collab_runtime.runtime_state', 'SELECT') AS worker_state_select,
       has_table_privilege('cluster_o2_google_worker', 'cluster_o2_collab_runtime.runtime_receipt', 'SELECT') AS worker_receipt_select,
       has_table_privilege('cluster_o2_google_worker', 'cluster_o2_chat.ai_tasks', 'SELECT') AS worker_ai_tasks_select;
```
預期：`db021_v = 1`, `db022_v = 1`, 存在 `runtime_receipt_create_op_idx`, 三項直接權限皆為 `false`。

### 3.4 安全回退 SQL
DB022 為純加性遷移，可安全回退至 DB021：
```bash
psql "$DATABASE_OWNER_URL" -v ON_ERROR_STOP=1 -c "
BEGIN;
DROP FUNCTION IF EXISTS cluster_o2_collab_runtime.settle_ready_chat_work(text,text,text,text,bigint,bigint,uuid,integer,text);
DROP FUNCTION IF EXISTS cluster_o2_collab_runtime.repair_version();
DROP INDEX IF EXISTS cluster_o2_collab_runtime.runtime_receipt_create_op_idx;
COMMIT;
"
psql "$DATABASE_OWNER_URL" -v ON_ERROR_STOP=1 -f db/021_collab_renewable_time.sql
```
（上述回退會還原 DB021 版 `commit_session_tree` 定義並保留所有現存 `runtime_state` / `runtime_receipt` 資料。）

---

## 4. 效能與資源數據（區分環境）

### 4.1 LOCAL_FIXTURE（`node backend/scripts/pr120-repair-bench.mjs`，Node `v22.23.5`）

| 指標 | 數值 | 備註 |
|---|---|---|
| Imagine 7.21 MB PNG / 9.62 MB JSON 全鏈路 roundtrip（5 iters） | `5.55 ops/s` · p50 `173.998 ms` · p95/p99 `215.793 ms` | RSS Δ `24.37 MiB`，heapUsed `15.10 MiB` |
| Imagine UTF-8 多位元組 metadata 串流解碼（200 iters, 256B chunks） | `3,030.82 ops/s` · p50 `0.262 ms` · p95 `0.690 ms` · p99 `1.189 ms` | 精確 UTF-8 位元組計量 |
| Collab 子樹回收 + top-up CAS（100 iters, in-memory） | `2,317.03 ops/s` · p50 `0.157 ms` · p95 `0.288 ms` · p99 `1.034 ms` | 平均 `1` read / `1` commit / op，`0` conflict |
| `command.list` 單次目錄 JSON 大小 | `54,096 B`（208 筆完整）→ `6,609 B`（151 筆 scoped compact 最小索引） | **-87.8%** bytes（保留全部已授權命令名稱可發現，含 `web search`；完整 `usage`/參數以 `--root`/`--query` 分頁按需查詢） |
| 相同 `command.list` 重複查詢工具呼叫數 | `3` → `1` | Task-scoped `seenCatalogQueries` 抑制 |

> 說明：原始正式環境 354,915 Tokens 來自實際對話與多模型回合，無法與上述本地 synthetic benchmark 直接相減作為「節省百分比」；請於正式部署後以同一測試劇本重新比對。

### 4.2 GitHub CI 與 Production

| 項目 | 環境 | 狀態 |
|---|---|---|
| `verify` / `chromium` / `large-file-stress` / `windows-lps` | GitHub CI | 見 PR checks |
| Cloudflare Worker CPU ms / HTTP requests per task | Production | **UNMEASURED** |
| Neon compute usage / SQL queries per task | Production | **UNMEASURED** |
| 授權 BYOK 圖片生成與多 Agent 長時協作重驗 | Production | **UNMEASURED** |

---

## 5. 系統功能邊界聲明

1. **外層 Generic Chat**：仍受 browser session 與 Profile `taskMs` 限制；本 PR 並未宣稱完成「全部分頁關閉後仍可在後端無期限續跑」。
2. **DB021 `renewableTime`**：僅限 `AUTONOMOUS` 新建且 `renewableTime=true` 的協作樹，且僅權威進度事件可推進 `deadline`；heartbeat 僅續租不推進上限。
3. **MCP 工具契約**：維持單一 `wps` 工具，不變更既有 WPS / Imagine / Artifact / MindMap 入口。
4. **S1 實機 Provider payload**：目前以結構化 fixtures（pretty-print、escaped keys、multi-byte UTF-8、>8 MiB PNG）驗證；真實 Provider 端若回傳未知欄位或新格式，將於部署後透過新加入的安全診斷欄位（`phase`, `media_type`, `bytes_read`, `meta_bytes`, `field_summary`）進一步確認。

---

## 6. 十二條標準規範驗收

| 標準 | 對應程式碼 | 驗收方式 | 結果 |
|---|---|---|---|
| 01 資料分類與切片 | `modules/imagine/image-stream.mjs`, `modules/wps/index.mjs` | T01–T05, T20 | PASS（Local） |
| 02 存儲與歷史 | `db/022_collab_repair.sql`, `backend/src/collab-runtime-store.mjs` | T15, T23 PG16 | PASS（Local） |
| 03 資料驗證 | `modules/imagine/image-stream.mjs`, `modules/command-core/registry.mjs`, `modules/plugin-core/gateway.mjs` | T01–T05, T19 | PASS（Local） |
| 04 資料安全 | `backend/src/log-contract.mjs`, `modules/imagine/image-stream.mjs`, `db/022_collab_repair.sql` | T02, T07, T19, T21, T23, `cp01-verify.mjs` | PASS（Local） |
| 05 權限管理 | `backend/src/plugins/collab-api.mjs`, `modules/wps/index.mjs`, `db/022_collab_repair.sql` | T08–T09, T15, T20, T23 | PASS（Local） |
| 06 資料傳輸 | `modules/imagine/image-stream.mjs`, `modules/collab/agent-executor.mjs` | T04, T06, T08, T11 | PASS（Local） |
| 07 斷點恢復 | `db/022_collab_repair.sql`, `backend/src/collab-browser-runtime.mjs`, `modules/runtime/tree.mjs` | T15–T18, T23 | PASS（Local） |
| 08 Task | `modules/chat/linker.mjs`, `modules/collab/agent-executor.mjs`, `modules/chat/panel.html` | T08–T10, T16, T21 | PASS（Local） |
| 09 黑箱轉譯 | `modules/imagine/adapter.mjs`, `modules/chat/plugin-host.mjs`, `backend/src/plugins/chat-api.mjs` | T01–T07 | PASS（Local） |
| 10 Plugin 事件鏈 | `modules/chat/plugin-host.mjs`, `modules/chat/wps-linker.mjs`, `modules/plugin-core/gateway.mjs` | T07, T19–T20 | PASS（Local） |
| 11 MainCore / Linker | `modules/core/ai-main-core.mjs`, `modules/chat/linker.mjs`, `modules/command-core/index.mjs` | T08, T10, T20–T22 | PASS（Local） |
| 12 統一日誌 | `backend/src/log-contract.mjs`, `backend/src/plugins/chat-api.mjs`, `modules/collab/agent-executor.mjs` | T02, T07, T19, T21 | PASS（Local） |
