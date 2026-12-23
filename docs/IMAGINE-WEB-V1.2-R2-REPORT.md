# Cluster New-o2｜Imagine × Web V1.2 R2 修正與效能基準報告

> **基準分支**：PR #105 `feat/imagine-web-v1.2`（HEAD `3cbada17a2f3ee78022a5b7e0add96c106dc9879`）  
> **修正分支**：`fix/imagine-web-v1.2-r2`  
> **原則**：遵守 R2 §1 & §4 誠實性規範 — 本報告僅呈現實際可重現之本地實測數據；未部署量測之雲端／資料庫／付費供應商指標一律明確標記為 `UNMEASURED_EXTERNAL`。

---

## 1. PRD-01～20 追蹤總表

| PRD | 變更檔案 | 核心修正 | 風險與回滾 |
|---|---|---|---|
| **PRD-01** | `modules/plugin-core/gateway.mjs` | 統一 Fail-Closed Gateway；缺少 handler 回傳明確 `PLUGIN_UNAVAILABLE`（配額預留前）；附 `trace`（`entry → registry → gateway → provider → result_ref:<id>`） | 可透過 `revert` 還原單檔 |
| **PRD-02** | `modules/plugin-core/registry.mjs`, `backend/src/agent.mjs` | 維持單一 MCP `wps`（不破壞既有 Client），於工具描述附上 `exportCompactSummary()`；補充 MCP `tools/call → enqueue → claim → parsePluginCommand → createPluginGateway → encrypt → poll` 整合測試 | 保留既有 `tools/list === ['wps']` 契約 |
| **PRD-03** | `modules/plugin-core/gateway.mjs`, `modules/chat/plugin-host.mjs` | 缺少 `authorize` hook 一律 Fail Closed（`PLUGIN_AUTH_NOT_CONFIGURED`）；`R` 且免同意操作支援同 Task + Actor + `permissionVersion` 授權快照快取（版本變更即時失效）；配額支援冪等 `reserve / settle / release` | 若呼叫端未傳 `authorize` 將明確報錯而非放行 |
| **PRD-04** | `modules/web/providers.mjs`, `modules/chat/panel.html` | `createModelServerStore` 支援可選持久化 `storage`、寫入期大小寫不敏感機密剝離（含 `x-api-key`、`apiKey`、`token`、`secret`、`authorization`、`bearer`）及 `{kind,id,version}` 跨分頁失效通知 | localStorage 讀寫包覆 try/catch，失敗時退回記憶體 |
| **PRD-05** | `modules/plugin-core/task-ledger.mjs`, `modules/chat/plugin-host.mjs` | 嚴格狀態機（`QUEUED/RUNNING/PUBLISHING/CANCEL_REQUESTED/DONE/FAILED/CANCELLED/INTERRUPTED`）；`makeScopedIdempotencyKey` 以 SHA-256 隔離 Actor/Command/Input；無 `hasDurableWorker === true` 時拒絕 `BACKEND_PERSISTED`（`PLUGIN_DURABLE_WORKER_REQUIRED`） | Schema v2 相容讀取 v1 |
| **PRD-06** | `modules/imagine/adapter.mjs` | 新增 `createRemoteImagineProvider`（支援 `generate/edit/analyze`、明確 `AbortController` 逾時取消、二進位標頭驗證、拆分 `provider_ms / validate_ms / storage_ms`）；未設定回傳 `IMAGINE_PROVIDER_UNAVAILABLE` | 真實付費供應商端到端呼叫尚未執行（`UNMEASURED_EXTERNAL`） |
| **PRD-07** | `modules/chat/plugin-host.mjs`, `modules/chat/panel.html` | 新增 `publishBatch` 單次交易提交（`persist()` + `flush()` 僅一次）；發布中途失敗時呼叫 `refStore.clearTask(task_id)` 回滾孤兒 Blob 並記錄 `published_refs` | 向下相容舊式逐張 `publish` callback |
| **PRD-08** | `modules/imagine/adapter.mjs` | 縮圖快取鍵改為 `${sha256}:${paramsKey}`；區分 `authoritative_bytes` 與 `thumbnail_bytes`，支援 `maxThumbnailBytes` ByteLRU 淘汰與命中率統計 | 不會誤刪仍被原圖引用的 Blob |
| **PRD-09** | `modules/web/providers.mjs` | 新增 `createExternalSearchAdapter`（經由 `safeFetch`）與 `createNativeWebToolAdapter`；校準與測試失敗補齊 `location` 與 `repair_hint` | 真實外部 Search / Native Web Tool 尚待正式金鑰驗收 |
| **PRD-10** | `modules/web/ssrf.mjs` | 新增顯式 `egressPolicy`（預設 `STRICT_FAIL_CLOSED`）；無 `TRUSTED_PROXY` / `pinnedTransport` / `INJECTED_VERIFIER` / `allowUnpinnedFetch` 時回傳 `WEB_EGRESS_UNPINNED`（誠實反映 Fetch 無法將 DNS 檢查綁定至 Socket IP）；阻擋自訂 `Host`，跨 Origin 重導向剝離 `Authorization / Cookie / Proxy-Authorization / X-Api-Key` | 測試用 mock fetcher 須顯式指定 `allowUnpinnedFetch: true` |
| **PRD-11** | `modules/chat/tool-activity.mjs` | `normalizeToolActivity` 統一補齊 `task_id`、`operation_id`、`started_at` 與終態圖示（`check`/`alert`） | 向下相容既有欄位 |
| **PRD-12** | `modules/chat/tool-activity.mjs` | 新增 `activityIconPath(icon)` 提供一致的 24×24 描邊 SVG 路徑 | 不影響既有 Chat CSS 與暗亮主題 |
| **PRD-13** | `modules/chat/tool-activity.mjs` | 新增 `createActivityBatchScheduler`：支援 task+phase 去重、單調狀態與進度防倒退、rAF 批次更新、背景不可見抑制與終態即時 flush | 已於 100 / 1,000 / 10,000 事件壓測驗證終態必達 |
| **PRD-14** | `modules/imagine/adapter.mjs` | 沿用既有 Stream 分塊與 SHA-256 及 Collab Lease/Fence Ref-only 交接 | 無破壞性修改 |
| **PRD-15** | `modules/plugin-core/task-ledger.mjs`, `modules/plugin-core/gateway.mjs` | 明確區分 `RUNNING`、`PUBLISHING`、`DONE/FAILED/CANCELLED`，並以 `operation_id` 與 `trace` 串接審計事件 | 保留既有 `log-contract.mjs` |
| **PRD-16** | `scripts/imagine-web-benchmark.mjs` | 建立可重現微基準清查（小／中／大輸入規模、冷暖、P50/P95/P99、heap bytes/op、OPS/s） | 僅限本地 Node.js 單執行緒結果 |
| **PRD-17** | `modules/plugin-core/concurrency.mjs`, `modules/chat/plugin-host.mjs` | 以有界 `createKeyedScheduler` 取代全域 `serial.then`（獨立讀取並行、同資源寫入序列化、背壓上限與佇列/鎖等待統計） | 併發 32 壓測提升 3.93× |
| **PRD-18** | — | 本分支未變更 Neon SQL schema；無 N+1 惡化。真實 SQL 往返與 EXPLAIN 指標為 `UNMEASURED_EXTERNAL` | 零 SQL migration 風險 |
| **PRD-19** | `modules/plugin-core/concurrency.mjs`, `modules/web/engine.mjs` | `createSingleflight` 以 `${actorId}:${permissionVersion}:${provider}:${digest}` 嚴格隔離租戶，合併相同條件併發讀取 | Worker CPU/Subrequests 為 `UNMEASURED_EXTERNAL` |
| **PRD-20** | `scripts/imagine-web-benchmark.mjs`, 本報告 | 輸出基線 vs 優化對照倍率與明確的未量測邊界 | 所有數據來自真實腳本輸出 |

