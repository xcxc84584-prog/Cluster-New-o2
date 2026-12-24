# Cluster New-o2｜Code Editor Plugin V1 Engineering Report

Branch: `feat/code-editor-plugin-v1` (base: `origin/main` `50b6408`)  
Date: 2026-12-24 (UTC)  
Reference Specs: `PRD40-6r1tup.md` (40 PRDs, Checkpoints A–H), `代碼編輯器UI參考-ybhhvl.html` (V4 UI spec), `開發標準規範（FromClusterNote）_(1)-jmw3td.md` (Cluster Twelve Standards v1.0).

> Every metric in this report is explicitly tagged **`MEASURED`** (observed in this environment), **`MODELED`** (derived from documented Free Plan limits and code call counts), or **`UNMEASURED`** (requires live Cloudflare/Neon production or physical mobile devices).

---

## 1. 40-PRD Completion Checklist (`PRD-01`–`PRD-40`)

| PRD | Scope | Status | Primary Files / Evidence |
|---|---|---|---|
| PRD-01 | Branch from latest `main` | PASS | `feat/code-editor-plugin-v1` from `origin/main` `50b6408` |
| PRD-02 | Reuse audit & duplicate-check | PASS | Section 3 Duplicate Feature Matrix |
| PRD-03 | Formal editor core selection | PASS | Section 4 (CodeMirror 6, MIT, pinned exact versions) |
| PRD-04 | Shared minimal viewer shell | PASS | `modules/chat/viewer-shell.mjs`; `markdown-viewer.mjs` refactored minimally |
| PRD-05 | File classification & size tiers | PASS | `modules/code-editor/core.mjs:102-134`, `CODE_EDITOR_POLICY` (`ai-main-core.mjs:194`), `code-editor.test.mjs` |
| PRD-06 | Strict V4 2-toolbar UI (1 top + 1 bottom) | PASS | `modules/chat/code-editor.css`, `modules/chat/code-editor.mjs:161-227`, `tests/code_editor_ui.py` (320/375/430/1280px) |
| PRD-07 | Single-state CodeMirror 6 core | PASS | `scripts/bundle-codemirror.mjs`, `modules/chat/code-editor.mjs:535-575`, singleton `class Facet` in `shared-index.mjs` |
| PRD-08 | Incremental edits, undo/redo, IME | PASS | `code-editor.test.mjs` (`PRD-07/08`), `tests/code_editor_ui.py` (typing + `compositionstart/end` + `Ctrl+Z/Y`) |
| PRD-09 | Live syntax highlighting (lazy per-lang) | PASS | `scripts/bundle-codemirror.mjs` (8 lazy lang entries), `code-editor.mjs:577-585`, `code_editor_ui.py` |
| PRD-10 | Language map (JS/TS/JSON/HTML/CSS/Py/C++/Shell/MD/plain) | PASS | `modules/code-editor/core.mjs:15-100` |
| PRD-11 | Direct-editable default + seamless readonly | PASS | `code-editor.mjs:466-475` (`readOnlyCompartment` + `editableCompartment`), `code_editor_ui.py` |
| PRD-12 | Word wrap w/ blank continuation gutter | PASS | `code-editor.mjs:656-660`, `code_editor_ui.py` (line 9 height ≥40px, next gutter `'10'`) |
| PRD-13 | Independent instant goto-line (no Enter) | PASS | `code-editor.mjs:447-464,661-665`, `code_editor_ui.py` (`40` -> `const row_31 = 31;`, rejects `0`/`99999`/`-5`) |
| PRD-14 | Debounced literal search + prev/next cycle | PASS | `core.mjs:240-259` (non-regex, cap 1000, CJK-safe), `code-editor.mjs:405-445`, `code_editor_ui.py` |
| PRD-15 | Lezer syntaxTree collapsible outline | PASS | `core.mjs:274-429`, `code-editor.mjs:316-398`, `code-editor.test.mjs` (`VariableDeclaration` + malformed JS + fallback) |
| PRD-16 | Unsaved close confirmation + Mod-S | PASS | `code-editor.mjs:551,632-644,675-676`, `code_editor_ui.py` |
| PRD-17 | Strict UTF-8, BOM/EOL, UTF-16↔UTF-8 offsets, minimal patch | PASS | `core.mjs:136-237`, `code-editor.test.mjs` (`PRD-17`) |
| PRD-18 | Chat Artifact Text CLI save (`write`/`patch`→`validate`→`commit`→`export`) | PASS | `session.mjs:363-500`, `panel.html:469-510`, `code-editor.test.mjs`, `tests/code_editor_ui.py` |
| PRD-19 | CAS conflict preserves draft + reload latest | PASS | `session.mjs:239-259,266-300`, `code-editor.mjs:587-630`, `code-editor.test.mjs`, `tests/code_editor_ui.py` |
| PRD-20 | Native download + clean close/dispose | PASS | `code-editor.mjs:649-653,702-735,796-810`, `code_editor_ui.py`, `oauth_ui.py`, `artifact_chat_ui.py` |
| PRD-21 | Mounted local file entry in Permission Panel | PASS | `modules/permission-registry/panel.mjs:84,176-180`, `ui/permission-host.mjs:27-32,68` |
| PRD-22 | RWXDA enforcement (mount `granted` ≠ permission) | PASS | `session.mjs:531-575`, `code-editor.test.mjs`, `code_editor_ui.py` (`RWXD_DENIED` → `RWXD_READ_ONLY` → `W:'A'`) |
| PRD-23 | Mounted identity, handle swap, external change guard | PASS | `session.mjs:547-563,630-640`, `code-editor.test.mjs` (`PRD-21..24`) |
| PRD-24 | Direct vs Stream routing & non-atomic close `UNKNOWN_OUTCOME` | PASS | `session.mjs:642-670`, `code-editor.test.mjs` (`PRD-21..24`) |
| PRD-25 | Tier-3 >2 MiB paged read-only fallback (`text-viewer.mjs`) | PASS | `panel.html:421-432,469-473`, `session.mjs`, `code-editor.test.mjs` (`PRD-25/39`), `code_editor_ui.py` |
| PRD-26 | Collab lease/fence/settlement reuse | PASS | `session.mjs:399-427`, `code-editor.test.mjs` (`COLLAB_LEASE_EXPIRED`) |
| PRD-27 | Epoch guard + async close-then-reopen race safety | PASS | `session.mjs:101,134,222,278`, `code-editor.mjs:702-757`, `code-editor.test.mjs` (`PRD-27`), `code_editor_ui.py` |
| PRD-28 | 6 languages + global Cluster palette (dark/light) | PASS | `code-editor.mjs:23-84,232-237`, `code-editor.css`, `code_editor_ui.py` |
| PRD-29 | Structured EC logs without document contents/secrets | PASS | `session.mjs:72-96`, `code-editor.test.mjs` (log redaction), `artifact_chat_ui.py` |
| PRD-30 | `visualViewport` keyboard adaptation & focus return | PASS | `viewer-shell.mjs:23-55`, `code-editor.mjs:229,734`, `code_editor_ui.py` (mock `visualViewport`) |
| PRD-31 | Reproducible local benchmark | PASS (`MEASURED`) | `scripts/code-editor-benchmark.mjs` (Section 5) |
| PRD-32 | Bundle splitting & Pages isolation | PASS (`MEASURED`) | `scripts/build.py`, `backend/src/code-editor-assets.mjs`, `tests/test_build.py` (absent from `pages-dist/`) |
| PRD-33 | Cloudflare Free Plan capacity model | PASS (`MODELED`) | Section 6 (live Worker CPU `UNMEASURED`) |
| PRD-34 | Neon Free Plan capacity model | PASS (`MODELED`) | Section 6 (live Neon CU-hours `UNMEASURED`) |
| PRD-35 | Optimization trade-off documentation | PASS | Section 5 (CM6 vs full splice; patch payload vs compute) |
| PRD-36 | Cluster Twelve Standards matrix | PASS | Section 7 (`01`–`12`) |
| PRD-37 | Unit/contract tests (`backend/test/code-editor.test.mjs`) | PASS | `npm --prefix backend test`: 287 pass / 0 fail / 6 skipped (PG) (incl. 10/10 new); `unittest`: 7/7 OK |
| PRD-38 | Real Chromium E2E + regression suites | PASS | `code_editor_ui.py` + all 9 existing UI/benchmark suites (Section 5.4) |
| PRD-39 | Security & XSS isolation (no `innerHTML`/`eval`) | PASS | Safe DOM APIs + `evil.html` XSS check + `artifact_chat_ui.py` (`script` count 0) |
| PRD-40 | Engineering report + PR + green CI (no auto-merge) | IN PROGRESS | This report; PR opened & CI watched prior to user merge decision |

