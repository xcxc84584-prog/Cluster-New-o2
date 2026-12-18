# 登入日誌整合契約 v1

本階段依《Cluster 通用系統十二條標準規範》的 Task、Transmitter 與統一日誌契約建立基礎，並保留給 `cluster-log-v1.27` 的資料接點；**不把原型示範資料搬到正式 UI，也不公開日誌查詢**。

## 寫入流程

- 瀏覽器 Google 登入回呼，先驗證簽名 Flow Cookie、state、PKCE 與 Google ID Token。可信回呼以同一 `chain_run_id` 串起登入開始、分支、身分驗證、HTTP 回應及安全結果。依序由 `attributes.sequence` 還原；取消可出現 `CANCEL`，不捏造未執行的 Task。
- `log-contract.mjs` 是 Transmitter：僅組裝版本化結構資料、固定英文訊息與錯誤碼。`log-store.mjs` 是 PostgreSQL 寫入邊界。後續 Plugin 可採用同一欄位契約，不需讓 OAuth 知道搜尋、壓縮或封存。
- 成功登入使用單一 SQL statement 同時提交帳號、舊 Session 撤銷、新 Session 和事件批次；稽核寫入失敗不簽發 Session，也不留下半筆帳號或撤銷原本的有效 Session。
- 同一簽名 Flow 的重送用 `auth_runs.chain_run_id` 去重。Google 拒絕、有效 Flow 的無效回應與使用者取消寫入匿名終態。沒有可信 Flow 的雜訊、沒有返回網站的登入不儲存，以免成為匿名流量寫入工具。
- 只保存本系統帳號 UUID（成功登入才有）和必要機器欄位。**不記錄** Google 帳號識別 `sub`、名字、電郵、IP、OAuth code、state、Token、Cookie、Session digest、HTTP 敏感 query 或原始錯誤。無法取得的時間或因果欄位為 null 或省略。

## Google 回呼失敗定位

| error_code | attributes.failure_stage | 安全的次要診斷範例 |
| --- | --- | --- |
| `GOOGLE_TOKEN_EXCHANGE_FAILED` | `token_exchange` | `invalid_client`、`invalid_grant`、`timeout`、`http_rejected` 或 `redirect_blocked` |
| `GOOGLE_ID_TOKEN_VERIFICATION_FAILED` | `id_token_verification` | `missing_token`、`claim_invalid`、`nonce_mismatch`、`signature_invalid` 或 `signing_key_unavailable` |

以 `CHAIN_END` 查每次登入的終態；相同錯誤碼、`failure_stage` 和白名單內的 `failure_reason` 也會附在 `TASK_END`、`REQUEST_END`。既有 `GOOGLE_IDENTITY_REJECTED` 資料不能回溯分類。不需要新資料庫遷移。換碼不跟隨 HTTP 重新導向；任何 3xx 記為 `redirect_blocked`，不記 Location。瀏覽器只收到同一個一般錯誤，不會看到診斷欄位。日誌不保存 Google 原始回應、`error_description`、錯誤堆疊、授權碼或 Token。

## 之後接 V1.27 LOG UI

資料庫保留 `occurred_at`、`event_id`、`chain_run_id` 和類別／Plugin 索引。後續操作以授權查詢層分離後台與使用者檢視，採時間範圍、游標分頁、按需展開事件鏈，映射 V1.27 的 TIME、HTTP、USER ID、Category、Plugin、Task、Error Code、Chain Run ID。現在 Worker 只可新增事件，不可讀、改或刪事件；將來另建唯讀角色和經授權的投影，不向公開前端提供原始稽核庫。留存、封存壓縮、匯出和管理權限留待下一階段，不宣稱已完成。

## 資料庫驗收與上線順序

先做 `001_google.sql`，再做 `002_google_audit.sql`。必須先有 append-only 稽核遷移，健康檢查才會宣告可用。驗收包含：流程去重、使用者取消、敏感內容不落庫、稽核角色不可讀寫既有事件、故障注入時資料完全回滾。真實 Google 瀏覽器登入仍須配置有效 OAuth Client、Worker Secrets 並通過全鏈驗收。

另有 Chromium HTTPS 端對端測試，從 V13 按下 Google 登入到本機模擬的 Google 授權回呼、工作區及登出；正式 Google 仍需另外驗收。
