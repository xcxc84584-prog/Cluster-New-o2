# 參數治理與自主觀測

基線為 `main` 的 `961b195`。本次沿用管理員會話、Provider／Parameter Registry、Database Gateway 和系統日誌。DB00 在管理頁歸為有狀態，現有連線、資料、權限、路由與 DB01–03 角色沿用部署設定。

## 原始碼盤點

| 路徑 | 運行設定及供應商 | 管理與觀測 |
| --- | --- | --- |
| 身分、會話、授權及日誌 | `google-oauth.mjs` 連 Google OAuth 與 JWKS。`google-store.mjs` 連 Neon DB00，包含登入、日誌、LPS 和既有狀態資料。 | Google OAuth 沿用登入鏈日誌。DB00 共用查詢口記錄標量樣本，系統稽核寫入排除於統計。管理員密碼、OAuth Secret、資料庫 URL 和簽署金鑰留在部署綁定。 |
| 資料庫插件 | DB01 資源面，DB02 參數、Chat、狀態、快取及索引，DB03 同步目標。部署值分散在 registry、adaptive、data-plane、state-plane、scheduler 和 sync。 | 既有 Gateway 提供節點配置及識別驗證。新增的額度參數直接讀取運行中使用的策略解析器。DB01–03 共用查詢介面上的業務樣本有查詢級延遲與大小。 |
| Chat／AI | `chat-api.mjs`、`ai-model-provider.mjs` 使用 OpenAI 或 Cloudflare AI Gateway。`ai-runtime-provider.mjs` 使用 Cloudflare Durable Object 與選用 Cloud Run。 | 已有 Chat DB02 計數、執行與保留設定。Cloudflare 與 Cloud Run 派送驗證後才記成功。Cloud Run 另有獨立 `/health` 能力。Workers AI 的選用介面在目錄保持停用。 |
| 原生搜尋及影像 | `modules/web/providers.mjs`、`modules/web/native-search.mjs` 分流 OpenAI、Anthropic、Gemini。`modules/imagine/adapter.mjs` 使用 OpenAI 影像。 | 系統部署的 Anthropic 與 Gemini 網路搜尋補入目錄。影像、原生搜尋及私人 BYOK 目前沒有統一的能力觀測。私人端點、金鑰及本機資料不進全域目錄。 |
| 本機、WPS、LPS、Viewer 及 Extension | 參數來源包括 `modules/core/ai-main-core.mjs` 與 `modules/command-core/registry.mjs`。外部連線包括採用個別授權的 LPS Relay 與 MCP Client Metadata。 | 沿用既有安全上限、心跳、配對、串流與檢視器參數。瀏覽器及 Windows 執行狀態依授權端回報。任意終端註冊、用戶端端點和第三方 Metadata 不列為系統部署綁定。 |

回歸查核確認十個 Chat 可寫欄位都有運行端讀取點。DB 執行的硬上限、啟用旗標及既有固定安全界限以唯讀方式呈現。DB 插件在執行策略讀到無效併發或重試設定時沿用既有預設值。探測額度解析失敗時，頁面顯示 `INVALID` 並停用探測。Deployment binding 名稱可出現在管理目錄，值由執行端保存。

## 資料流與取樣

- 業務路徑經既有 SQL adapter 或 runtime dispatch 後，保留長度、耗時、成功與分類等標量。各 Worker 分別保留最近 512 筆 SQL 及 512 筆供應商樣本。現有 provider DB02 計數仍獨立查詢，與 Worker 樣本不相加。
- DB 輸入與輸出量以 UTF-8 JSON 估算，涵蓋 SQL 與參數或回傳列。每側最多走訪 512 個值、8 層與 8 KiB，超限時該側維持未知。回應包含量測樣本數與請求總數，避免把部分覆蓋誤讀為總流量。這項估算與 Neon HTTP 線上傳輸量有不同口徑。
- 管理員開啟資料庫頁時，先讀現有目錄及統計，再嘗試一次按需探測。近期全部成功的被動樣本可省略探測。每個 Worker 最多每十秒發出一次自動探測，健康樣本保留 60 秒，失敗樣本退避 120 秒。既有自適應期限以先前成功探測的延遲分布、樣本數和最近結果為依據。
- 既有手動 Probe 在檢查連線與適用的節點身分後，加測 `pg_database_size(current_database())`。權限不足、超時或缺少觀測時維持未知。時間序列記錄實際成功取得的容量樣本。
- 供應商頁僅針對已配置的 Cloud Run 呼叫既有 `/health`。近期成功派送可以省略探測。健康回應和派送獨立記錄，探測解析最近樣本來限制期限，失敗會退避。頁面離開時取消請求。
- 每次完成的 DB Probe 經既有日誌入口寫入 `DATABASE_PROBE`，可依 `Plugin=database`、`Task=database.probe.<節點>` 或 `Trace ID` 查詢。欄位包含可信的 DB／節點／供應商 ID、期間、探測來源和 schema 狀態。稽核失敗保留探測回應。被動查詢不為每次業務操作補寫資料庫日誌。

