# Cluster New-o2｜DB02 分片擴充與 Token／USD 全域計量系統（PR01–PR50）

本文件涵蓋 `feat/db02-sharding-global-metering`（基準 `origin/main` @ `370b3a7`）的遷移順序、部署／升級流程、回滾 runbook、mAPI 契約、官方費率種子表與誠實的驗證矩陣。

---

## 1. 資料庫遷移順序與不可變約束

- **禁止修改歷史遷移 `001`–`018`**（`provisionDatabase` 會校驗 SHA-256 checksum）。
- 新增兩支僅針對 `DB02` 叢集的遷移：
  1. `database-plugin/migrations/019-db02-sharding-authority.sql`（schema `18 → 19`）
     - 建立 `db02_nodes`、`db02_shard_topology_revision`、`db02_virtual_shards`（預設 64 分片 `0..63`）、`db02_shard_local_authority`、`chat_usage_bills`、`db02_shard_outbox`（6 張 co-located 資料表 trigger，支援 `cluster_db02.suppress_outbox` GUC）、`db02_shard_migrations`、`db02_admin_batch_jobs`、`db02_admin_batch_job_shards`。
     - 建立決定性分片函式 `cluster_db_plugin.db02_shard_for_actor(uuid, integer)`（與純 JS `computeShardForActor` 位元一致）與交易級權威epoch守衛 `assert_shard_write_authority(uuid)`。
     - 更新 `assert_scheduler_target` / `assert_sync_source` 允許 `DB02-[0-9]{2}` 及 `schema_version IN (19, 20)`，並擴充 `acquire_permit_v17` / `execute_permit_v17` 白名單。
  2. `database-plugin/migrations/020-official-model-rates-seed.sql`（schema `19 → 20`）
     - 更新 `assert_scheduler_target` 目標版本為 `20`。
     - 擴充 `chat_rate_versions` 欄位 `source`、`seed_version`、`notes`。
     - **冪等種子**：僅於 `NOT EXISTS (SELECT 1 FROM cluster_db_plugin.chat_rate_versions)` 時寫入 `revision = 1`（`2026-12-28-v1`，35 筆官方驗證模型費率）；絕不覆蓋管理員既有自訂費率版本。
     - 擴充 `chat_admin_system` 支援 `rates-history`、`rates-at` 與 `rates` metadata 回傳。

---

## 2. 部署、擴容與回滾 Runbook

新增 `021-shard-migration-guard.sql`。同一分片同時只允許一個遷移工作。資料庫鎖定分片映射，核對來源節點、前後 epoch、遷移 ID 與階段順序。升級前先完成進行中的遷移，確認所有節點版本一致後再開放新遷移。

### 2.1 單節點升級（既有 `DB02-01`）
1. 部署前備份 `DB02-01`。
2. 執行 `provisionDatabase` 依序套用 `019` → `020` → `021`（最終 `schema_version = 21`）。
3. 部署 Worker（`backend/src/plugins/database/registry.mjs` 期望 `DB02: 21`）。
4. 確認 `POST /api/v1/chat` `{ op: 'rates' }` 回傳 `revision: '1'`（或既有管理員自訂版本）。

### 2.2 新增次要節點（`DB02-02`）
- **候選節點隔離契約**：未明確 opt-in 的候選節點僅允許 `identity()` 探針。
- 配置環境變數 `DATABASE_URL_3_NODE_02`、`DATABASE_PLUGIN_ID_DB02_NODE_02` 並設定 `DATABASE_PLUGIN_SHARD_RUNTIME=1`（或 `provisionDatabase(..., { shardRuntime: true })`）。
- 透過 `createShardMigrationCoordinator().joinNode(...)` 註冊節點至 `DB02-01` Registry。
- 節點加入**不會**改變任何既有 `actorId → shardId` 映射。
- 依 `computeRebalancePlan({ topology, telemetry, executionPolicy })` 的動態離散度評分決定遷移分片，執行 7 階段線上遷移：
  `PREPARE → COPY → SYNC → VERIFY → FENCE → SWITCH → CLEANUP`
  - `PREPARE`–`VERIFY` 期間來源分片保持可寫，增量寫入由 `db02_shard_outbox` 交易擷取。
  - `FENCE` 階段僅封鎖單一遷移中分片（其餘分片保持可寫）。
  - `SWITCH` 原子提交目標節點 `authority_epoch + 1` 與 Registry `route_version`，舊節點寫入遭 PG `SHARD_AUTHORITY_STALE` / `SHARD_WRITE_FENCED` 拒絕。

