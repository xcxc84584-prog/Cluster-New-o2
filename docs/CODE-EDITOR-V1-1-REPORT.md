# Cluster New-o2｜Code Editor V1.1 修繕工程報告

**基準分支：** `feat/code-editor-plugin-v1`（PR #112，`dca1e00`）  
**修繕分支：** `feat/code-editor-v1-1-repair`（獨立 Stacked PR，**不自動合併**）  
**容量單位定義：** 十進位 `MB = 1,000,000 B`（`1,000 MB = 1,000,000,000 B ≈ 953.67 MiB`）；二進位 `MiB = 1,048,576 B`、`KiB = 1,024 B`。所有上限、報告與測試皆明確區分單位。

---

## 一、16 項修繕 PR 完成矩陣（Checkpoints A–E）

| Checkpoint | PR | 項目 | 主要程式碼位置 | 狀態 | 備註 |
|---|---|---|---|---|---|
| A | PR-01 | 基準稽核與容量路由 | `modules/core/ai-main-core.mjs`, `modules/code-editor/core.mjs` | `PASS` | `CODE_EDITOR_POLICY` v2 + `CODE_EDITOR_SOURCE_CAPABILITIES`；Chat/Artifact/Worker 上限未放大 |
| A | PR-02 | 有限工作集編輯器 | `modules/code-editor/large-controller.mjs`, `modules/chat/code-editor.mjs` | `PASS` | 預設 `2 MiB`（範圍 `512 KiB`–`4 MiB`）；1,000 MB 虛擬檔不建構全文 doc |
| A | PR-03 | 按需 UTF-8 安全分塊 | `modules/code-editor/large-range.mjs` | `PASS` | 處理跨塊 UTF-8、BOM、CRLF、無尾端換行、超長行夾限、NUL/二進位拒絕 |
| A | PR-04 | 稀疏行索引 | `modules/code-editor/large-range.mjs` | `PASS` | `strideBytes = 1 MiB`、`maxCheckpoints = 4096`、綁定版本指紋、可取消/恢復/失效重建；`findCheckpointByLine` 採嚴格 `<` |
| B | PR-05 | 交易式 Edit Journal | `modules/code-editor/edit-journal.mjs` | `PASS` | Piece table + chunk spill（`256 KiB`）、heap budget `4 MiB`、Undo/Redo、操作 ID、版本指紋恢復 |
| B | PR-06 | 串流提交與安全原子性 | `modules/code-editor/edit-journal.mjs`, `modules/code-editor/session.mjs`, `modules/code-editor/large-controller.mjs` | `PASS` | `1 MiB` 串流 SHA-256 校驗；OPFS `ATOMIC_RENAME`（支援 `move()` 時）或 `NON_ATOMIC_COMMIT`；`close()` 失敗或雜湊不符回報 `UNKNOWN_OUTCOME` 並保留 Journal |
| B | PR-07 | 儲存空間預檢與恢復 | `modules/code-editor/edit-journal.mjs` | `PASS` | `checkCommitStorageBudget()` 複用 `estimateStorageFree()`，預留 `max(16 MiB, 10%)`；不足時於破壞性寫入前拋出 `CODE_EDITOR_INSUFFICIENT_STORAGE` |
| B | PR-08 | 大型檔案權限與來源矩陣 | `modules/code-editor/session.mjs`, `ui/permission-host.mjs` | `PASS` | Mount / OPFS 均執行 RWXDA 檢查、handle swap 偵測與版本指紋驗證；不支援來源提示匯入本機 OPFS 工作區 |
| C | PR-09 | 大型檔案搜尋與大綱 | `modules/code-editor/large-controller.mjs`, `modules/chat/code-editor.mjs` | `PASS` | `searchStream()` 分批串流搜尋、支援取消；`largeEditChain` 同步；大綱限定當前窗口並標示局部範圍 |
| C | PR-10 | 大檔語法著色降級 | `modules/code-editor/core.mjs`, `modules/chat/code-editor.mjs` | `PASS` | `20–100 MB` `WINDOW_PARTIAL`、`100–500 MB` `LINE_TOKEN`、`500–1,000 MB` `PLAIN`；UI 明確標示 `局部語法分析` |
| D | PR-11 | Bundle 依賴與入口圖譜 | `scripts/bundle-codemirror.mjs`, `backend/dist/assets/codemirror/manifest.json` | `PASS` | Schema 2 manifest 記錄每檔與冷啟動 `raw / gzip / brotli` 及請求數 |
| D | PR-12 | Bundle 拆分與 Tree Shaking | `scripts/bundle-codemirror.mjs`, `backend/package.json` | `PASS` | 移除未用 `@codemirror/search`，加入純 JS `terser@5.51.4`，拆分 `lang-config` / `lang-sql` / `lang-clike`，單例 `chunks/cm-core-f9bc8c14.mjs`；所有入口冷啟動 bytes 下降 **41.1%–68.6%**（超越 ≥30% 要求） |
| D | PR-13 | Bundle 快取與 Cloudflare 請求成本 | `backend/wrangler.toml`, `scripts/build.py`, `backend/src/index.mjs`, `backend/src/code-editor-assets.mjs` | `PASS`（本機驗證） / `UNMEASURED`（正式邊緣計費） | `run_worker_first = ["/*", "!/assets/codemirror/*"]`、`_headers` 採 `! Cache-Control` 覆寫、Worker fallback `Cache-Control` / `ETag` / `304`；私有頁面維持 `no-store` |
| E | PR-14 | 記憶體、CPU 與背壓控制 | `modules/code-editor/large-controller.mjs`, `modules/chat/code-editor.mjs`, `scripts/code-editor-large-benchmark.mjs` | `PASS`（Node + Chromium 25 MB） / `PARTIAL`（1 GB 僅虛擬 sink） | 自適應窗口（`deviceMemory`）、`gotoController` 取消舊掃描、事件迴圈讓出；已量測 20/100/500/1,000 MB |
| E | PR-15 | 回歸與故障注入 | `backend/test/code-editor.test.mjs`, `tests/code_editor_ui.py`, `tests/test_build.py`, `.github/workflows/checks.yml` | `PASS` | 16 項 Node 測試、3 組 Code Editor E2E、9 個既有 Playwright 回歸套件、獨立 `large-file-stress` CI job |
| E | PR-16 | 十二規範、報告與提交 | `docs/CODE-EDITOR-V1-1-REPORT.md` | `PASS` | 已區分 `MEASURED` / `MODELED` / `UNMEASURED`；待人工審查，不自動合併 |

