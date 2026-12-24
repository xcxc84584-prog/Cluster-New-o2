# Collab × LPS VNext — PR #118 實際執行路徑修復

## 判定
READ_ONLY 為刻意保留的遠端／Web 安全模式。Worker 沒有本機原生檔案控制權，因此 Worker 狀態仍是 mergeEnabled:false (NO_SERVER_MOUNT_WRITER)。不能由此推論所有 Collab 合併功能被關閉，也不能直接改旗標。原 PR 的 AUTONOMOUS 僅接上樹結構；CLI 沒有 mode 參數、run 仍使用獨立唯讀模型、Coordinator 的 executor 為 null。PRD 01/05/18 原先不達標。

## 本次修復
- 相同正式 Chat 工具入口：BYOK Chat 可用 `wps collab runtime create --mode autonomous --prompt ... --budget ...`，再用 `wps collab runtime run --tree-id ...`；spawn/dispatch/await/collect 保持 Registry 與六語說明。AUTONOMOUS 綁定來源聊天室，需 SQL 020 的 session-bound runtime 函式；不要求配置 shared Web model，且外部 MCP 仍只使用 READ_ONLY。使用者金鑰不儲存於協作樹。
- 瀏覽器使用現有 unified Agent executor / Chat Linker。Worker 仍掌握樹、CAS、Lease、Fencing、模型輪次與實際 Provider 用量；瀏覽器不能提交整棵狀態或偽造 token 用量。模型輪次先登記 pending，使用原 Chat API 的精確 input count + provider usage，完成帳本後再更新 Agent 預算；未知結果不自動重送。child await 釋放 slot，等待直屬子任務終態後以獨立模型 task 恢復。
- WPS 原生掛載權限、命令政策與獨立 LPS QUERY/AUTO/DENY 保留。Agent 更新採用既有 native merge prepare/commit；新增 agent-create / agent-delete 是既有 MCP CRUD 交易階段的同引擎、本地 Agent 專屬授權葉節點，非第二套儲存。交易暫存綁定 actor/tree/agent/fence。提交必須通過明確單次確認，使用原版本/hash 驗證、寫入仲裁與復原契約。禁止 scoped Agent 以 Direct/Stream mutation 逃過交易階段。
- LPS 回執只從 server task record 確認，Agent 不能覆寫自己的 trace/identity；保留失敗回執，不把模型自述當作權威。加密 task context/resources/params，既有 prompt/result cipher 契約不變。
- 狀態分離：Worker 的 mergeEnabled:false、agentMergeSupported、CLI 的 agentMergeEnabled（具備實際 browser executor 才為真）。本機擁有者與 MCP 原有交易能力維持。未接通的能力不宣稱可用。

