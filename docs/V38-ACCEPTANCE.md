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