---

## 二、Bundle Before / After 依賴圖譜與冷啟動數據（`MEASURED`）

**Build Hash（v2）：** `4aca9abf0e8ceabe`  
**單例 State/Facet Chunk：** `chunks/cm-core-f9bc8c14.mjs`（`imports: []`，所有入口與語言 chunk 皆指向此單例）  
**總產物體積（15 → 18 檔，含 6 個 immutable hashed chunks）：**
- Raw：`1,542,908 B` → `762,031 B`（**-50.6%**）
- Gzip：`417,301 B` → `265,062 B`（**-36.5%**）
- Brotli：`344,045 B` → `225,997 B`（**-34.3%**）

### 依賴圖譜變化
- **PR #112（v1）：** `shared-index.mjs` 達 `790,869 B`（raw），包含多數核心與過多匯出；`lang-shell.mjs` 單體 `123,657 B` 混雜 shell / config / sql / clike。
- **V1.1（v2）：**
  - `chunks/cm-core-f9bc8c14.mjs`（`308,441 B` raw / `98,209 B` gz / `85,079 B` br，immutable）承載單一 `@codemirror/state` + core。
  - `chunks/lezer-lr-db0c59d9.mjs`（`27,060 B` raw）、`chunks/cm-autocomplete-8589bf06.mjs`（`8,321 B` raw）按需載入。
  - `chunks/lang-css-shared-037e8d59.mjs`（`28,043 B`）、`chunks/lang-js-shared-dcc1745c.mjs`（`84,516 B`）、`chunks/lang-html-shared-4d7e5828.mjs`（`28,427 B`）僅由 JS/CSS/HTML/Markdown 入口引用，**不污染** core/JSON/Python/C++/Shell/Config/SQL/CLike。
  - 拆分 `lang-shell`（`2,632 B`）、`lang-config`（`2,690 B`）、`lang-sql`（`36,939 B`）、`lang-clike`（`38,378 B`）。

### 各入口冷啟動下載量對比（單位：Bytes）

