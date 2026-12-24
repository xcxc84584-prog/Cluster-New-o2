# Cluster New-o2｜LPS V1.0 / V1.1 & Explorer 側邊欄整合實作驗收報告

- **基準分支**：`origin/main` (`b349955 fix(chat): reconcile committed BYOK model and credential before attachment send (#116)`)
- **實作分支**：`feat/lps-explorer-integration`（PR #117）
- **需求來源**：
  - `Explorer 側邊欄整合 LPS`（含 WPS／LPS 獨立滑動容器、響應式、六語系、七色＋自訂調色盤、不複製參考 HTML）
  - `Cluster_New_o2_LPS_30_PRD_Code_Audited-5r8qpb.md`（S1–S6，PR-01..PR-30）
  - `Cluster New-o2｜LPS V1.1 修復與配對流程完善 PRD`（PRD-31..PRD-42）
- **BVnote-v4 對照報告**：[`docs/LPS-V1-1-BVNOTE-COMPARISON.md`](./LPS-V1-1-BVNOTE-COMPARISON.md)

## 1. 原始碼稽核與複用／新增清單

| 分類 | 模組／檔案 | 動作 | 說明 |
|---|---|---|---|
| Policy / MainCore | `modules/core/ai-main-core.mjs`, `backend/src/core/main-core.mjs` | EXTEND | 凍結 `LPS_POLICY`（1–1440 分鐘、預設 60、Port 1024–65535、`bindTokenTtlSec: 600`、WHATWG `blockedPorts`、單機並行上限、輸出上限、心跳與逾時）。 |
| Command Core | `modules/command-core/registry.mjs`, `modules/command-core/index.mjs` | EXTEND | `wps direct system lps {register,unregister,list,inspect,status,execute}`（深度 5），V1.1 新增 `executable`、`fixed-args`、`arg-schema`、`working-dir`、`allowed-dirs`、`timeout-sec`、`command-revision` 結構化參數，保留既有 `wps` 與 `lps ...` 拒絕（`UNKNOWN_COMMAND`）。 |
| LPS Contracts & Core | `modules/lps/{contracts,registry,store,conflict-guard,runtime-lifecycle,launcher,gateway,index}.mjs` | ADD / EXTEND | 六態裝置狀態機 `LPS_DEVICE_STATES`、受限 Port 阻擋、`lps_boot_*`/`lps_bind_*`/`lps_dev_*` 遮罩、`resolveLpsExecutionPlan` 純 `argv` 解析與版本／目錄白名單驗證、獨立權限快照 Store、無裝置互斥鎖的寫入與 Git Worktree 衝突保護、多 Session 生命週期與 `PENDING_BIND` 拒絕選取、兩段式 `.cmd` 啟動器與 Execution Signature。 |
| LPS UI | `modules/lps/panel.mjs` | ADD / EXTEND | 正式三頁籤介面（命令名單／執行紀錄／設定），六語系、`PENDING_BIND`「待綁定」狀態與「完成綁定」按鈕、完整配對錯誤分類訊息、送出後立即清空 Token 輸入欄、以後端權威回應更新狀態。 |
| Shared Scroll & Theme CSS | `modules/wps/panel.css`, `modules/wps/panel.mjs` | EXTEND | `#wpsWorkspace`／`#lpsWorkspace` 固定工具列與 `.wps-scroll-frame` 獨立滑動容器；V10 設定頁 MCP 卡片緊湊無滑動、`.lps-device-head` 標題與按鈕單列靠右對齊、裝置清單獨立滑動（`min-height: 200px`）；零硬編碼 hex 色碼。 |
| Explorer Shell | `ui/workspace.html`, `ui/workspace.js`, `ui/permission-host.mjs` | EXTEND | 於 `#wpsNav` 正下方新增 `#lpsNav`（「本地命令功能」／`Local PowerShell`，終端機底座圖示 `M8 22h8`）、`#lpsWorkspace`、`/database` 管理員隱藏、視圖記憶、登出清理與刪除日誌同步刷新。 |
| Chat / Tool Activity | `modules/chat/tool-activity.mjs`, `modules/chat/wps-linker.mjs` | EXTEND | 六語系 LPS 階段、`terminal` 圖示、`LPS · ` 前綴與確定性 LPS 錯誤分類。 |
| Backend / DB / Build | `db/019_lps.sql`, `backend/src/lps-{assets,store,api}.mjs`, `backend/src/google-store.mjs`, `backend/src/index.mjs`, `scripts/lps-windows-runtime.ps1`, `scripts/build.py` | ADD / EXTEND | 冪等 PostgreSQL Schema（含 `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` 與 `PENDING_BIND`／`command_revision`）、`to_regclass` 排程 `sweep()` 保護、兩段式配對 API（`bootstrap_token` → `bind_token_digest` → `confirmDeviceBind`）、`heartbeat` `cancelled_task_ids` 回傳、非零退出碼強制 `FAILED`、Windows PowerShell 5.1/7 相容實機 Runtime（`ProcessStartInfo` 純 `argv`、`taskkill /T /F` 清理、暫存交接檔即時刪除）。 |
| Tests & CI | `backend/test/lps.test.mjs`, `tests/lps_ui.py`, `tests/lps_windows_e2e.mjs`, `tests/fixtures/lps-memory.mjs`, `tests/fixtures/oauth-ui.mjs`, `tests/test_build.py`, `tests/mind_map_note_ui.py`, `tests/database_admin_ui.py`, `.github/workflows/checks.yml` | ADD / EXTEND | 完整單元／安全／API／PG Parity 測試、Playwright Chromium E2E（兩段式配對 + V10 響應式 375/768/1280px）、真實 Windows `windows-lps` CI E2E Harness。 |

