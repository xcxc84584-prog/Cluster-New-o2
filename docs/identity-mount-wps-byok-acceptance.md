# Identity、Mount、WPS 與 Module BYOK 驗收紀錄

本次使用 GitHub `main` 的 `598a852afe1d04af3b161629c41f3fee2c38a7f1`（2026-12-27）。Database Plugin 原始碼要求 DB01 v5、DB02 v15、DB03 v5。這些是原始碼預期版本，正式部署的 Worker、Pages、旗標與 schema 尚未核實。

## 已接通的入口

- Extension Bridge 的 `handleBridgeCall` 從可信 runtime 加入 actor、模組 ID、安裝版本與授權 revision，交由現有 API Registry 進行 grant 和 policy 檢查。
- `ui/workspace.js` 延遲載入 `createExtensionAiService`，透過同一個登入帳戶的 `chatRequest` 向 Worker 提交純文字 Web 任務。舊版 `roomId` 只用作 Host 重送命名空間。實際任務房間由 Host 分配。
- `chat-api.mjs` 驗證請求來源與 Session 後，使用既有任務 Repository 和 Runtime。結果由事件游標讀取，缺少用量事件以 `null` 表示。API 目前在同一個 Host 生命週期內管理任務綁定，重載後的持久恢復仍待實作。
- 管理員 `provider-list` 和 `provider-detail` 透過現有 Chat Repository 讀取 DB02 已落地的成功及錯誤計數。v14 SQL 把無延遲資料寫成零，此次先保留原本的延遲欄位，待可信取樣上線後再進行跨 isolate 延遲投影。

## DB00 查核起點

`db/001_google.sql`、`db/002_google_audit.sql`、`db/004_visitor_device.sql`、`db/005_agent_session.sql`、`db/006_mcp_oauth.sql` 與 `db/007_agent_devices.sql` 定義現行身份及授權資料。入口包括 `backend/src/index.mjs` 的 `sessionAction`、`backend/src/google-store.mjs`、`backend/src/plugins/visitor/task.mjs` 及 `backend/src/agent-store.mjs`。Collab runtime 仍透過 `cluster_o2_agent.owner_active` 驗證擁有者，此依賴也應納入未來切換演練。

## WPS 執行路徑核對

| 入口 | 呼叫鏈與本地依賴 | 判定 |
| --- | --- | --- |
| Chat | `ui/workspace.js` 的 `tool`／`authorizeArtifact` → `createPermissionWorkspace` → `createCommandCore`。以現行 Session 驗證 actor。 | 保留共用 Core。移除支援呼叫時掛載視圖的依賴。 |
| Extension | Sandbox → `handleBridgeCall` → Registry grant／policy → `executeWps`。供應 Host 驗證 actor，記錄模組及操作來源。 | 保留 Registry 及沙箱邊界。 |
| MCP | Worker 排隊 → `createAgentBridge` 領取 → 同一 Command Core。瀏覽器仍持有 Web Locks、請求與 native Handle，重整後由既有 channel 恢復。 | 保留領取與授權。所有頁面關閉後的獨立宿主尚未接入。 |
| Web CLI | `mountWpsPanel` 透過已初始化的 Core 執行；管理頁的語言、搜尋與展開狀態留在 UI。 | 面板可以卸載，Host 與原生授權對話框由帳戶生命週期管理。 |
| Mount／Stream | `openMountStorage` 以 actor 和 resource ID 讀取單一 Handle、核對 revision，再交給 `createWps`。`transfer` 保留既有 IndexedDB staging、版本及提交驗證。 | 保留 Native FS 和 RWXD 二道授權。持久資料目前僅在本機瀏覽器可讀。 |
| Cloud Chat Runtime | 既有 DB02 lease／任務事件可支援符合能力的文字生成。Cloudflare Chat Agent 仍須以 `CHAT_FOREGROUND_REQUIRED` 拒絕未接通的 WPS 工具路徑。 | 需要獨立授權的可攜式工作區、儲存和執行器。 |

`wps direct system status` 由目前執行的瀏覽器 Host 回報 `BROWSER_LOCAL`、`LOCAL_FIRST` 及 `durable: false`。這個欄位描述執行 Host。原始檔案權限、工作區存續和雲端候選各有其他驗證條件。

