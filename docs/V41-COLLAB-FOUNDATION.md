# V41 候選｜Collab V5 第一階段
基準：V40 main `b8e1761c1774bc779cdf4b4db400c46bc3409850`，PR #57。規格來源：使用者上傳 Collab V4 PRD、V5 修正及 Factor、Markdown 碼轉圖追加需求。此為草稿 PR，不代表部署或完整 Collab 可用；不啟用新 SQL、正式 Agent 子程序或文件合併寫入。

## T01 核對
現有 Direct/Stream/Artifact 已在 Registry、Command Core、WPS、Chat Artifact Host 及 Stream Service 分離；仍有帳號級 Web Lock、Command Core busy、單 Agent Bridge claim、單 pending approval。現有 Artifact 使用加密 IndexedDB；PDF 使用分塊及驗證。掛載 MD DELETE 未驗證已要求的版本；Artifact 尚無 Task 所有權。Markdown 已包含數學與安全 SVG 白名單，未支援 Mermaid。PDF/Image Viewer 已有 ResizeObserver、縮放、記憶體限制及清理，無需重造。現有十二條規範來自《Cluster Architecture PRD v1.0》§11；依現有 V38 驗收文件逐項對照。

## 開源對照（只借鑑設計，未複製源碼）
- LangGraph pregel/main.py：blob 3bb83a09bcc68a16059c9279057b29723c19483c（MIT）；狀態與 checkpoint 分離。
- Temporal docs/architecture/README.md：fe736fd49b7f9386601b0f9d3f61e49432473782（MIT）；持久化流程與調度分離。
- etcd client/v3/concurrency/mutex.go：6898bbcec4144383b6370a229f266c6385ac4d22（Apache-2.0）；獨立租約與鎖定。Cluster 不引入 etcd。
- Git merge-ort.c：1383f7b256fbf451146a11050c2935ecabf9347d（Git repository license metadata NOASSERTION）；參考三方合併的分工，不複製其實作。
- restic internal/restic/blob.go：c19fb65927f645b4dc5b1bf72426f6b4587d645e（BSD-2-Clause）；內容引用與儲存位置分離。
- DOMPurify src/purify.ts：9e405265d0786f1e82f17a6748d76234ae260e87（Apache-2.0 repository metadata）；輸入不直接作為 DOM。未引入新 DOMPurify 依賴。
- TigerBeetle repo metadata（Apache-2.0）；未完成轉帳源碼審查。
- Mermaid npm 11.17.2（MIT）固定版本及 lockfile；沿用發行版瀏覽器 bundle，不從 CDN 載入。npm audit 報告 2 項 low（含 bundle 依賴 KaTeX advisory GHSA-238p-pmpm-9mq7）；無 moderate/high/critical，仍須後續持續監測，不能視為零漏洞。

## 本階段接線
- Fix：掛載 MD DELETE 在原始與最新 handle 內容驗證 SHA；Artifact chat draft ownerTask 持久化，拒絕跨 Task 與 legacy draft 的 AI 修改；手動 Web 修改撤銷 AI owner，匯出後 AI 草稿鎖定。已提交/可匯出讀取不擴張掛載權限。
- Factor：MainCore 七個預設和保守硬限制。WPS Registry、CLI、UI 命令樹、下載清單及 Command Core 真實接線；list/get/inspect/validate/set/reset。LocalStorage actor+device 範圍，Web Lock 序列化，revision CAS（可選 --if-revision），update audit 前置，owner local UI once consent；Chat/MCP 不可改設定。尚非全帳號跨端同步，AI Profile 及服務端配額交集要在 Scheduler 接線時完成。未驗證服務端權威前，runtimeEnabled:false。
- Domain：`modules/runtime/tree.mjs`、`modules/collab/{clearing,ledger,resource-coordinator}.mjs` 為純狀態轉換，測試 revision CAS、DAG、委派預算、slot 釋放、fencing、未知寫入隔離、資源祖先、交割消耗及來源 lineage。這些域模型不具有任何 OS/DB 寫入資格；必須先接可信儲存 CAS + outbox + 實際 Writer 最終檢查，才能啟用其他 CLI。清算目前只接受明確因果 CREATE/UPDATE/DELETE，同資源並行、MOVE、跨交易依賴與三方合併未解決，保守拒絕。
- Viewer：保留既有 Viewer；移除 PDF、Image 的固定桌面上限，Markdown padding 隨實際空間收縮，SVG 放寬受控節點/尺寸限制。Mermaid 使用 sandbox=allow-scripts（無 allow-same-origin）、CSP 禁止 connect/form/object、嚴格安全設定與 HTML label 關閉、禁止自訂 init/frontmatter；SVG 僅作隔離 img 使用，絕不直接插入父頁 DOM。可視區域優先、原始碼切換、有限隊列和 cache。未提供整套 SVG 匯出、精細縮放模式與所有 Mermaid 類型驗收。