- **CSS 硬編碼色碼檢查**：`sed -n '100,175p' modules/wps/panel.css | rg -n '#[0-9a-fA-F]{3,8}'` → `NO_HEX_IN_LPS_CSS`。
- **Worker-only 隔離**：`pages-dist/assets/lps` 不存在；`backend/dist/assets/lps/{panel.mjs,runtime.ps1,runtime-manifest.json}` 僅隨 Worker 部署。
- **最新 `runtime-manifest.json` 實測**：`sha256: 99c3603487649f0ccdbab31d64533459c0d49afc3cae7729b219a676376941c5`，`bytes: 12720`。

## 2. V1.1 兩段式配對與命令執行契約

### HTTP 路由
- **瀏覽器端（Cookie `__Host-cluster-o2` + 同源 `Origin` CSRF）**：`POST /api/v1/lps`
  - `pairing.issue`（僅簽發單次 `lps_boot_*` 啟動憑證）、`pairing.complete`（核對 `actor_id`、`pairing_id`、`bind_token`、`local_port`、有效期與狀態；失敗碼 `LPS_PAIRING_INVALID` 401、`LPS_PORT_MISMATCH` 400、`LPS_DEVICE_REVOKED` 403、`LPS_PAIRING_ALREADY_USED` 409、`LPS_PAIRING_EXPIRED` 410）
  - `device.list`, `device.stop`, `device.reconnect`（僅重連已綁定裝置且不偽造 `last_seen_at`）, `device.unbind`
  - `task.enqueue`（拒絕 `PENDING_BIND` 回傳 `409 LPS_DEVICE_NOT_BOUND`；接受 `executable`, `argv`, `command_revision`, `timeout_sec`）, `task.poll`（含 `duration_ms`）, `task.cancel`, `task.list`
- **Windows 本地 Runtime 外連（Bearer device token digest，Worker 絕不連 localhost）**：
  - `POST /api/v1/lps/device/register`（消耗 `bootstrap_token`，寫入 `bind_token_digest`，回傳 `status: 'PENDING_BIND'`）
  - `POST /api/v1/lps/device/heartbeat`（不提升 `PENDING_BIND`；回傳 `cancelled_task_ids`）
  - `POST /api/v1/lps/device/poll`（`PENDING_BIND` 與 `STOPPED` 回傳 `null`）
  - `POST /api/v1/lps/device/event`（`exit_code !== 0` 時伺服器強制將 `COMPLETED` 轉為 `FAILED` / `LPS_NONZERO_EXIT`）

## 3. PRD-31..PRD-42 & V1.0 驗收矩陣

