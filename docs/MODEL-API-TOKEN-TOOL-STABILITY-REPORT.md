# Cluster New-o2｜模型 API × Token 計量 × 工具路由穩定性修復報告

> **基準分支**：`origin/main` @ `98efa38`（已含 PR #105 / #106 / #107 / #108）  
> **修復分支**：`fix/model-api-token-tool-stability`  
> **誠實邊界聲明**：本報告僅記錄本地 Node.js / Chromium 實測數據；尚未於正式 Cloudflare Worker、Neon SQL 與真實付費 OpenAI / Search / Imagine Provider 環境量測之項目均明確標記為 `UNMEASURED_EXTERNAL`。

---

## 1. 三大觀察問題根因定位

| 問題現象 | 實際根因 | 狀態 |
|---|---|---|
| **問題 A：`INVALID_TOOL_ARGUMENT`**（搜尋「星空圖片參考」） | PR #107 / #108 已於 `main` 完成 `wps` × Plugin Parser 分流與確定性錯誤抑止；本次補充 `imagine_cli` / `web_cli` 在 OpenAI `strict: true` 下合法的 `payload: ['string','null']` schema、JSON 字串／物件向下相容解析，以及擴充確定性錯誤碼與暫時性錯誤 `retry_after_ms`。 | 已修復並回歸驗證 |
| **問題 B：輸入 `"Hi"` 回傳 `MODEL_TOKEN_COUNT_UNAVAILABLE`** | **關鍵根因**：`modules/plugin-core/registry.mjs` `toChatToolSchema()` 宣告了 `strict: true` 卻將 `payload` 設為無約束 `type: ['object','null']`；`modules/chat/linker.mjs` 每次 Chat 對話都帶入 `plugins: {imagine:true, web:true}`，使 `POST /v1/responses/input_tokens` 遭嚴格模式驗證拒絕（HTTP 400）。原 `chat-api.mjs` 又將所有失敗（400/401/403/404/429/5xx/逾時/無效 JSON/無效計數）統一吞為 `MODEL_TOKEN_COUNT_UNAVAILABLE` (503)。 | 已修復根因並細分錯誤碼 |
| **問題 C：輸入 `"Hi"` 回傳 `MODEL_INCOMPLETE` + UI 顯示「已停止」與「… TOKEN」** | 原 `chat-api.mjs` 將 `response.incomplete (max_output_tokens)`、`response.incomplete (other)`、`response.failed` 與 SSE `error` 事件全數歸為 `MODEL_INCOMPLETE`（且在無 usage 時先被 `MODEL_USAGE_UNAVAILABLE` 遮蔽）；`modules/chat/panel.html` 未區分使用者取消與模型 API 失敗，亦在無 usage 結束後持續顯示 `… TOKEN`。 | 已修復並改善診斷 UI |

---

## 2. PR-01～PR-14 實作追蹤

