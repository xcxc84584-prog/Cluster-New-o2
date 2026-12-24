# Collab × LPS VNext 模組與資料流稽核報告（PRD 16, 18–20）

- 分支：`feat/collab-lps-vnext`（基準：`origin/main` `6bff65c`）
- 範圍：僅限 **Collab**、**LPS** 與直接共用介面（`execution-contract.mjs`、`collab-lps-logger.mjs`、`command-core`、`wps-linker.mjs`、`permission-host.mjs`、`chat-api.mjs`、`collab-api.mjs`）
- 排除：未修改無關之 Chat UI、Code Editor、PDF、Markdown、Imagine/Web 或 MCP OAuth 內部實作

## 1. 重複功能與模組處置清單

| 模組 / 符號 | 處置 | 原因與結果 |
|---|---|---|
| `modules/chat/linker.mjs` (`createChatLinker`) | `REUSE` | Main 與 Subagent 共用同一執行核心（`modules/collab/agent-executor.mjs`），不建立第二套模型/SSE/工具迴圈。 |
| `modules/runtime/tree.mjs` | `FIX` | 移除 `maxAgentDepth` 與 `maxChildAgents` 拒絕邏輯；改以 `maxSubagents`（`L0..L7 = 2^L`, `INF = null`）與 `totalSpawnedSubagents` 單調計數；以 O(T+D) `Map` 與 O(N) 鄰接表取代巢狀掃描；新增 `mutateBatch`、`cancelTask`、`autoTerminate`、`appliedOperations` 冪等重放。 |
| `modules/core/ai-main-core.mjs` (`COLLAB_LEVEL_MAX_SUBAGENTS`, `COLLAB_FACTOR`, `COLLAB_PROFILE_FACTORS`) | `FIX` | 單一權威定義 `L0..L7 = 1,2,4,8,16,32,64,128` 與 `INF = null`；保留舊欄位 `maxAgentDepth`/`maxChildAgents` 標記 `deprecated: true` 以維持向下相容。 |
| `modules/collab/factor.mjs` | `FIX` | `validateFactors` 相容舊設定（缺少 `maxSubagents` 時自動推導）與 `null` 上限；`resolveProfileFactors` 移除深度與子代理數硬限制。 |
| `modules/collab/agent-executor.mjs` | `ADD` | 統一 Main/Subagent 回合執行器，直接包裹 `createChatLinker`，注入不可變 `chatAgent` 身分、`trace`/`span` 與 LPS 收據擷取。 |
| `modules/collab/autonomous-orchestrator.mjs` | `ADD` | 實作 `spawn`、`dispatch`、`awaitTasks`（`WAITING` 釋放執行槽並於完成時喚醒）、`collect`、`cancel`（連動 LPS 取消）、`terminate`、`recover`。 |
| `modules/core/execution-contract.mjs` | `ADD` | 集中管理 `DETERMINISTIC_LPS_ERRORS`、`DETERMINISTIC_COLLAB_ERRORS`、`classifyExecutionError`、`createTraceContext`/`childTraceContext`、`createExecutionReceipt`、`linkAbortSignals`。 |
| `modules/core/collab-lps-logger.mjs` | `ADD` | 雙層非阻塞日誌器：`SECURITY`/`COMMIT`/`TERMINAL` 永不抽樣丟棄；`PERF`/`TRACE` 支援抽樣、`recordMetric` 聚合、TTL `gc`、秘密遮罩與 `reconstructTrace`。 |
| `modules/chat/wps-linker.mjs` | `MERGE` | 直接匯入 `execution-contract.mjs` 的確定性錯誤清單，消除 LPS/Collab 錯誤代碼雙份維護，並在 `toolFailure` 保留 `receipt`。 |
| `modules/lps/contracts.mjs` | `FIX` | 擴充 `createExecutionSignature`/`verifyExecutionSignature` 欄位（`operation_id`, `trace_id`, `command_revision`, `error_code`, `stdout_sha256`, `stderr_sha256`）並新增 `createAuthoritativeLpsReceipt` 與 `summarizeOutputHashes`。 |
| `modules/lps/registry.mjs` | `FIX` | 新增 `execution_kind`（`executable` / `powershell_cmdlet` / `powershell_alias`），將 Cmdlet/Alias 編譯為受控 `powershell.exe -NoProfile -NonInteractive -Command <target> ...argv`，並拒絕 PowerShell 元字元注入。 |
| `modules/lps/store.mjs` | `FIX` | 保存 `execution_kind`，並新增以原始 JSON 字串為鍵的快照快取與 `Map` ID 索引（寫入時使用 `readMutable()` 防污染）。 |
| `modules/lps/gateway.mjs` | `FIX` | 新增 `getTaskByOperation`/`reconcileOperation`、傳遞 `traceId`/`agentId`/`executionKind`、自適應輪詢退避、驗證伺服器簽章並在成功與失敗路徑均附掛凍結 `receipt`。 |
| `backend/src/lps-store.mjs` + `tests/fixtures/lps-memory.mjs` | `FIX` | 新增單一 SQL `enqueueTaskChecked`（含 `(actor_id, device_id, operation_id)` 冪等查詢）、單一 CTE `heartbeat`（同步更新狀態、查取消清單、可選認領下一任務）、`getTaskForDevice`、`getTaskByOperation` 與收據欄位持久化。 |
| `backend/src/lps-api.mjs` | `FIX` | 快取衍生 AES-GCM `CryptoKey`；`/device/event` 移除寫前額外 `getTaskForDevice` 讀取，改於 `!updated` 時區分重放去重（`200 deduplicated: true`）與衝突（`409 LPS_TERMINAL_CONFLICT`）；統一由 `buildServerSignature` 重建決定性簽章；新增 `task.by_operation`。 |
| `scripts/lps-windows-runtime.ps1` | `FIX` | `Resolve-SafeExecutable` 區分 `LPS_ALIAS_REQUIRES_POWERSHELL` / `LPS_CMDLET_REQUIRES_POWERSHELL` / `LPS_EXECUTABLE_NOT_FOUND`；修正 UTF-8 位元組送出；合併 `heartbeat` + `include_task` 並採 `1s → 15s` 閒置退避；送出 `terminal_event_id` 與 `started_at`。 |
| `backend/src/collab-storage.mjs` | `FIX` | `content_chunk` 傳輸編碼由 `hex` 改為分塊 `base64`（DB 欄位維持 `bytea`），減少 33.3% 網路傳輸量。 |
| `backend/src/collab-runtime-store.mjs` | `FIX` | 任務密文改用 `b64:` 前綴（相容解碼舊版 hex），`commit` 支援 `AUTONOMOUS`，新增 `renew()` 呼叫 `renew_session_tree`（含 pre-020 回退）。 |
| `backend/src/collab-staging-service.mjs` | `FIX` | `guard()`/`verifier()` 回傳 `{ canonical, state }` 並於 `edit`/`attach`/`stage`/`read`/`inspect` 重用，保留每次 commit 前的完整 `verify()`。 |
| `db/020_collab_lps_vnext.sql` | `ADD` | 冪等新增遷移：`read_session_tree` / `commit_session_tree` 支援 `AUTONOMOUS`（維持 `READ_ONLY` `<=16` 且零 Worker 原始表授權）、新增 `renew_session_tree`、擴充 `cluster_o2_lps.tasks` 收據欄位與索引。 |
| `backend/src/collab-runtime.mjs`, `collab-readonly.mjs`, `collab-command-gateway.mjs`, `plugins/chat-api.mjs`, `plugins/collab-api.mjs` | `KEEP/FIX` | 沿用既有模組，移除舊深度/子代理拒絕，補齊 `AUTONOMOUS` 與 `delegateCommand` 權限轉發（保留 `READ_ONLY` 與 staging 預設）。 |
| `modules/command-core/{registry,index}.mjs`, `ui/permission-host.mjs` | `FIX` | 擴充 `wps collab agent` 子命令與 LPS `--kind`/`--trace-id`/`--agent-id`，轉發 `chatAgent` 並以每代理獨立 `taskKey` 支援並行工具呼叫。 |
| `cluster_o2_collab` / `cp01-verify.mjs` | `KEEP` | 完全私有，未授予 `cluster_o2_google_worker` 任何表格或函式權限。 |