| 入口 | 請求數（v1→v2） | Raw（v1→v2，Δ） | Gzip（v1→v2，Δ） | Brotli（v1→v2，Δ） |
|---|---:|---:|---:|---:|
| `core` | 2 → 2 | 867,098 → 308,849 (**-64.4%**) | 209,868 → 98,480 (**-53.1%**) | 171,477 → 85,321 (**-50.2%**) |
| `lang-javascript` | 6 → 6 | 1,057,033 → 429,036 (**-59.4%**) | 270,278 → 144,315 (**-46.6%**) | 221,740 → 124,052 (**-44.1%**) |
| `lang-json` | 4 → 4 | 943,481 → 337,936 (**-64.2%**) | 229,508 → 108,540 (**-52.7%**) | 188,450 → 94,590 (**-49.8%**) |
| `lang-html` | 8 → 8 | 1,139,833 → 485,580 (**-57.4%**) | 299,076 → 168,461 (**-43.7%**) | 246,439 → 144,882 (**-41.2%**) |
| `lang-css` | 5 → 5 | 976,575 → 364,140 (**-62.7%**) | 242,391 → 120,093 (**-50.5%**) | 199,338 → 104,370 (**-47.6%**) |
| `lang-python` | 5 → 5 | 1,018,440 → 388,358 (**-61.9%**) | 255,781 → 129,540 (**-49.4%**) | 209,946 → 111,688 (**-46.8%**) |
| `lang-cpp` | 4 → 4 | 1,047,810 → 439,771 (**-58.0%**) | 263,216 → 141,509 (**-46.2%**) | 214,411 → 120,174 (**-44.0%**) |
| `lang-markdown` | 8 → 8 | 1,251,129 → 530,533 (**-57.6%**) | 326,079 → 183,706 (**-43.7%**) | 269,798 → 158,880 (**-41.1%**) |
| `lang-shell` | 3 → 3 | 990,755 → 311,481 (**-68.6%**) | 242,568 → 99,737 (**-58.9%**) | 199,465 → 86,491 (**-56.6%**) |
| `lang-config`（新增拆分） | — → 3 | 311,539 | 99,650 | 86,396 |
| `lang-sql`（新增拆分） | — → 3 | 345,788 | 109,347 | 94,838 |
| `lang-clike`（新增拆分） | — → 3 | 347,227 | 111,656 | 97,107 |

---

## 三、來源能力與十進位容量分級矩陣（`MEASURED` 契約）

未放大既有 `STORAGE_POLICY.attachmentUploadBytes`（`20 MiB = 20,971,520 B`）、`STORAGE_POLICY.artifactFileBytes`（`16 MiB = 16,777,216 B`）、`CODE_EDITOR_POLICY.maxEditableBytes`（`2 MiB = 2,097,152 B`）。

| 來源 (`CODE_EDITOR_SOURCE_CAPABILITIES`) | 預覽上限 | 直接編輯上限 | Windowed 編輯上限 | 原地寫入 | 提交原子性 | 超限處理 |
|---|---:|---:|---:|---|---|---|
| `chat-artifact` | `20 MiB` | `2 MiB` | `0 B`（未開放） | 是 | `CAS_VERSIONED` | `IMPORT_TO_LOCAL_WORKSPACE` |
| `artifact-cli` | `16 MiB` | `2 MiB` | `0 B`（未開放） | 是 | `CAS_VERSIONED` | `IMPORT_TO_LOCAL_WORKSPACE` |
| `mindmap` | `20 MiB` | `2 MiB` | `0 B`（未開放） | 是 | `LOCK_REPLACED` | `IMPORT_TO_LOCAL_WORKSPACE` |
| `mount` | `1,000 MB` | `2 MiB` | `1,000 MB` | 是 | `NON_ATOMIC_COMMIT` | — |
| `opfs` | `1,000 MB` | `2 MiB` | `1,000 MB` | 是 | `ATOMIC_RENAME_IF_SUPPORTED` | — |
| `local-import` | `1,000 MB` | `2 MiB` | `1,000 MB` | 否 | `READ_ONLY` | `IMPORT_TO_LOCAL_WORKSPACE` |
| `worker-api` | `CHAT_POLICY.maxBodyBytes` | `0 B` | `0 B` | 否 | `UNSUPPORTED` | `IMPORT_TO_LOCAL_WORKSPACE` |

