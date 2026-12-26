# Database Plugin S0.7 候選節點 Registry

這批變更是 PRD15 的一部分。DB02 仍由部署的 `DATABASE_URL_3` 定位。候選節點登錄與啟動節點共用 Registry revision，配置更新須提供目前的 revision。DB02 執行角色只能讀取 Registry 快照，配置 RPC 只授予資料庫 owner。

| 集群 | 追加 migration | Schema 版本 |
| --- | --- | --- |
| DB01 | `005-candidate-data-identity.sql` | 5 |
| DB02 | `008-node-registry.sql` | 8 |
| DB03 | `003-candidate-journal-identity.sql` | 3 |

候選節點使用 `DB01-02` 至 `DB03-99` 中各集群的有效編號。以 `DB01-02` 為例，部署引用為 `DATABASE_URL_2_NODE_02`，預期實例身分為 `DATABASE_PLUGIN_ID_DB01_NODE_02`。佈建時以 `DATABASE_PLUGIN_TARGET=DB01`、`DATABASE_PLUGIN_TARGET_NODE=DB01-02` 指定目標，並以 `DB01-02:<uuid>` 確認。原有直接 TLS、owner 與 runtime 角色隔離和資料庫驗證仍適用。管理 API 回傳引用名稱，實例 UUID 和 Secret 值留在服務端。

登錄後可用 CAS 切換 `REGISTERED` 和 `VALIDATING`。只有 `VALIDATING` 候選節點可從既有管理 API 探測。探測使用一次 DB02 Registry RPC，通過設定比對後才執行目標連線與身分查詢，最多三次 SQL 往返。結果是當次觀測，候選節點 runtime 只允許呼叫 `identity()`。部署時若有 schema 版本混用，既有精確版本檢查會拒絕不相容的操作。

`READY` 的持久驗證、排空和基於資料歸屬的安全移除仍待完成。路由、分片切換及候選節點的資料寫入尚未開放。這批變更只在隔離測試庫驗證，正式 migration 需另行授權。