---

## 2. 本地微基準實測（PRD-16）

- **環境**：Node.js `v22.23.5`、`linux` `x64`（時間戳 `2026-12-23T15:51:08.365Z`）
- **重現命令**：`node scripts/imagine-web-benchmark.mjs`
- **說明**：以下 `theoretical_ops_s` 為該實測平均單核 CPU 時間之倒數上限（`1e6 / cpu_us_op`）；`alloc_bytes_op` 為迴圈前後 `heapUsed` 差值估算（受 GC 影響可能為 0）。

| algorithm_id | source | complexity | input_size | cold (µs) | mean (µs/op) | P50 (µs) | P95 (µs) | P99 (µs) | measured OPS/s |
|---|---|---|---|---:|---:|---:|---:|---:|---:|
| `parsePluginCommand` | `modules/plugin-core/gateway.mjs` | O(L) | short cmd | 439.94 | 7.16 | 4.28 | 9.19 | 48.42 | 139,632 |
| `gateway.dispatch` | `modules/plugin-core/gateway.mjs` | O(L+auth) | cached R op | 4,405.29 | 23.13 | 17.60 | 38.26 | 93.84 | 43,242 |
| `validateImageBytes` | `modules/imagine/image-validator.mjs` | O(B) | 1 KiB PNG | 1,139.63 | 24.48 | 19.30 | 60.35 | 67.66 | 40,849 |
| `validateImageBytes` | `modules/imagine/image-validator.mjs` | O(B) | 10 KiB PNG | 213.94 | 176.31 | 165.80 | 194.44 | 389.43 | 5,672 |
| `validateImageBytes` | `modules/imagine/image-validator.mjs` | O(B) | 100 KiB PNG | 1,717.91 | 1,663.69 | 1,655.66 | 1,715.37 | 1,790.87 | 601 |
| `stageImageStreamChunks` | `modules/imagine/adapter.mjs` | O(B) | 100 KiB / 16 KiB | 3,877.87 | 3,417.39 | 3,348.05 | 3,765.15 | 5,047.37 | 293 |
| `isPrivateOrReservedIp` | `modules/web/ssrf.mjs` | O(1) | IPv4-mapped IPv6 | 1,060.22 | 3.55 | 2.82 | 3.75 | 9.67 | 282,023 |
| `assertSafeHttpUrl` | `modules/web/ssrf.mjs` | O(L) | HTTPS URL | 322.93 | 2.19 | 1.85 | 2.13 | 3.45 | 455,913 |
| `extractWebContent` | `modules/web/extractor.mjs` | O(B) | 1 KiB HTML | 1,569.30 | 53.78 | 42.00 | 94.81 | 254.08 | 18,596 |
| `extractWebContent` | `modules/web/extractor.mjs` | O(B) | 10 KiB HTML | 408.99 | 355.40 | 312.51 | 599.03 | 648.64 | 2,814 |
| `extractWebContent` | `modules/web/extractor.mjs` | O(B) | 100 KiB HTML | 3,157.27 | 2,878.57 | 2,774.83 | 3,352.18 | 3,520.20 | 347 |
| `makeScopedIdempotencyKey` | `modules/plugin-core/task-ledger.mjs` | O(L) | cmd+actor | 334.70 | 6.27 | 5.76 | 6.74 | 11.63 | 159,392 |
| `taskLedger.begin+update` | `modules/plugin-core/task-ledger.mjs` | O(1) mem | in-memory | 416.98 | 7.05 | 4.73 | 6.62 | 27.42 | 141,837 |
| `normalizeToolActivity` | `modules/chat/tool-activity.mjs` | O(1) | zh descriptor | 295.94 | 0.74 | 0.61 | 0.72 | 1.09 | 1,352,125 |
| `activityThrottle` | `modules/chat/tool-activity.mjs` | O(1) | emit check | 82.42 | 0.50 | 0.26 | 1.51 | 1.82 | 1,999,956 |

