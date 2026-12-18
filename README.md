# Cluster New-o2 · V13 基線

Cluster 獨立重製版。這一階段只包含登入、基礎頁面與 Logo；不匯入舊版 Git 歷史、帳號、資料庫、部署設定或憑證。

- **GitHub Pages**：依上傳的 V13 原型提供登入入口、註冊入口、六語設定、配色及不儲存資料的訪客預覽。Portal Logo 依介面色盤著色，有低頻呼吸及載入狀態，並尊重減少動態效果設定。
- **獨立登入服務**：V13 帳密表單、登入後狀態與登出在 `cluster-new-o2-api` 同一 HTTPS 網域運作。GitHub Pages 不呈現帳密欄，也不直接連 Neon。
- **Neon**：`db/001_v13.sql` 是獨立帳號與 Session 遷移；預設關閉正式登入與註冊。未設定時，入口會清楚顯示尚未連線，不會產生假帳號。

不包含舊版帳號遷移、正式訪客帳號、跨裝置、檔案權限、日誌管理或密碼重設。

## 本機預覽

需求：Python 3、Node.js 22+（後端測試）。

```sh
python scripts/build.py
python -m http.server 8000 --bind 127.0.0.1 --directory pages-dist
```

在瀏覽器開啟 `http://127.0.0.1:8000`。這是無後端的正式頁面預覽。
`python -m unittest discover -s tests` 和 `npm --prefix backend ci --ignore-scripts` 後的
`npm --prefix backend test` 驗證兩種產物和 API。CI 提供臨時 PostgreSQL 來測真正的遷移、註冊、登入、Session 到期與登出。

## 發布順序

1. 新倉庫 **Settings → Pages → Source → GitHub Actions**。合併到 `main` 或手動跑 GitHub Pages 工作流程，輸出只包含 `pages-dist/`。
2. 在 **Cluster New-o2 的獨立 Neon 測試資料庫**以遷移帳號執行 `db/001_v13.sql`。另建非管理員的專用登入角色，僅授予 `cluster_o2_worker`，不給舊版或管理員角色。
3. 由 `backend/` 部署新的 `cluster-new-o2-api` Worker。不要選舊 Worker。將 `O2_DATABASE_URL`、32 位元組隨機十六進位的 `O2_PEPPER` 存入 Worker Secrets，`O2_ORIGIN` 設為該 Worker 的確切 HTTPS origin（不含路徑）。本機建置先用 repo 根目錄執行 `python scripts/build.py`。
4. 在測試環境驗收後才設 `O2_ENABLED=1`。公開註冊需另外決定是否設 `O2_REGISTER=1`。上線前確認登入與註冊的入口限流、安排資料庫保留期限清理，並測試 HTTPS、Session 與拒絕跨來源請求。
5. 驗證 Worker 的 `GET /health` 回報 `database_verified:true` 及 `cloud_auth:true` 後，將 **公開而不含密碼**的 Worker origin 設為 GitHub Actions 變數 `O2_API_ORIGIN` 並重新發布 Pages。Pages 僅接受名稱以 `cluster-new-o2-api.` 開頭的 `workers.dev` HTTPS origin，不會誤接舊版。

不要把密碼、連線字串或 pepper 貼到對話、HTML 或 Git。PostgreSQL 測試不等於已連上正式 Neon。
