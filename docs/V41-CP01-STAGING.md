# PR #58 · V41-07／CP01 Staging 驗收包

**狀態：驗收材料與本機預驗。** 這份文件不建立 Worker 或 Neon 分支，不會執行部署。沒有獨立 Staging 和測試證據，CP01 不算通過。Runtime 保持關閉，不增加路由、排程或資料庫授權。

## A. 建立隔離環境前

1. 從 PR #58 記錄確切 head SHA，以及該 SHA 的 `verify`、`chromium` 結果；若程式提交變更，重新核對。
2. 另行確認有權使用**獨立 Staging Worker**及**空白或僅含合成資料的 Neon 測試資料庫**。記錄 Worker 名稱／版本、Neon 專案／分支及資料庫名稱，不記錄連線字串、OAuth 憑證、Secret 或資料庫密碼。不要複製正式資料或沿用正式角色的連線。資料庫同名不能當作隔離證明，必須在 Neon 控制台核對分支及 endpoint，再比對 Worker 的 Secret 指向。
3. 使用者核准後，才在明確選定的測試環境套用 migration。測試連線使用與 Worker 執行角色分離的測試維護連線。Worker 原有角色不需要 Collab 權限；不要以新增 grants 來消除驗收失敗。正式環境不使用這個驗收流程。

## B. 遷移清單與本機重跑

空白合成資料庫先套 001–010 的基線，再按順序套 011～015；015 依賴 002 的 Unified Log。已具備 001–010 的測試資料庫勿自行改寫既有 migration。逐檔驗證成功再套下一檔；出錯停止，保留 SQLSTATE 及失敗檔名，不輸出資料內容。不以刪除資料表作為通用回滾手段。

| 檔案 | 核對 |
|---|---|
| `db/011_collab_authority.sql` | CAS、租戶隔離、原子回執 |
| `db/012_collab_leases.sql` | 租約世代、拒絕舊租約、未知結果保留寫入意圖 |
| `db/013_collab_outbox.sql` | claim／重試／順序／持久 inbox |
| `db/014_collab_lease_certificate.sql` | 過期、撤銷、換代拒絕及原子寫入意圖 |
| `db/015_collab_audit_projection.sql` | 事件鏈、日誌與去重標記同交易 |

`backend/test/collab-authority.test.mjs` 會自行套用及重跑 SQL 並注入測試故障，只對可丟棄的 PostgreSQL fixture 執行，不可拿正式或共享資料庫當目標。以下是在 repo 根目錄的本機流程：

```sh
python scripts/build.py
python -m unittest discover -s tests -v
# 在測試終端注入 O2_TEST_PG_URL，僅指向可丟棄的本機 PostgreSQL 16。
node --test backend/test/collab-authority.test.mjs
npm --prefix backend test
```

測試結果必須明列 PostgreSQL 真多連線案例通過；`skipped` 或 PGlite 單連線 smoke 都不能取代。完整瀏覽器回歸以該提交的 Chromium CI 為準。

## C. 獨立 Staging 存在後

1. 套用 migration 後，跑 `node backend/scripts/cp01-verify.mjs`。在核對完 endpoint 的測試終端以安全管道注入 `O2_CP01_TARGET_URL`、`O2_CP01_EXPECTED_DB` 和 `O2_CP01_WORKER_ROLE`。程式只做資料庫唯讀交易，核對 002、011–015 涉及的既有日誌表、Collab 表和函式，及 Worker／PUBLIC 權限；失敗會回傳非零狀態。它不驗證 Neon 專案或分支，也不測試業務行為。
2. 以一個**獨立且可丟棄的 Staging 測試資料庫**重跑相同的多連線 fixture，保留測試摘要。有測試維護權不等於替 Worker 開權限。若 SQL 連線在配額、交易、角色政策等層面與本機不同，記錄差異及重試結果。不要把 DB fixture 當成 Worker E2E。
3. 在隔離的 Worker 上，核對部署版本與指定提交。對該 Worker 的 `GET /health` 確認預期版本、`database_verified: true` 及 `local_gateway_exposed: false`。若 `database_verified: false`，這次連線檢查不通過；詳細比較 Worker Secret 設定及測試角色，不擴權。健康檢查只驗證既有資料庫連線，不代表 Collab Runtime 啟用或內部 port 已路由。
4. 重查現有登入、Chat、WPS、Artifact、Markdown／Viewer 無回歸。只在隔離帳號下跑有寫入的功能。這階段沒有對外的 Collab 寫入端；不得為了測試而新增 HTTP／MCP、啟用 Runtime 或人工授權正式合併。沒有 Cloudflare＋Neon 實測證據就標記「待驗證」。

## D. 驗收紀錄

| 驗收證據 | 狀態與證據欄 |
|---|---|
| PR #58 確切提交、兩項 CI | SHA／Verify／Chromium： |
| 測試環境身份 | Worker 版本／Neon 分支／資料庫名稱： |
| 011–015 已套用、唯讀權限檢查 | 測試時間／退出碼／各布林欄位： |
| 真 PostgreSQL 多連線 CAS、隔離、冪等 | 通過／失敗／跳過，附案例： |
| 舊憑證拒絕、Outbox 去重、原子日誌鏈 | 通過／失敗／跳過，附案例： |
| Worker 健康與既有功能回歸 | 通過／失敗／待驗證；版本、未驗項目： |
| CP01 決議 | 只有上述必要項目通過、Runtime 保持關閉並核對未增權，才可簽核。 |

失敗就停在 V41，PR 保持草稿。合併與 V42 要等 CP01 實際通過、CI 通過以及後續合併指令。