### 2.3 回滾與故障恢復
- 目標節點啟用前若出錯，只有已成功取得 PREPARE 的工作可以恢復來源節點。收到 PREPARE 衝突時不得變動任一節點。
- 一旦已發出目標啟用請求，若啟用或 SWITCH 的回覆遺失，回傳 `MIGRATION_RECONCILIATION_REQUIRED`。保持來源隔離，暫停該分片的新遷移。依 migrationId 查閱控制庫的 db02_virtual_shards、db02_shard_migrations 與兩端 db02_shard_local_authority，核對 owner、epoch、is_writable 與資料摘要。若 Registry 已切換，保留目標權威並完成清理。若未切換，先確認目標是否已接受新寫入，完成資料核對後再決定續切或回復。未確認唯一權威前不可重新開啟來源。
- **SWITCH 後失敗**：不可盲目切回舊節點；應保留目標節點權威並於 `/database` State 頁檢視 `FAILED` 遷移與 `outbox` 狀態進行修復。
- **控制平面暫時中斷**：資料平面維持使用既有快取權威路由繼續服務（`controlPlaneDegraded: true`），不因 Registry 單點抖動停擺。
- **移除節點保護**：`removeNode(nodeId)` 若該節點仍持有分片一律拒絕（`NODE_OWNS_SHARDS`），必須先 `drainNode` 並完成遷移。

---

## 3. 核心 mAPI 契約

| 模組 | 主要匯出／功能 |
|---|---|
| `backend/src/plugins/database/shard-router.mjs` | `DEFAULT_SHARD_COUNT (64)`、`computeShardForActor`、`discoverDb02Nodes`、`createDb02ShardRouter`（快取命中/失效、`executeForActor`、`executeGrouped`、`executeAcrossNodes`、控制/資料平面隔離） |
| `backend/src/plugins/database/shard-migration.mjs` | `computeRebalancePlan`、`createShardMigrationCoordinator`（`joinNode`、`drainNode`、`removeNode`、`migrateShard`、`planRebalance`） |
| `backend/src/plugins/database/provider.mjs` | `neonDb02ShardAdapter`（可選 `expectedEpoch` 同交易原子 fencing）、`neonFencedChatAiAdapter` |
| `modules/core/metering-engine.mjs` | `ATTO_PER_USD (10n**18n)`、`PRICING_STATUS`、`parseRateToAttoPerToken`、`attoToExactUsdString`、`resolveModelRate`、`meterUsageRecord`、`serializeMetering`、`aggregateMeteredUsage` |
| `modules/core/metering-state.mjs` | `METERING_UNITS`、`getMeteringUnit`、`setMeteringUnit`、`toggleMeteringUnit`、`subscribeMeteringUnit`、`loadCachedRateTable`、`saveCachedRateTable`（`localStorage` + `BroadcastChannel` + `postMessage`） |
| `modules/core/compact-number.mjs` | `USD_UNITS`（`pico USD`–`trillion USD`）、`usdCandidates`、`bestUsdCompact`、`formatAdaptiveMeter`（`card-two-line` / `single-line`）、`fitCompact`（移除舊版縮字迴圈，改用 `...` 截斷與長按/懸浮完整值） |
| `modules/chat/usage-ledger.mjs` | 支援第 6 個可選計量 metadata 元素；`usageInvoiceRows` 保留既有 0..23 欄位並在有計量資料時於尾端附加 `Metering Status`、`Rate Revision`、`Input USD`、`Output USD`、`Cached USD`、`Total USD`、`Unmetered Token`（絕不推算網路搜尋價格） |

