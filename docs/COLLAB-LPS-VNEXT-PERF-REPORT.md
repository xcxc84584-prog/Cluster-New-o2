# Collab × LPS VNext 效能基準與容量模型報告（PRD 21–25, 28, 30）

## 1. 基準環境與量測標註規則

- 量測標註：
  - `[基準測試]`：於本機 Node.js 執行 `scripts/collab-lps-benchmark.mjs`（含暖機、重複 3 輪取中位數）之實測數據。
  - `[理論]`：依據官方公開免費方案額度推導之容量與瓶頸上限。
  - `[正式環境觀測: UNMEASURED]`：尚未於真實 Cloudflare Worker 邊緣節點與真實 Neon 正式資料庫觀測。
- 測試環境（BEFORE 與 AFTER 完全一致）：
  - Node.js：`v22.23.5`（`linux/x64`）
  - CPU：`4 × INTEL(R) XEON(R) PLATINUM 8581C CPU @ 2.10GHz`
  - 記憶體：`16,010 MB`
  - BEFORE 時間戳：`2026-12-24T15:29:08.225Z`（`/tmp/collab-lps-baseline.json`）
  - AFTER 時間戳：`2026-12-24T15:43:18.862Z`（`/tmp/collab-lps-after.json`）
  - 重複次數：`repeats = 3`，資料集：Collab 32 代理 / 64 任務樹、256 KiB metadata heartbeat、64 KiB workspace chunk、LPS 單裝置多工作階段。

## 2. 官方免費方案容量模型（2026 年 12 月查證） `[理論]`

> 不同時間窗口（每日、每月、單次/瞬時）不得直接混算；可承載上限取各窗口交集之最小值。

### Cloudflare Workers Free（官方公開上限）
| 指標 | 官方上限 | 窗口 | 說明 |
|---|---:|---|---|
| Worker Requests | `100,000` | 每日（UTC 午夜重置） | 本次最大瓶頸來源（LPS 輪詢）。 |
| CPU Time | `10 ms` | 單次請求 | 純演算法/加解密/簽章耗時需遠低於 10 ms。 |
| Memory | `128 MB` | 單 Isolate | 避免整包 hex 轉字串膨脹。 |
| Subrequests | `50` | 單次請求 | 減少重複 SQL/HTTP 呼叫。 |
| Bundle Size | `64 MiB`（未壓縮） | 部署時 | 2026 年 9 月後取消舊 3 MiB 壓縮上限。 |

### Neon Postgres Free（官方公開上限）
| 指標 | 官方上限 | 窗口 | 說明 |
|---|---:|---|---|
| Projects | `100` | 帳戶總數 | — |
| Compute Time | `100 CU-hours` | 每專案 / 每月 | `CU-hours` 不等於固定 SQL 次數；閒置 `5 min` 自動休眠（scale-to-zero）。 |
| Storage | `1 GB` / 專案（總計 `20 GB`） | 總儲存量 | `content_chunk` 使用 `bytea`，不因 wire 編碼增加 DB 儲存。 |
| Egress | `5 GB` | 每專案 / 每月 | `base64` 與 `renew_session_tree` 顯著降低 egress。 |
| Max Compute | `2 CU`（`8 GB RAM`） | 瞬時 | — |

### 閒置 Windows LPS 裝置每日 Worker 請求量估算 `[理論]` + `[基準測試]`
- **優化前**：`1s` 間隔 × `2 req/cycle`（分開 `heartbeat` + `poll`）= **`172,800 req/裝置/日`** → **1 台閒置裝置即超出 Cloudflare Free `100,000/日`**。
- **優化後**：`15s` 閒置退避 × `1 req/cycle`（合併 `heartbeat` + `include_task`）= **`5,760 req/裝置/日`** → 理論上 `100,000 / 5,760 ≈ 17.3` 台閒置裝置/日（若全數作為 LPS 輪詢額度；實際需扣除其他瀏覽器與 API 流量）`[理論]`。
- **縮減倍率**：**30.0×** 閒置請求量下降；且每輪 SQL 由 `4 → 2`（含 `findDeviceByToken`）。

## 3. PRD 25 總表（BEFORE vs AFTER 中位數實測） `[基準測試]`

