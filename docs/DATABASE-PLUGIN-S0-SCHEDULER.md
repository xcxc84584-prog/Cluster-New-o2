# Database Plugin V1 — S0 checkpoint 4: Global Scheduler & Adaptive Execution

Extends S0.1–S0.3 on `feat/database-plugin-s0-foundation` without touching DB00 schema, writes, scheduled sweeps, or existing business routes. No production Neon DDL or deployment was performed.

## Schema per Cluster

| Cluster | Schema version | Changes in S0.4 |
|---|---|---|
| DB00 | unchanged | Untouched (no migration, no write, no fallback) |
| DB01 | v3 | Unchanged (`001-common.sql`, `002-authority.sql`, `003-data-plane.sql` byte-identical) |
| DB02 | **v4** | Adds `004-scheduler.sql` (permits, retry windows, tenant/operation policies, durable jobs, attempts) |
| DB03 | v1 | Unchanged (`001-common.sql` byte-identical) |

All prior migration checksums remain unchanged. Only DB02 installs `004-scheduler.sql` via `backend/scripts/database-plugin-migrate.mjs`. The restricted DB02 runtime role receives `EXECUTE` exclusively on the 13 parameterized scheduler RPCs (`acquire_permit`, `renew_permit`, `release_permit`, `reconcile_permit`, `consume_retry_budget`, `permit_pool_status`, `enqueue_job`, `claim_job`, `checkpoint_job`, `complete_job`, `fail_job`, `cancel_job`, `job_status`). Table access and owner-only provisioning/target helpers (`assert_scheduler_target`, `register_permit_pool`, `set_tenant_operation_policy`) remain denied.

## S0.4 Architecture & SQL Round-Trip Cost

- **Authoritative DB02 Permits & Quarantine (`004-scheduler.sql`, `scheduler.mjs`)**:
  - Two independent workers serialize on `permit_pools FOR UPDATE` and cannot exceed `LEAST(hard_cap, soft_limit, effective_limit)`.
  - Lease expiry moves `ACTIVE -> QUARANTINED` instead of freeing capacity immediately; `unknown` outcomes also quarantine capacity until `reconcile_permit` or server-side `quarantine_until`.
  - Duplicate live `operation_id` on the same pool is rejected (`OPERATION_IN_FLIGHT_OR_QUARANTINED`); the data plane binds `operationId` on permits for mutations only so read-only `resource.operation` lookups can still reconcile quarantined mutations while honoring pool caps.
  - When `DATABASE_PLUGIN_SCHEDULER_ENABLED=1` and DB02 is unavailable/invalid, admission **fails closed** with `DB_PLUGIN_SCHEDULER_UNAVAILABLE` (no DB00 fallback, no cap bypass).
  - SQL cost per unbatched scheduled operation: `+1` DB02 `acquire_permit` + `+1` DB02 `release_permit` (`permitRoundTrips=2`) plus `1` DB01 SQL call (`sqlRoundTrips=1`). Coalesced read batches share `1` acquire + `1` release across `N` compatible items.
- **Adaptive Execution Controller (`adaptive.mjs`)**:
  - Separates `policy()` (deployment hard ceilings), `profile()` (learned `p50/p95/p99`, `sampleCount`, `confidence`, `version`, `expiresAt`, `targetConcurrency`, `targetBatchSize`, `learnedExecutionBudgetMs` with cold/stale fallback), and `runtime()` (`activeInflight`, `quarantinedInflight`, `queueDepth`, `circuitState`, `retryAfterMs`, `passiveHealth`).
  - Layered deadlines (`effective = min(request, auth, started + policy.operationBudgetMs)`) split `queueBudgetMs`, `permitBudgetMs`, `executionBudgetMs`, and `cleanupReserveMs` strictly inside `effective` (never reusing the 30s probe safety ceiling).
  - AIMD concurrency with cooldown damping, error classification (`deterministic` / `transient` / `overload` / `unknown`), full-jitter exponential backoff, shared DB02 retry budget, and `closed -> open -> half-open -> closed` circuit breaker. Dispatched mutations / `unknown` are never auto-retried.
- **Bounded Fair Queue & Adaptive Batcher (`scheduler.mjs`)**:
  - `createFairQueue`: bounded capacity (`DB_PLUGIN_OVERLOADED` + dynamic `retryAfterMs`), priority (`interactive > normal > maintenance`), weighted fair tenant scheduling + aging, instant abort/deadline eviction, clean `drain()`.
  - `createAdaptiveBatcher`: zero-delay passthrough at low load (`targetBatchSize <= 1`); coalesces compatible reads under load sharing one permit with isolated per-item results.
- **Durable Jobs & Cron Tick (`scheduler.mjs`, `index.mjs`)**:
  - `scheduler_jobs` + `scheduler_job_attempts` provide idempotent enqueue (SHA-256 payload hash), `FOR UPDATE SKIP LOCKED` claim, lease expiry recovery, `DEAD_LETTER`, fenced checkpoint CAS, `fail_job`, `cancel_job`, and `runTick` strictly bounded by `budgetMs`.
  - Worker `scheduled()` calls `runScheduledTick()` **only** when `DATABASE_PLUGIN_SCHEDULER_ENABLED === '1' && env.DATABASE_PLUGIN_ENABLED !== '0'`, after existing DB00 sweeps.