**語法與窗口分級（十進位 MB）：**
- `≤ 2 MiB`：完整 CodeMirror 6 + 既有 `DocumentSession`
- `2 MiB – 20 MB`：Windowed（若來源支援）或唯讀分頁
- `20 – 100 MB`：Windowed + `WINDOW_PARTIAL` 語法分析
- `100 – 500 MB`：Windowed + `LINE_TOKEN` + 持久化稀疏索引 / Journal
- `500 – 1,000 MB`：Windowed + `PLAIN` + 有限工作集 + 可恢復串流提交

---

## 四、20 / 100 / 500 / 1,000 MB 基準測試與 SHA-256 證據

### A. `scripts/code-editor-large-benchmark.mjs`（`MEASURED`，Node v22.23.5，4 vCPU Xeon Platinum 8581C，16.8 GB RAM，2026-12-24T04:32:59Z）

> 註：1,000 MB 壓測使用虛擬分塊來源與串流驗證 sink（避免提交巨型 fixture 或填滿磁碟）；25 MB 實體磁碟寫入與 OPFS 寫入另見下方 B、C。

| 檔案大小（十進位 `MB = 10⁶ B`） | Open (ms) | Window 字元數 | 單次最大讀取 (B) | 語法模式 | Jump p50 / p95 (ms) | Edit p50 / p95 (ms) | 搜尋 20 筆 (ms) | RSS (B) | Peak RSS Δ (B) |
|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|
| `20 MB` (`20,000,000 B`) | `31.508` | `1,919,970` | `2,097,269` | `WINDOW_PARTIAL` | `71.933` / `98.34` | `0.094` / `0.877` | `2.78` | `66,682,880` | `34,836,480` |
| `100 MB` (`100,000,000 B`) | `21.979` | `1,919,970` | `2,097,269` | `WINDOW_PARTIAL` | `168.973` / `184.059` | `0.132` / `0.278` | `2.221` | `96,362,496` | `29,679,616` |
| `500 MB` (`500,000,000 B`) | `18.996` | `1,919,970` | `2,097,269` | `LINE_TOKEN` | `782.417` / `809.345` | `0.03` / `0.193` | `2.257` | `93,028,352` | `0` |
| `1,000 MB` (`1,000,000,000 B`) | `18.339` | `1,919,970` | `2,097,269` | `PLAIN` | `1,555.396` / `1,589.772` | `0.022` / `0.2` | `2.379` | `104,235,008` | `11,206,656` |

- **1,000 MB 串流提交一致性（`MEASURED` 虛擬 sink）：**
  - `bytes_written`: `1,000,000,007 B`
  - `sha256`: `3bc91aea5e208483280adaf0676e4270468b1014bca444bb02cc4103c19f2d81`
  - `sink_sha256_match`: `true`
  - `duration_ms`: `30,436.619 ms`（吞吐量 `32.9 MB/s`）

### B. Node 實體磁碟與單元測試（`MEASURED`）
- `python3 -m unittest discover -s tests -v`：`Ran 7 tests in 14.058s` — **OK**（驗證拆分語言包、immutable chunk、`_headers` 含 `! Cache-Control`、且 `pages-dist/` 不含 Code Editor 與 `_headers`）
- `npm --prefix backend test`：**293 pass / 0 fail / 6 skipped (PG)**，含 `backend/test/code-editor.test.mjs` 16/16（其中 `V1.1 PR-06/07` 執行實體磁碟 `25 MB` 串流提交 + SHA-256 驗證）

### C. Chromium 實機 E2E（`MEASURED`）
- `python3 tests/code_editor_ui.py`：**PASSED**（`Code Editor V1.1 Chromium E2E suite passed`）
  - `test_standalone_v4`：通過
  - `test_chat_attachment_e2e`：通過（含 Worker `Cache-Control: immutable` / `must-revalidate`、`ETag`、`304 Not Modified`、`panel.html` `no-store`）
  - `test_v1_1_large_opfs_and_bundles`：10 種語言（JS/JSON/HTML/CSS/Python/C++/Shell/YAML/SQL/Rust）動態切換 0 錯誤；實體 **25 MB (`25,000,000 B`) OPFS** Windowed 開啟、顯示 `25.0 MB · 局部語法分析`、低儲存空間預檢阻擋、外部修改觸發 `STREAM_VERSION_CONFLICT` 並保留草稿、檔頭修改 + 跳轉第 200,000 行（`cm.focus()`）+ 中段插入 + 跨塊搜尋 `V11_HEAD`（`/1`）+ 串流提交與重驗大小/內容全數通過。
