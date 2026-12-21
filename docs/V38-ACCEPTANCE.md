# Cluster New-o2 V38｜逐項驗收

核對基準：V37 與《Cluster — 系統架構、開發規範與 PRD V1.0》§11 的十二條對照。下表只簽核 V38 涉及的程式碼，不把原始 PRD 的 Windows、遠端稽核或平台驗收當成已完成。

| 條 | V38 證據 | 判定 |
|---|---|---|
| 01 分類切片 | 既有 Stream chunk policy，PDF 用版本化 manifest，校驗區間大小 | 此範圍通過 |
| 02 存儲歷史 | 加密 IndexedDB journal 保留已提交版本；附件移除不直接刪底層資料 | 此範圍通過 |
| 03 驗證 | 每塊完整性、整檔 SHA-256、版本衝突、格式及資源邊界；修復報告區分完成與抽樣 | 此範圍通過 |
| 04 安全 | Room ownership、Actor 隔離、原有加密、Markdown 原始碼不改寫、拒絕未授權變更；無新 OS 執行能力 | 本機回歸通過；真機簽核待做 |
| 05 權限 | 既有 Artifact Scope、WPS RWXD 與命令政策未擴權 | 此範圍通過 |
| 06 傳輸 | Worker transferable、PDF.js Range、commit receipt；Typst 編譯仍需一次輸出 | 本機通過；遠端 ACK 不在此範圍 |
| 07 恢復 | 無回執提交可依既有 call ID 取回版本；重編譯後可重用已驗證分塊；修復次數跨分頁恢復 | 本機故障注入通過 |
| 08 Task | 既有 PDF 渲染、品質、模板和下載各自用公開接口；未新增跨組件私有呼叫 | 此範圍通過 |
| 09 黑箱轉譯 | 主程式保留 Typst 排版 Worker 與隔離的 per-job compiler；PDF.js 只檢視／分析 | 此範圍通過 |
| 10 Plugin／事件鏈 | 現有 Registry/CLI Path；測試檢查語言、權限及 Artifact operation/chain ID | UI 與本地鏈通過；遠端鏈待驗證 |
| 11 MainCore／SubCore／Linker | 互動、編譯、品質、索引、渲染、續跑參數集中，沿用既有 Linker 契約 | 此範圍通過 |
| 12 統一日誌 | 既有 User Log、Artifact 稽核，PDF 階段與快取只記白名單與計數、不記內容 | 本機通過；正式環境跨服務稽核未全驗 |

## 可重現的 Worker 測量

`python scripts/build.py` 後執行 `python tests/pdf_worker_benchmark.py`。以 headless Chromium 158、單頁小型 Typst 和強制啟用高資源模式的測試能力值，做一組實測；非實體裝置普遍速度。

| 情境 | 編譯就緒 ms | WASM 編譯 ms | 產出與結構驗證 ms |
|---|---:|---:|---:|
| 新 Worker | 513.1 | 158.7 | 757.6 |
| 重用 Worker | 68.5 | 13.9 | 140.8 |
| 取消後新 Worker | 593.1 | 128.0 | 767.6 |

三份 PDF 逐一用 PDF.js 提取文字，未出現其他任務的標記；取消後確實終止舊 Worker，再建新 Worker。主執行緒 JS heap 在整組測試起／訖分別為 1,363,772／2,192,020 bytes，這不是 Worker/WASM 記憶體、整體 RSS 或峰值。沒有同條件 V37 比較。

## 尚未完成

- 真實 Android/iOS 手勢及記憶體壓力、Worker/WASM 實際峰值；Chromium 仿真及資源覆寫不能替代。
- 需真實模型支援的語意／視覺判讀與 QA；目前只有 PDF.js 確定性檢查，未傳圖給模型。AI 修復經既有工具流程受理，未上線驗收真實模型。
- 多服務稽核傳遞、環境／安全驗收及 Cloudflare 後部署驗證；未合併前不提供已部署保證。

### 1／100／500 頁 V37 對照

同一套 Chromium 測試分別載入 V37 與 V38，使用相同 PDF.js／Typst 資產與合成文件。每組一次冷啟與一次重複請求；V37 第二次仍新開 Worker。比較欄只看 Typst 完成事件，不把兩版不同的後續品質分析時間算進編譯。

| 頁數 | V37 冷／第二次完成編譯 (ms) | V38 冷／重用完成編譯 (ms) | V38 冷／重用 WASM 線性容量 (MiB) | 重複請求 PDF bytes（兩版相同） |
|---:|---:|---:|---:|---:|
| 1 | 1129.4／726.8 | 807.2／61.8 | 50.5／70.7 | 6,585 |
| 100 | 778.2／702.2 | 745.2／92.0 | 52.8／73.0 | 106,225 |
| 500 | 839.7／1006.3 | 872.6／269.6 | 66.7／94.3 | 512,299 |

這是測試樣本，不是普遍效能保證。500 頁的 V38 冷啟反而略慢；重用較快，但線性容量也較高。初始化成功後釋放 JS 持有的原始 WASM 檔 bytes；工作結束時若線性容量無法核實或超過 256 MiB，就終止 Worker 而不放回閒置池。此門檻限制保留，不是在編譯中限制總記憶體的硬上限。線性容量不是實際佔用／整個 Worker 的峰值，V37 未提供同口徑記憶體數據。