## Feature Flags & Rollback

- `DATABASE_PLUGIN_ENABLED=0`: disables management endpoints and scheduler.
- `DATABASE_PLUGIN_DATA_ENABLED=1`: enables internal DB01 data plane (default off).
- `DATABASE_PLUGIN_SCHEDULER_ENABLED=1`: enables DB02 permit enforcement & Worker `scheduled()` tick (default off).
- Provider capability flags explicitly report `serverCancel: false, cancelSemantics: 'client-abort-only'`.
- Disabling flags stops new admission without altering committed receipts, outbox, or schema.

## Original 50 PRD Delta (S0.4)

| PRD | Status | S0.4 Slice & Remaining Gate |
|---|---|---|
| 03 Gateway Registry | P→B | Enriched `DATA_OPERATIONS` metadata (`priorityClass`, `batchable`, `retryableBeforeDispatch`, `budgetClass`, `capabilities`); remaining: DB02/DB03 operation families (S0.5/08) |
| 04 Provider Adapter | P→B | Added `neonSchedulerAdapter` + explicit `cancelSemantics: 'client-abort-only'`; remaining: DB03/streaming adapters (S0.8) |
| 05 Request/Result | P→B | Added optional `consistency`/`priority` validation and safe `meta` telemetry; remaining: cross-cluster DTO unification |
| 11 Telemetry | P→B | Passive execution ring buffer + `module: 'execution'` metrics endpoint (zero telemetry SQL); remaining: durable historical rollups (S0.9) |
| 12 Controller | P→B | Separated Policy / Learned Profile / Runtime with confidence, expiry, fallback; remaining: persistent profile snapshots (S0.9) |
| 13 Timeout | P→B | Layered request/auth/policy deadlines with cleanup reserve & quarantine; remaining: server-cancel provider support if available |
| 14 Concurrency | N→B | AIMD with cooldown damping + DB02 authoritative permits; remaining: multi-worker production tuning (S0.10) |
| 15 Batch | N→B | Low-load passthrough + compatible-key dynamic batcher sharing one permit; remaining: SQL multi-row batch RPCs |
| 16 Backpressure | N→B | Bounded fair queue, priority, aging, `DB_PLUGIN_OVERLOADED` + `retryAfterMs`; remaining: global queue observability (S0.9) |
| 17 Retry/Circuit | N→B | Classified jittered retry, DB02 shared retry budget, circuit breaker, zero mutation replay; remaining: load chaos validation (S0.10) |
| 18 Health/Balance | P | Passive health summary integrated; remaining: multi-node selection (S0.7) |
| 19 Global Scheduler | N→B | Durable DB02 jobs/attempts/checkpoints/SKIP LOCKED/cron tick; remaining: real consumer/backup handlers (S0.6/08) |
| 28 Lease/Arbitration | P→B | Added global DB02 permit pools, quarantine, and reconciliation; remaining: multi-node cutover arbitration (S0.7) |
| 48 Log/Cost | P | Safe `meta` reports `sqlRoundTrips`, `permitRoundTrips`, `queueWaitMs`, `permitMs`, `durationMs`, `quarantined` without payloads; remaining: billing/cost aggregation (S0.9/10) |

## Next Checkpoint

- **S0.5**: DB02 typed state, session/credential metadata, L1/L2 cache with adaptive TTL & single-flight, and namespace/shard/resource/state indexes.
- Remaining production gates: real three-DB Neon provisioning/identity/role verification and full S0.10 load/security sign-off.

## DB02 v16 detached Chat recovery

Apply migration 016 with the existing DB02 provisioning command before releasing the Worker. The minute cron reads up to eight eligible detached admissions per tick when `CHAT_DB02_ENABLED=1`. It returns only the actor, room and task IDs. Existing detached snapshots are eligible. Inline admissions, expired tasks, active leases, and any task with a recorded round are excluded. A detached task whose first claimant crashed before opening its first round is eligible after its lease expires; the next claimant must obtain a fresh fence. No paid or ambiguous round may be replayed. The five-minute maintenance trigger keeps its existing duties.

A lost scheduling acknowledgement leaves the task eligible again after 30 seconds, subject to its original expiry and the next tick. DB02 arbitrates execution leases and the runtime checks the session before accessing the model. The batch limit and cron cadence mean a short-lived task can expire during an outage or backlog. Look for `CHAT_BG_RECOVERY_FAILED` and `CHAT_BG_RECOVERY_DISPATCH_FAILED` in Worker logs. To pause recovery, remove the minute trigger while keeping the five-minute trigger. Rolling back the Worker can leave the additive column, index and function in place. Older Worker schema probes can report a mismatch until the matching release is restored.