## PRD 驗收清單

| PRD | 狀態 | 對應實作與後續 |
| --- | --- | --- |
| 01 | 部分 | 盤點伺服器綁定、Chat 生效點、共用安全上限；瀏覽器、工具鏈與其餘模組內嵌常數需要逐一比對。 |
| 02 | 部分 | 補入 DB 期限、併發、重試、佇列、批次、排程及原生搜尋部署配置；其餘有治理價值的參數待逐項註冊。 |
| 03 | 部分 | 核對 Chat 的可寫設定與讀取點；全倉庫重複及失效設定待盤點。 |
| 04 | 部分 | 既有 Registry 繼續保護敏感項目，新增部署設定為唯讀；其餘模組分類與機密表面仍需稽核。 |
| 05 | 部分 | 使用有效 DB 策略與探測設定，並顯示無效探測額度；其餘配置需呈現缺失、回退或未生效原因。 |
| 06 | 部分 | 補入 DB00 Neon、Anthropic 與 Gemini；影像與其他外部調用完整清冊待補。 |
| 07 | 部分 | 登記 Neon HTTP、原生搜尋協議及 Cloud Run 健康能力；各能力依賴仍需逐一盤點。 |
| 08 | 部分 | 已辨識 Chat/Web/Imagine 的實際發送路徑；完整共用封裝及旁路稽核待補。 |
| 09 | 部分 | 新增綁定名稱、DB 探測標籤及原生搜尋旗標關聯；其餘供應商未建立配置與日誌對照。 |
| 10 | 部分 | 查核系統事件、DB00 寫入、管理頁檢索；用戶日誌及部署傳輸異常待完整驗證。 |
| 11 | 部分 | DB Probe 具標量欄位，業務取樣具延遲與流量；完整欄位仍未進入所有持久化日誌。 |
| 12 | 待補 | 保留既有 OAuth／Chat trace 鏈與 DB Probe 識別，尚未統一跨模組追蹤。 |
| 13 | 部分 | 使用既有 Plugin、Task、Trace ID 和期間查詢，資料庫沿用管理頁圖表；尚未新增 DB／Provider 整體標籤及跨模組圖表。 |
| 14 | 部分 | 標量樣本不含憑證，稽核寫入避開 SQL 取樣；Worker 樣本可被淘汰，跨 Worker 去重及漏記統計待補。 |
| 15 | 完成 | DB00 只加入管理快照、圖表選項與狀態分類，啟動 Registry 和資料路由維持原有模式。 |
| 16 | 部分 | 分開呈現節點註冊、配置、lifecycle、schema 與健康樣本；各節點的業務啟用狀態仍需逐項顯示。 |
| 17 | 部分 | 安全地檢查連線和適用的 schema／實例；沒有額外寫入探測與備份可還原測試。 |
| 18 | 部分 | DB00–03 上線路徑的節點／集群近況使用 JSON 位元組估算；交易批次、旁路和實際 wire bytes 待補。 |
| 19 | 部分 | 手動探測讀取 PostgreSQL 資料庫大小和 Worker 期間趨勢；持久化容量歷史與全域集群聚合待補。 |
| 20 | 部分 | 受觀測路徑記錄次數、成功／失敗與 P95；告警及跨 Worker 負載分布待補。 |
| 21 | 部分 | Cloudflare 與 Cloud Run 使用派送結果，Cloud Run 可按需探測；其餘供應商待接入。 |
| 22 | 部分 | Cloud Run 回應和派送獨立呈現；其他已註冊能力的個別探測仍有缺口。 |
| 23 | 部分 | 受觀測 runtime 有樣本、成功率、逾時和 P95；全能力吞吐與長期效能待補。 |
| 24 | 部分 | 分類傳輸、認證、限流、額度、能力、逾時和上游錯誤；各供應商業務碼的映射待補。 |
| 25 | 部分 | 有最近五分鐘的 Worker 樣本和既有 Chat DB02 計數；全域歷史及跨時間趨勢待補。 |
| 26 | 部分 | 已接入的 SQL 和 runtime 路徑先使用業務樣本，取樣本身不發外部請求。其餘模組待接入。 |
| 27 | 部分 | 管理介面從 DB 節點與 Cloud Run 各自按需檢測；需要擴及其他供應商並驗證正式部署。 |
| 28 | 部分 | 依有效時間、歷史延遲、失敗和成功證據調整探測；跨 Worker 全域去重與成本監測待補。 |
| 29 | 部分 | 共用邊界保留來源與時間，DB 主動探測進既有日誌；被動及供應商事件仍非全路徑持久化。 |
| 30 | 部分 | 已覆蓋實測容量、流量估算、未知、過期和樣本覆蓋；待擴及全部既有監測。 |
