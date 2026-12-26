# Database Plugin S0.7 候選節點 Registry

DB02 仍由部署的 `DATABASE_URL_3` 定位。候選節點登錄與啟動節點共用 Registry revision，配置更新須提供目前的 revision。DB02 執行角色可讀取 Registry 快照，配置 RPC 只授予資料庫 owner。

| 集群 | 追加 migration | Schema 版本 |
| --- | --- | --- |
| DB01 | `005-candidate-data-identity.sql` | 5 |
| DB02 | `008-node-registry.sql`、`009-node-lifecycle.sql`、`010-virtual-shards.sql` | 10 |
| DB03 | `003-candidate-journal-identity.sql` | 3 |

候選節點使用 `DB01-02` 至 `DB03-99` 中各集群的有效編號。以 `DB01-02` 為例，部署引用為 `DATABASE_URL_2_NODE_02`，預期實例身分為 `DATABASE_PLUGIN_ID_DB01_NODE_02`。佈建時以 `DATABASE_PLUGIN_TARGET=DB01`、`DATABASE_PLUGIN_TARGET_NODE=DB01-02` 指定目標，並以 `DB01-02:<uuid>` 確認。原有直接 TLS、owner 與 runtime 角色隔離和資料庫驗證仍適用。管理 API 回傳引用名稱，實例 UUID 和 Secret 值留在服務端。

登錄後可用 CAS 切換 `REGISTERED` 和 `VALIDATING`。管理 API 可探測 `VALIDATING`、`READY`、`DRAINING` 的節點。探測使用一次 DB02 Registry RPC，通過設定比對後才執行目標連線與身分查詢，最多三次 SQL 往返。健康是當次觀測。部署時若有 schema 版本混用，既有精確版本檢查會拒絕不相容的操作。

## 生命週期維運

使用 `node backend/scripts/database-plugin-node-lifecycle.mjs`。控制端沿用 DB02 啟動節點的 migration 連線設定與目標確認。另提供 `DATABASE_PLUGIN_CANDIDATE_NODE`、`DATABASE_PLUGIN_CANDIDATE_STATE`、`DATABASE_PLUGIN_REGISTRY_REVISION` 與 `DATABASE_PLUGIN_LIFECYCLE_CONFIRM=<node>:<uuid>:<state>`。

`READY` 會查詢候選實例的身分、schema 版本以及受限執行角色的權限，然後以 DB02 的 revision 寫入驗證與稽核紀錄。恢復排空須重新驗證。`DISABLED` 需要先進入 `DRAINING`，並且該候選實例已沒有啟動 Registry 或同步來源持有的權威引用。停用會保留登錄身分與稽核紀錄。失去 CAS 回應後，先讀取 Registry 查證結果。

## 虛擬分片

`publish_resource_routes` 僅供 DB02 owner 發布完整的分片世代。例如界線陣列 `{32768,65536}` 代表兩段連續區間。DB02 對 `database.resource` 加上授權租戶 UUID 雜湊，取固定 16 位範圍，變更分段數不會更改雜湊算法。已有世代仍保留，發布要求上一世代的版本。

`DATABASE_PLUGIN_ROUTING_ENABLED=1` 才會讓既有 DB01 CRUD Gateway 在取得 permit 且重新授權後多查一次 DB02。缺少映射、身分不合或 DB02 故障時會拒絕 DB01 dispatch。所有區間仍指向 `DB01-01`，所以目前不會在候選節點之間分流。跨節點追趕、權威切換與動態負載均衡仍待實作，寫入繼續由原有 fencing 保護。正式 migration 需另行授權。

## 本地驗證

- 在隔離 PostgreSQL 16.16 和 PGlite 下執行 `node --test backend/test/database-plugin*.test.mjs backend/test/database-admin.test.mjs`，68 項通過。覆蓋佈建重跑、舊版升級、配置版本衝突、持有同步引用時拒絕停用、排空復原，以及映射完整性與路由失效時停止 dispatch。
- 在新的隔離資料庫執行 `npm --prefix backend test`，460 項通過，無跳過。
- `python scripts/build.py`、`python -m unittest discover -s tests -v`（7 項）、`python tests/database_admin_ui.py`（Chromium）與 `git diff --check` 均通過。