## 測試與正式門檻
本 PR 只作第一階段草稿；T01/T02、T03-T06、T08-T09、T12-T14、T17-T19、T21-T23、T25-T30 依本文件列出的實際範圍部分實作，尚不得宣告全項驗收。T07/T10/T11/T15/T16/T20/T24 及未接線部分待後續。特別是 PostgreSQL 原子持久化、真實 Chat 子 Agent、Stream 隔離工作區、帳號級鎖細化、全通道 Overlay、寫入端 fencing、Journal、資源回收、服務端精確事件 outbox 皆為發布前阻擋項。禁止 merge execute 暴露及正式部署。

### 本地測試結果
- Node test：142 項，141 通過，1 跳過（未配置 PostgreSQL fixture），0 失敗。
- Python unittest：7 通過；Worker 與 Pages 建置通過。
- Chromium：markdown_mermaid_ui、markdown_svg_ui、markdown_viewer_ui、image_viewer_ui、pdf_viewer_ui、artifact_command_ui、artifact_chat_ui 通過（本機 Chromium npm 測試執行器；未使用正式模型或 Neon）。Chat 測試首次因測試 fixture 未列 factor asset 404，修正白名單並重新建置後通過。
- 未做正式環境、多裝置並行、跨帳號資料庫 CAS、500 MiB Stream、完整 320–2560 寬度矩陣或全 Mermaid 圖類驗收。GitHub CI 尚待執行。

## P0 接手：權威任務樹與交易式事件暫存

- `db/011_collab_authority.sql` 新增隔離的 `cluster_o2_collab` schema、任務樹快照與 append-only outbox。SQL 於同一交易比對版本、保存新狀態及寫入回執；重送以帳號、任務樹及操作 ID 辨識，不重複入列，換參數重用同 ID 則拒絕。資料庫取得鎖後再次檢查期限，並限定只能附加排隊任務，不能改寫先前的列或根權限。不同帳號即使使用相同任務樹 ID 也彼此獨立。
- `backend/src/collab-authority.mjs` 僅供可信 Worker 呼叫者注入已驗證帳號。現階段只可建立無執行權限的根及排入任務；不領取、不建立子代理程序、不執行工具、不存取掛載文件，亦不供 MCP／HTTP 呼叫。主程式未接線，`runtimeEnabled=false` 不變。Outbox 只存固定事件、識別碼、版本及用於冪等的意圖摘要，不存任務原文、提示詞、路徑或模型金鑰；當時尚無發送器；後續 013 已接入資料庫 inbox。
- 部署：本 SQL 自成一個交易，對現有 V40 schema 為附加項，暫不授權任何既有 Worker 角色。待明確批准後，先在 staging 用資料庫擁有者執行並確認 schema／函式權限；勿直接在 Neon 正式庫試跑。回退先停用呼叫者；若已有稽核或回執，不刪表，保留備查。未接線且空表的測試環境可由管理者在備份確認後清除隔離 schema。
- 驗收：CI 的 `O2_TEST_PG_URL` 走三條 PostgreSQL 連線測同版本競爭、帳號隔離、重送衝突及故意讓 outbox 寫入失敗時的回滾；本機若用 PGlite 只代表 SQL 實際執行及同一引擎回滾，不代替跨連線／正式 Neon 驗證。
- P0 下一步：權威租約和資源 fence、發送器與合併 journal、最終 writer 驗證與外部檔案衝突檢測。尚不得啟用 Collab Runtime 或合併寫入。

