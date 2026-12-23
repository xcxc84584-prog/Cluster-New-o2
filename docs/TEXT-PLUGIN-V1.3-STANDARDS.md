# Text Plugin V1.3｜基準、十二條規範對齊與實作追蹤報告

> **分支**：`feat/text-plugin-v1.3`  
> **基準 Commit SHA（`main`）**：`189534f967840fd025fb08fafbd94ef80a2e1c29`（PR #103）  
> **實際 Git Tree SHA**：`b9b0859948cccd1115deb83a39f371f9d8c5a154`  
> *註：PRD V1.3 草稿第 7 行將 Commit SHA 誤標為「Git Tree SHA」，此處已核實修正。*

---

## 1. 《Cluster 通用系統十二條標準規範（FromClusterNote）》對齊矩陣

| 規範 | 狀態 | 本分支實作／對應模組 | 驗收與已知界線 |
|---|---|---|---|
| **01 資料分類與切片 (S)** | ✅ 已實作並驗證 | `modules/artifact/text-engine.mjs`（`buildChunkManifest`、`appendToManifest`、`reconstructFromManifest`） | 不可變內容定址 Chunk Manifest、解耦位置與邏輯 ID；測試覆蓋亂序重建逐位元一致、缺片、重複片、錯版片、毀損片偵測。 |
| **02 資料存儲與歷史管理 (S)** | ⚠️ 部分實作（記錄偏離理由） | `modules/artifact/lifecycle.mjs`（`buildChangeRecord`）、`modules/artifact/text.mjs`（`doc.commit`、`doc.history`、`doc.changeLog`） | 已實作 `event_id`/`actor_id`/`committed_at`/`commit_seq`/`prev_version`/`next_version`/`change_ref`/`digest` 與 CoW 歷史保存。**偏離說明**：依 PRD §0.1 非目標，本分支不預設將全文同步至 Neon；完整 3-2-1 異地備份與實際還原演練需外部儲存基礎設施配合。 |
| **03 資料驗證 (V)** | ✅ 已實作並驗證 | `modules/artifact/lifecycle.mjs`（`evaluateValidation`）、`modules/artifact/text.mjs`（`validate`） | 獨立拆分 `integrity` 與 `version_availability`，皆回傳 `ok`、`error_code`、`location`、`repair_hint`；驗證失敗禁止提交為有效版本。 |
| **04 資料安全 (DS)** | ✅ 核心已實作／外部 KMS 待接 | `modules/artifact/text-security.mjs`（`inspectTextSecurity`、`deriveTextAeadKey`、`sealTextEnvelope`、`openTextEnvelope`） | 實作 HTML/SVG 靜態危險特徵掃描（強制 `sandbox_required: true, executable: false`）及 AES-256-GCM AEAD 封裝（每次隨機 96-bit nonce、AAD 綁定、撤銷金鑰與不可信上下文預設拒絕）。完整公私鑰 KMS 輪替與備份金鑰託管屬部署階段工作。 |
| **05 權限管理 (DS)** | ✅ 已實作並驗證 | `modules/artifact/text-security.mjs`（`parseRwxda`、`formatRwxda`、`evaluateRwxda`） | 完整 5 位元 `RWXDA` 模型；`A` 絕不擴大 `RWXD`（`00001` 不授權任何操作）；明確拒絕優先；測試遍歷全部 32 種編碼。現有 WPS/Artifact `AUTO/QUERY/DENY` 規則相容保留。 |
| **06 資料傳輸 (T)** | ⚠️ 契約沿用既有 Stream | `modules/stream/core.mjs`、`modules/artifact/text-engine.mjs`（`selectStorageMode` > 8 MiB 切至 `STREAM_MANIFEST`） | 保留既有 Stream 分塊契約。2×2×4 = 16 種網路/離線×串行/並行×拓撲場景的跨程序整合測試屬後續階段。 |
| **07 斷點修復與會話簽證 (T)** | ⚠️ 既有契約 + Collab 補強 | `modules/artifact/cli.mjs`（冪等 Receipt、`operation_id`）、`modules/artifact/text-collab.mjs`（`verifyLeaseFence`、`renewLeaseLightweight`） | 已分離 Lease 續期與全狀態提交、禁止過期／失效 fencing token 提交。跨裝置與離線簽證撤銷演練待部署驗收。 |
| **08 Task 最小任務單元 (P)** | ✅ 已實作並驗證 | `modules/artifact/text-engine.mjs`（`createTextFormatRegistry`） | Logic Core 與格式 Component Registry 分離；測試驗證註冊新格式（`.zig`）無須修改核心；`.md`/`.markdown` 保留予 Markdown Plugin。 |
| **09 黑箱與轉譯 (P)** | ✅ 已實作並驗證 | `modules/artifact/text-engine.mjs`（`transpileToAttachmentModel`） | 支援 Fast Path；禁止靜默截斷（超出上限且未聲明有損時拋出 `TRANSPILER_LOSSY_REJECTED`）。 |
| **10 Plugin 與事件鏈 (P)** | ✅ 已實作並驗證 | `modules/artifact/text-engine.mjs`（`createPluginLifecycleController`）、`modules/artifact/text-linker.mjs` | 支援 `install`/`register`/`enable`/`pause`/`disable`/`unregister`/`uninstall`/`replace`/`restore`；執行中任務阻擋卸載且卸載絕不刪除使用者資料。 |
| **11 MainCore / SubCore / Linker (P)** | ✅ 已實作並驗證 | `modules/core/ai-main-core.mjs`（`TEXT_PLUGIN_POLICY`、`PLUGIN_LOGGING_POLICY`）、`modules/artifact/text-linker.mjs` | 所有閾值集中於 MainCore。**附錄 L255**：Linker 以工廠函式 `createTextPluginLinker` 實作，支援多個獨立 Linker 並存（已測試 `chat-text` 與 `mcp-text` 隔離）。 |
| **12 統一日誌 (Logging)** | ✅ 已實作並驗證 | `modules/artifact/text-security.mjs`（`createStructuredLogEvent`、`createLogTransmitter`、`redactLogAttributes`）、`modules/artifact/cli.mjs` | 統一英文機器欄位、敏感欄位遮罩（含 `authorization`、`token`、`content` 等）、不偽造非 HTTP 狀態碼；**附錄 L254**：錯誤物件與日誌皆精確攜帶 `error_location` / `location` 與 `error_reason`。日誌壓縮封存（Zstd/Gzip）與外部錨點防竄改屬基礎設施階段。 |

