# Cluster New-o2｜Imagine × Web Plugin V1.2 實作與驗收文件

> **分支**：`feat/imagine-web-v1.2`  
> **審查基準**：`main`（Commit / Tree `6cb8bdde472342ce8ea2d910252eb6cafcde1cc5`）

---

## 1. 架構總覽與復用設計

```mermaid
flowchart TD
  A["CLI / Chat Linker / MCP (wps)"] --> B["Plugin Gateway (modules/plugin-core/gateway.mjs)"]
  B --> C["Plugin Capability Registry (modules/plugin-core/registry.mjs)"]
  B --> D["Imagine Handler (modules/imagine/*)"]
  B --> E["Web Handler (modules/web/*)"]
  D --> F["Image Validator & Processor"]
  D --> G["Chat Image Viewer & Attachment Adapter"]
  D --> H["Binary Image Artifact Store (CAS/Lifecycle)"]
  E --> I["SSRF Safe Fetch (DNS re-check, bounded stream)"]
  E --> J["Safe HTML Extractor & Citation Formatter"]
  E --> K["Model Server Store, Calibration & Diagnostics"]
  B --> L["Unified Tool Activity (modules/chat/tool-activity.mjs)"]
```

- **不重寫既有核心**：沿用 `modules/chat/image-viewer.mjs`、`viewer-zoom.mjs`、`attachment-cards.mjs`、`storage.mjs`、`modules/artifact/lifecycle.mjs`、`modules/stream/*`、`modules/collab/*` 及 `backend/src/log-contract.mjs`。
- **雙端註冊與相容性**：
  - Chat API（`backend/src/plugins/chat-api.mjs`）匯出 `imagineTool` 與 `webTool`，由 `defaultPluginRegistry` 產生；透過 `env.O2_IMAGINE_WEB === '1'` 或 `body.plugins` 啟用，保留既有 `['wps', 'artifact_cli']` 預設工具清單相容性。
  - MCP Gateway（`backend/src/agent.mjs`）保留單一 `wps` 工具，於 `initialize` 回傳 `capabilities.plugins` metadata，並以 `parsePluginCommand` 驗證 `imagine ...`／`web ...` 指令。
  - Worker 靜態資源（`backend/src/index.mjs`、`scripts/build.py`）已將 `/assets/plugin-core/*`、`/assets/imagine/*`、`/assets/web/*` 納入白名單與打包。

---

## 2. 錯誤碼一覽

| 模組 | 錯誤碼 | 說明 |
|---|---|---|
| Plugin Core | `PLUGIN_COMMAND_DUPLICATE` / `PLUGIN_INVALID_COMMAND` / `PLUGIN_UNKNOWN_COMMAND` / `PLUGIN_INVALID_ARGUMENTS` | 命令註冊重複、語法錯誤、未註冊或參數無效 |
| Plugin Core | `PLUGIN_INLINE_BINARY_REJECTED` / `PLUGIN_RESULT_TOO_LARGE` | 禁止在 CLI 指令或工具結果中塞入大型 Base64 |
| Plugin Core | `PLUGIN_PERMISSION_DENIED` / `PLUGIN_CANCELLED` / `PLUGIN_UNAVAILABLE` | RWXD/授權拒絕、取消或處理器未就緒 |
| Imagine | `IMAGINE_EMPTY_IMAGE` / `IMAGINE_TOO_LARGE` / `IMAGINE_INVALID_HEADER` / `IMAGINE_MIME_MISMATCH` / `IMAGINE_DIMENSIONS_EXCEEDED` | 二進位圖片檔頭驗證、MIME 偽造或尺寸超限 |
| Imagine | `IMAGINE_UNSUPPORTED_FORMAT` / `IMAGINE_INVALID_DIMENSIONS` / `IMAGINE_INVALID_CROP` / `IMAGINE_CODEC_UNAVAILABLE` | 本地格式轉換／縮放／裁切錯誤 |
| Imagine | `IMAGINE_SOURCE_NOT_FOUND` / `IMAGINE_PROVIDER_UNAVAILABLE` / `IMAGINE_EMPTY_RESULT` / `IMAGINE_BLOB_MISSING` | 圖片來源無權限或未找到、供應商未配置或結果缺失 |
| Web | `WEB_INVALID_URL` / `WEB_UNSAFE_PROTOCOL` / `WEB_URL_CREDENTIALS_FORBIDDEN` / `WEB_SSRF_BLOCKED` | URL 不合法、非 HTTP(S)、內嵌憑證或私網/本機/Metadata SSRF 封鎖 |
| Web | `WEB_DNS_FAILED` / `WEB_RESPONSE_TOO_LARGE` / `WEB_TOO_MANY_REDIRECTS` / `WEB_TIMEOUT` / `WEB_NETWORK_ERROR` | DNS 失敗、回應超限、重導向過多或逾時 |
| Web | `WEB_PROVIDER_NOT_FOUND` / `WEB_INVALID_CONFIG` / `WEB_CONFIG_VERSION_CONFLICT` / `WEB_NO_ROLLBACK_TARGET` | `model_server` 設定錯誤、CAS 衝突或無可回滾版本 |
| Web | `UNSUPPORTED_TOOL` / `AUTH_FAILED` / `RATE_LIMITED` / `EMPTY_RESULT` / `INVALID_RESPONSE_SCHEMA` | `web model_server test` 診斷錯誤碼 |