### P0 第二段：權威資源租約與寫入意圖

- `db/012_collab_leases.sql` 依賴 011，僅準備 staging 資料庫模型。用帳號 + 不透明資源 ID 串行化租約，綁定既有任務、資料庫時鐘、基準版本與單調世代。相同資源同時只能有一份有效租約；換手後舊世代不能續約、釋放或保留寫入。
- 寫入前檢查已觀測的版本是否仍等於租約建立時的版本；不一致直接拒絕。寫入意圖與鎖狀態在同一交易記錄，重送不會建立第二份；未確認的意圖即使過期也不會自動釋放，需後續合併日誌對帳。這不是檔案已寫入的回執。
- `backend/src/collab-leases.mjs` 只供後端測試與後續可信接線用，未接路由、MCP、瀏覽器檔案 API 或正式資料庫角色。以同一合成資源 ID 驗證不同 PostgreSQL 連線競爭、舊世代拒絕、版本衝突、意圖冪等及逾期不搶占。**尚未建立跨裝置的真實檔案身分映射，也未在實際檔案寫入瞬間驗證原檔。** 瀏覽器本機檔案不能假定有原子 CAS。
- 正式匯入需核准，順序 011 → 012。兩者皆不新增現有 Worker 權限；後續先完成可信資源映射、原始 RWXD 驗證、逐文件合併日誌及未知結果對帳，再考慮接實際 writer。已有回執切勿用刪表回退。

### P0 第三段：現有掛載檔案的最後驗證

- Direct 及其掛載 Markdown／PDF 別名、Stream、Markdown 寫入日誌共用掛載檔案查核：重新解析路徑，比對原本的瀏覽器原生檔案身分（不是檔名或檔案大小），按既有命令契約比對版本，在可見寫入前重新驗證 RWXD、掛載和工作階段。
- Stream 與自動 Markdown 會在「準備提交」日誌寫入後才最後核對原檔。確認原檔已變更時，不關閉寫入器、不發布，並保留已傳的片段。未明確得到關閉結果或寫後驗證失敗則保留未知狀態；後續新建暫存不會把新版未對帳日誌當成普通期限資料清掉。此保留不追溯先前已被清除的資料；暫存容量與對帳清理仍需完整合併流程。
- 此處強化的是既有**瀏覽器本機寫入**，不是讓 Collab Runtime 開始執行。資料庫權威租約和跨裝置檔案引用尚未接到 native `close()`；IndexedDB 和作業系統檔案也不是同一交易。現有瀏覽器 API 無法將版本比較和寫入做成原子 CAS，不承諾消除最後一瞬間的外部程式競態。
- CI Chromium 固定在 Ubuntu 24.04；前一回 `ubuntu-latest` 的 Ubuntu 26.04 runner 在安裝瀏覽器相依時遇到 Microsoft 套件庫 HTTP 403。若瀏覽器或建置階段未成功，後續測試不應再列成一串應用程式失敗；一旦建置完成，測試個別失敗不阻止其餘案例執行。

### P0 第四段：可靠 Outbox 至持久接收端（候選）

- 新增 `db/013_collab_outbox.sql`（依賴 011），把不可變 producer receipt 與 delivery state 分離。每帳號、每任務樹按 revision 尋找第一筆未交付事件，跨樹可並行；原子 claim、資料庫時間、30 秒 claim lease、單調 attempt、舊 claim 拒絕、上限 300 秒的指數退避，沒有永久丟棄事件。
- `backend/src/collab-outbox.mjs` 提供可信帳號範圍的有界 drain。將事件交付給 PostgreSQL 持久 inbox（唯一事件鍵與原始 receipt 外鍵）；寫入 inbox 與完成 delivery 同一交易，重送不重複建立，未知結果不得撤銷已完成交付。不是外部事件匯流排的 exactly-once 保證。
- 新增真實 PostgreSQL 多連線驗證：同事件競爭、租戶隔離、順序、重試、租約到期、舊 claim、重送及故障回滾；以最新 CI 為準。未新增 Worker 定時觸發、Unified Log 消費器或正式 Neon 角色，P0-09 仍待服務端接線及 staging 驗收。Runtime 保持停用，不開放文件合併。