---

## 2. 本機實測 Benchmark 與 Free Plan 容量模型（`scripts/text-plugin-benchmark.mjs`）

> 以下區分「Node v22.23.5 本機實測」與「Free Plan 理論推估」；未於 Cloudflare Workers / Neon 正式環境實測之欄位保持 `null`，絕不捏造數據。

### 2.1 實測結果：增量 Chunk Append vs Markdown 全文重算 Hash

| 測試情境 | 最終大小 | 基準全量重算 (ms) | 基準 Hash 位元組 | 優化 Chunk Append + Commit (ms) | 優化 Hash 位元組（約） | Hash 工作量縮減比 | 實測牆鐘加速比 | Append p50 / p95 / p99 (ms) | SHA-256 一致 |
|---|---:|---:|---:|---:|---:|---:|---:|---|---|
| 16 × 64 KiB | 1 MiB | 154.01 | 8,912,896 | 65.77 | 2,097,152 | **4.25×** | **2.34×** | 1.089 / 9.716 / 9.716 | ✅ `true` |
| 64 × 64 KiB | 4 MiB | 2,329.76 | 136,314,880 | 219.66 | 8,388,608 | **16.25×** | **10.61×** | 1.053 / 1.088 / 1.162 | ✅ `true` |

### 2.2 實測結果：檔案大小矩陣（`buildChunkManifest`）

| 大小 | 儲存策略 (`storage_mode`) | Chunk 數 | Manifest Bytes | Build + SHA-256 (ms) |
|---:|---|---:|---:|---:|
| 1 KiB | `DIRECT_BLOB` | 1 | 418 | 1.55 |
| 64 KiB | `DIRECT_BLOB` | 1 | 420 | 16.23 |
| 1 MiB | `CHUNK_MANIFEST` | 16 | 2,395 | 35.68 |
| 8 MiB | `CHUNK_MANIFEST` | 128 | 17,319 | 291.41 |
| 16 MiB | `STREAM_MANIFEST` | 256 | 34,576 | 574.65 |

### 2.3 Free Plan 理論容量模型（非實測）

假設：Cloudflare Workers 100,000 req/day（預留 30%）、Neon Egress 5 GiB/month（假設每任務讀取 64 KiB）：