---

## 2. Verified Call Graph

### A. Chat Attachment (`modules/chat/panel.html`)
1. Click attachment card → `openTextFile(file, alive)` (`panel.html:469`).
2. `classifyCodeEditorFile(file, { allowMarkdown: false })` (`core.mjs:102`):
   - `.md`/`.markdown` → stays owned by `markdown-viewer.mjs`.
   - `> 2 MiB && <= 20 MiB` → `TEXT_VIEWER_PAGED` → `openPagedTextFile` (`panel.html:421`) → `text-viewer.mjs` (read-only paged preview; never truncates/overwrites).
   - `<= 2 MiB` → lazy `getCodeEditor()` (`panel.html:394`) imports `./code-editor.mjs` + `../code-editor/session.mjs`, which lazily imports `../codemirror/core.mjs` + 1 `../codemirror/lang-<bundle>.mjs`.
3. **Save**: `createArtifactTextIoAdapter.save` (`session.mjs:397`) runs optional `verifyLeaseFence` / `createTextSettlement` (`text-collab.mjs`), then calls `panel.html:498` `runCommand` → `artifactsForRoom(room).run(...)` (`artifact text [create →] write|patch → validate → commit → export`). Uses `patch` automatically for existing files `> 64 KiB` when `patch.insertBytes.byteLength < bytes.byteLength * 0.5`.
4. **Full-screen lock**: `ui/workspace.js:392` detects `dialog.mdv:modal,dialog.textv:modal,dialog.codev:modal` to toggle `data-chat-document`.

