# DB02 分片擴充與 Token／USD 全域計量系統 — 原始碼審查與冗餘排查（PR01–PR05）

基準版本：`origin/main` @ `370b3a7db5fa3ff4b569b9f5259394efcdb2123b`（含 PR #161 `管理員系統：帳號身份、優惠額度與版本化費率表`）。

## 1. PR01–PR02｜既有模組與 DB02 基礎狀態盤點

| 模組／能力 | 檔案位置 | 狀態 | 備註 |
|---|---|---|---|
| DB02 基礎設施與權威租約 | `database-plugin/migrations/001..005*.sql` | 已實作 | 嚴禁修改既有已套用遷移檔（SHA-256 checksum 驗證）。 |
| DB02 狀態面、版本快取與衍生索引 | `006-state-authority.sql`, `backend/src/plugins/database/{state-plane,cache,index-plane}.mjs` | 已實作 | 已有單租戶狀態與租約驗證基礎。 |
| Transactional Outbox & 同步引擎 | `007-sync.sql`, `backend/src/plugins/database/sync.mjs` | 部分實作 | 已支援 DB01/DB02 → index/backup 單向同步；缺少針對單一虛擬分片遷移的 `db02_shard_outbox` 與觸發擷取。 |
| Node Registry & Candidate 生命週期 | `008-node-registry.sql`, `009-node-lifecycle.sql`, `backend/scripts/database-plugin-node-lifecycle.mjs` | 部分實作 | Candidate 可註冊、驗證及轉移生命週期（僅授與 `identity()`）；尚未納入 DB02 分片寫入權威與 `db02_nodes` 負載遥測。 |
| 虛擬分片映射 | `010-virtual-shards.sql` | 部分實作 | `resource_route_ranges` 僅服務 DB01，且寫死 `owner_node='DB01-01'`；DB02 帳號分片尚未建立。 |
| 排程器與三池隔離 | `013..017*.sql`, `backend/src/plugins/database/scheduler.mjs` | 已實作 | `db02.state` 許可證池與 fenced RPC 可直接複用，需擴充允許操作名稱與任意合法 `DB02-XX` 節點。 |
| 管理員系統、帳號政策、優惠額度與版本化費率表 | `018-admin-system.sql`, `db/026_admin_directory.sql`, `backend/src/plugins/admin-system.mjs`, `ui/admin-catalog.mjs` | 已實作 | 單節點版本化費率表（revision 0 為空）、帳號角色與優惠額度已存在；需適配多節點分片、批次任務與官方預設費率 Seed。 |
| 精簡數值格式化 | `modules/core/compact-number.mjs` | 部分實作 | 僅支援非負整數（Token），尚未支援 USD 自適應單位（`pico..trillion USD`），且保留舊版縮小字體迴圈。 |
| 管理介面 `/database` | `ui/database-management.mjs` | 部分實作 | 已有 `clusters`/`scheduling`/`state`/`backup`/`charts` 分頁與 SVG 折線／柱狀圖；`state` 分頁仍顯示佔位符 `—`，未接分片、權威與遷移資訊。 |

## 2. PR03｜DB02 讀寫、額度與帳單資料流追蹤

1. **現況流程**：`Chat UI (modules/chat/panel.html)` → `/api/v1/chat (backend/src/plugins/chat-api.mjs)` → `createDb02ChatRepository (chat-repository.mjs)` → `databasePluginFor(env).chatAiStore()` → 固定單節點 `DB02-01`（`DATABASE_URL_3`）。
2. **額度與優惠結算**：`chat_account_policy`（角色、重置時間、優惠餘額）與 `chat_ai_quota_ledger`（`RESERVED`/`SETTLED`/`RELEASED`）皆以 `actor_id` 為鍵，天然適合與 `chat_ai_tasks`、`chat_ai_rounds`、`chat_usage_bills` 共置同一虛擬分片。
3. **缺口**：
   - 無穩定 `actor_id → virtual shard` 統一演算法與 DB 交易層 Authority Epoch Fencing。
   - 無路由快取及控制／資料平面隔離；Registry 暫時不可用時缺少既有權威快取續服機制。
   - 跨分片批量操作（`reset`/`adjust`/`role`）為單體迴圈，缺少分片級任務進度與失敗分片冪等重試。
   - `chat-api.mjs` 僅結算 Token，未依請求當下有效費率版本寫入不可變 USD 帳單紀錄。

## 3. PR04｜Token 計量 UI、API 與資料欄位盤點

- `modules/chat/panel.html`：
  - 用量彈窗 `<dialog id="usage">` 標題列缺少 `[ Token | USD ]` 切換膠囊。
  - `#stats` 2×2 卡片僅顯示 Token 與快取命中率；未支援混合計量兩行排版（USD 在上、`+ Token` 在下）。
  - `runTokenLabel(run)` 與單次請求狀態直接拼接 `toLocaleString() + ' TOKEN'`，未接入全域計量單位與自適應截斷。
  - 配額彈窗 `<dialog id="config">` 的 `#quotaUsed` / `#quotaLimit` / `#quotaRemaining` / `#quotaBonus` 必須持續維持 Token 單位，不隨計量切換改變。
- `modules/chat/usage-ledger.mjs`：
  - 本地加密分片儲存 `[iso, model, input, output, cached]` 五元組與網路搜尋紀錄；`usageInvoiceRows` 尚未輸出費率版本、計價狀態、精確 USD 金額與未計價 Token 欄位。
- `backend/src/plugins/ai-metering.mjs`：僅處理 Token 預算與驗證，未提供統一 USD 十進位計價 mAPI。
- `modules/chat/extension-ai-service.mjs` / `modules/collab/agent-executor.mjs`：僅傳遞 Token 用量，尚未保留 `metering` 結構。
- `ui/admin-catalog.mjs`：管理員費率表已支援 `USD / million tokens`，需擴充顯示 `provider`、`cache_write`、`source`、`long_context` 標籤，並維持用戶配額欄位為 Token。

## 4. PR05｜冗餘、過期兼容與重複實作排查

| 項目 | 處置 | 原因 |
|---|---|---|
| `modules/core/compact-number.mjs` 舊版字體縮小迴圈 (`size > font * 0.75`) | **移除** | 與 PR44/PR45「不強制縮小字體，超長以 `...` 截斷」規範衝突。 |
| `modules/chat/panel.html` 中散落的手動 `toLocaleString() + ' TOKEN'` 顯示邏輯 | **收斂複用** | 統一改由 `compact-number.mjs` 與 `metering-state.mjs` 輸出。 |
| 歷史遷移 `001..018` | **保留不修改** | 維持既有部署 SHA-256 checksum 與回滾相容。 |
| `database-plugin-node-lifecycle.mjs` Candidate 最小權限契約 | **保留不修改** | 僅在明確指定 `DATABASE_PLUGIN_SHARD_RUNTIME=1` 時授予 DB02 執行期分片 RPC，避免破壞既有生命週期安全測試。 |
| 單一 DB02 路由入口 (`shard-router.mjs`) | **新增複用** | 避免 Chat、Admin、Migration 各自實作節點解析與重試快取。 |
| 單一計價引擎 (`modules/core/metering-engine.mjs`) | **新增複用** | 避免前後端、Collab 與 Extension 各自實作浮點或重複計價邏輯。 |