## 2. 端到端資料流

### A. Collab Autonomous Execution（Main 與 Subagent 統一核心）

```text
Chat UI / API (/api/v1/collab)
  → createAutonomousCollabCoordinator (spawn / dispatch / awaitTasks / collect / cancel / terminate / recover)
  → tree.mutateBatch (O(T+D) CAS, maxSubagents = 2^L | null, totalSpawnedSubagents monotonic, appliedOperations replay)
  → createSessionRuntimeStore (b64: AES-GCM cipher, single-SQL renew_session_tree)
  → cluster_o2_collab_runtime.{read,commit,renew}_session_tree (SECURITY DEFINER, zero Worker table grants)
  → createUnifiedAgentExecutor → createChatLinker (verbatim reuse, isolated scope + trace/span + chatAgent)
  → command-core / wps-linker (RWXD / QUERY / AUTO / DENY preserved per agent)
```

### B. LPS Windows Execution & Authoritative Receipts

```text
Main / Subagent Tool Call (with trace_id, agent_id, operation_id)
  → modules/lps/gateway.mjs (independent LPS permission check, execution_kind compilation via registry.mjs)
  → POST /api/v1/lps { op: "task.enqueue" }
  → lpsStore.enqueueTaskChecked (1 SQL: idempotency check + device check + capacity check + insert)
  → Windows Runtime (scripts/lps-windows-runtime.ps1)
      POST /api/v1/lps/device/heartbeat { include_task: true } (1 HTTP + 1 CTE SQL, idle backoff 1s→15s)
      Resolve-SafeExecutable (Application / Alias / Cmdlet distinction, controlled powershell.exe argv)
      POST /api/v1/lps/device/event { terminal_event_id, started_at, stdout, stderr, exit_code }
  → lps-api.mjs (1 SQL updateTaskEvent on hot path; fallback getTaskForDevice only on replay/conflict → 200 deduplicated | 409 LPS_TERMINAL_CONFLICT)
  → buildServerSignature (deterministic SHA-256 over authoritative DB columns + output hashes)
  → gateway.mjs verifies signature + attaches frozen receipt (on success AND error)
  → UNKNOWN_OUTCOME reconciled via op: "task.by_operation"
```

## 3. 安全邊界與不相容變更說明

- **不弱化既有防線**：`cluster_o2_collab` 與 `cluster_o2_collab_runtime` 均無 Worker 原始表授權；`READ_ONLY` 模式保留 `<=16` 代理/任務與 `capabilities = []`；LPS 權限維持獨立於 WPS 預設值。
- **Shell 安全**：Cmdlet/Alias 永遠透過 `powershell.exe -NoProfile -NonInteractive -Command <target> ...argv` 的結構化 `argv` 傳遞，並拒絕 `[;&|`$(){}<>\r\n\0]`。
- **資料庫遷移**：`db/020_collab_lps_vnext.sql` 為純新增且可重複執行（CI PG16 測試均連續執行兩次驗證）；舊版 `READ_ONLY` hex 密文仍可由 `createSessionRuntimeStore.read()` 解碼。