### B. MindMap Text Attachment (`modules/chat/panel.html:433-468`)
- `createMindMapTextIo(file, valid)` reads/reloads via `readFullTextBytes` / `createGraphStore` (`mind-map-note/graph.mjs`), saves under `navigator.locks.request('cluster-o2:mindmap-policy:' + host.actor)`, calls `graph.replaceOwned(...)`, notifies tabs via `BroadcastChannel`, and updates attachment cards. **0 Worker requests, 0 Neon queries.**

### C. Mounted Local File (`modules/permission-registry/panel.mjs`, `ui/permission-host.mjs`)
1. `mountPermissionPanel` (`panel.mjs:84,176-180`) attaches click/Enter/Space only when optional `openFile` is supplied, `r.kind === 'file'`, `r.state === 'granted'`, and `canOpenFile(r)` returns true.
2. `ui/permission-host.mjs:27-32,68` lazily injects `/assets/chat/code-editor.css`, imports `/assets/chat/code-editor.mjs` and `/assets/code-editor/session.mjs`, and constructs `createMountedFileIoAdapter`.
3. `createMountedFileIoAdapter` (`session.mjs:510-670`) enforces `permissions.get(fullResourceId)` (parent-deny inheritance) + `mounts.capability(mountRootId)` + `handle.queryPermission(...)` + `isSameEntry` + `readMountedSnapshot` (`stream/core.mjs`) + `route({ size, limit })` (`Direct` vs `Stream`), throwing `UNKNOWN_OUTCOME` if `writer.close()` fails. **0 Worker requests, 0 Neon queries.**

### D. Worker Asset Routing
- `backend/src/code-editor-assets.mjs` exports `CODE_EDITOR_ASSET_PATHS` and `isCodeMirrorAssetPath`.
- `backend/src/index.mjs:3,107` serves `/assets/code-editor/*`, `/assets/chat/code-editor.{mjs,css}`, `/assets/chat/viewer-shell.mjs`, and `/assets/codemirror/*` from `env.ASSETS` (Worker-only; verified absent from `pages-dist/` by `tests/test_build.py`).

---

## 3. Duplicate Feature Audit Matrix

