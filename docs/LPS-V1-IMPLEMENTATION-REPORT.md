# Cluster New-o2｜LPS V1.0 & Explorer 側邊欄整合實作驗收報告

- **基準分支**：`origin/main` (`b349955 fix(chat): reconcile committed BYOK model and credential before attachment send (#116)`)
- **實作分支**：`feat/lps-explorer-integration`
- **需求來源**：
  - `Explorer 側邊欄整合 LPS`（含 WPS／LPS 獨立滑動容器、響應式、六語系、七色＋自訂調色盤、不複製參考 HTML）
  - `Cluster_New_o2_LPS_30_PRD_Code_Audited-5r8qpb.md`（S1–S6，PR-01..PR-30）

## 1. 原始碼稽核與複用／新增清單

| 分類 | 模組／檔案 | 動作 | 說明 |
|---|---|---|---|
| Policy / MainCore | `modules/core/ai-main-core.mjs`, `backend/src/core/main-core.mjs` | EXTEND | 新增凍結 `LPS_POLICY`（1–1440 分鐘、預設 60、Port 1024–65535、最大裝置數、單機並行上限、輸出上限、心跳過期與逾時），維持單一權威來源。 |
| Command Core | `modules/command-core/registry.mjs`, `modules/command-core/index.mjs` | EXTEND | 擴充 `wps direct system lps {register,unregister,list,inspect,status,execute}`（解析深度 5），保留既有 `wps system status` 與 `lps ...` 拒絕（`UNKNOWN_COMMAND`）行為。 |
| LPS Contracts & Core | `modules/lps/{contracts,registry,store,conflict-guard,runtime-lifecycle,launcher,gateway,index}.mjs` | ADD | 獨立 ROOT DTO／校驗／遮罩／Execution Signature、flat ROOT 規格與 JSON 匯出、Actor 隔離命令 Store（含一次性權限快照與版本樂觀鎖）、細粒度寫入／Git Worktree 衝突保護（無裝置級互斥鎖）、多 Session 生命週期與休眠時鐘跳躍到期檢查、固定 SHA-256 的 Windows `.cmd` 啟動器產生器、瀏覽器 API Client 與執行授權 Gateway。 |
| LPS UI | `modules/lps/panel.mjs` | ADD | 正式三頁籤介面（命令名單／執行紀錄／設定），複用 Cluster SVG 圖示、`.wps-tabs`／`.wps-row`／`.wps-settings-faq`／`.wps-scroll-frame` 設計系統、六語系（`zh`, `en`, `fr`, `ja`, `es`, `hi`）與全域 CSS 變數（零硬編碼 hex 色碼）。 |
| Shared Scroll & Theme CSS | `modules/wps/panel.css`, `modules/wps/panel.mjs` | EXTEND | 為 `#wpsWorkspace`／`#lpsWorkspace` 新增固定工具列與 `.wps-scroll-frame` 獨立滑動容器（`overflow-y: auto; overscroll-behavior: contain; touch-action: pan-y`），並確保 `.lps-pair-dialog[open]` 關閉時不佔用版面高度。 |
| Explorer Shell | `ui/workspace.html`, `ui/workspace.js`, `ui/permission-host.mjs` | EXTEND | 於 `#wpsNav` 正下方新增 `#lpsNav`（「本地命令功能」／`Local PowerShell`，終端機圖示加底座 `M8 22h8`）、`#lpsWorkspace`、`/database` 管理員模式隱藏、`switchPage`／`openModule`／`localStorage` 視圖記憶、登出／重設清理與刪除日誌同步刷新。 |
| Chat / Tool Activity | `modules/chat/tool-activity.mjs`, `modules/chat/wps-linker.mjs` | EXTEND | 新增六語系 LPS 階段（`LPS_CONNECTING`, `LPS_AUTHORIZING`, `LPS_EXECUTING`, `LPS_STREAMING`, `LPS_COMPLETED`, `LPS_ERROR`, `LPS_EXPIRED`）、`terminal` 圖示、`LPS · ` 前綴與確定性 LPS 錯誤分類。 |
| Backend / DB / Build | `db/019_lps.sql`, `backend/src/lps-{assets,store,api}.mjs`, `backend/src/google-store.mjs`, `backend/src/index.mjs`, `scripts/lps-windows-runtime.ps1`, `scripts/build.py` | ADD / EXTEND | Worker-only LPS 靜態資產與 `runtime-manifest.json`（真實 SHA-256）、冪等 PostgreSQL Schema `cluster_o2_lps.{pairings,devices,tasks}`（無單一任務互斥唯一索引）、`/api/v1/lps` 與 `/api/v1/lps/device/*` 路由、排程 `sweep()` 清理。 |
| Tests & CI | `backend/test/lps.test.mjs`, `tests/lps_ui.py`, `tests/fixtures/lps-memory.mjs`, `tests/fixtures/oauth-ui.mjs`, `tests/test_build.py`, `tests/mind_map_note_ui.py`, `tests/database_admin_ui.py`, `.github/workflows/checks.yml` | ADD / EXTEND | 單元／安全／API／整合／可選 PG 冪等測試、Playwright Chromium E2E 回歸、建置資產檢查與 CI 接入。 |