A successful durable `task.submit` returns HTTP 202 even if the independent runtime dispatch acknowledgement is lost. `output.dispatchState` is `ACKNOWLEDGED`, `ACK_UNKNOWN`, or `NOT_REQUIRED` (already admitted in another state). This is an admission receipt, not a successful model response. Use the returned original taskId and the scoped status/events endpoints; retry admission only with the same idempotency key. No dispatch is attempted for a failed durable admission.

## DB02 v17：三池排障與強制取消

本次只變更 DB02 的 `db02.state`；DB01、DB03 與 DB00 不變。追加
`017-three-pool-recovery.sql`，不修改任何既有 migration checksum。

| 池 | 容量 | 規則 |
| --- | --- | --- |
| 靜態 | 3 | 非即時及降級的請求；滿載時以進入時間 FIFO 強制取消最舊可取得狀態鎖的 permit |
| 動態優先 | 3 | 只有受信任的即時請求且在服務端即時操作清單內才可取得；未進入執行前可原子轉移，不重複持有物理名額 |
| 待釋放 | 不設邏輯記錄數上限 | 已預佔、超時、失聯、淘汰或結果未知的 permit；依伺服器交易 fence 對帳，不能以 TTL 推定終止 |

保留原有一個 reconciliation reserve。已配置的 DB02 pool 更新為 hard cap 7 /
ordinary cap 6；較低的部署策略、租戶限額仍優先。待釋放名額不佔兩個正常
lane 的邏輯名額，但尚未確認終止的物理資源仍計入 hard cap。沒有空閒物理資源時
回傳 `POOL_EXHAUSTED`；不連續淘汰其他任務掩蓋仍在執行的 SQL。動態不足時即時
請求可降級到靜態；只有原本具即時資格的 reservation 可升級。CLI/HTTP 不接受
使用者自行指定即時優先，Worker 路由提供即時上下文（背景 Worker/cron 預設非即時）。

### 終態及恢復

- 每個 DB02 grant 有唯一 owner/token、固定操作名稱及執行 fence（transaction advisory lock）。
  `execute_permit_v17` 為固定型別參數、固定 RPC allowlist，不接受任意 SQL。
- 資料操作及釋放在同一 PostgreSQL 交易內完成。Neon HTTP 使用一次 transaction，
  包含本地 `statement_timeout` 與資料 RPC（兩個 SQL statement、一個 HTTP trip），
  不再依賴另一次 HTTP release ACK 才釋放成功的 grant。即使成功 ACK 遺失，也不會
  重複執行相同 grant。
- 強制取消先將 grant 改為 QUARANTINED（pending release），禁止遲到的請求進入。
  正在執行的交易在最終 fence CAS 時會因 `PERMIT_PREEMPTED` 回滾。
  因 Neon 連線池無法安全地以遠端 backend PID 即時取消指定 HTTP 請求，不會任意
  kill 資料庫連線；SQL 可在資料庫終止或 statement timeout 前繼續佔用物理容量。
  已提交的交易不因取消而撤銷，原本的 operation ledger/reconciliation 契約仍適用。
- 失敗時獨立、有限的 cleanup signal 嘗試釋放；每次 DB02 admission 及現有 scheduler
  cron 皆執行有界 sweep。只有取得同一執行 fence 且 grant 已禁止新 dispatch 才能
  證明不存在重疊執行。舊 v16 或遠端 DB01/03 grant 無此 fence，不自動回收；
  仍須 owner 的獨立終態證據。歷史 RELEASED 紀錄保留供稽核，不做破壞性刪除。
- `permit_pool_status` 增加 staticCapacity/dynamicCapacity、staticUnits/dynamicUnits、
  pendingReleaseUnits，既有 hard cap 與 reconciliation 欄位保留。
  Cron 僅記錄無敏感資料的恢復數量及未知狀態。

### 發布順序

1. 核對 DB02 identity、v16 migration checksum、活躍／隔離 grant。建議先排空舊 Worker
   DB02 業務呼叫；不得直接回收未經證實終止的舊 grant。
2. 使用既有 migration runner 執行 DB02 v17，授予新增的受限 RPC 權限並核對 role。
   新部署若尚無 pool，應註冊 `db02.state` hard=7、soft=6、max_batch_units=1；
   既有 pool 自動調整 hard/soft，其他租戶和 pool 設定保留。
3. 立即部署與 v17 相容的 Worker。舊版 v5 acquisition 對 DB02 state fail-closed，
   所以 migration 與 Worker 更新之間應縮短維護窗口。DB01/DB03 仍沿用原安全契約。
4. 驗證實際生產 quota/parameters、靜態/動態/待釋放計數、無重複寫入及 cron。
   若正常執行資源不足，應先診斷持續 SQL/legacy evidence；不放寬物理保護。

測試：`backend/test/database-plugin-three-pool.test.mjs` 使用兩個以上真實 PostgreSQL
連線、鎖住目標資料表，驗證 FIFO、強制取消後回滾、物理占用、背景請求分類、
雙向 lane 轉移、重複執行阻擋、遺失 ACK 與 server statement timeout。既有
state、sync、scheduler migration 測試一起執行。