### V41-03A｜Lease Certificate 基礎

- `db/014_collab_lease_certificate.sql`／`backend/src/collab-certificates.mjs`：由可信後端建立資料庫憑證引用。驗證必須符合已驗證帳號、任務樹、任務、資源、租約 ID 與世代；以資料庫時鐘拒絕過期或撤銷，最長 60 秒且不能超過租約、任務期限。相同世代重送不重開憑證，續租也不會悄悄延長已發出的憑證。
- 同資源鎖內驗證憑證並保留寫入意圖，避免把檢查與意圖拆成兩筆獨立交易。撤銷不會清除尚待對帳的寫入意圖。憑證只是資料庫引用，並非 bearer token，不授予 RWXD 或實際檔案寫入權。
- 本機 PostgreSQL 真實多連線覆蓋重複簽發、跨帳號／跨任務拒絕、撤銷、到期、換代與寫入意圖去重；無 HTTP／MCP 入口，不增現有資料庫角色。部署順序 011 → 012 → 013 → 014；正式 Neon 未部署，`runtimeEnabled=false`。
- Agent／Delegation／Submission／Settlement／Merge 不先偽造通用憑證；需要各自的可信生命週期與實際接線。CP01 仍需 V41-05 精確日誌鏈、Staging 驗收與本提交 CI。V42 不在此 PR 提前啟用。

### CP01 交接核對

| ID | 目前證據 |
|---|---|
| 41-01 | PostgreSQL CAS、租戶隔離及冪等已有多連線驗證 |
| 41-02 | 資料庫租約、世代及寫入意圖已驗證；實體 writer 仲裁在 V43 |
| 41-03 | Lease 引用與撤銷／過期拒絕已實作，其餘憑證類型不提前啟用 |
| 41-04 | 013 PostgreSQL inbox、重試與去重已有測試，不等於正式日誌發送 |
| 41-05 | 原子回執已具備；015 已接現有 Unified Log；部署型 Staging 待驗證 |
| 41-06 | MainCore 和本機 Factor CLI 已有實作；跨裝置同步不是本輪成果 |
| 41-07 | 011–015 已在本機 PostgreSQL 驗證；部署型 Staging 未做 |
| 41-08 | 前一提交的 V40 功能回歸 CI 通過；最新版以對應 CI 為準 |

正式檢查點仍為 **0／12**，不能以本機測試通過率代替整體完成率。前一提交 `61fc12a` 的 [CI](https://github.com/xcxc84584-prog/Cluster-New-o2/actions/runs/50716839493) 兩項皆通過，並不包含 014。


### V41-05｜Unified Log 與原子去重

- `db/015_collab_audit_projection.sql` 依賴統一日誌 002 與 Collab 011–014。內部消費端從已交付 inbox 取得不可變回執，按任務樹的 revision 投影至現有 System Log。日誌事件及其去重標記同一交易；失敗一起回滾，重送不產生第二個事件。每棵樹的根事件 ID 是精確鏈路／trace ID，子事件保留作業 UUID 及父 span。
- 日誌僅保留經驗證的 Actor、作業 UUID、發生時間、revision 及固定事件／任務標籤。任務/資源的自訂名稱、憑證、快照、提示詞和雜湊摘要不離開 Collab 儲存。需要詳細追溯時以既有 actor／作業 UUID 對應原始回執。
- 由可信側按帳號、受限批量呼叫，無 HTTP、MCP 或 Worker 排程，也不授予新角色；同帳號同時投影時可稍後再試，無需等待。尚無長期積量下的延遲測試；正式日誌保留政策若要清理事件，需先一起規劃 dedup 標記生命週期。
- 本機多連線覆蓋租戶隔離、兩個消費者、真實日誌鏈、重試及注入故障回滾。015 是本機／部署型 Staging 候選，尚未套用到正式 Neon。CP01 仍需部署型 Staging 與最終驗收；Runtime 保持停用。

- V41-07：見 [CP01 Staging 驗收包](V41-CP01-STAGING.md)；準備驗收材料不等於實際部署。