- **CSS 硬編碼色碼檢查**：`sed -n '100,164p' modules/wps/panel.css | rg -n '#[0-9a-fA-F]{3,8}'` → 無命中（`NO_HEX_IN_LPS_CSS`）。
- **參考 HTML 處理**：未複製 `cluster_lps_ui_v10_device_settings-asenpv.html` 之 CSS／HTML／mock 資料。
- **Worker-only 隔離**：`pages-dist/assets/lps` 不存在；`backend/dist/assets/lps/{panel.mjs,runtime.ps1,runtime-manifest.json}` 僅隨 Worker 部署。

## 2. API、資料庫與安全控制

### HTTP 路由
- **瀏覽器端（Cookie `__Host-cluster-o2` + 同源 `Origin` CSRF 檢查）**：`POST /api/v1/lps`
  - `device.list`, `pairing.issue`, `pairing.complete`, `device.stop`, `device.reconnect`, `device.unbind`, `task.enqueue`, `task.poll`, `task.cancel`, `task.list`
- **Windows 本地 Runtime 外連（Bearer device token digest，無 Worker → localhost 連線）**：
  - `POST /api/v1/lps/device/register`（單次配對 Token 原子消耗）
  - `POST /api/v1/lps/device/heartbeat`
  - `POST /api/v1/lps/device/poll`
  - `POST /api/v1/lps/device/event`

### 資料庫 Schema（`db/019_lps.sql`）
- Schema：`cluster_o2_lps`，資料表：`pairings`, `devices`, `tasks`（無 single-active-task 唯一索引，支援並發至 `device.max_sessions`）。
- 權限：最小權限授予 `cluster_o2_google_worker`。

### 安全強化
- 配對 Token 採一次性原子消耗（`used_at IS NULL AND revoked_at IS NULL AND expires_at > now()`），瀏覽器 `pairing.complete` 強制核對 `actor_id`。
- 任務參數與執行結果使用 `O2_FLOW_KEY` 派生 AES-GCM 密鑰與 `actorId:taskId:kind` AAD 加密保存。
- `redactSensitive` 遮罩 `Bearer`、`lps_pair_*`、`lps_dev_*`、`sk-*` 與 URL token 查詢參數；稽核日誌不含原始 Token。
- Windows `.cmd` 啟動器固定內嵌 `runtime-manifest.json` 的 SHA-256（建置時實測：`6a887e72a2216f8ba262d90f70f058dcf30bb3a2167cc96dd13a13925b1c2762`，`4735` bytes），不請求 UAC 提權、不寫入 `schtasks`／`RunOnce` 永久自啟動。
- `scripts/lps-windows-runtime.ps1` 跳脫 `working_directory` 單引號並限制 `command_id` 為 `[a-zA-Z0-9_-]`，杜絕指令注入。
- 執行結果附帶 SHA-256 Execution Signature（`createExecutionSignature` / `verifyExecutionSignature`），竄改即拋出 `LPS_SIGNATURE_TAMPERED`。

## 3. PR-01..PR-30 與 Explorer 整合驗收矩陣

