# Cluster New-o2

V42｜[Markdown 檢視器](docs/V42-MARKDOWN-VIEWER.md)與[頂欄、側欄](docs/V42-WORKSPACE-SHELL.md)更新。本次版本同步無 SQL Migration。

V41 候選｜Collab V5 第一階段（[範圍與發布門檻](docs/V41-COLLAB-FOUNDATION.md)）；正式協作與合併寫入仍未開放，無 SQL migration。

V39 檔案庫多選與彈窗修正（[實作與驗收](docs/V39-LIBRARY-UI.md)）。無 SQL Migration。

V38 附件操作與 PDF 優化（[實作與驗收紀錄](docs/V38-ATTACHMENT-PDF.md)）。無 SQL Migration；僅本機 Chat IndexedDB 更新。

V29 管理員唯讀系統日誌（[Database Admin 部署及驗收](docs/V29-DATABASE-ADMIN.md)），需先執行 `db/010_database_admin.sql`。

V28 全域工具欄與 Markdown Viewer（[UI 變更與驗收](docs/V28-WORKSPACE-UI.md)）。

V27 模型配置、資源上限、相容性及資料庫部署門檻：[AI Profile V27](docs/V27-AI-PROFILE.md)。以下保留 Google 登入基礎部署說明。

這一階段是新版的登入、基礎頁面與 Logo。V13 介面保留六語、配色、Portal SVG 動效與訪客預覽。**Google 登入是唯一會員入口**；第一次登入以經過驗證的 Google `sub` 建立帳號，之後沿用同一帳號。沒有本專案的帳密表單、獨立註冊入口、密碼雜湊或密碼重設流程。訪客在已連線 Worker 上可登入，未設定 Worker 的 Pages 仍僅供預覽。

- **GitHub Pages** 是靜態啟動頁，不收帳密、OAuth Token 或 Neon 憑證。
- **獨立 Worker** 處理 Google OAuth Authorization Code、PKCE、簽名 state Cookie、nonce 與 ID Token 驗證。Google 授權頁處理身分；本站不保存 Google access/refresh token。登出撤銷本站 Session，不會登出 Google。
- **Neon** 的獨立 schema 只存 Google 身分識別、顯示名稱、本地帳號 ID 與本站 Session 摘要。舊專案資料、權限和憑證不搬入。

## 本機預覽與測試

```sh
python scripts/build.py
python -m http.server 8000 --bind 127.0.0.1 --directory pages-dist
python -m unittest discover -s tests
npm --prefix backend test
```

Worker 建置會依序安裝鎖定的 npm 依賴、準備並驗證 PDF 字型、再輸出靜態資產。Linux 建置環境需有 Node/npm、Python 3、curl、dpkg-deb，不需 sudo。只預覽 GitHub Pages 時可改用 `python3 scripts/build.py --pages-only`，不需 Worker 依賴和字型。

預覽入口為 `http://127.0.0.1:8000`；未填後端來源會顯示尚未連線。CI 在真實 Chromium 測手機與桌面，並用臨時 PostgreSQL 驗證同一 Google 身分重複登入、Session 輪替和撤銷。臨時 Google fixture 與簽章驗證測試不是已連線 Google 正式環境。

## 發布

1. 新倉庫 **Settings → Pages → Source → GitHub Actions**。GitHub Pages 工作流程只發布 `pages-dist/`。
2. 在新專案的獨立 Neon 資料庫依序執行 `db/001_google.sql` 、`db/002_google_audit.sql` 與 `db/003_management.sql`，另建非管理員登入角色，只賦予 `cluster_o2_google_worker`。
3. 在 Google Cloud 建立 **Web application** OAuth client。授權重新導向 URI 必須是新版 Worker 的完整 HTTPS URL 加 `/auth/google/callback`。依 [Google OpenID Connect 文件](https://developers.google.com/identity/openid-connect/openid-connect) 設定應用程式的同意畫面及測試使用者。
4. 從 `backend/` 部署獨立的 `cluster-new-o2-api`，執行 `wrangler deploy` 前會由 Wrangler 自動準備與打包 PDF 資產。Cloudflare Git 整合的根目錄設為 `backend`；可留空額外的 Build command，由 Wrangler 執行建置。在 Worker Secrets 儲存 `O2_DATABASE_URL`、`O2_GOOGLE_CLIENT_SECRET` 和隨機 32 位元組十六進位的 `O2_FLOW_KEY`；環境變數 `O2_ORIGIN` 是確切 Worker HTTPS origin（不含路徑），`O2_GOOGLE_CLIENT_ID` 是該 Web client ID。不要使用舊 Worker 或舊資料庫的管理員角色。
5. 測試環境設 `O2_ENABLED=1`，驗證首次 Google 登入、再次登入、取消、登出與 Session 到期；確認 `GET /health` 的雲端登入與資料庫狀態皆為 true。公開入口上線前加上適當的邊緣速率限制，並安排清理 `cluster_o2_google.sessions` 的已到期記錄。
6. GitHub Actions 變數 `O2_API_ORIGIN` 只放 **公開 Worker origin** 並重新發布 Pages。建置會拒絕 Neon 連線字串和舊版 Worker origin。正式 Google 同意畫面、Worker Secrets 或 Neon 請勿貼到聊天或 Git。

登入稽核寫入與 Session 同步提交，詳見 [日誌整合契約](docs/logging.md)。本階段提供訪客登入及基礎日誌管理；不提供跨裝置同步、檔案或權限管理。詳見 [管理介面契約](docs/management.md)。