| 項目 | BEFORE 中位數 RPS | AFTER 中位數 RPS | RPS 倍率 | BEFORE / AFTER p50 → p95 → p99 (ms) | SQL / 傳輸量變化 | 備註與標註 |
|---|---:|---:|---:|---|---|---|
| **Collab CAS** | `98.1` (`92.3–105.4`) | `111.9` (`111.2–119.9`) | **1.14×** | `9.97→13.23→16.90` → `8.62→10.85→11.97` | SQL `1 → 1`；Wire `30,407 → 26,661 B` (`-12.3%`) | `[基準測試]` `b64:` 密文 + `mutateBatch` |
| **Collab Heartbeat** | `318.7` (`309.3–329.1`) | `888,257.2` (`541,296.4–928,778.2`) | **2,787.1×*** | `2.14→9.06→10.14` → `0.0011→0.0016→0.0028` | SQL `2 → 1`；Wire `525,600 → 57 B` (`-99.99%`, **9,221×**) | `[基準測試]` *本機 mock 僅含 JS 單次更新，未計真實 PG `jsonb_set` I/O（真實 PG 請標 `UNMEASURED`） |
| **Collab Workspace** | `40.8` (`39.8–41.7`) | `117.1` (`107.8–120.0`) | **2.87×** | `22.41→34.96→40.75` → `8.49→9.27→9.48` | blob SQL `2 → 2`；`store.read` `18 → 13` (`-27.8%`)；Wire `262,144 → 174,768 B` (`-33.3%`) | `[基準測試]` chunked `base64` + `guard()` 重用 `state` |
| **LPS Poll** | `2,099.7` (`1,937.9–2,582.2`) | `4,651.6` (`4,033.2–6,457.2`) | **2.22×** | `0.43→0.81→1.71` → `0.16→0.33→0.94` | Worker req `2 → 1`；SQL `4 → 2`；閒置/日 `172,800 → 5,760` (**30×**) | `[基準測試]` 單一 CTE `heartbeat` + 合併 `include_task` + `1→15s` 退避 |
| **LPS Enqueue** | `1,721.6` (`1,675.8–2,627.9`) | `2,764.0` (`2,421.9–2,951.2`) | **1.61×** | `0.55→0.77→1.09` → `0.32→0.51→1.59` | SQL `2 → 1`（含冪等查重） | `[基準測試]` 單一 SQL `enqueueTaskChecked` + AES-GCM 金鑰快取 |
| **LPS Result/Audit** | `1,928.3` (`1,537.0–2,121.7`) | `1,757.8` (`1,626.0–2,005.9`) | **0.91×** (`-8.8%`) | `0.49→0.90→1.59` → `0.50→0.77→1.12` | SQL `2 → 2`（無寫前額外讀取）；CPU `104.96 → 94.76 ms` (`-9.7%`) | `[基準測試]` 新增伺服器端 `stdout`/`stderr` SHA-256 摘要與權威簽章；min/max 區間重疊且 p95/p99/CPU 均下降 |

## 4. 優化項目與驗證摘要

| 等級 | 項目 | 理論 / 實測改善 | 正確性保護 |
|---|---|---|---|
| 極高 | LPS 合併 `heartbeat` + `include_task` 與 `1→15s` 自適應退避 | 閒置 Worker req **30.0×** 下降；單輪 SQL **2.0×** 下降 | 維持 `45s` `heartbeatStaleSec`，且僅於 `ONLINE` 且已手動綁定時派發任務。 |
| 極高 | Collab `renew_session_tree` 原地租約續期 | 256 KiB metadata 情境 Wire **9,221×** 下降；SQL `2 → 1` | `SECURITY DEFINER`、檢查 live session / `fence` / `generation` / `operation_id` 冪等。 |
| 高 | Collab `content_chunk` 與任務密文改採 `base64` | Blob Wire **-33.3%**、CAS Wire **-12.3%** | DB 欄位維持 `bytea`；`createSessionRuntimeStore.read()` 仍相容舊版 `hex` 密文。 |
| 高 | `collab-staging-service.mjs` 重用 `guard()` 回傳的 `state` | `store.read()` `18 → 13` (**-27.8%**)；Workspace RPS **2.87×** | 每次 `commit` 前仍執行完整 `verify()`（重讀 `state` 與 `authorize()`）。 |
| 中 | `enqueueTaskChecked` 單一 SQL + AES-GCM `CryptoKey` 快取 | LPS Enqueue SQL `2 → 1`；RPS **1.61×** | `(actor_id, device_id, operation_id)` 冪等保護與裝置狀態原子檢查。 |
| 中 | `/device/event` 移除寫前多餘 `getTaskForDevice` | 維持熱路徑 2 SQL（含 `findDeviceByToken`），僅於衝突/重放回讀 | `UPDATE ... WHERE state IN (active)` 保障終態不可變與 `409 LPS_TERMINAL_CONFLICT`。 |

## 5. 外部與未量測項目 `[正式環境觀測: UNMEASURED]`

以下指標無法由本機 Node.js 基準直接代表真實部署結果，明確標記為 `UNMEASURED`：
- `cloudflare_worker_edge_cpu_ms`: `[正式環境觀測: UNMEASURED]`
- `cloudflare_worker_daily_requests_prod`: `[正式環境觀測: UNMEASURED]`
- `neon_real_cu_hours`: `[正式環境觀測: UNMEASURED]`
- `neon_real_storage_bytes`: `[正式環境觀測: UNMEASURED]`
- 真實 Neon 跨網路延遲下之 `renew_session_tree` RPS 與 `jsonb_set` WAL 寫入量: `[正式環境觀測: UNMEASURED]`
- 多台真實 Windows 實體機 24 小時連續執行穩定性: `[正式環境觀測: UNMEASURED]`（CI `windows-latest` 僅驗證單次端到端流程）