| MCP 輪詢間隔 | 假設 Worker req/任務 | 理論 Worker 任務/日 | 理論 Worker 任務/月 (30d) | 理論 Neon Egress 任務/月 | 瓶頸資源 |
|---|---:|---:|---:|---:|---|
| 3 秒 | 130 | 538 | 16,140 | 81,920 | Cloudflare Worker Requests |
| 5 秒 | 82 | 853 | 25,590 | 81,920 | Cloudflare Worker Requests |
| 10 秒 | 46 | 1,521 | 45,630 | 81,920 | Cloudflare Worker Requests |
| 15 秒 | 34 | 2,058 | 61,740 | 81,920 | Cloudflare Worker Requests |
| 30 秒 | 22 | 3,181 | 95,430 | 81,920 | Neon Egress |

*註：Worker CPU p95、Neon SQL 次數、Neon CU-hours 均未在遠端正式環境量測，維持 `null`。*

---

## 3. PRD-01 ～ PRD-50 實作狀態追蹤

| 階段 | 任務範圍 | 狀態與說明 |
|---|---|---|
| **S0（01–05）** | 基準、規範映射、容量計算器 | ✅ 已完成：`docs/TEXT-PLUGIN-V1.3-STANDARDS.md`、`scripts/text-plugin-benchmark.mjs`（實測 CPU/記憶體/延遲與 Free Plan 模型分離）。 |
| **S1（06–10）** | Artifact Lifecycle Core / Metadata 分離 / Schema 相容與回滾 / CAS | ✅ 核心已實作：`modules/artifact/lifecycle.mjs`（`createDocumentScopedStore`、`migrateArtifactState`、`rollbackArtifactState`、`verifyCasGuards`、`evaluateValidation`、`buildChangeRecord`）。完整 96 文件 IndexedDB 瀏覽器壓測待後續 CI/E2E。 |
| **S2（11–15）** | Text Engine / Direct Blob / Chunk Manifest / CoW / 增量 Append | ✅ 已實作並驗證：`modules/artifact/text-engine.mjs`。 |
| **S3（16–20）** | Text CLI（11 道命令） | ✅ 已實作並驗證：`modules/artifact/text.mjs`、`modules/artifact/registry.mjs`、`modules/artifact/cli.mjs`。 |
| **S4（21–25）** | Registry / Chat Linker / Chat API Schema / Attachment Host / Storage | ✅ 後端與核心路由已接通：`modules/chat/artifact-host.mjs`、`modules/chat/storage.mjs`、`modules/chat/linker.mjs`、`backend/src/plugins/chat-api.mjs`。前端虛擬化 Viewer UI 仍待獨立 PR 實作。 |
| **S5（26–30）** | MCP `wps` 描述與路由 | ⚠️ 描述與權限邊界已更新（`backend/src/agent.mjs` 支援 `MD/PDF/TEXT` 說明）；完整跨租戶/瀏覽器端 WPS Stream 實機驗收待後續 PR。 |
| **S6（31–35）** | Collab Settlement / Compaction / CAS Merge / Fencing / 恢復 | ✅ 純函式核心已實作並驗證：`modules/artifact/text-collab.mjs`（未變更既有 SQL Schema，避免不可逆遷移）。 |
| **S7（36–40）** | 自適應輪詢 / 輕量 Lease / 有界 Snapshot / Outbox 批次 | ✅ 已實作：`adaptivePollIntervalMs`（`backend/src/agent.mjs`）、`drainBatched`（`backend/src/collab-outbox.mjs`，無批次 SQL 時安全回退單筆 `drain()`）、`renewLeaseLightweight` 與 `buildBoundedRuntimeSnapshot`（`modules/artifact/text-collab.mjs`）。 |
| **S8（41–45）** | HTML/SVG 防護、Chunk GC、AEAD、統一日誌、測試 | ✅ 核心模組與單元測試已完成：`modules/artifact/text-security.mjs`、`collectUnreferencedChunks`、`backend/test/text-plugin.test.mjs`。 |
| **S9（46–50）** | 部署、真實雲端負載、Feature Flag 與最終交接 | ⏳ 待於 Staging / Cloudflare Worker / Neon 環境完成真實 E2E 與漸進部署（本分支不直接修改線上 DB Schema 或部署生產環境）。 |
