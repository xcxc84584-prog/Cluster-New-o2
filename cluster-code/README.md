# Cluster Code

獨立純 UI。可單獨複製本目錄使用，無須安裝套件或啟動 Cluster。

執行 `python3 serve.py` 後開啟 http://127.0.0.1:8765/cluster-code/ 。本機預覽另支援 /cluster%20code 轉址。靜態部署只需 index.html 與 ui/，以 HTTP 提供並將 .mjs 設為 JavaScript。主站部署設定保持原狀。

- app 管理畫面狀態，layout 與 components 封裝版面和控制項，locale、theme、bindings 分別管理語言、著色盤與星空、綁定示例。
- 聊天、Agent 工作狀態與綁定只供展示，重載後重設。附件只顯示名稱。請勿輸入真實憑證。介面偏好可留在瀏覽器。
- 沒有登入、資料庫、模型、工具執行或上傳服務。文件和擴充工作區保留空白。

使用 Node.js 22 執行 `node --test test.mjs` 檢查依賴與模擬 DOM 互動。