| Capability | Disposition | Path | Size (lines / bytes) | Rationale |
|---|---|---|---|---|
| Artifact Text CLI / CoW chunk store / CAS | **REUSE** | `modules/artifact/{cli,text-engine,lifecycle,text-collab}.mjs` | existing | Authoritative versioning, chunking, and Collab leases |
| Large >2 MiB paged text viewer | **REUSE** | `modules/chat/text-viewer.mjs` | existing | Tier-3 bounded read-only fallback |
| Markdown viewer/editor | **KEEP** | `modules/chat/markdown-viewer.mjs` | existing (-18/+18) | Owns `.md`/`.markdown`; refactored only to reuse `viewer-shell.mjs` |
| Stream snapshot, SHA-256, Direct/Stream router | **REUSE** | `modules/stream/core.mjs` | existing | Single source of truth for mounted file safety |
| RWXDA registry & mount handles | **REUSE** | `modules/permission-registry/{index,mounts,resource-id}.mjs` | existing | Parent-deny inheritance; never duplicated |
| Error codes & EC log transmitter | **REUSE** | `modules/artifact/text-security.mjs` | existing | Redacted structured logging |
| MainCore policy table | **REUSE** | `modules/core/ai-main-core.mjs:194` | +19 lines | Single authoritative `CODE_EDITOR_POLICY` |
| Viewer shell utilities | **EXTRACT** | `modules/chat/viewer-shell.mjs` | 89 L / 3,876 B | Shared lang normalization, byte formatter, `visualViewport` watcher, SVG helper, luminance probe |
| Pure editor logic & outline/search | **NEW** | `modules/code-editor/core.mjs` | 432 L / 21,391 B | DOM-free classification, UTF-8/BOM/EOL, offsets, minimal patch, literal search, Lezer outline |
| Document session & IO adapters | **NEW** | `modules/code-editor/session.mjs` | 720 L / 30,899 B | Isolates UI from Artifact CLI, MindMap, Mounted File IO, and bounded LRU reader |
| V4 Editor UI + CSS | **NEW** | `modules/chat/code-editor.{mjs,css}` | 822+393 L / 33,122+10,724 B | Lazy CodeMirror 6 adapter enforcing V4 2-toolbar layout |
| Worker asset manifest helper | **NEW** | `backend/src/code-editor-assets.mjs` | 13 L | Shared allowlist for Worker + `tests/fixtures/oauth-ui.mjs` |
| CodeMirror 6 Rollup bundler | **NEW** | `scripts/bundle-codemirror.mjs` | 174 L | Pure-JS Rollup 3 multi-entry splitter (zero native binaries) |
| Benchmark & tests | **NEW** | `scripts/code-editor-benchmark.mjs`, `backend/test/code-editor.test.mjs`, `tests/code_editor_ui.py` | 150+430+448 L | Reproducible perf + contract + Chromium E2E |

---

## 4. Editor Core Selection Matrix

| Criterion | CodeMirror 6 (**Selected**) | Monaco Editor | Custom `contenteditable`/`textarea` |
|---|---|---|---|
| License | MIT | MIT | Internal |
| Bundle footprint | `1.54 MB` total split across 15 ESM files (`core.mjs` 76 KiB) | ~4–10+ MB + workers | Small, but incomplete |
| Mobile / touch / IME | Native selection, `visualViewport` compatible | Historically weak on mobile touch/Android IME | Fragile caret/IME/undo bugs |
| Incremental document model | Immutable rope/B-tree (`@codemirror/state` singleton verified) | Heavy piece-table | Full-string copy on edit |
| Syntax & outline | Official Lezer AST (`syntaxTree`) | Monarch tokenizer + TS worker | Custom parser maintenance burden |
| CSP / no `eval` | Zero `eval`/`new Function`, zero untrusted `innerHTML` | Requires worker/CSS/font setup | Risk of `innerHTML` XSS (e.g. reference HTML) |

---

## 5. Measured Performance & Bundle Sizes

### 5.1 Environment (`MEASURED`)
- CPU: `INTEL(R) XEON(R) PLATINUM 8581C CPU @ 2.10GHz` (4 vCPU)
- Memory: `16,787,316,736` bytes (16 GiB)
- Runtime: Node `v22.23.5` (`linux` `x64`), timestamp `2026-12-24T03:46:18.340Z`
- Command: `node scripts/code-editor-benchmark.mjs`

### 5.2 Core Operations (`MEASURED`)