| 項目 | 變更檔案 | 重點說明 |
|---|---|---|
| **PR-01** | `backend/src/plugins/chat-api.mjs` | `op: 'verify'` 預設維持單次 `/models/{model}` 請求並回報 `capabilities`；支援選用 `probeTokenCount` 與 `probeCapabilities` 實測 `/responses/input_tokens`、Responses API、SSE Streaming、Function Calling、`reasoning.encrypted_content` 與 Usage 回報 |
| **PR-02** | `backend/src/plugins/chat-api.mjs` | 精確分類 `/responses/input_tokens`：401 `API_KEY_INVALID`、403 `MODEL_ACCESS_DENIED`、404/405/501 `MODEL_TOKEN_COUNT_UNSUPPORTED`、400/422 `MODEL_TOKEN_COUNT_INVALID_REQUEST`、429 `MODEL_RATE_LIMITED`、逾時 `MODEL_CONNECTION_TIMEOUT`、無效 JSON `MODEL_TOKEN_COUNT_INVALID_RESPONSE`、無效計數 `MODEL_TOKEN_COUNT_INVALID_COUNT`、5xx/斷線 `MODEL_TOKEN_COUNT_UNAVAILABLE`；安全擷取 `provider_error`；**嚴禁跳過精確計數或以字元數估算** |
| **PR-03** | `backend/src/plugins/chat-api.mjs` | 新增 `parseOutputCaps()`（支援物件與 Worker JSON 字串，格式異常回 `INVALID_MODEL_CAP`）；SSE `start` 明確輸出 `budgetSource`（`COLLAB` / `ACCOUNT` / `PROVIDER` / `PROFILE`）與 `modelOutputCap` |
| **PR-04** | `backend/src/plugins/chat-api.mjs` | 修正終止狀態順序：`response.failed` / SSE `error` 優先歸類為 `MODEL_PROVIDER_FAILED`（無一致 usage 時結算 `UNKNOWN_OUTCOME`）；`response.incomplete + max_output_tokens` 歸類為 `MODEL_OUTPUT_LIMIT_REACHED`（附 `reasoning_exhausted`、`reasoning_tokens`、`output_tokens`、`budget_source`）；其他原因歸類為 `MODEL_INCOMPLETE` 並附安全 `reason` |
| **PR-05** | `backend/src/plugins/chat-api.mjs`, `modules/chat/ai-chat-interface/task.mjs` | 補齊 `TextDecoder` flush、無換行尾端 `[DONE]` 解析、異常 JSON 回傳 `MODEL_STREAM_INVALID_JSON`（不吞例外、不假裝成功）、`transform` 異常觸發單次 `UNKNOWN_OUTCOME` 結算與 `AbortSignal` 清理 |
| **PR-06** | `modules/plugin-core/registry.mjs`, `modules/chat/wps-linker.mjs` | 沿用既有 Parser 分流（PR #107/#108）；修正 `imagine_cli` / `web_cli` `payload` schema 為 `['string','null']` 並相容解析 JSON 字串與舊式物件 |
| **PR-07** | `modules/chat/linker.mjs`, `modules/chat/plugin-host.mjs`, `backend/src/agent.mjs` | 驗證 MCP 維持單一 `wps` 工具、`wps` 包裝與專用工具同路徑經過授權與 `callId` 去重 |
| **PR-08** | `modules/chat/wps-linker.mjs`, `modules/chat/linker.mjs` | 擴充確定性錯誤集合（`WEB_INVALID_CONFIG`、`WEB_PROVIDER_NOT_FOUND`、`WEB_UNSUPPORTED_METHOD`、`IMAGINE_*`），為暫時性可重試錯誤提供 `retry_after_ms`，轉傳安全 `missing`/`hint` 並維持 `CHAT_POLICY.maxRepeatedTool` 上限 |
| **PR-09** | `modules/chat/linker.mjs`, `modules/chat/panel.html` | 統一 `COMPLETE` / `FAILED` / `CANCELLED` / `UNKNOWN_OUTCOME`；明確區分模型 API 失敗（`失敗`）與使用者取消（`已停止`）；維持 `DAILY_QUOTA_EXCEEDED` 相容既有 UI 測試 |
| **PR-10** | `backend/src/plugins/chat-api.mjs`, `modules/chat/linker.mjs`, `modules/chat/panel.html` | `roundSettled` 防止單回合重複結算；`usage` 事件附帶 `round` 並於前端以 `run.usageRounds` 去重；結束後無 usage 改顯示「未知 TOKEN」而非「… TOKEN」 |
| **PR-11** | `modules/chat/linker.mjs` | 已知模型 API 錯誤 checkpoint 標記為 `FAILED`（非 `UNKNOWN_OUTCOME`），不重放已完成工具呼叫，回復/重試清除舊錯誤狀態 |
| **PR-12** | `modules/chat/panel.html` | `.runlog` 新增六語系 `.rundiag` 安全診斷列（錯誤碼、階段、可否重試、安全原因/hint、短 ID、已知/未知 TOKEN），使用 `color:inherit` 與 `overflow-wrap:anywhere` 兼容暗亮色盤與 320px/375px 手機版 |
| **PR-13** | `backend/test/model-stability.test.mjs`, `backend/test/ai-profile.test.mjs` | 完整故障注入測試：4 工具 `strict:true` schema、`parseOutputCaps`、能力探測、全套 Token 計數錯誤碼、`Hi` 正常回應、`MODEL_OUTPUT_LIMIT_REACHED` + `reasoning_exhausted`、`MODEL_INCOMPLETE`、`response.failed`（含/不含 usage）、SSE 跨 chunk UTF-8 / 尾行 `[DONE]` / 異常 JSON / 斷線 / AbortSignal、Web search 缺 provider 與重複迴圈上限 |
| **PR-14** | `scripts/chat-stability-benchmark.mjs` | 建立可重現本地全鏈路基準腳本 |

