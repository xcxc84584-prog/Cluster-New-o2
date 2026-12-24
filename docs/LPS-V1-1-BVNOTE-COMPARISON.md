# Cluster New-o2 LPS V1.1 vs BVnote-v4 配對架構與安全對照報告（PRD-40）

- **參考倉庫**：`xcxc84584-prog/BVnote-v4`
- **核對檔案**：`local-pair-vault.js`、`local-ps-setup.js`、`local-ps-ui.js`、`tools/ps-pair-agent.mjs`、`tools/ps-setup.ps1`、`docs/local-ps-setup.md`
- **原則**：僅借鏡適合 Cluster New-o2 的配對流程與安全不變量，**不**直接複製 BVnote UI、**不**將 BVnote 的 `http://127.0.0.1:<port>` 瀏覽器直連通訊或 `node.exe` 安裝模型搬入 Cluster New-o2。

## 1. 架構與安全機制差異對照表

| 維度 | BVnote-v4（參考基準） | Cluster New-o2 LPS V1.1（本 PR） | 差異與決策理由 |
|---|---|---|---|
| **通訊拓撲** | 瀏覽器直接呼叫 `http://127.0.0.1:<port>`（依賴 CORS、Loopback Local Network Access 權限）並可選裝 `wss://` 遠端通道 | Windows Runtime **單向外連 HTTPS** 至 Cloudflare Worker（`/api/v1/lps/device/*`），Worker 絕不連線使用者 localhost | Cluster New-o2 的 Agent／MCP 與瀏覽器需共享多裝置雲端調度，外連 HTTPS 避免瀏覽器 Loopback 權限阻擋與防火牆入站設定。 |
| **本地依賴與啟動器** | 自包含 `.cmd`/`.ps1`（內嵌 Base64 Payload）下載並校驗官方 `node.exe`（22.23.5）與 24 個管理模組，前景常駐（關閉視窗停止） | 輕量 `.cmd` 下載並驗證 `runtime.ps1` 的固定 SHA-256（由 `runtime-manifest.json` 產出），直接以 Windows 內建 PowerShell 5.1 / 7+ 隱藏背景常駐（關閉視窗後依 1–1440 分鐘上限運行） | 符合 Cluster「零額外環境安裝、關閉 CMD 背景存活、無永久自啟動」需求。 |
| **Port 角色與安全性** | `TcpListener` 掃描可用 Loopback Port，排除 WHATWG Fetch 受限 Port（1719..10080） | 同樣採用 `TcpListener` 挑選可用非受限 Port 並共用 `blockedPorts` 清單（`LPS_BLOCKED_PORT`），但 **Port 僅作為本地執行個體識別與手動配對核對欄位，不是雲端連線位址** | 沿用 BVnote 的受限 Port 防護理念，同時明確區分外連架構下 Port 的語意。 |
| **配對憑證產生與兩段式確認** | Agent 啟動時產生 256-bit 隨機 Token，終端機印出 `PORT` 與 `TOKEN`；瀏覽器透過 `HMAC-SHA256` challenge 驗證，不將 Token 直接明文送出 | Cluster 下載的 `.cmd` **僅含一次性 `bootstrap_token`（`lps_boot_*`）**，**不含**手動綁定 Token；Runtime 啟動後產生 CSPRNG `bind_token`（`lps_bind_*`），僅將 SHA-256 `bind_token_digest` 註冊至後端進入 **`PENDING_BIND`**；`.cmd` 讀取暫存 `pair-ready-<id>.json` 顯示 Port／Token 後立即刪除；使用者於網頁手動輸入 Port + Token 呼叫 `pairing.complete` 原子核對後才轉為 `ONLINE`／`bound` | 防止「只下載／只執行 CMD 即提前取得授權」；同時維持伺服器零明文 Token 儲存。 |
| **Token 儲存與生命週期** | `local-pair-vault.js` 以 IndexedDB + 不可匯出 AES-GCM-256 key + owner AAD 儲存；重啟輪替 Token | 伺服器端僅存 `SHA-256(bootstrap_token)`、`SHA-256(bind_token)`、`SHA-256(device_token)`；任務請求／結果以 `O2_FLOW_KEY` 派生 AES-GCM + `actorId:taskId:kind` AAD 加密；`lps-state.json` 不落盤任何 Token；前端送出 `pairToken` 後立即清空輸入欄；配對 Token 具 `bindTokenTtlSec`（600s）與一次性失效（重放回傳 `409 LPS_PAIRING_ALREADY_USED`） | Cluster 採跨分頁／後端權威裝置清單架構，後端雜湊 + 一次性原子更新比純瀏覽器 Vault 更能防止跨帳號／跨裝置重放。 |
| **裝置狀態機** | 瀏覽器記憶體 `paired` + `auditReady` + 斷線退避重連 | 權威後端狀態機六態：`PENDING_BIND`、`ONLINE`、`OFFLINE`、`STOPPED`、`EXPIRED`、`UNBOUND`。前端禁止自行推測 `ONLINE`，所有 UI 顯示與任務派發皆以後端資料庫計算為準 | 避免假在線與未確認即執行任務。 |
| **命令執行模型** | 支援白名單診斷命令或完整授權後透過 `node` `child_process`（`shell: false`、`-EncodedCommand`）執行 | 僅執行已註冊且授權的 flat ROOT 命令規格：`resolveLpsExecutionPlan` 驗證 `executable`、`arg_schema`、`fixed_args`、`allowed_working_directories` 與 `command_revision`，由 `runtime.ps1` 透過 `[Diagnostics.ProcessStartInfo]`（`UseShellExecute=$false`、`ArgumentList` 或 MSVC `CommandLineToArgvW` 跳脫）直接執行；零 Shell 字串拼接、非零退出碼強制標記 `FAILED` | 保留 BVnote `shell: false` 精神並對齊 Cluster 獨立 ROOT 命令與細粒度權限契約。 |
| **撤銷、清理與重配對** | 透過 `stop.request` 請求優雅退出，重設保留 `deviceId`、輪替 Token | 透過網頁「停止／重連／解除綁定」控制後端狀態；`heartbeat` 回傳 `cancelled_task_ids` 並精準中止單一子程序樹（不影響其他並行 Session），撤銷或到期時以 `taskkill /T /F` 清理全部子程序樹並移除暫存交接檔 | 支援無入站連線下的即時單任務取消與到期回收。 |
| **UI 呈現** | 獨立 `local-ps-ui.js` 多頁對話框 | 複用 Cluster Explorer 側邊欄（`#lpsNav`）、WPS 設計系統、六語系、全域七色＋自訂調色盤變數（零硬編碼 hex）及 `.wps-scroll-frame` 獨立滑動容器 | 嚴格遵循 Cluster UI 一致性規範，不引入第二套 UI 系統。 |