本輪再次比對兩份附件和先前附件的 SHA-256，兩份內容均一致。Extension AI 多文件的 20 MiB 本機搜尋與雲端摘錄驗收另見 [文件接口](extension-ai-documents.md)。

## 逐項驗收

「部分完成」表示有原始碼、核對結果或本地測試，但尚未滿足該項全部驗收條件。「未驗收」表示本輪尚無可採計的驗收證據。

| PRD | 項目 | 狀態 | 證據及缺口 |
| --- | --- | --- | --- |
| 001 | 鎖定當前代碼與部署基準 | 部分完成 | 已核對 GitHub main 和本地實作基準、原始碼預期 schema。正式部署版本待核對。 |
| 002 | 角色及模組依賴圖 | 部分完成 | 下方記錄 Extension 任務、Chat API 與相關服務依賴。完整角色圖待補。 |
| 003 | DB00 依賴與 SQL 間接引用 | 部分完成 | 已定位 Google 帳戶／Session、訪客、Agent 與 MCP 的 DB00 入口。SQL 間接依賴、ACL 和 cron 尚待核對。 |
| 004 | 現有 Extension AI mAPI 端到端基線 | 部分完成 | Chromium 測試覆蓋實際 sandbox 至 Chat HTTP 請求；後端整合測試覆蓋 Registry 到 Chat route 與執行器，使用模擬供應商。單一測試串接全鏈仍待驗收。 |
| 005 | 統一標籤及錯誤分級 | 部分完成 | 沿用既有 Chat transport 的結構化錯誤，新增 Host 拒絕碼。完整分級待驗收。 |
| 006 | 統一 Trace、因果及操作識別 | 部分完成 | Host 生成 UUID，重送同一 idempotency key 沿用原有識別。跨 Log 因果未驗收。 |
| 007 | 安全日誌白名單 | 未驗收 | 待逐項核對。 |
| 008 | 日誌與效能採樣基準 | 未驗收 | 待逐項核對。 |
| 009 | 已完成／未完成能力清單 | 未驗收 | 待逐項核對。 |
| 010 | 重複功能與 I/O 消除基線 | 部分完成 | Mount Registry 的 capability 路徑改為 actor／resource 的單筆 IndexedDB 讀取。測試核對無枚舉、原有 Handle、版本更替及移除。其餘 I/O 候選待量測。 |
| 011 | 維持一個 Extension API Registry | 部分完成 | 沿用 Extension API Registry 更新任務接口。Identity／Mount／WPS 的完整整合待實作。 |
| 012 | sAPI/mAPI/Internal 明確劃分 | 未驗收 | 待逐項核對。 |
| 013 | actor-scoped 共用服務宿主 | 部分完成 | actor-scoped AI 和命令服務透過 workspace 的 lazy import 初始化。命令服務不依賴管理面板，跨執行環境的恢復待完成。 |
| 014 | 修復 Extension→Chat HTTP 入口 | 部分完成 | Extension 經既有 chatRequest 注入可信 actor，Host 生成 UUID，Chromium 請求測試及後端整合測試通過。 |
| 015 | Module 身份及有效授權上下文 | 部分完成 | 目前 Host 根據模組 ID、版本與授權 revision 隔離任務。Worker 端可信 module principal 與 reinstall 撤銷未實作。 |
| 016 | 獨立模組 workspace 與 responseTarget | 部分完成 | 每個任務使用 Host 生成的獨立 room ID，避免寫入一般聊天房間。持久 workspace 和 exact-room 授權待實作。 |
| 017 | 統一授權、宣告與實際 capability | 部分完成 | Registry 不再只以 QUERY 觸發同意：requiresConsent 獨立強制，即使 AUTO 亦須明確同意。模組 grant、schema、internalOnly、provider 狀態、revision 持續校驗。模組 room scope 尚待接通。 |
| 018 | 任務 mAPI 版本與輸入驗證 | 部分完成 | 驗證純文字及傳輸大小，辨識未綁定的 modelProfileRef。完整 scope/runtimePolicy/responseTarget 待實作。 |
| 019 | 修正 status/result/cancel/usage 假接線 | 部分完成 | 已接上狀態、結果事件、用量、取消和 Web 目錄，使用模擬供應商測試。帳單 ledger 和完整 ACTIVE 覆蓋待實作。 |
| 020 | API 清單／多語與可用性一致 | 部分完成 | 已更新 Registry 使用量的六語說明及 schema。測試用實際頭less Module 待加入。 |
| 021 | Cluster principal 與 Provider account 分離 | 未驗收 | 待逐項核對。 |
| 022 | Google OAuth Adapter | 未驗收 | 待逐項核對。 |
| 023 | 通用 Session sAPI | 未驗收 | 待逐項核對。 |
| 024 | Visitor 身份與裝置關聯 | 未驗收 | 待逐項核對。 |
| 025 | MCP OAuth 共用身份而保持協議 | 未驗收 | 待逐項核對。 |
| 026 | 身份、權限、掛載生命週期一致 | 部分完成 | 同源同帳戶跨分頁登出同步關閉 Chat、Extension、掛載及 WPS Host。跨裝置撤銷事件待實作。 |
| 027 | DB00 範圍與目標 DB 分類 | 未驗收 | 待逐項核對。 |
| 028 | 可演練的增量遷移計畫 | 未驗收 | 待逐項核對。 |
| 029 | 切換、原子一致性與回滾 | 未驗收 | 待逐項核對。 |
| 030 | 身份功能正式回歸 | 部分完成 | 既有 Google Session／MCP 流程已納入回歸；身份切換及遷移尚未開始。 |
| 031 | Mount Service 最小封裝 | 未驗收 | 待逐項核對。 |
| 032 | Resource ID 與 Handle adapter 分離 | 未驗收 | 待逐項核對。 |
| 033 | 多維 Mount 可用性 | 未驗收 | 待逐項核對。 |
| 034 | Handle 版本與並發恢復 | 未驗收 | 待逐項核對。 |
| 035 | Native picker 與使用者授權 | 未驗收 | 待逐項核對。 |
| 036 | 啟用 Mount mAPI reserved 入口 | 未驗收 | 待逐項核對。 |
| 037 | 檔案流式讀寫與一致性 | 未驗收 | 待逐項核對。 |
| 038 | 多視窗共享與 Mount 狀態記憶 | 未驗收 | 待逐項核對。 |
| 039 | Cloud 資源依賴宣告 | 未驗收 | 待逐項核對。 |
| 040 | Mount 回歸與效能測試 | 未驗收 | 待逐項核對。 |
| 041 | Command Service 與 UI 脫鉤 | 部分完成 | 瀏覽器 Command Core 與 WPS、Permission、LPS 視圖分離，Chat 和 MCP 可在無面板時使用同一 Core。獨立宿主驗證待完成。 |
| 042 | 保留原 WPS Direct/Stream/Collab/MCP | 未驗收 | 待逐項核對。 |
| 043 | 命令上下文及可控工作區 | 部分完成 | Extension 的可信 actor、模組、grant revision 及操作 ID 傳入 WPS audit。跨宿主任務 workspace 尚未提供。 |
| 044 | 並行、衝突與受控調度 | 未驗收 | 待逐項核對。 |
| 045 | 統一 Permission Service | 部分完成 | CommandCore 共用 policy，WPS Direct/Stream 一般操作與本地 MindMap note scope 使用可信快照；已授權一般 mAPI 使用同 actor/revision。LPS 獨立政策、需要同意及未具模組 room grants 的 Chat API 保持原控制。其他入口及跨宿主待實作。 |
| 046 | 完全權限模式語義 | 部分完成 | ON 可略過一般 WPS DENY/QUERY 與 RWXD，不變更原規則；仍保留 Native FS、owner-only、非委派 consent、scope、資源上限。Node 實際讀寫、拒絕及回復測試通過；其他安全邊界待逐項驗收。 |
| 047 | 使用者開關、policy revision 與撤銷 | 部分完成 | 可信設定 UI、actor-scoped policy revision、與命令共用 Web Lock、跨分頁 storage 同步。已執行操作不假裝撤銷；Node 測試驗證 stale revision 拒絕及中途撤銷阻止 commit。實機瀏覽器待 CI。 |
| 048 | 右上設定 UI 齒輪及長橢圓開關 | 部分完成 | 已在原語言、色盤與登出之間新增六語 switch、著色盤及 reduced-motion；啟用需明確使用者確認。已新增 Chromium DOM/點擊回歸，當前本機 Chromium binary 缺失，待 CI 驗。 |
| 049 | WPS Log、命令回報、原生執行邊界 | 部分完成 | 原 audit 保留且增加 FULL_PERMISSION_UPDATED；瀏覽器 native grant、scope 與 commit guard 維持。完整 EC/SECURITY/PERF 與跨宿主故障矩陣待驗。 |
| 050 | WPS／權限端到端相容性 | 部分完成 | 既有 WPS 與 MCP 回歸及完全權限切換 Node 測試通過。真實 UI/其他入口、Cloud Workspace 尚待驗。 |
| 051 | Module BYOK 契約與模型身份 | 未驗收 | 待逐項核對。 |
| 052 | 移除強制 Web 並提供可驗證的模型路由 | 部分完成 | 修復 Web modelId 被忽略，明確模型與 Worker 配置不符即 MODEL_MISMATCH，未接通 Module BYOK 仍明確拒絕。無額外每次 quota 查詢。 |
| 053 | Module-specific credential enrollment | 未驗收 | 待逐項核對。 |
| 054 | Credential Vault 與 scope／版本約束 | 未驗收 | 待逐項核對。 |
| 055 | 使用、輪換、撤銷、卸載 | 未驗收 | 待逐項核對。 |
| 056 | Provider／Endpoint 安全綁定 | 未驗收 | 待逐項核對。 |
| 057 | Model Provider sAPI 共用 | 未驗收 | 待逐項核對。 |
| 058 | 模型能力驗證與 Preflight | 未驗收 | 待逐項核對。 |
| 059 | 費用授權與分離計量 | 未驗收 | 待逐項核對。 |
| 060 | Module BYOK 真實最小驗收模組 | 未驗收 | 待逐項核對。 |
| 061 | 抽出通用 Task Execution Service | 未驗收 | 待逐項核對。 |
| 062 | 統一 task request normalization 與 policy snapshot | 未驗收 | 待逐項核對。 |
| 063 | 通用 submit/dispatch／非阻塞 | 未驗收 | 待逐項核對。 |
| 064 | 保留工具調用、Source Scope 與能力限制 | 未驗收 | 待逐項核對。 |
| 065 | Task 所有權與 actor/module 事件讀取 | 部分完成 | Host 驗證本地 assignment，Worker 驗證帳戶與 room。跨重啟的 Worker 模組所有權待實作。 |
| 066 | 共享 exact Token meter、預算與未知 | 未驗收 | 待逐項核對。 |
| 067 | 模組帳單與歷史審計 | 未驗收 | 待逐項核對。 |
| 068 | Durable event buffer 與結果提交 | 部分完成 | 復用現有持久事件並驗證頁面完整性，結果大小有上限。模組持久結果提交待實作。 |
| 069 | 顯式 pause/resume/cancel/injection 合同 | 部分完成 | 取消經授權綁定房間執行，區分 CANCELLING 和 CANCELLED，並保留已提交任務的配額。其他未支援控制回明確錯誤，完整控制指令待實作。 |
| 070 | 回應層統一與串接任務 | 未驗收 | 待逐項核對。 |
| 071 | Runtime Dispatcher 單一契約 | 未驗收 | 待逐項核對。 |
| 072 | Local First 執行與頁面／模組生命周期脫鉤 | 部分完成 | Chat／MCP 本機命令不需要 WPS 面板。瀏覽器程序結束後的獨立執行尚未接通。 |
| 073 | 以能力與 lease 判斷 Local 可用性 | 未驗收 | 待逐項核對。 |
| 074 | 必要 snapshot 及 checkpoint 最小保存 | 未驗收 | 待逐項核對。 |
| 075 | Single active execution authority | 未驗收 | 待逐項核對。 |
| 076 | 伺服器端按需持有串流 | 未驗收 | 待逐項核對。 |
| 077 | 雲端安全接管與 retry 邊界 | 未驗收 | 待逐項核對。 |
| 078 | 本地資源 WAITING_RESOURCE 與恢復 | 未驗收 | 待逐項核對。 |
| 079 | 節流、恢復及動態 heartbeat | 未驗收 | 待逐項核對。 |
| 080 | Local/Cloud 真實驗收及備援邊界 | 未驗收 | 待逐項核對。 |
| 081 | 註冊 Provider／Service catalogue | 部分完成 | 新增 Google OAuth、Browser Native FS/IndexedDB/Web Locks/WPS、Cluster Database Gateway/DB02 服務註冊；未知觀測不造值、Workers AI 未接通不宣稱可用。完整 adapter/service capability 待驗。 |
| 082 | PR135 空值根因與端到端接線 | 部分完成 | Provider list/detail 接既有 DB02 持久計數。尚未建立所有實際成功、失敗、背景觀測及可信延遲計量。 |
| 083 | Log 為唯一原始觀測資料 | 未驗收 | 待逐項核對。 |
| 084 | 增量 Observation Aggregator | 未驗收 | 待逐項核對。 |
| 085 | 可解釋統計口徑 | 未驗收 | 待逐項核對。 |
| 086 | Latency、RPS、Usage 及狀態計算 | 未驗收 | 待逐項核對。 |
| 087 | 管理頁 /database UI 接線 | 部分完成 | 沿 /database Provider/Parameter 授權入口新增實際服務與唯讀參數，測試真實 Worker API；正式 UI 待驗。 |
| 088 | 統一參數 Registry 實際生效 | 部分完成 | 12 個唯讀實值參數直接引用既有 MainCore/命令契約。chat.ai.bg_task_retention_ms 接入 Worker cron 權威配置；讀取失敗保守延長保留期不提前 purge。其他可調參數待驗。 |
| 089 | Log 保存／採樣／資源預算 | 部分完成 | 移除重複 DB02 Chat scheduled sweep；配置失敗仍嘗試清理安全終態，保留原本既有 scheduler/state flags。完整事件聚合、保留策略待驗。 |
| 090 | 觀測驗收：真實調用至管理頁 | 未驗收 | 待逐項核對。 |
| 091 | 低資源裝置與按需載入 | 未驗收 | 待逐項核對。 |
| 092 | 演算法及重複請求優化 | 未驗收 | 待逐項核對。 |
| 093 | 並行、公平性、背壓及資源限制 | 未驗收 | 待逐項核對。 |
| 094 | 免費額度與可承受任務量 | 未驗收 | 待逐項核對。 |
| 095 | 真實資源成本比較 | 未驗收 | 待逐項核對。 |
| 096 | 安全／租戶／供應商故障矩陣 | 部分完成 | 已測模組／grant 隔離、原生文件與掛載撤銷邊界。完整租戶、付費 Provider 及故障矩陣待驗證。 |
| 097 | 跨功能回歸與真實 UI 驗收 | 部分完成 | 已執行 Chat／Extension／Mount／WPS／MCP 定向回歸。Chromium 另涵蓋重整後無 WPS UI 的 Chat 與 MCP 授權。完整瀏覽器驗收待完成。 |
| 098 | DB 遷移與 rollback package | 未驗收 | 待逐項核對。 |
| 099 | 十二條規範與 100 項驗收對照 | 部分完成 | 本表收錄兩份附件合計 125 項。部分項目待核對或缺少足以計為驗收的證據。 |
| 100 | 完整交付、CI、發布與正式驗證 | 部分完成 | 已在獨立實作分支工作，本地建置、Chromium 與 PostgreSQL 16 的定向回歸通過。GitHub CI 與生產驗證另行記錄。 |