| 項目 | 狀態 | 證據／說明 |
|---|---|---|
| PRD-31｜修復 GitHub Actions `verify` 失敗 | PASS | 根因：`google.test.mjs` 執行 `scheduled()` 時尚未套用 `db/019_lps.sql` 導致 `42P01`。已於 `22ae807` 補上 `to_regclass` 檢查（比照既有 `sweepChatTasks`）；`verify`（含 `cp01-verify.mjs`）、`chromium`、`large-file-stress` 皆已於 commit `22ae807` 全綠。 |
| PRD-32｜CMD 下載流程 | PASS | `launcher.mjs` 僅嵌入 `bootstrap_token` 與固定 SHA-256；不含 `lps_bind_*`；`tests/lps_ui.py` 驗證真實下載。 |
| PRD-33｜CMD 啟動及 Port／Token 顯示 | PASS | `runtime.ps1` 挑選非受限可用 Port、產生 CSPRNG `lps_bind_*`、經暫存交接檔給 CMD 顯示後立即刪除；已於 GitHub Actions `windows-latest`（`windows-lps`，run `51570763127` / `51570768971`）實機驗證輸出 `Status: PENDING_BIND`、`Local Port: 18865`、`Pairing Token: lps_bind_...`、`LPS_WINDOWS_E2E_OK`。 |
| PRD-34｜手動配對驗證 | PASS | `pairing.complete` 嚴格核對 `actor_id`、`pairing_id`、`local_port`、`bind_token_digest`；`PENDING_BIND` 期間禁止派發／領取任務（`409 LPS_DEVICE_NOT_BOUND`），已於 `lps.test.mjs`、`lps_ui.py`、`lps_windows_e2e.mjs` 驗證。 |
| PRD-35｜配對生命週期（重複、過期、跨帳號、錯 Port） | PASS | `backend/test/lps.test.mjs` 驗證 401/400/403/409/410；PostgreSQL 16 實庫冪等遷移與 Parity 測試已於 CI `verify`（run `51570763127` / `51570768971`）通過。 |
| PRD-36｜LPS 命令實際執行 | PASS | `resolveLpsExecutionPlan` + `ProcessStartInfo` 純 `argv` 執行；零 Shell 拼接；伺服器拒絕非零退出碼標記 `COMPLETED`。已於 `windows-lps` 實機驗證成功輸出（`exit_code: 0`、`duration_ms`）與失敗強制 `FAILED`（`exit_code: 5`、`stderr: BOOM`）。 |
| PRD-37｜Runtime 背景執行（無提權、無自啟動） | PASS | `Start-Process -WindowStyle Hidden`（無 `-Verb RunAs`、無排程／開機自啟動）獨立背景啟動；已於 `windows-lps` 實機驗證 CMD 結束後背景存活、`lps-state.json` 不含任何 Token，且 `device.unbind` 後清理結束。 |
| PRD-38｜Session 並行與單任務中止 | PASS | `heartbeat` 回傳 `cancelled_task_ids` 精準中止單一子程序樹（`taskkill /T /F`）；已於 `windows-lps` 實機驗證取消慢任務 A 後，並行任務 B 仍正常完成（`SIBLING_OK`）。 |
| PRD-39｜裝置六態權威同步 | PASS | `PENDING_BIND`, `ONLINE`, `OFFLINE`, `STOPPED`, `EXPIRED`, `UNBOUND`；前端禁止自行推測 `ONLINE`。 |
| PRD-40｜BVnote-v4 配對對照驗證 | PASS | [`docs/LPS-V1-1-BVNOTE-COMPARISON.md`](./LPS-V1-1-BVNOTE-COMPARISON.md) |
| PRD-41｜V10 裝置設定 UI 驗收 | PASS | `tests/lps_ui.py` 實測 375px／768px／1280px：MCP 卡片無獨立滑動、標題與「刷新」「綁定新裝置」單列靠右對齊、6 台裝置獨立滑動。 |
| PRD-42｜端到端與回歸測試 | PASS（`push` 全綠） | 本地建置、`unittest`、`lps.test.mjs` 與 10 個 Playwright Chromium 套件全過；commit `34a152c` 之 `push` run [`51570763127`](https://github.com/xcxc84584-prog/Cluster-New-o2/actions/runs/51570763127) 四個 Job 全綠（`verify` 1m25s、`chromium` 8m39s、`large-file-stress` 46s、`windows-lps` 58s）。`pull_request` run [`51570768971`](https://github.com/xcxc84584-prog/Cluster-New-o2/actions/runs/51570768971) 之 `verify`、`large-file-stress`、`windows-lps`（45s）亦全綠，`chromium` 發生一筆與 LPS 無關之 `tests/code_editor_ui.py:624`（`hasMid: False`）間歇性失敗。 |

## 4. 本地與 CI 實測指令與結果

| 項目 | 結果 |
|---|---|
| `python3 scripts/build.py` | Exit 0（`runtime.ps1` SHA-256 `99c3603487649f0ccdbab31d64533459c0d49afc3cae7729b219a676376941c5`, 12720 bytes；無 `pages-dist/assets/lps`） |
| `python3 -m unittest discover -s tests -v` | 7/7 OK |
| `node --test backend/test/lps.test.mjs` | 10 tests / 9 pass / 0 fail / 1 skip（`O2_TEST_PG_URL` 未設，已由 CI `verify` 實庫通過） |
| `tests/lps_ui.py` | Exit 0（`LPS_UI_OK`） |
| `tests/workspace_shell_ui.py` | Exit 0 |
| `tests/oauth_ui.py` | Exit 0 |
| `tests/mind_map_note_ui.py` | Exit 0 |
| `tests/database_admin_ui.py` | Exit 0 |
| `tests/artifact_command_ui.py` | Exit 0 |
| `tests/chat_ui.py` | Exit 0 |
| `tests/permission_panel_browser.py` | Exit 0 |
| `tests/agent_claim_ui.py` | Exit 0 |
| `tests/ui_smoke.py` | Exit 0 |
| CI `verify`（run `51570763127` / `34a152c`） | PASS（1m25s，含 PostgreSQL 16 `db/019_lps.sql` 冪等遷移與 Parity、`cp01-verify.mjs`） |
| CI `chromium`（run `51570763127` / `34a152c`） | PASS（8m39s，含 `tests/lps_ui.py`） |
| CI `large-file-stress`（run `51570763127` / `34a152c`） | PASS（46s） |
| CI `windows-lps`（run `51570763127` / `34a152c`） | PASS（58s，`LPS_WINDOWS_E2E_OK`） |

## 5. 尚未實測／需確認項目（UNMEASURED）

- **Cloudflare Worker 正式邊緣部署與壓測**：未對正式 Cloudflare 帳戶執行部署，Worker CPU ms / memory / RPS 實測值為 `UNMEASURED`。
- **Neon 正式環境執行 `db/019_lps.sql` 與 CU-hours 影響**：CI `verify` 已於 PostgreSQL 16 驗證冪等遷移與 Parity，正式 Neon 資料庫尚未套用（`UNMEASURED`）。
- **使用者實機桌面視窗手動操作**：`windows-lps` 已於乾淨的 `windows-latest` Runner 驗證真實 `cmd.exe`、`Start-Process -WindowStyle Hidden`、PowerShell 與 `node.exe` 端到端流程；真實使用者端防毒軟體攔截率與家用 NAT／Proxy 行為為 `UNMEASURED`。
- **最終合併條件（Checkpoint A–D）**：CI 驗證與 `windows-latest` 實機 E2E 皆已通過；依規範本 PR 不自動合併，待維護者確認正式環境部署／Neon 遷移與是否重跑 `tests/code_editor_ui.py` flake 後手動核准合併。

## 6. 部署與回滾步驟

### 部署
1. 於 Neon 目標資料庫執行 `db/019_lps.sql`（冪等，支援由 V1.0 升級至 V1.1）。
2. 執行 `python3 scripts/build.py` 確認 `backend/dist/assets/lps/runtime-manifest.json` 雜湊對應 `runtime.ps1`。
3. 確認 Cloudflare Worker 已配置 `O2_FLOW_KEY` 密鑰並部署 `backend/`。
4. 確認 `pages-dist/` 不含 `assets/lps`。

### 回滾
1. 將 Cloudflare Worker 回退至上一穩定版本。
2. 資料庫預設保留 `cluster_o2_lps` 不破壞既有表；若需完整移除且無稽核保留需求，確認備份後再執行 `DROP SCHEMA IF EXISTS cluster_o2_lps CASCADE;`。