## 30 項 PRD 核對（本次修復）
| PRD | 狀態 | 證據／限制 |
|---|---|---|
| 01 | 已接線，測試 | 真實 Collab API → browser unified linker → Chat route，測試供應商 SSE fixture，不是付費模型 |
| 02 | 已接線，測試 | scope 綁定的 spawn；原 PR 多層鏈測試保留 |
| 03 | 已接線，測試 | CAS 任務、browser 自主調度；context 加密 |
| 04 | 已接線，測試 | 真實路由 spawn → await WAITING → 子任務 → parent resume、collect |
| 05 | 部分驗收 | WPS 掛載交易更新/建立/刪除、LPS 狀態走共用入口；完整所有 Plugin 真實供應商需重測 |
| 06 | 原 PR 測試保留 | 2^L live quota，INF 無等級 cap |
| 07 | 原 PR 測試保留 | 無深度及直接子數拒絕 |
| 08 | 原 PR 測試保留 | CAS 配額及冪等 |
| 09 | 部分驗收 | 失效 fence 拒絕，未知結果不重送；進行中遠端 writer 的取消／終止仍須核對停止證據，不宣稱自動安全接管 |
| 10 | 未完整驗收 | 頁面存活時可依已有 Chat 背景條件執行；關閉所有瀏覽器後無本機掛載／BYOK 執行器，不能宣稱完全離頁無中斷 |
| 11 | 部分驗收 | LPS server receipt/trace 核對；實際 Agent 回述需真實模型 |
| 12 | 原 PR 測試保留 | 終態去重、完整 signature；本次保留錯誤回執 |
| 13 | 原 PR 測試保留 | Alias/Cmdlet 控制解析、Windows CI 原 PR 通過 |
| 14 | 已核對 | 原 PR 確定性抑制；本次增加作用域與交易錯誤分類 |
| 15 | 待實機 | Windows CI fixture 非使用者電腦，Collab→實機 LPS 並未於此執行 |
| 16 | 部分核對 | 沿用原 AUDIT，不新增平行 WPS/Chat/LPS 執行架構 |
| 17 | 部分核對 | 共用 Chat Linker、Native Stream/CRUD、execution-contract |
| 18 | 部分驗收 | 補齊實際路徑，見下列資料流；本次 SQL/byte 次數尚未完整量測 |
| 19 | 原 PR 報告 | 真實雲端觀測未測 |
| 20 | 部分驗收 | Agent scope/trace 校驗，server receipt；真實 Windows 未測 |
| 21 | 待正式測量 | Neon Free CU 尚未取得觀測 |
| 22 | 待正式測量 | Cloudflare Free edge CPU/requests 尚未取得觀測 |
| 23 | 原 PR benchmark | 本次新 browser round/lease path 應重測，舊數值不能算本次測量 |
| 24 | 部分 | worker heartbeat 使用原 SQL 020；授權與 fence 檢查不能為效能省略 |
| 25 | 待正式測量 | 無真實容量改善倍數 |
| 26 | 部分 | model pending/settled CAS、trace；尚未完整跨服務事件鏈驗證 |
| 27 | 原 PR + 本次 | LPS scope 與 receipt 檢查 |
| 28 | 原 PR 實作 | 雲端儲存/資源成本仍未測 |
| 29 | 部分驗收 | 錯 room、stale fence、虛假完成、重複 claim、native 交易跨 Agent / 撤銷阻擋；重啟/真實故障注入待測 |
| 30 | 待完整 CI／實機 | PR 維持未合併 |

### 真實路徑（此處是程式接線，不是效能數據）
Chat → CommandCore → /api/v1/collab create / claim → encrypted Neon session runtime CAS → browser unified agent executor → /api/v1/collab model → existing Chat API / provider exact count + SSE / AI round ledger → worker usage CAS → browser current tool authorization / fenced WPS Stream or LPS Gateway → wait/complete CAS → parent collect.

安全限制：未確認結果、斷線或停止證據不足時，禁止自動重放與宣告成功。瀏覽器中斷後仍需實作完整持久化 writer/lease reconciliation；單純重新開頁不能保證繼續未完成的工具。LPS 的實際操作需用戶連線 Windows。沒有新的 SQL migration，正式需先執行已存在的 020；若尚未部署，status 可見 AUTONOMOUS 不可用。

### 測試與 CI
- 新測試 `backend/test/collab-browser-runtime.test.mjs` 透過實際 collabRoute、Chat API 與 unified linker（受控 SSE provider fixture），驗證精確 measured tokens、spawn/await/子 Agent LPS 狀態、collect、room/fence、假完成拒絕。
- `tests/collab_native_merge_ui.py` 擴充真實 Chromium 原生 OPFS：獨立 Agent 交易 scope、撤銷阻止提交、更新/建立/刪除原生文件，以及 Direct mutation 拒絕；保留原本 owner/MCP 斷言。
- 原 CI 的 code_editor_ui.py 大文件 hasMid 失敗以原測試完整重跑，未弱化斷言、未改無關 Code Editor 功能。
- 完整 CI 與實體 Windows/正式部署依 GitHub 最新 head 結果另驗收。不得將 fixture 或本機 RPS 標為正式測試。