| 項目 | 狀態 | 證據／說明 |
|---|---|---|
| Explorer `#lpsNav` 位置（`#wpsNav` 正下方）、主標「本地命令功能」、副標 `Local PowerShell`、終端機底座圖示、選取高亮、管理員隱藏 | PASS | `ui/workspace.html`, `ui/workspace.js`, `tests/lps_ui.py`, `tests/mind_map_note_ui.py`, `tests/database_admin_ui.py` |
| WPS／LPS 獨立滑動容器（分頁列與工具列固定） | PASS | `modules/wps/panel.css`, `modules/wps/panel.mjs`, `modules/lps/panel.mjs`, `tests/lps_ui.py` |
| 響應式（手機 375×760、平板 768×1024、桌面 1280×800）、側邊欄開合與視圖記憶 | PASS | `tests/lps_ui.py`, `tests/workspace_shell_ui.py` |
| 六語系與七色＋自訂調色盤對比（>=4.5） | PASS | `tests/lps_ui.py`, `tests/oauth_ui.py` |
| PR-01..PR-04：Policy、Protocol 版本協商、Flat ROOT 規格、無 shell 字串拼接、`wps direct system lps` 深度 5 路由 | PASS | `backend/test/lps.test.mjs` |
| PR-05..PR-06：LPS Store v0 遷移、重複註冊保護、一次性權限快照（獨立於 WPS）、樂觀版本鎖與批量刪除 | PASS | `backend/test/lps.test.mjs`, `tests/lps_ui.py` |
| PR-07：Gateway 獨立權限檢查（`DENY`/`QUERY`/`AUTO`）與隔離稽核事件（`plugin_id: 'lps'`, `source_channel: 'LPS'`） | PASS | `backend/test/lps.test.mjs`, `tests/lps_ui.py` |
| PR-08..PR-10：Worker API、AES-GCM、CSRF、單次配對 Token、Neon Schema `db/019_lps.sql` | PASS（PG 實庫待 CI/正式驗證） | `backend/test/lps.test.mjs` 通過 API/記憶體 fixture；`db/019_lps.sql` 冪等測試於 CI `verify` job 執行 |
| PR-11..PR-12：Windows `.cmd` 啟動器（1–1440 分鐘、CRLF、SHA-256 校驗、無 UAC/自啟動）與瀏覽器下載 | PASS（Windows 實機執行為 UNMEASURED） | `backend/test/lps.test.mjs`, `tests/lps_ui.py` |
| PR-13..PR-17：多 Session 並行、單一 Session 取消、休眠時鐘跳躍到期清理、非冪等斷線 `UNKNOWN_OUTCOME`、Stop/Reconnect/Unbind | PASS（JS 模擬與 API 層）；Windows 實機為 UNMEASURED | `backend/test/lps.test.mjs`, `tests/lps_ui.py` |
| PR-18..PR-20：Execution Signature 防竄改、有界輸出通道遮罩、寫入路徑與 Git Worktree 衝突保護 | PASS | `backend/test/lps.test.mjs` |
| PR-21..PR-27：三頁籤正式 UI、命令搜尋/篩選/右鍵與長按多選批量刪除/JSON 下載、執行紀錄篩選展開刪除、設定頁 MCP/裝置獨立滑動與配對彈窗 | PASS | `tests/lps_ui.py` |
| PR-25：Chat Tool Activity 六語系 LPS 階段、`LPS · ` 前綴與確定性錯誤分類 | PASS | `backend/test/lps.test.mjs` |
| PR-28..PR-30：建置資產隔離、全回歸測試與 CI 工作流程接入 | PASS | `tests/test_build.py`, 全部 10 個 Playwright 套件, `.github/workflows/checks.yml` |

## 4. 實測指令與結果

| 指令 | 結果 |
|---|---|
| `python3 scripts/build.py` | Exit 0（`backend/dist/assets/lps/{panel.mjs,runtime.ps1,runtime-manifest.json}` 已產出，無 `pages-dist/assets/lps`） |
| `python3 -m unittest discover -s tests -v` | `Ran 7 tests in 13.695s — OK` |
| `npm --prefix backend test` | `tests 318 / pass 311 / fail 0 / skipped 7`（7 項需 `O2_TEST_PG_URL`，其中包含 `db/019_lps.sql` 冪等測試） |
| `tests/lps_ui.py` | Exit 0（PASS） |
| `tests/workspace_shell_ui.py` | Exit 0（PASS） |
| `tests/oauth_ui.py` | Exit 0（PASS） |
| `tests/mind_map_note_ui.py` | Exit 0（PASS） |
| `tests/database_admin_ui.py` | Exit 0（PASS） |
| `tests/artifact_command_ui.py` | Exit 0（PASS） |
| `tests/chat_ui.py` | Exit 0（PASS） |
| `tests/permission_panel_browser.py` | Exit 0（PASS） |
| `tests/agent_claim_ui.py` | Exit 0（PASS） |
| `tests/ui_smoke.py` | Exit 0（PASS） |

## 5. 尚未實測／需於正式環境確認項目（UNMEASURED）

- **Windows 實機執行 `.cmd` 與 `scripts/lps-windows-runtime.ps1`**：目前環境為 Linux 容器，未實際於 Windows 執行 PowerShell 背景常駐、關閉視窗存活、子行程樹回收與休眠恢復行為。
- **Cloudflare Worker 正式邊緣部署與排程 `scheduled()` 觸發**：未對正式 Cloudflare 帳戶執行部署與壓測，Worker CPU ms / memory / RPS 實測值待正式部署後補充。
- **Neon 正式環境執行 `db/019_lps.sql` 與 CU-hours 影響**：本機無 `O2_TEST_PG_URL`；SQL 冪等性將於 GitHub Actions `verify` job 對 PostgreSQL 16 實例驗證，正式 Neon 遷移需於部署時手動執行。

## 6. 部署與回滾步驟

### 部署
1. 於 Neon 目標資料庫執行 `db/019_lps.sql`（具冪等性，可重複執行）。
2. 執行 `python3 scripts/build.py` 確認 `backend/dist/assets/lps/runtime-manifest.json` 產生且雜湊對應 `runtime.ps1`。
3. 確認 Cloudflare Worker 已配置既有 `O2_FLOW_KEY` 密鑰並部署 `backend/`。
4. 確認 `pages-dist/` 不含 `assets/lps`。

### 回滾
1. 將 Cloudflare Worker 回退至上一穩定版本（`#lpsNav` 與 `/api/v1/lps` 隨 Worker 移除）。
2. 若需完整清除資料庫狀態且無須保留稽核資料，可在確認備份後執行 `DROP SCHEMA IF EXISTS cluster_o2_lps CASCADE;`（預設保留資料不破壞既有表結構）。