- 既有 9 個 Playwright 回歸套件全數通過（exit 0）：`markdown_viewer_ui.py`、`markdown_editor_ui.py`、`artifact_chat_ui.py`、`oauth_ui.py`、`attachment_ui.py`、`permission_panel_browser.py`、`pdf_viewer_ui.py`、`mind_map_note_ui.py`、`text_storage_benchmark.py`。

---

## 五、故障注入矩陣（`MEASURED`）

| 情境 | 觸發方式 | 預期與實測行為 | 驗證位置 |
|---|---|---|---|
| 低儲存空間預檢 | `estimateFreeBytes: async () => 1024` | 寫入前阻擋，回傳 `CODE_EDITOR_INSUFFICIENT_STORAGE`，原檔未變 | `code-editor.test.mjs`, `code_editor_ui.py` |
| 串流寫入中 ENOSPC | 第 3 個 chunk 拋出 `ENOSPC` | 中止寫入、保留 Journal（狀態回復 `DIRTY`） | `code-editor.test.mjs` |
| `close()` 失敗 | `writer.close()` 拋出例外 | 回報 `UNKNOWN_OUTCOME`，Journal 不清除以利恢復 | `code-editor.test.mjs` |
| 非原子 / 原子提交判定 | OPFS 支援 `move()` 與否 | 支援時回報 `ATOMIC_RENAME`，否則 `NON_ATOMIC_COMMIT` 並提示 | `code-editor.test.mjs`, `session.mjs` |
| 外部檔案修改衝突 | `corruptOpfsExternally` / version mismatch | 觸發 `STREAM_VERSION_CONFLICT`，彈出衝突橫幅並保留草稿 | `code-editor.test.mjs`, `code_editor_ui.py` |
| RWXDA 撤銷 / handle swap | 寫入前與每 8 chunks 重驗權限 | 拋出 `RWXD_DENIED` / `CONFLICT`，拒絕越權寫入 | `code-editor.test.mjs`, `session.mjs` |
| 搜尋與跳轉取消 | `cancelSearch()` / `gotoController.abort()` | 立即中止舊掃描，避免覆蓋新跳轉位置 | `code-editor.mjs`, `large-controller.mjs` |
| 跨塊 UTF-8 / NUL / 超長行 | BOM、CRLF、CJK/Emoji 邊界、NUL byte | 邊界對齊不切壞字元；二進位拒絕；超長行夾限保護記憶體 | `code-editor.test.mjs` |

---

## 六、Cloudflare 與 Neon 請求成本路徑稽核

| 路徑 | Worker Invocations | Neon Queries | 文件 bytes 經雲端 | 依據 |
|---|---:|---:|---|---|
| 本機 Mount / OPFS 20–1,000 MB 開啟、跳轉、編輯、搜尋、提交 | `0`（`MODELED`） | `0`（`MODELED`） | **否** | 全程本機 File System Access API / OPFS 串流處理 |
| `/assets/codemirror/chunks/*`（immutable） | `0`（`MODELED`；已設 `run_worker_first = ["/*", "!/assets/codemirror/*"]`） | `0` | 僅靜態 JS | `backend/wrangler.toml` + `backend/dist/_headers`（`! Cache-Control` + `max-age=31536000, immutable`） |
| `/assets/codemirror/*`（入口與 `manifest.json`） | `0`（`MODELED`） | `0` | 僅靜態 JS/JSON | `Cache-Control: public, max-age=0, must-revalidate` + `X-Content-Type-Options: nosniff` + `Referrer-Policy: no-referrer` |
| Worker fallback `isCacheableCodeEditorAsset(path)` | 僅繞過 Static Assets 時 | `0` | 僅靜態資產 | `backend/src/index.mjs`（`MEASURED` 於 `code-editor.test.mjs` 與 `code_editor_ui.py`：`ETag` + `304 Not Modified`） |
| `/assets/chat/panel.html` 與私有 API | `1` | 依既有路由 | 不變 | 維持 `Cache-Control: no-store`（`MEASURED`） |