### 顯示與計量規則摘要
- **精確整數運算**：以 `BigInt` attodollars（`10^-18 USD`）計算，零浮點誤差。
- **未計價不當 0 元**：缺費率模型標示 `UNPRICED` 並保留實際 Token；顯式零費率標示 `PRICED`（`0 USD`）；快取費率缺失標示 `PARTIAL` 避免重複計數。
- **極小正值保護**：`< 0.005 pico USD` 顯示 `<0.01 pico USD`，絕不顯示為 `0 USD`。
- **卡片兩行例外**：僅用量彈窗 2×2 等寬等高卡片在混合計量時固定兩行（第一行 USD 主字級，第二行 `+ Token` 次字級）；純 USD 或純 Token 為單行；切換模式絕不改變彈窗或卡片尺寸。其餘所有 UI（Chat / Agent / Collab Run 標籤）嚴格單行截斷（`45.6 micro USD +...`）。
- **配額視窗保持 Token**：`<dialog id="config">` 的 `#quota` 一律維持 Token 單位顯示，不受 `USD` 切換影響。

---

## 4. 官方模型費率種子表（`2026-12-28-v1`，USD / 1M Tokens）

所有費率皆於 **2026-12-28** 核對自供應商官方文件。

| Provider | Model | Input | Output | Cached Input | Cache Write | 官方來源 |
|---|---|---:|---:|---:|---:|---|
| openai | `gpt-6.3-astra` | 8 | 40 | 0.4 | 10 | https://developers.openai.com/api/docs/pricing |
| openai | `gpt-6.2-sol` | 2 | 10 | 0.1 | 2.5 | https://developers.openai.com/api/docs/pricing |
| openai | `gpt-6.1-terra` | 1 | 5 | 0.05 | 1.25 | https://developers.openai.com/api/docs/pricing |
| openai | `gpt-6-luna` | 0.1 | 0.5 | 0.01 | 0.125 | https://developers.openai.com/api/docs/pricing |
| openai | `chat-latest` | 5 | 30 | 0.5 | — | https://developers.openai.com/api/docs/pricing |
| openai | `gpt-5` | 1.25 | 10 | 0.125 | — | https://developers.openai.com/api/docs/pricing |
| openai | `gpt-5-mini` | 0.25 | 2 | 0.025 | — | https://developers.openai.com/api/docs/pricing |
| openai | `gpt-4.1` | 2 | 8 | 0.5 | — | https://developers.openai.com/api/docs/pricing |
| openai | `gpt-4.1-mini` | 0.4 | 1.6 | 0.1 | — | https://developers.openai.com/api/docs/pricing |
| openai | `gpt-4o` | 2.5 | 10 | 1.25 | — | https://developers.openai.com/api/docs/pricing |
| openai | `gpt-4o-mini` | 0.15 | 0.6 | 0.075 | — | https://developers.openai.com/api/docs/pricing |
| openai | `gpt-image-2.6-sunburst` | 5 | 30 | 1.25 | — | https://developers.openai.com/api/docs/pricing |
| openai | `gpt-image-2.6-flare` | 5 | 30 | 1.25 | — | https://developers.openai.com/api/docs/pricing |
| anthropic | `claude-fable-5-2` | 8 | 40 | 0.2 | 10 | https://platform.claude.com/docs/en/about-claude/pricing |
| anthropic | `claude-opus-5-6` | 4 | 20 | 0.2 | 5 | https://platform.claude.com/docs/en/about-claude/pricing |
| anthropic | `claude-opus-5-5` | 4 | 20 | 0.2 | 5 | https://platform.claude.com/docs/en/about-claude/pricing |
| anthropic | `claude-sonnet-5-6` | 2 | 10 | 0.1 | 2.5 | https://platform.claude.com/docs/en/about-claude/pricing |
| anthropic | `claude-sonnet-5-5` | 2 | 10 | 0.1 | 2.5 | https://platform.claude.com/docs/en/about-claude/pricing |
| anthropic | `claude-sonnet-5` | 2 | 10 | 0.2 | 2.5 | https://platform.claude.com/docs/en/about-claude/pricing |
| anthropic | `claude-haiku-5-5` | 0.1 | 0.5 | 0.01 | 0.125 | https://platform.claude.com/docs/en/about-claude/pricing |
| anthropic | `claude-opus-4-6` | 5 | 25 | 0.5 | 6.25 | https://platform.claude.com/docs/en/about-claude/pricing |
| anthropic | `claude-sonnet-4-6` | 3 | 15 | 0.3 | 3.75 | https://platform.claude.com/docs/en/about-claude/pricing |
| anthropic | `claude-haiku-4-5-20251001` | 1 | 5 | 0.1 | 1.25 | https://platform.claude.com/docs/en/about-claude/pricing |
| google | `gemini-4-carbon` | 4 | 20 | 0.2 | — | https://ai.google.dev/gemini-api/docs/pricing |
| google | `gemini-4-neon` | 3 | 15 | 0.15 | — | https://ai.google.dev/gemini-api/docs/pricing |
| google | `gemini-helium` | 1.5 | 7.5 | 0.075 | — | https://ai.google.dev/gemini-api/docs/pricing |
| google | `gemini-4-hydrogen` | 1.5 | 7.5 | 0.075 | — | https://ai.google.dev/gemini-api/docs/pricing |
| google | `gemini-3.8-flash` | 0.75 | 3.75 | 0.075 | — | https://ai.google.dev/gemini-api/docs/pricing |
| google | `gemini-3.1-pro-preview` | 2 | 12 | 0.2 | — | https://ai.google.dev/gemini-api/docs/pricing |
| deepseek | `deepseek-flash` | 0.3 | 1.2 | 0.006 | — | https://api-docs.deepseek.com/quick_start/pricing/ |
| deepseek | `deepseek-v4-pro` | 1.32 | 3.96 | 0.044 | — | https://api-docs.deepseek.com/quick_start/pricing/ |
| xai | `grok-4.7` | 2 | 6 | 0.5 | — | https://docs.grok.com/developers/pricing |
| xai | `grok-4.6` | 2 | 6 | 0.5 | — | https://docs.grok.com/developers/pricing |
| xai | `grok-4.5` | 2 | 6 | 0.3 | — | https://docs.grok.com/developers/pricing |
| xai | `grok-4.3` | 1.25 | 2.5 | 0.2 | — | https://docs.grok.com/developers/pricing |

