# Native Web Search V2 — 整合、去重、效能與十二標準驗收報告

基準分支：`origin/main`（`1e291e235820a6ced37752c08e11af5ffb340c8c`）
實作分支：`feat/native-web-search-v2`
功能旗標：`O2_NATIVE_WEB_SEARCH`（預設未設定時維持既有行為；`'1'` 啟用內聯 hosted `web_search`；`'0'` 強制關閉 `/api/v1/chat` 之 `op: 'web_search'` / `op: 'web_probe'` 與內聯工具）
資料庫遷移：**無（0 筆新增 Neon SQL migration）**

---

## 1. DUP-01 重複功能稽核表

| 既有模組 | 既有能力 | 決策 | 說明 |
|---|---|---|---|
| [modules/core/ai-main-core.mjs](file:///home/antigravity/xcxc84584-prog/Cluster-New-o2/modules/core/ai-main-core.mjs) | `IMAGINE_WEB_POLICY` 集中管理靜態上限與逾時 | 複用並擴充 | 新增有界快取、重試、引文數量、回應大小、查詢長度與 probe token 上限；不含任何金鑰 |
| [modules/web/providers.mjs](file:///home/antigravity/xcxc84584-prog/Cluster-New-o2/modules/web/providers.mjs) | `DEFAULT_WEB_PROVIDERS`、`createModelServerStore`（版本化/CAS/rollback/去金鑰）、`calibrateModelServer`、`testModelServer`、`createNativeWebToolAdapter` | 複用並升級 | 補入 `gemini-google-search`（保持 `UNCONFIGURED`）、`protocol` 欄位、加強 `validateConfigShape`（HTTPS/SSRF）、支援 `dryRun`、讓 `createNativeWebToolAdapter` 委派至 `executeNativeWebSearch`（並保留無 `protocol`/`model` 之舊版 mock `{ output: { results } }` 相容性） |
| [modules/web/engine.mjs](file:///home/antigravity/xcxc84584-prog/Cluster-New-o2/modules/web/engine.mjs) | `createWebHandler`、`normalizeSearchResults`、`createSingleflight` | 複用並強化 | 以 `createBoundedRefCache`（LRU + TTL + byte budget）取代無上限 `Map`；`makeReadFlightKey` 納入 `mode` 與 `configVersion`；具上下文依賴的原生工具（`shareable === false`）略過跨請求 singleflight；所有 URL 經 `sanitizeCitationUrl` 過濾 |
| [modules/web/ssrf.mjs](file:///home/antigravity/xcxc84584-prog/Cluster-New-o2/modules/web/ssrf.mjs) | `assertSafeHttpUrl`、`isPrivateOrReservedIp`、`safeFetch` | 直接複用 | 所有自訂 endpoint 與引用 URL 驗證均複用既有 SSRF 防護 |
| [modules/web/native-search.mjs](file:///home/antigravity/xcxc84584-prog/Cluster-New-o2/modules/web/native-search.mjs) | **新增（無既有對應）** | 新增單一協議無關核心 | 實作標準 08/09 可插拔 3 協議轉譯器、能力目錄、`system`/`custom` 模式解析、有界重試、`normalizeOpenAiNativeOutput`（由 Worker 共用）、`probeNativeWebSearch` |
| [modules/plugin-core/registry.mjs](file:///home/antigravity/xcxc84584-prog/Cluster-New-o2/modules/plugin-core/registry.mjs) | `WEB_COMMANDS`、`web_cli` schema | 複用並擴充 | 僅新增選填參數 `--mode`（`web search`）與 `--dry-run`（`calibrate`/`test`），維持單一 MCP `wps` 工具契約 |
| [modules/plugin-core/gateway.mjs](file:///home/antigravity/xcxc84584-prog/Cluster-New-o2/modules/plugin-core/gateway.mjs) & [concurrency.mjs](file:///home/antigravity/xcxc84584-prog/Cluster-New-o2/modules/plugin-core/concurrency.mjs) & [task-ledger.mjs](file:///home/antigravity/xcxc84584-prog/Cluster-New-o2/modules/plugin-core/task-ledger.mjs) | 權限閘道、`createKeyedScheduler`、`createPluginTaskLedger`、`makeScopedIdempotencyKey` | 直接複用 | 未建立第二套排程器、第二套帳本或第二個搜尋引擎 |
| [modules/chat/wps-linker.mjs](file:///home/antigravity/xcxc84584-prog/Cluster-New-o2/modules/chat/wps-linker.mjs) | 確定性錯誤重試抑制 | 複用並擴充 | 匯入 `DETERMINISTIC_NATIVE_WEB_ERRORS`（保留 `WEB_PROVIDER_RATE_LIMITED` 為可重試） |
| [backend/src/plugins/chat-api.mjs](file:///home/antigravity/xcxc84584-prog/Cluster-New-o2/backend/src/plugins/chat-api.mjs) | `/api/v1/chat` 驗證、配額、串流、稽核 | 複用並擴充 | 在既有認證/Origin/actor/quota/audit 閘門下新增內聯 `{ type: 'web_search' }` 與 `op: 'web_search'` / `op: 'web_probe'`；共用 `normalizeOpenAiNativeOutput` 與 `sanitizeCitationUrl` |
| [modules/chat/plugin-host.mjs](file:///home/antigravity/xcxc84584-prog/Cluster-New-o2/modules/chat/plugin-host.mjs) & [modules/chat/panel.html](file:///home/antigravity/xcxc84584-prog/Cluster-New-o2/modules/chat/panel.html) | `createChatPlugins`、`window.clusterPluginProviders` | 複用並擴充 | 新增 `createWorkerNativeWebProviders` 橋接器；僅在旗標開啟且未顯式覆寫 `search`/`probe`/`testRunner` 時啟用，確保 `imagine_web_ui.py` 注入與置空（`= null`）語義不變 |
| [backend/src/plugin-assets.mjs](file:///home/antigravity/xcxc84584-prog/Cluster-New-o2/backend/src/plugin-assets.mjs) | Worker 專屬模組白名單 | 複用並擴充 | 註冊 `/assets/web/native-search.mjs`（不暴露至 `pages-dist`） |

**結論**：零第二套搜尋引擎、零第二個 MCP server、零第二套 API Key 管理器、零未授權搜尋代理、零新增 SQL migration。

---

## 2. 三大官方供應商協議規格矩陣

| 項目 | OpenAI Responses API | Anthropic Messages API | Gemini `generateContent` |
|---|---|---|---|
| 官方端點 | `https://api.openai.com/v1/responses` | `https://api.anthropic.com/v1/messages` | `https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent` |
| 認證標頭 | `Authorization: Bearer <key>` | `x-api-key: <key>` + `anthropic-version: 2023-06-01` | `x-goog-api-key: <key>`（**嚴禁**使用 URL `?key=`） |
| 工具定義 | `tools: [{ type: 'web_search' }]`（或 `web_search_preview`）+ `include: ['web_search_call.action.sources']` | `tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses, ... }]`（亦允許 `20260209` / `20260318`） | `tools: [{ google_search: {} }]` |
| 輸出項目 | `web_search_call` + `message.content[].annotations` (`url_citation`) | `server_tool_use` + `web_search_tool_result` + `text.citations` (`web_search_result_location`) | `candidates[0].groundingMetadata.{webSearchQueries, groundingChunks, groundingSupports}` |
| 誠實結果分類 | `result_kind: 'citations'`（來源另列於 `sources[]`） | `result_kind: 'citations'`（結果另列於 `sources[]`） | `result_kind: 'grounding'`（不偽造獨立搜尋結果列表） |
| 搜尋計費單位 | `search_call`（官方定價參考：\$10 / 1,000 calls + 內容 token；程式內 `cost_estimate: null`） | `search_request`（`usage.server_tool_use.web_search_requests`；參考：\$10 / 1,000 searches + token；程式內 `cost_estimate: null`） | Gemini 2.5：`prompt`；Gemini 3+：`search_query`（參考：5,000 免費/月後 \$14 / 1,000；程式內 `cost_estimate: null`） |
| 混用限制 | 支援與 Function Calling 共存 | 支援與 Function Calling 共存 | Gemini 2.x `supportsToolCombination: false`；Gemini 3+ `supportsToolCombination: true` |
| 實機付費驗證狀態 | `UNVERIFIED`（僅完成離線契約 fixture 測試） | `UNVERIFIED`（僅完成離線契約 fixture 測試） | `UNVERIFIED`（僅完成離線契約 fixture 測試） |

---

## 3. FLOW-01 端到端資料流與金鑰邊界

```text
GitHub Pages (靜態啟動器，無任何金鑰或 /assets/web/*)
  └─> Worker /workspace + #chatFrame (session cookie __Host-cluster-o2)
        └─> POST /api/v1/chat  (Origin 驗證 + Session 驗證 + actorId 綁定)
              ├─ [op: 'stream', O2_NATIVE_WEB_SEARCH='1']
              │     ├─ 1. db.chatUsage(actor.id) (Neon: 1 query)
              │     ├─ 2. POST /v1/responses/input_tokens (精確計數，無字元估算)
              │     ├─ 3. db.beginChatRound (Neon: 1 query)
              │     ├─ 4. POST /v1/responses { tools: [..., { type: 'web_search' }], include: ['web_search_call.action.sources'] }
              │     ├─ 5. normalizeOpenAiNativeOutput + sanitizeCitationUrl
              │     ├─ 6. db.session + db.finishChatRound (Neon: 2 queries)
              │     └─ 7. SSE 回傳 text + nativeWebSearch + exact usage + [DONE]
              ├─ [op: 'web_search'] (standalone `web search` / `custom` mode)
              │     ├─ 使用 Worker 環境變數 (OPENAI_API_KEY / ANTHROPIC_API_KEY / GEMINI_API_KEY) 或請求 BYOK key
              │     ├─ 若用伺服器金鑰：先查 db.chatUsage(actor.id) 配額
              │     └─ executeNativeWebSearch (無重定向、無 ?key=、有界重試、安全錯誤診斷)
              └─ [op: 'web_probe']
                    ├─ dryRun: true  -> 0 上游請求、0 Neon 額外查詢（僅驗證 schema/SSRF/能力）
                    └─ live probe    -> 需顯式 confirmLiveProbe: true，最多 1 次有界請求
```

- 伺服器金鑰永不出現在 GitHub Pages、瀏覽器記憶體、匯出設定、錯誤訊息或日誌中。
- 未知的 token / 搜尋費用欄位一律回傳 `null` 與 `usage_source: 'unknown'`，絕不以 `0` 填補。

---

## 4. Cloudflare Workers Free Tier 與 Neon Free Tier 容量估算

### 官方 Free Tier 上限（2026 年查核）
- **Cloudflare Workers Free**：`100,000 req/day`、`10 ms CPU/req`、`50 subrequests/invocation`、`128 MB RAM`。
- **Neon Postgres Free**：每專案 `100 CU-hours/月`、`1 GB storage`、`5 GB egress/月`。

### 每操作資源消耗對照表

| 操作路徑 | Worker Subrequests | Neon Queries | 額外 SQL Migration | 實測遠端延遲 / CPU |
|---|---|---|---|---|
| `op: 'verify'`（含 `capabilities.nativeWebSearch`） | 1（`GET /models/{id}`） | 1（web 模式）或 0 | 0 | `UNMEASURED` |
| `op: 'stream'` 內聯 native `web_search`（1 輪完成） | **2**（`input_tokens` + `responses`） | 4（`chatUsage` + `beginChatRound` + `session` + `finishChatRound`） | 0 | `UNMEASURED` |
| 舊版 2 輪 `web_cli` 搜尋流程（對照組） | **5**（輪 1: 2 + 工具: 1 + 輪 2: 2） | 8（兩輪各 4） | 0 | `UNMEASURED` |
| `op: 'web_probe'`（`dryRun: true`） | **0** | 0（僅 session） | 0 | `UNMEASURED` |
| `op: 'web_search'`（伺服器金鑰，單次無重試） | 1（重試上限 2 次 -> 最多 3） | 1（配額檢查）+ 稽核 | 0 | `UNMEASURED` |

### 估算公式
- `每日最多內聯搜尋任務數（Worker 請求上限） = 100,000 / 1 = 100,000 次`（與其他 API 共用額度；未計入其他頁面請求）。
- `單次內聯搜尋任務節省上游 HTTP 請求率 = (5 - 2) / 5 = 60.0%`（由實測基準腳本確認）。
- `Neon CU-hour 消耗 = (活躍計算秒數 / 3600) × CU 大小`（因無新增 SQL 表與輪詢，每筆搜尋任務減少 1 整輪 `begin/finish` 查詢）。
- **明確標註**：真實 Cloudflare Worker 遠端 wall/CPU 時間、真實 Neon 網路延遲、真實付費供應商搜尋延遲與帳單均為 **`UNMEASURED` / `UNVERIFIED`**（目前無正式部署權杖與付費測試金鑰）。

---

## 5. 可重現基準測試結果（5 次獨立執行，本機 Mock）

執行環境：`Node.js v22.23.5` / `linux x64` / `LOCAL_IN_PROCESS_MOCK_ONLY` / 每項 5 次獨立執行（暖機後量測）。
執行指令：`node scripts/native-web-search-benchmark.mjs`

### 上游呼叫數對照（實測 HTTP 200）
- 舊版 2 輪 `web_cli` 流程：`5` 次上游 fetch
- 新版內聯 hosted `web_search`：`2` 次上游 fetch
- 降幅：**`60%`**（含每輪強制 `/responses/input_tokens` 精確預估）

| 測試項目 | 規模 | P50 (ms) | P95 (ms) | P99 (ms) | Min–Max (ms) | Ops/sec | Heap Delta (KB) |
|---|---|---|---|---|---|---|---|
| `parsePluginCommand` | 1,000 cmds | 6.844 | 12.147 | 12.147 | 6.635–12.147 | 146,118 | 1649.0 |
| `parsePluginCommand` | 10,000 cmds | 56.507 | 64.595 | 64.595 | 51.748–64.595 | 176,968 | 2454.4 |
| `parsePluginCommand` | 100,000 cmds | 458.822 | 581.093 | 581.093 | 427.060–581.093 | 217,950 | -2542.7 |
| `resolveNativeCapability` | 3 models (×1000) | 2.229 | 3.246 | 3.246 | 1.135–3.246 | 1,345,741 | -72.6 |
| `resolveNativeCapability` | 30 models (×1000) | 15.516 | 17.399 | 17.399 | 15.264–17.399 | 1,933,539 | 1199.9 |
| `resolveNativeCapability` | 300 models (×1000) | 149.071 | 154.141 | 154.141 | 142.241–154.141 | 2,012,458 | -1442.4 |
| `transpile:openai_responses` | 1,000 cycles | 8.499 | 13.138 | 13.138 | 4.927–13.138 | 117,662 | -1368.1 |
| `transpile:anthropic_messages` | 1,000 cycles | 6.346 | 6.654 | 6.654 | 4.321–6.654 | 157,590 | 166.6 |
| `transpile:gemini_generate_content` | 1,000 cycles | 4.829 | 5.539 | 5.539 | 4.642–5.539 | 207,102 | 1362.2 |
| `normalizeNativeCitations` | 10 refs (×50) | 1.078 | 1.495 | 1.495 | 1.054–1.495 | 46,371 | -751.0 |
| `normalizeNativeCitations` | 100 refs (×50) | 8.929 | 10.502 | 10.502 | 8.586–10.502 | 5,600 | -457.9 |
| `normalizeNativeCitations` | 1,000 refs (×50) | 81.514 | 83.450 | 83.450 | 79.608–83.450 | 613 | 6827.2 |
| `idempotency+boundedCache` | 1 actor (×500) | 3.896 | 8.414 | 8.414 | 2.595–8.414 | 128,336 | 5351.1 |
| `idempotency+boundedCache` | 10 actors (×500) | 2.601 | 4.879 | 4.879 | 2.386–4.879 | 192,259 | -5292.6 |
| `idempotency+boundedCache` | 100 actors (×500) | 2.373 | 3.765 | 3.765 | 2.320–3.765 | 210,748 | 2392.8 |
| `standard12LogEncode` | 2,000 events | 1.549 | 1.664 | 1.664 | 1.222–1.664 | 1,291,431 | -2585.0 |
| `worker:op=stream(inline_web_search)` | concurrency=1 | 2.115 | 3.328 | 3.328 | 1.599–3.328 | 473 | 1438.6 |
| `worker:op=stream(inline_web_search)` | concurrency=4 | 3.222 | 7.711 | 7.711 | 3.007–7.711 | 1,242 | -1887.3 |
| `worker:op=stream(inline_web_search)` | concurrency=16 | 12.601 | 14.027 | 14.027 | 10.362–14.027 | 1,270 | 2627.8 |
| `worker:op=stream(inline_web_search)` | concurrency=64 | 13.062 | 17.804 | 17.804 | 10.655–17.804 | 4,900 | 3216.9 |

---

## 6. 十二條標準規範合規矩陣

| 標準 | 狀態 | 證據與連結 |
|---|---|---|
| 標準 01 — 資料分類與切片 | `NOT_APPLICABLE` | Native Web Search V2 不儲存二進位切片；引文結果為短暫結構化物件 |
| 標準 02 — 資料存儲與歷史管理 | `PASS` | 複用既有 `createModelServerStore`（版本化、`lastGood` rollback、history 保留 10 版），無新增 SQL migration（`native-web-search-v2.test.mjs` test 2） |
| 標準 03 — 資料驗證 | `PASS` | 獨立判定協議格式完整性與能力狀態（`SUPPORTED` / `UNSUPPORTED` / `UNVERIFIED`），失敗提供 `stage`/`location`/`repair_hint`（test 1, 2, 3） |
| 標準 04 — 資料安全 | `PASS` | Gemini 金鑰強制走 `x-goog-api-key` 標頭；設定寫入與匯出剝除金鑰；引文 URL 過濾 `javascript:`/`data:`/`file:`/私有 IP/帳密；錯誤與稽核零外洩（test 1, 2, 3, 5） |
| 標準 05 — 權限管理（RWXDA） | `PASS` | 遍歷全部 32 種 RWXDA 位元組合，驗證 `A=1` 不得擴大 `RWXD`；`/api/v1/chat` 驗證 `actorId` 綁定與既有 `gateway` 授權（test 5, 7） |
| 標準 06 — 資料傳輸 | `PASS` | 支援 `maxRetries`、指數退避 + jitter、`Retry-After`、有界回應串流大小與並行排程（test 3, 5 & benchmark） |
| 標準 07 — 斷點修復與會話簽證 | `PASS` | 區分確定性與暫時性錯誤；送出後之模糊網路中斷預設不盲目重試；`AbortSignal` 可立即取消等待與請求（test 3, 6） |
| 標準 08 — Task 最小任務單元 | `PASS` | `executeNativeWebSearch` 為獨立核心，透過 `createNativeProtocolRegistry()` 註冊第 4 種協議轉譯器免改核心（test 7） |
| 標準 09 — 黑箱與轉譯 | `PASS` | 三大協議各自實作 `buildRequest` / `parseResponse`，非法結構以 `WEB_NATIVE_INVALID_RESPONSE` 拒收，不靜默截斷或偽造結果（test 1, 3） |
| 標準 10 — Plugin 與事件鏈 | `PASS` | 複用既有 `web` plugin 生命週期與 `O2_NATIVE_WEB_SEARCH` 單一旗標啟停，停用時不影響 Chat 主流程（test 5） |
| 標準 11 — MainCore / SubCore / Linker | `PASS` | 所有新上限與逾時集中於 `IMAGINE_WEB_POLICY`；`wps-linker.mjs` 複用 `DETERMINISTIC_NATIVE_WEB_ERRORS`（test 6） |
| 標準 12 — 統一日誌 | `PASS` | 稽核輸出英文結構化 JSON（`schema_version`/`event_id`/`timestamp_utc`/`category`/`status`/`error_code`/`trace_id`/`duration_ms`），不含金鑰與原始查詢文字（test 7） |

---

## 7. 上線與一鍵回滾說明

- **灰度啟用**：於 Cloudflare Worker 環境變數設定 `O2_NATIVE_WEB_SEARCH=1`（視需要配置 `OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`GEMINI_API_KEY`）。
- **單一請求啟用**：在 `op: 'stream'` 請求傳入 `plugins: { nativeWebSearch: true }`（當 `O2_NATIVE_WEB_SEARCH !== '0'` 時生效）。
- **一鍵回滾**：將 `O2_NATIVE_WEB_SEARCH` 設為 `0` 或移除該變數，即可立即關閉內聯 `web_search` 與 `op: 'web_search'`/`'web_probe'`，回復至既有 Chat 與 `wps`/`artifact_cli` 流程，無需資料庫回滾。