**主要 CPU 瓶頸**：`validateImageBytes` 與 `stageImageStreamChunks` 在 100 KiB 以上圖片主要耗時於純 JS `sha256` 運算；`extractWebContent` 隨 HTML bytes 線性增長。

### 活動批次調度壓測（PRD-13，背景不可見模式 + 1 終態事件）

| 事件量 | 總耗時 (ms) | 吞吐 (OPS/s) | 合併數 (`coalesced`) | 終態 flush 次數 |
|---:|---:|---:|---:|---:|
| 100 | 0.57 | 175,335 | 99 | 1 |
| 1,000 | 1.96 | 510,100 | 999 | 1 |
| 10,000 | 8.74 | 1,143,973 | 9,999 | 1 |

---

## 3. 併發排程基線 vs 優化對照（PRD-17 / PRD-20）

工作負載：32 筆內部模擬 I/O 操作（每筆 5 ms；75% 獨立讀取、25% 分散於 4 個資源鍵之序列化寫入）。

| Concurrency | Baseline (`serial.then`) RPS | Baseline P95 (ms) | Optimized (`createKeyedScheduler`) RPS | Optimized P95 (ms) | Optimization Factor |
|---:|---:|---:|---:|---:|---:|
| 1 | 192.2 | 161.21 | 192.1 | 160.82 | 1.00× |
| 2 | 193.7 | 159.88 | 311.8 | 97.33 | **1.61×** |
| 4 | 193.1 | 160.54 | 440.1 | 67.49 | **2.28×** |
| 8 | 193.3 | 160.35 | 555.8 | 52.29 | **2.87×** |
| 16 | 192.9 | 160.68 | 676.8 | 41.99 | **3.51×** |
| 32 | 192.9 | 160.59 | 757.7 | 36.99 | **3.93×** |

