# Cluster Code

獨立純 UI。可單獨複製本目錄使用，無須安裝套件或啟動 Cluster。

執行 `python3 serve.py` 後開啟 http://127.0.0.1:8765/cluster-code/ 。本機預覽另支援 /cluster%20code 轉址。靜態部署只需 index.html 與 ui/，以 HTTP 提供並將 .mjs 設為 JavaScript。主站部署設定保持原狀。

- app 管理畫面狀態，layout 與 components 封裝版面和控制項，locale、theme、starlight、bindings 分別管理語言、著色盤、星空及綁定示例。composer 封裝緊湊輸入區，motion.css 封裝控制項動效。
- 聊天、Agent 工作狀態與綁定只供展示，重載後重設。附件保留於當前頁面記憶體，能在聊天室圖片／文件庫內瀏覽名稱、圖片及下載；不會上傳。訊息編輯、刪除、收藏與工作模式僅影響本頁會話。請勿輸入真實憑證。介面偏好可留在瀏覽器。
- 沒有登入、資料庫、模型、工具執行或上傳服務。文件和擴充工作區保留空白。

使用 Node.js 22 執行 `node --test test.mjs` 檢查依賴與模擬 DOM 互動。

## UI 設計參考與測試

- Cluster 的星空實作採用色階角色、獨立 Canvas 星點及色盤相容的光暈。Cluster Code 自行實作相關能力，依照自身的畫面大小、DPR、可見性與減少動畫偏好調整。
- [tsParticles](https://github.com/tsparticles/tsparticles) 的密度、獨立粒子閃爍概念。
- [Animate UI](https://github.com/imskyleen/animate-ui) 的切換組選取指示與 [Radix Primitives](https://www.radix-ui.com/primitives/docs/guides/animation) 的掛載／離場動畫概念。
- [Shadcn chat input](https://github.com/RussPalms/chat-input_dev) 的自動高度與工具控制概念。

以上作為設計參考，沒有安裝或引入其程式套件。
`node --test test.mjs` 檢查色階對比、Canvas 生命週期、控制狀態和 UI 依賴。
如已安裝 Playwright 與 Chromium，可執行 `python3 browser_test.py` 驗證 1280、390、320 px 工作區、工具列占位、收合及星空。