## 2. 已採納之 BVnote-v4 概念

1. **WHATWG 受限 Port 黑名單**：採納於 `LPS_POLICY.blockedPorts`、`validateLocalPort()` 及 `Select-FreePort`。
2. **使用者主動執行 CMD 並讀取真實 Port／Token**：採納為兩段式 `bootstrap_token` → Runtime CSPRNG `bind_token` → `PENDING_BIND` → 手動確認流程。
3. **固定雜湊校驗且零提權／零永久自啟動**：採納並沿用於 `launcher.mjs` 與 `runtime-manifest.json`。
4. **無 Shell 字串拼接執行（`shell: false`）與嚴格 UTF-8 BOM-less 狀態寫入**：採納於 `resolveLpsExecutionPlan` 與 `runtime.ps1`。
5. **明確區分錯誤類別**：區分 `LPS_PORT_MISMATCH`、`LPS_PAIRING_EXPIRED`、`LPS_PAIRING_ALREADY_USED`、`LPS_PAIRING_INVALID`、`LPS_BLOCKED_PORT`、`LPS_DEVICE_NOT_BOUND`。

## 3. 明確不移植項目

- 不移植 BVnote 的 `http://127.0.0.1:<port>` 瀏覽器直連 CORS/Loopback 配對通道。
- 不在 Windows 下載或安裝額外 `node.exe` 與 24 個管理模組。
- 不複製 BVnote 的 HTML/CSS 對話框樣式與語言檔案。
- 不將 BVnote 的 `local-pair-vault.js` IndexedDB 明文配對記憶搬至 Cluster（Cluster 裝置清單以後端資料庫為唯一權威來源）。