---

## 3. 本地端到端效能基準（PR-14）

- **環境**：Node.js `v22.23.5`、`linux` `x64`（時間戳 `2026-12-23T17:13:33.982Z`）
- **重現命令**：`node scripts/chat-stability-benchmark.mjs`

| 情境 | Iterations | 內部 TPS | P50 (ms) | P95 (ms) | P99 (ms) | 上游請求/任務 | Token 計數請求/任務 | DB 回合寫入/任務 | 結算一致性 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `Hi (no plugin schemas)` | 100 | 735.8 | 1.215 | 2.170 | 2.887 | 2 | 1 | 2 | 100/100（800 tokens） |
| `Hi (with strict plugin schemas)` | 100 | 794.7 | 1.099 | 1.879 | 2.425 | 2 | 1 | 2 | 100/100（800 tokens） |

| 併發數 | Tasks | 內部穩定 RPS | P50 (ms) | P95 (ms) | P99 (ms) |
|---:|---:|---:|---:|---:|---:|
| 1 | 64 | 861.7 | 1.024 | 1.806 | 2.945 |
| 2 | 64 | 868.6 | 2.084 | 3.237 | 4.057 |
| 4 | 64 | 963.1 | 3.968 | 5.020 | 5.215 |
| 8 | 64 | 1,057.8 | 7.082 | 10.444 | 10.545 |

---

## 4. 未於本地量測與無法直接驗證項目

| 項目 | 狀態 | 說明 |
|---|---|---|
| 真實 OpenAI / 供應商延遲與 `"Hi"` 實機回應 | `UNMEASURED_EXTERNAL` | 本環境無正式 `OPENAI_API_KEY`；須於部署後執行驗收測試 A |
| Cloudflare Worker CPU ms / Subrequests | `UNMEASURED_EXTERNAL` | 須於 Cloudflare 正式環境 Observability 量測 |
| Neon SQL queries / Compute time / Free Tier | `UNMEASURED_EXTERNAL` | 本次未變更 SQL migration；CI `verify` 會以 Postgres 16 驗證既有 SQL 契約 |
| 真實 Web Search / Imagine Provider 呼叫 | `UNMEASURED_EXTERNAL` | 本環境僅驗證契約與未設定時回傳 `WEB_SEARCH_PROVIDER_UNAVAILABLE` |

> **註**：先前觀察到的 `107,853` Token 消耗屬歷史執行紀錄，現有證據不足以證實全數源於工具重試。

---

## 5. 本地驗證結果摘要

- **靜態建置**：`python3 scripts/build.py`（exit `0`）
- **Python 建置測試**：`python3 -m unittest discover -s tests -v`（`7/7 OK`）
- **後端完整測試**：`npm --prefix backend test`（`262 tests`：256 pass、0 fail、6 skipped PG-only）
- **故障注入測試**：`node --test backend/test/model-stability.test.mjs`（`5/5 pass`）
- **Playwright Chromium E2E**（本地）：`chat_ui.py`、`chat_stream_ui.py`、`imagine_web_ui.py`、`usage_global_ui.py`、`chat_responsive_ui.py` 皆一次通過；`chat_multitab.py` 首次於 line 377 `.replica-stream` 逾時（與既有 PR #105 CI 相同時序現象），重跑後通過（exit `0`）。