> 備註：Anthropic 快取讀/寫為外加計算（`cache_included_in_input: false`）；`gemini-3.8-flash` 含 `2027-01-01T00:00:00Z` 預約費率變更；DeepSeek 含離峰 UTC 時段折扣；xAI Grok 含 `>=200k` 長上下文階梯費率。

---

## 5. 驗證矩陣（本地／CI vs 正式環境）

| 項目 | 驗證方式 | 狀態 |
|---|---|---|
| 歷史遷移 `001`–`018` 未更動 | `git diff origin/main -- 'database-plugin/migrations/00*' 'database-plugin/migrations/01[0-8]*'` | ✅ 通過（無差異） |
| 建置與 Python 單元測試 | `python3 scripts/build.py`、`python3 -m unittest discover -s tests -v` | ✅ 通過（`7/7`） |
| 後端與 PG16 分片／遷移／計量測試 | `npm --prefix backend test`（PostgreSQL 16：`o2-pg16-verify`；含 `db02-sharding-migration.test.mjs` `3/3`、`metering-engine.test.mjs` `7/7`、`chat-ai-prd50.test.mjs` `9/9`） | ✅ 通過（初跑 `572/573`，修復 `chat-ai-prd50.test.mjs` 期望版本 `18→20` 與 seed `revision 1→2` 後重跑 `9/9` 通過；合計 `573/573`，`3` 項預設跳過） |
| CP01 權限與結構驗證 | `node backend/scripts/cp01-verify.mjs` | ✅ 通過（`8/8` checks `true`） |
| Playwright Chromium UI E2E | `metering_and_db02_ui.py`、`usage_global_ui.py`、`database_admin_ui.py`、`chat_ui.py`、`oauth_ui.py`、`ui_smoke.py`、`log_ui.py` | ✅ 通過（`7/7` 套件） |
| 正式 Cloudflare Worker + 多顆真實 Neon DB02 分片遷移與計費 | 真實生產環境部署後操作 | **未驗證（需正式環境憑證與次要 Neon DB）** |


### 歷史計價及降級規則

平台串流在發出模型請求前記錄時間，結算時以該時間查詢 DB02 的 `rates-at`。僅費率展示使用短期快取。若 DB02 權威費率不可用，保留未計價 Token。指定版本缺失、版本尚未生效、供應商不相符時不得套用其他費率。既有帳單的已綁定回執優先於重新計價。快取寫入金額在發票另列，過濾日期不影響原始回執。