| Operation | Size | Ops/s | p50 (ms) | p95 (ms) | p99 (ms) | Note |
|---|---:|---:|---:|---:|---:|---|
| `classify_and_lang` | — | 406,080.6 | 0.001 | 0.003 | 0.005 | n=2000 |
| `unicode_offset_roundtrip` | — | 236,144.0 | 0.004 | 0.005 | 0.009 | n=500, CJK + emoji |
| `decode` / `encode` | 1,078 B | 2,996.3 / 2,818.9 | 0.329 / 0.331 | 0.388 / 0.409 | 0.388 / 0.409 | `DIRECT` |
| `decode` / `encode` | 65,562 B | 516.7 / 760.8 | 1.595 / 1.296 | 3.536 / 1.372 | 3.536 / 1.372 | `CONTROLLED` |
| `decode` / `encode` | 524,300 B | 82.8 / 105.6 | 12.161 / 9.531 | 12.511 / 9.665 | 12.511 / 9.665 | `CONTROLLED` |
| `decode` / `encode` | 1,048,600 B | 41.7 / 48.6 | 24.118 / 20.407 | 25.554 / 21.745 | 25.554 / 21.745 | `CONTROLLED` |
| `cm_incremental_edit` vs naive splice | 1,078 B | 70,036.3 vs 219,874.9 | 0.013 vs 0.001 | 0.018 vs 0.007 | 0.055 vs 0.103 | Tiny string splice is trivial |
| `cm_incremental_edit` vs naive splice | 65,562 B | 54,940.9 vs 22,647.6 | 0.016 vs 0.013 | 0.024 vs 0.051 | 0.056 vs 0.920 | **2.4×** throughput |
| `cm_incremental_edit` vs naive splice | 524,300 B | 36,749.4 vs 1,837.0 | 0.014 vs 0.395 | 0.042 vs 1.454 | 0.065 vs 3.065 | **20.0×** throughput |
| `cm_incremental_edit` vs naive splice | 1,048,600 B | 50,221.2 vs 1,119.9 | 0.016 vs 0.757 | 0.043 vs 1.551 | 0.069 vs 2.972 | **44.8×** throughput |
| `cm_create` | 1 MiB | 666.4 | 1.493 | 1.691 | 1.691 | n=3 |
| `cm_undo` | 1 MiB | 2,338,634.2 | 0.000 | 0.000 | 0.002 | n=20 |
| `search_multi_hit` / `zero` / `cjk` | 1 MiB | 508.2 / 657.1 / 574.6 | 1.861 / 1.531 / 1.572 | 2.681 / 1.562 / 2.527 | 2.681 / 1.562 / 2.527 | Bounded cap=1000 |
| `outline_lezer` / `fallback_regex` | 1,078 B | 2,205.3 / 74,261.1 | 0.424 / 0.009 | 0.567 / 0.034 | 0.567 / 0.034 | Debounced 220 ms in UI |
| `outline_lezer` / `fallback_regex` | 65,562 B | 55.3 / 2,689.5 | 18.149 / 0.255 | 18.758 / 0.828 | 18.758 / 0.828 | Skipped >512 KiB |
| `patch` vs `full_write` (1 MiB, offset 500) | 1,048,600 B | 14.4 vs 28.1 | 69.274 vs 35.047 | 72.727 vs 38.106 | 72.727 vs 38.106 | **11 B vs 1,048,600 B payload** (99.999% smaller CLI payload); front-of-file length-changing splice triggers re-chunking/re-hashing in `patchManifestBytes`, costing ~2× local CPU vs `full_write` |
| 2 MiB / 8 MiB / 16 MiB | ≥2,097,200 B | — | — | — | — | `ROUTED_TO_PAGED_TEXT_VIEWER` (never full-loaded into CM6) |
| Benchmark `heap_delta_bytes` | — | — | — | — | — | **8,882,888 B** (~8.47 MiB) |

### 5.3 Bundle Size Breakdown (`MEASURED`, `backend/dist/assets/codemirror/manifest.json`)
Total CodeMirror 6 output: **15 files, 6 shared chunks, 1,542,908 bytes** (+ `manifest.json` 4,721 B, `LICENSE` 1,118 B).  
Notable Rollup observation: `shared-index.mjs` is **790,869 B** because `lang-html` imports JS + CSS parsers, hoisting shared grammar/state modules into `shared-index.mjs`. Future optimization can split HTML/JS/CSS into independent sub-bundles if cold-load transfer size becomes a bottleneck.

| File | Bytes |
|---|---:|
| `core.mjs` | 76,229 |
| `shared-index.mjs` (contains singleton `class Facet`) | 790,869 |
| `shared-index2.mjs` | 95,021 |
| `shared-index3.mjs` | 73,445 |
| `shared-index5.mjs` | 47,060 |
| `shared-index6.mjs` | 35,791 |
| `shared-index4.mjs` | 21,036 |
| `lang-shell.mjs` | 123,657 |
| `lang-markdown.mjs` | 111,678 |
| `lang-cpp.mjs` | 107,267 |
| `lang-python.mjs` | 56,861 |
| `lang-json.mjs` | 2,938 |
| `lang-javascript.mjs` | 433 |
| `lang-html.mjs` | 382 |
| `lang-css.mjs` | 241 |