### WPS Runtime V2

| PRD | 項目 | 狀態 | 證據及缺口 |
| --- | --- | --- | --- |
| 101 | 依賴盤點及真實重現 | 部分完成 | 已核對瀏覽器、Registry、Stream、Collab、MCP 與雲端文字執行邊界。Chromium 重新整理後未掛載面板，仍經既有授權讀取原生測試文件。所有頁面關閉的獨立執行待驗。 |
| 102 | Command Service 無 UI 初始化 | 部分完成 | Core／Gateway 先於視圖初始化。Web CLI、Chat 與 MCP 共享同一 Core、Parser 和授權對話框。獨立非瀏覽器宿主待驗。 |
| 103 | Workspace Identity 與 Lifecycle | 未驗收 | 既有 Mount 有 actor 和 resource ID。跨任務和執行環境的 durable Workspace 尚未建立。 |
| 104 | 通用 Resource Resolver 與 Adapter | 部分完成 | 原生 Mount Resolver 已用 scoped 單筆讀取隱藏 Handle，延用 WPS 的版本與 RWXD 驗證。Cloud／獨立 Host Adapter 待接入。 |
| 105 | Capability Registry 與 Runtime 可行性 | 部分完成 | 系統狀態回報實際瀏覽器執行位置。獨立 Host／雲端命令的能力發現及可行性檢查待實作。 |
| 106 | Workspace Manifest 與最小化快照 | 未驗收 | 現有 Extension 文件摘錄有獨立預覽及許可。WPS workspace manifest 和可攜式快照待實作。 |
| 107 | 增量 Snapshot 及 Content-addressed Chunks | 未驗收 | Stream 已驗證本地分塊雜湊。跨執行環境的增量快照待實作。 |
| 108 | 持久化 Binary Storage 與節流 | 未驗收 | 既有 Stream 提供本地持久 staging 與上限。雲端 Binary Storage 尚未接入。 |
| 109 | 持久化 Overlay 與變更日誌 | 未驗收 | 原有 Markdown／Collab 有局部 journal。可攜式 Workspace overlay 和變更提交待實作。 |
| 110 | 加密、存儲保留與回收 | 未驗收 | 持久工作區加密、回收及保留期仍依賴工作區和遠端儲存。 |
| 111 | 獨立宿主執行協定 | 未驗收 | MCP 既有瀏覽器領取協議已回歸。獨立 Host 的原生 WPS 執行協議尚未接入。 |
| 112 | Cloud WPS Direct 真實執行 | 未驗收 | Cloud Chat 背景執行未配置 WPS Direct 能力。 |
| 113 | Cloud WPS Stream 真實執行 | 未驗收 | Stream local staging 有實作，Cloud Stream 的同一 Workspace 提交尚未接通。 |
| 114 | Cloud Collab／Artifact 與 WPS 工具相容 | 未驗收 | 保持現有 Collab／Artifact 路徑；Cloud Workspace 能力待接入及驗證。 |
| 115 | 共用 Agent Core 多輪 WPS 迴圈 | 未驗收 | 瀏覽器仍可完成 Chat WPS 工具輪次。閉頁後的背景 WPS 工具迴圈未接通。 |
| 116 | Local First 自適應路由與資源預檢 | 部分完成 | 瀏覽器優先處理授權原生資料。Extension 文件外送須先確認摘錄。跨宿主接管和快照路由未實作。 |
| 117 | Durable Command Queue 和原子執行權 | 未驗收 | 延用 DB02 AI task lease 及 MCP 領取，統一 WPS durable command cursor 與原子收據尚待實作。 |
| 118 | Checkpoint、未知結果、取消與重播 | 部分完成 | 背景取消 API 使用 DB02 收據區分受理和終態，保留已提交的配額。跨宿主 WPS checkpoint 和故障注入待驗。 |
| 119 | 原始本機資源回寫與衝突處理 | 未驗收 | 既有本機寫回保留版本校驗。Cloud overlay 回寫尚未建立。 |
| 120 | 安全邊界、同意撤銷及責任分離 | 部分完成 | 既有 Native FS、RWXD、Session 授權與 Extension 摘錄確認均保留。跨宿主、Cloud Workspace 租戶及撤銷待驗。 |
| 121 | 統一事件、查詢與回應層 | 部分完成 | WPS 日誌記錄可信 Extension 模組、授權 revision 和來源操作 ID。Workspace／lease 的統一事件待整合。 |
| 122 | MainCore/Parameter Registry 資源策略 | 部分完成 | 文件 20 MiB、本地分塊及雲端摘錄有上限，沿用既有規則。完整 Workspace 容量和成本未量測。 |
| 123 | 最小化 UI 與使用者控制 | 部分完成 | 使用共同 WPS 授權介面與既有多語設定；狀態可回報本機 Runtime。工作區等待、接管及結果頁待接入。 |
| 124 | 端到端及故障注入 | 部分完成 | 本地 Chromium 驗證 WPS 無面板與既有 OAuth/MCP 路徑；閉頁的持久工作區、主機接管及真實付費模型待驗。 |
| 125 | 遷移、發行、部署及 CI | 部分完成 | 變更提交於 PR #139 的既有分支。未執行生產環境 DB 遷移、部署及關頁驗收。 |