---

## 3. PRD-01 ～ PRD-40 實作與驗證對照

| 階段 | PRD 項目 | 對應模組／交付 | 狀態 |
|---|---|---|---|
| **S1** | PRD-01 ～ PRD-05 | `modules/plugin-core/registry.mjs`、`gateway.mjs`、`modules/core/ai-main-core.mjs` (`IMAGINE_WEB_POLICY`) | ✅ 已實作並測試 |
| **S2** | PRD-06 ～ PRD-10 | `modules/imagine/image-validator.mjs`、`image-processor.mjs`、`adapter.mjs` (`toChatImageAttachment`, `createImageRefStore`) | ✅ 已實作並測試 |
| **S3** | PRD-11 ～ PRD-15 | `modules/imagine/adapter.mjs` (`createImagineHandler`, `createImageArtifactStore`)、`modules/chat/plugin-host.mjs`、`modules/chat/panel.html` | ✅ 已實作並通過 Chromium E2E |
| **S4** | PRD-16 ～ PRD-20 | `modules/web/ssrf.mjs`（含 IPv6 Hex 映射／NAT64／尾點阻擋）、`extractor.mjs`、`engine.mjs` | ✅ 已實作並測試 |
| **S5** | PRD-21 ～ PRD-25 | `modules/web/providers.mjs` (`DEFAULT_WEB_PROVIDERS`, `createModelServerStore`, `calibrateModelServer`, `testModelServer`) | ✅ 已實作並測試 |
| **S6** | PRD-26 ～ PRD-30 | `modules/chat/tool-activity.mjs` (`normalizeToolActivity`, `formatActivitySummary`, `createActivityThrottle`, `paintActivity`)、`panel.html` reduced-motion CSS | ✅ 已實作並通過 Chromium E2E |
| **S7** | PRD-31 ～ PRD-35 | `stageImageStreamChunks` (`adapter.mjs`)、`createCollabPluginHandoff` (`adapter.mjs`)、`modules/plugin-core/task-ledger.mjs`、Stream bounded fetch (`ssrf.mjs`) | ✅ 已實作並測試 |
| **S8** | PRD-36 ～ PRD-40 | `backend/src/plugin-assets.mjs`、`chat-api.mjs`（`body.plugins` 驗證與 `enabledTools` 閘門）、`agent.mjs`、`index.mjs`、`scripts/build.py`、`.github/workflows/checks.yml`、`backend/test/imagine-web.test.mjs`、`tests/imagine_web_ui.py` | ✅ 已實作並驗證 |

> **明確範圍界線**：本分支提供可插拔的 Provider Adapter（`provider` / `searchProvider` / `resample` / `probeProvider` / `window.clusterPluginProviders`），未在瀏覽器內捆綁第三方付費生圖或搜尋 API 金鑰；實際瀏覽器端離線執行緒解碼與線上供應商實測需搭配部署環境秘密設定與實機帳號測試。