### 5.4 Playwright Chromium E2E & Regression Suites (`MEASURED`)
All executed sequentially in local Chromium (`backend/dist` / `oauth-ui.mjs`):
- `tests/code_editor_ui.py` — **PASS** (`test_standalone_v4` across 320/375/430/1280px, `visualViewport` shrink, wrap gutter, goto-line, literal search, collapsible outline, IME/undo/redo, discard confirm, CAS conflict, XSS `evil.html`, broken JS, >2 MiB fallback, 6 languages, dark/light theme, real OPFS + `PermissionRegistry` RWXDA; `test_chat_attachment_e2e` upload/edit/save/download/reload + >2 MiB `dialog.textv` fallback).
- `tests/markdown_viewer_ui.py` — **PASS**
- `tests/markdown_editor_ui.py` — **PASS**
- `tests/artifact_chat_ui.py` — **PASS** (updated line 259–265 to search-scroll CM6 horizontally virtualized 65,534-char line before asserting `😀` and `<script>` literal safety)
- `tests/oauth_ui.py` — **PASS**
- `tests/attachment_ui.py` — **PASS**
- `tests/permission_panel_browser.py` — **PASS**
- `tests/pdf_viewer_ui.py` — **PASS**
- `tests/mind_map_note_ui.py` — **PASS**
- `tests/text_storage_benchmark.py` — **PASS** (local encrypted IndexedDB: 1 MiB write p50 `82.0 ms`, range read p50 `9.8 ms`; 16 MiB range read p50 `11.1 ms` / 2 chunk reads)

---

## 6. Cloudflare & Neon Free Plan Capacity Model (`MODELED`, Dec 2026 Official Docs)

### Verified Free Plan Limits
- **Cloudflare Workers Free**: `100,000` requests/day, `10 ms` CPU/invocation, `128 MB` RAM.  
  *Important repo caveat*: `backend/wrangler.toml:13` sets `run_worker_first = true`, so **uncached cold `/assets/*` fetches invoke the Worker** and count against the `100,000 req/day` limit. Warm browser ESM caches generate `0` Worker requests.
- **Neon Free**: `100` CU-hours/project/month, `1 GB` storage/project, `5 GB` egress/project/month, scale-to-zero after 5 min.

### Per-Operation Cloud Cost (`MODELED` from verified code paths)

| User Action | Worker Requests | Neon Queries | Document Bytes to Worker/Neon |
|---|---:|---:|---:|
| Cold open (first load of editor + 1 lang) | ~7–10 static `/assets/*` (because `run_worker_first = true`; 0 when cached) | **0** | **0 B** |
| Typing, highlight, search, goto, wrap, outline, download, close | **0** | **0** | **0 B** |
| MindMap text save | **0** | **0** | **0 B** |
| Mounted local file save (owner UI) | **0** | **0** | **0 B** |
| Chat attachment save — existing artifact (`write\|patch`+`validate`+`commit`+`export`) | **4** (`POST /api/v1/auth/session`) | **4** (`SELECT` `db.session`) | **0 B** |
| Chat attachment save — new artifact (`create`+`write`+`validate`+`commit`+`export`) | **5** (`POST /api/v1/auth/session`) | **5** (`SELECT` `db.session`) | **0 B** |

### Daily / Monthly Capacity Envelope (`MODELED`, assuming 100% of quota allocated to Code Editor saves)
- **DB-free local edits / MindMap / OPFS**: bounded by browser device memory/CPU only (`∞` relative to Worker/Neon quotas).
- **DB-bound Chat attachment saves (existing file, 4 reqs/save)**:
  - Cloudflare Free theoretical ceiling: `100,000 / 4 = 25,000 saves/day` (with 50% headroom for other site traffic: `~12,500 saves/day`).
  - Scenario load:
    - Low (50 users × 5 saves/day = 250 saves/day): `1,000` Worker reqs/day (`1.0%` of daily limit), `1,000` Neon SELECTs/day.
    - Medium (500 users × 10 saves/day = 5,000 saves/day): `20,000` Worker reqs/day (`20.0%`), `20,000` Neon SELECTs/day.
    - High (2,000 users × 10 saves/day = 20,000 saves/day): `80,000` Worker reqs/day (`80.0%`) — approaches Worker Free cap, **before** counting cold `/assets/*` fetches.