`backend/dist/_headers` 實際輸出（`pages-dist/_headers` 不存在，已由 `tests/test_build.py` 確認）：
```text
/assets/codemirror/*
  Cache-Control: public, max-age=0, must-revalidate
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer

/assets/codemirror/chunks/*
  ! Cache-Control
  Cache-Control: public, max-age=31536000, immutable
```

---

## 七、Cluster 十二條標準規範對照

| 標準 | 對應實作 / 證據 | 狀態 |
|---|---|---|
| 01 資料分類與切片 | `CODE_EDITOR_POLICY` v2、`CODE_EDITOR_SOURCE_CAPABILITIES`、十進位 MB 分級與 `large-range.mjs` UTF-8 對齊切片 | `PASS` |
| 02 存儲與歷史 | `edit-journal.mjs` 原檔不變、piece table + spill、commit 後清理並更新指紋 | `PASS` |
| 03 資料驗證 | 嚴格 UTF-8 解碼、NUL 拒收、長度檢查、`1 MiB` 串流 SHA-256 校驗 | `PASS` |
| 04 資料安全 | 零 `innerHTML` / `eval`、保留 CSP、`_headers` 加 `nosniff` 與 `no-referrer`、日誌脫敏 | `PASS` |
| 05 權限管理 | Mount/OPFS 均於讀寫前與串流每 8 chunks 驗證 RWXDA 及 handle 身分 | `PASS` |
| 06 資料傳輸 | 大檔不經 Base64/Chat/Worker/Neon；自適應窗口、`AbortController` 取消與背壓讓出 | `PASS` |
| 07 斷點恢復 | `COMMITTING` 標記、操作 ID、`UNKNOWN_OUTCOME` 保留 Journal、版本指紋不符拒復原 | `PASS` |
| 08 Task | `large-controller.mjs` 單一控制器協調 `reader` / `lineIndex` / `journal` / `commit` | `PASS` |
| 09 黑箱轉譯 | `createMountedFileIoAdapter`、`createOpfsFileIoAdapter`、既有 Artifact Adapter 介面解耦 | `PASS` |
| 10 Plugin 事件鏈 | `ui/permission-host.mjs` 傳遞 `source: 'mount'`；獨立 `code-editor-large` 日誌發射器 | `PASS` |
| 11 MainCore／Linker | `CODE_EDITOR_POLICY` 與 `CODE_EDITOR_SOURCE_CAPABILITIES` 集中於 `modules/core/ai-main-core.mjs` | `PASS` |
| 12 統一日誌 | 複用 `createLogTransmitter` 與 `createLocatedError` 輸出 `EC` 事件、錯誤碼與位置 | `PASS` |

---

## 八、回滾方案與尚未驗證項目（`UNMEASURED`）

### 回滾方案
- V1.1 以獨立 stacked branch（`feat/code-editor-v1-1-repair` → `feat/code-editor-plugin-v1`）交付，尚未合併。若須回退：
  1. 關閉或 revert 本修繕 PR，即可立即恢復至 PR #112 (`dca1e00`) 的 v1 bundle 與執行路徑；
  2. Cloudflare 若須回滾靜態資產繞行，僅需還原 `backend/wrangler.toml` 的 `run_worker_first` 並移除 `backend/dist/_headers`。
  3. 既有 `maxEditableBytes` / `attachmentUploadBytes` / Artifact CLI schema 均未變動，無資料庫 migration 需回滾。

### 尚未驗證項目（`UNMEASURED`）
- 實體磁碟 `1,000 MB` 完整寫入與 fsync（目前 1,000 MB 使用串流虛擬 sink；實體磁碟驗證覆蓋至 `25 MB` Node 與 `25 MB` Chromium OPFS）。
- Cloudflare Workers 正式邊緣環境 CPU ms、實際 `CF-Cache-Status` 與免費額度帳務命中數。
- Neon 正式環境 CU-hours 與網路延遲。
- 實體 Android / iOS 手機硬體 IME 與觸控鍵盤延遲（目前僅在 Chromium 375×790 行動視窗測試）。
- 本機 Node 測試略過的 6 個 PostgreSQL 測試（將在 GitHub Actions `verify` job 搭配 Postgres 16 服務執行）。