---

## 4. 未於本地量測之外平台指標（R2 §4 誠實邊界）

以下指標**必須**於部署後之正式/預發環境量測，本報告不得以本地微基準外推宣稱：

| 指標 | 狀態 |
|---|---|
| Cloudflare Worker invocations / CPU ms / subrequests per task | `UNMEASURED_EXTERNAL` |
| Neon SQL queries / rows scanned / compute time / Free Tier daily capacity | `UNMEASURED_EXTERNAL` |
| 真實付費 Imagine Provider 延遲、成功/失敗率與成本 | `UNMEASURED_EXTERNAL` |
| 真實外部 Search / Native Web Tool API 延遲與配額 | `UNMEASURED_EXTERNAL` |
| 真實 Socket IP 綁定出口代理（非 `resolveHost` pre-flight） | `UNMEASURED_EXTERNAL` |
| 瀏覽器高頻 DOM layout/paint FPS 與 Long Task | `UNMEASURED_EXTERNAL` |
| 關頁後持續執行之持久 Worker / Lease / Heartbeat 基礎設施 | `UNMEASURED_EXTERNAL` |

---

## 5. 驗證狀態與已知事項

- **靜態建置**：`python3 scripts/build.py`（exit 0，已將 `modules/plugin-core/concurrency.mjs` 加入 `backend/src/plugin-assets.mjs`）
- **Python 建置測試**：`python3 -m unittest discover -s tests -v`（7/7 OK）
- **後端完整測試**：`npm --prefix backend test`（249 tests：243 pass、0 fail、6 skipped PG-only）
- **R2 專屬單元測試**：`node --test backend/test/imagine-web.test.mjs backend/test/imagine-web-r2.test.mjs`（14/14 pass）
- **Playwright Chromium E2E**：
  - `tests/imagine_web_ui.py`（pass）
  - `tests/image_viewer_ui.py`（pass）
  - `tests/artifact_chat_ui.py`（pass）
  - `tests/chat_stream_ui.py`（pass）
  - `tests/chat_multitab.py`（本地 pass；PR #105 先前 GitHub Actions `chromium` job 曾於遠端 runner 失敗，合併前仍須以最新 CI 結果為準）