- **Neon CU-hours & egress (`UNMEASURED` in production)**: 4 tiny session SELECTs use minimal egress (<2 KB/save modeled), so CU-hours are dominated by **compute active-window duration** (wake + 5 min scale-to-zero), not query count. Must be verified in live Neon metrics.

---

## 7. Cluster Twelve Standards Evidence Matrix

| # | Standard | Status | Code Evidence | Verification / Gaps |
|---|---|---|---|---|
| 01 | Data classification & slicing | **PASS** | `core.mjs:102-134`, `text-engine.mjs` | Direct / Controlled / Paged >2 MiB / Reject tiers tested |
| 02 | Storage & history | **PASS** | `session.mjs:363-500`, `text-engine.mjs` | Versioned commits, CoW chunks, draft retained on failure |
| 03 | Data validation | **PASS** | `core.mjs:136-178`, `artifact/cli.mjs` | Strict fatal UTF-8, NUL reject, JSON validate before commit |
| 04 | Data security | **PASS** | `code-editor.mjs`, `session.mjs:72-96` | Zero untrusted `innerHTML`/`eval`; logs omit document bodies; XSS test passes |
| 05 | Permission management | **PASS** | `session.mjs:531-575`, `permission-registry/index.mjs` | RWXDA parent-deny inheritance enforced before read & write; visibility re-verify |
| 06 | Data transfer | **PASS** | `session.mjs:642-670`, `stream/core.mjs` | Direct/Stream routing, AbortSignal cancellation, bounded 8-page LRU cache |
| 07 | Checkpoint & recovery | **PASS** | `session.mjs:101,468-475`, `code-editor.mjs:702-757` | Epoch guard, resume after committed-but-unexported conflict, close-reopen race fixed |
| 08 | Task architecture | **PASS** | `modules/code-editor/{core,session}.mjs`, `modules/chat/code-editor.mjs` | Pure logic core, IO adapters, UI adapter separated cleanly |
| 09 | Black-box translation | **PASS** | `session.mjs` adapters, `code-editor.mjs:120-121` | CM6 core & 3 IO backends decoupled behind clean contracts |
| 10 | Plugin event chain | **PASS** | `session.mjs:72-96`, `panel.html:498-510` | `STARTED → SUCCESS/ERROR/CANCELLED/UNKNOWN_OUTCOME` via `createLogTransmitter` |
| 11 | MainCore / Linker | **PASS** | `ai-main-core.mjs:194`, `panel.html:394-510`, `permission-host.mjs` | Single `CODE_EDITOR_POLICY` authority; Pages unaffected |
| 12 | Unified logging | **PARTIAL** | `session.mjs:72-96`, `text-security.mjs` | Structured EC logs with `error_code`/`error_location`/`duration_ms`; live Worker `PERF` CPU & Neon query telemetry `UNMEASURED` |

---

## 8. Rollback Plan & Residual Risks

### Rollback
- All changes are isolated on `feat/code-editor-plugin-v1` (base `50b6408`).
- Reverting the PR cleanly restores `text-viewer.mjs` for all text attachments and removes optional `openFile` from Permission Panel without any DB migration, schema change, or `pages-dist/` impact.

### Residual Risks & `UNMEASURED` Items
1. **Live Cloudflare Worker CPU ms & `run_worker_first = true` asset traffic** (`UNMEASURED`): Cold uncached `/assets/codemirror/*` loads count against `100k req/day`. Consider static edge caching bypass for immutable hashed chunks if cold traffic spikes.
2. **Live Neon CU-hours & p95 auth-session latency** (`UNMEASURED`): Governed by 5-minute scale-to-zero windows in real traffic.
3. **Physical Android / iOS hardware IME & soft-keyboard behavior** (`UNMEASURED`): Validated in desktop Chromium with synthetic `compositionstart/end` and mocked `visualViewport`.
4. **Rollup `shared-index.mjs` size (790,869 B)**: Larger single shared chunk caused by `lang-html` importing JS/CSS; functionally clean (singleton `Facet`), optimizable later.
5. **1 MiB front-of-file patch CPU**: `computeMinimalUtf8Patch` saves 99.999% CLI payload (11 B vs 1.05 MB), but length-changing inserts near offset 500 trigger chunk re-chunking/re-hashing in `patchManifestBytes` (`69.3 ms` vs `35.0 ms` p50).
