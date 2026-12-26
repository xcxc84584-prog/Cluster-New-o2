# Database Plugin S0.8 備份

本批實作提供 DB01 或 DB02 的一致性快照，以獨立的 DB03 備份儲存保存全量、增量和差異版本。DB03 同步日誌繼續使用原有的表及權限。備份命令預設停用，無自動 Cron 或發布接線。

| 集群 | 版本 | 新增 migration |
| --- | --- | --- |
| DB01 | 5 | 無 |
| DB02 | 11 | `011-backup-schema-compat.sql`，維持控制節點及 DB03 候選節點的版本檢查 |
| DB03 | 4 | `004-backup-store.sql`，保留既有日誌 RPC |

## 快照與版本鏈

- 每次命令只處理一個來源。在同一個 PostgreSQL `REPEATABLE READ READ ONLY` 交易中驗證節點與 schema，分頁擷取型別化記錄、操作收據及當時可見的 outbox。加密 manifest 記錄快照識別及資料範圍。已清掉的 outbox 事件不會補造，跨資料庫的一致性與外部事件的無缺口續接尚未驗證。輸出以 `per-source-repeatable-read` 及 `retained-outbox-only` 標示範圍。
- 全量保存快照。增量比較前一個已驗證版本，差異比較最近的已驗證全量版。變更與刪除都按穩定鍵值串流比對。還原版本的驗證會逐層查核來源、schema、金鑰 ID、依賴、排序、分塊與校驗值。更換金鑰 ID 或 schema 後需先建立新全量版。同一金鑰 ID 應維持相同金鑰。
- DB03 在同一交易提交加密分塊、manifest 和 capture checkpoint。提交後重新讀取全部相關分塊與依賴並驗證，再公布完成。`resume` 可在 checkpoint 提交後重新執行驗證。若中斷發生在 checkpoint 提交前，資料庫會回滾未完成的寫入，必須重新開啟來源快照。無法驗證的暫存可以由 owner 明確丟棄。
- `auto` 運用來源 RPO、已儲存增量與全量的大小和鏈深度選擇是否到期及備份類型。各來源有獨立的密文儲存上限，額度不足時明確拒絕。保留清理由 owner 執行，只清沒有後續依賴的過期增量或差異版，並保留最新版本。全量基準均保留，直到維運流程能在移除前驗證另一條完整鏈。尚未接排程告警或正式量測傳輸成本。

## 佈建與執行

正式環境需另外確認授權與變更計畫。備份讀取角色與 DB03 寫入角色應各自獨立，且與既有 Worker 執行角色及資料庫 owner 分離。連線須使用直接端點和 `sslmode=verify-full`。owner 只需授予以下權限，角色名稱由部署決定。

| 角色 | `cluster_db_plugin` 權限 |
| --- | --- |
| DB01 備份讀取 | Schema `USAGE`、`identity()` 的 `EXECUTE`，以及 `resource_catalog`、`operation_ledger`、`outbox` 的 `SELECT` |
| DB02 備份讀取 | Schema `USAGE`、`identity()` 的 `EXECUTE`，以及 `authority_state`、`state_operation_ledger`、`state_outbox` 的 `SELECT` |
| DB03 備份寫入 | Schema `USAGE`，以及 `backup_next(uuid,text,uuid,integer,text)`、`backup_begin(uuid,uuid,text,uuid,integer,text,text)`、`backup_put(uuid,uuid,integer,bytea)`、`backup_info(uuid,uuid)`、`backup_chunk(uuid,uuid,integer)`、`backup_capture(uuid,uuid,integer,bytea)`、`backup_complete(uuid,uuid)` 的 `EXECUTE` |

DB03 owner 要為每個已授權來源在 `backup_policies` 中配置 `source`、`source_instance`、`max_bytes`、`max_chain`、`rpo_seconds` 和 `retention`。`backup_prune` 與 `backup_discard_capture` 保留給 owner。後者拒絕丟棄已完成版本。

在授權的維運環境執行 `node backend/scripts/database-plugin-backup.mjs`。命令沿用三集群部署的 Binding 和實例 ID，另讀取以下設定。

- `DATABASE_PLUGIN_BACKUP_ENABLED=1` 與 `DATABASE_PLUGIN_BACKUP_SOURCE=DB01` 或 `DB02`。
- `DATABASE_PLUGIN_BACKUP_READER_URL` 與 `DATABASE_PLUGIN_BACKUP_WRITER_URL` 使用上述獨立角色。
- `DATABASE_PLUGIN_BACKUP_CONFIRM` 使用 `<來源集群>:<來源 UUID>:DB03:<DB03 UUID>`，`DATABASE_PLUGIN_BACKUP_ID` 使用操作專屬 UUID。
- `DATABASE_PLUGIN_BACKUP_KEY_ID` 與 `DATABASE_PLUGIN_BACKUP_KEY` 由安全設定提供。金鑰使用 32 位元組的十六進制表示。資料與 manifest 使用 AES-256-GCM，命令只輸出狀態與統計。
- `DATABASE_PLUGIN_BACKUP_BUDGET_MS` 是每次作業的時間上限。可選 `DATABASE_PLUGIN_BACKUP_PAGE_SIZE` 和 `DATABASE_PLUGIN_BACKUP_CHUNK_BYTES` 控制分頁及分塊。
- 建立時設定 `DATABASE_PLUGIN_BACKUP_KIND` 為 `full`、`incremental`、`differential` 或 `auto`。以 `DATABASE_PLUGIN_BACKUP_ACTION=verify` 可驗證已完成版本。失去提交回應或中斷後，使用同一備份 UUID 以 `resume` 查證 checkpoint 並完成驗證。

驗證只重建並檢查加密版本鏈。寫回目標資料庫的還原、正式切換及演練屬 PRD21。備份資料涵蓋文件指定的型別化表，部署配置、授權所需的外部憑證、所有衍生表和 DB00 均不在本批範圍。

每個來源分頁使用一次 SQL 查詢；恰好填滿一頁時會再查下一頁確認結尾。每個新塊需要一次 DB03 寫入，公布前會再從 DB03 讀取所有依賴版本的 manifest 和分塊。另有交易邊界、來源身分、開始、capture 與公布 RPC；`auto` 多一次到期及容量政策判定。查詢次數隨分頁、分塊及鏈深度變化，未量測正式 Neon 的效能或成本。

本地測試以 PostgreSQL 16 的三個隔離資料庫驗證併發晚到提交、兩個來源的備份、密文篡改、增量刪除、差異基準、金鑰輪替要求、角色隔離、容量回滾及失去 capture 回應後的恢復。保留測試確認過期增量可清除，沒有後續依賴的舊全量基準仍可驗證。