重跑 V38：`PDF_BENCH_PAGES=1,100,500 python tests/pdf_worker_benchmark.py`。V37：用獨立建置目錄設定 `PDF_BENCH_ROOT`，另設 `PDF_BENCH_BASELINE=1`。預設 CI 只跑單頁、確認實際 Worker 重用／取消／資料隔離，並不使用脆弱的耗時門檻。

## T01–T40 驗收索引

「本機」意指瀏覽器、Node 或封裝檢查；不是實體手機或正式站驗收。CI 以 PR 當前提交為準。

| ID | 證據／限制 |
|---|---|
| T01–T05 | `attachment_ui.py`：卡片無眼睛按鈕、開啟檢視器、單項長按、同手勢不誤觸；未放手不能按刪除。 |
| T06–T08 | `modal_guard_ui.py`：原生多層彈窗、實際 CSS 開啟動畫、移動取消、處理中重複按鍵；實體 Safari 未測。 |
| T09–T13 | `attachment_ui.py`：原生下載逐 bytes 核對、單項移除、更新集合、保留收藏、關檢視返回附件。 |
| T14–T16 | `pdf_viewer_ui.py`：連續雙指、固定工具列、原生縮放不被改寫；原生 iOS 及實體裝置捲動狀態未簽核。 |
| T17–T18 | `pdf_viewer_scale.py`、`pdf-viewer-resources.test.mjs`：100–2,000 頁按需渲染、換幕 Canvas 預算與關閉釋放；不是 RSS 壓力測量。 |
| T19–T20 | `pdf_worker_benchmark.py`、`pdf-runtime-v38.test.mjs`：真實 Worker 取消與銷毀、下一任務隔離、留存容量門檻；耗盡實機 RAM 不在此測試。 |
| T21–T23 | `pdf_stage_resume_ui.py` 與 Artifact lifecycle：完整驗證、區間讀取、跨重載重用分塊、取消與保留前版；提交遺失回執以故障注入覆蓋。 |
| T24–T25 | `pdf_index_storage_ui.py`：頁面重載命中、不同帳號不共享、文件改版重建、實際 IndexedDB 只存加密內容及帳號限定的不透明鍵。 |
| T26–T27 | `pdf-quality.test.mjs`、`artifact-cli.test.mjs`：區分結構／文字／光柵覆蓋，故障修復不覆蓋提交版；正式模型視覺未測。 |
| T28–T29 | `pdf-runtime-v38.test.mjs`：假設輸入來源為掛載插件的測試資料，確認最終版本衝突、分塊驗證、快取命中與帳號隔離；非實體掛載壓力。 |
| T30–T31 | `oauth_ui.py`、`history_ui.py`、命令登錄測試：六語系、色盤及多寬度；非每個實體裝置。 |
| T32 | 有觸控仿真，未執行真機記憶體壓力；待驗收。 |
| T33–T35 | 現有 WPS Direct、WPS Stream、Markdown Node 與 Chromium 回歸。 |
| T36 | `attachment_ui.py`、`chat_paging_ui.py`、`pdf_index_storage_ui.py`：持久化、引用安全及索引帳號隔離。 |
| T37–T38 | Registry／命令樹回歸及日誌契約測試；測得本地事件鏈，正式環境分散式事件未簽核。 |
| T39 | `python scripts/build.py`、`wrangler deploy --dry-run` 成功打包 312 份靜態資產；未部署到正式環境。 |
| T40 | 本文件十二項逐項對照完成，但有待驗證項目，不能宣告全數簽核。 |

### 品質報告 V4：計畫與實際覆蓋分開

同一份兩頁 PDF 以真正的 PDF.js 渲染。完整跑完可回報兩頁 raster 完成；在第一頁完成後引發測試用逾時，回報 raster 實際 1／計畫 2、`PARTIAL`、`INCOMPLETE` 及 `TIMED_OUT`，不輸出完整文字指紋。尚未解析出文件結構時只回報逾時錯誤，不猜測頁數。使用者取消走獨立錯誤，不作為成功或部分驗收。兩者都會釋放 PDF.js 文檔與 Canvas。

品質報告也把抽樣無異常和全文檢查分開、記錄文件修訂／候選版本。CLI 遇超時或不完整報告不暫存新的待提交 PDF；原已提交版本維持不變。瀏覽器超時是可重現的故障注入，未宣稱正式站曾發生超時或真實模型已完成視覺驗收。

### 本機／系統稽核關聯與隱私

同一個已獲准的 Chat 任務使用相同 `trace_id` 和 `chain_run_id`，可將瀏覽器 PDF 命令與 Worker 的模型請求關聯起來。每個請求或命令有自己的 span。PDF 階段和實際編譯、修復、分塊、模板事件使用固定白名單，在命令結束時彙總；不逐塊向資料庫寫入。僅在真實提交成功的路徑記錄 PDF 提交事件，既有已提交版本的無操作重試不重記。若有量測，保留 WASM 線性容量及已提交版本號，不記文件本文或檔名。

本機端的 PDF 事件保持 User Log；Worker 僅記伺服器自己確認的服務結果。拒絕准入的請求不併入已驗證任務 trace。不新增接受瀏覽器日誌的公開端點，不把本機索引、PDF 或視覺圖像交給 Neon。Node 注入的服務和本地命令重演已驗證關聯、允許的計數與隱私邊界；不等於正式站資料庫與實體裝置稽核已簽核。
