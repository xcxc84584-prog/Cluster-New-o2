# V38｜Attachment interaction and PDF pipeline

Baseline: V37 `d7d8bf429f0fa1599fee76b4738cc163f5244d64`. No Neon SQL migration. Encrypted local Chat IndexedDB advances to schema 6 (adding the document-index store; existing stores are retained). Close old app tabs if the IDB upgrade is blocked.

## Changes and verification

| V37 review area | Changed source | Verification and limits |
|---|---|---|
| Attachment cards and message operations | `modules/chat/attachment-cards.*`, `panel.html`, `storage.mjs` | Click the actual filename card; a group opens its list, and hold/right-click inside the list targets one attachment. Unsupported preview is indicated. Single-file native bytes are preserved on download. Scoped remove and rename preserve message body and other references. Copy copies filename. PDF editing is disabled; Markdown uses its existing editor. Rename is local to the referring message and preserves the suffix. |
| Modal input | `modules/chat/modal-interaction.mjs`, `ui/workspace.js` | Shared gesture lifecycle in Chat and native workspace dialogs; block the release click, handle pointer cancel and focus transitions; native modal top layer supplies keyboard isolation. Attachment mutations use a processing barrier. Existing third-party/custom non-dialog UI is not automatically guarded. |
| Viewer resource bounds / index | `modules/chat/pdf-viewer.mjs`, `pdf-memory.mjs`, `document-index.mjs`, `storage.mjs` | Budget accounts for old plus pending raster, not process memory. A single queue is intentional across all tiers; eviction is by viewport distance, not true LRU. First viewer open does not index. Search populates a cancellable, per-page encrypted local cache keyed by actor/digest/schema; IndexedDB lookup keys use account-scoped non-exportable WebCrypto HMAC so the raw document digest is not in key metadata. Cache has quota and oldest-write eviction. No Neon upload. File SHA requires an initial bounded range scan, not a full array. |
| Compiler allocations / isolation | `modules/artifact/pdf-worker.mjs`, `modules/chat/pdf-render.mjs` | Transferable compiled bytes maintained; PDF.js reads bounded ranges to avoid cloning the whole raster source. Desktop-compatible devices may reuse fonts/engine in an idle worker; per-job compiler instance is recreated. Cancellation/timeout terminates worker. Maximum asset budget is a managed byte limit, not a measurement of peak WASM memory. |
| Artifact PDF stream | `modules/chat/storage.mjs`, `modules/artifact/pdf.mjs` | Same staging and authorization layer, document SHA plus per-chunk SHA and encrypted schema-2 manifest. Legacy manifests remain readable. Range reads and export validate; incomplete jobs stay invisible; one encrypted checkpoint per owned room can be resumed for 30 minutes after recompiling the same draft. Each persisted chunk is re-authenticated and compared against current compiler output. Stale or cancelled checkpoints are purged on authorized access; export still creates a Blob from verified chunks. Typst still compiles a whole PDF in memory. |
| Quality/repair and tool activity | `modules/artifact/pdf-quality.mjs`, `modules/chat/pdf-analysis.mjs`, `modules/artifact/cli.mjs`, `modules/chat/tool-activity.mjs` | AI Profile bounds determine raster sample counts; actual structural, text and raster coverage are separate. No semantic/vision claims. Repair rejects regressions and preserves the last commit; two AI repair attempts per Chat task, with durable reservation before compilation and conservative unresolved receipts after interruption. Adds a Chat-only, one-time-approved image-review command on the same Registry. There is no new MCP tool. |
| Template examples | `modules/artifact/templates.mjs` | Mounted Example cold read checks initial/final versions, each chunk and full hash; keeps WPS authorization. Cache is in memory and keyed by actor, digest, analyzer configuration and extension. Legacy WPS underlying reads may still hash the mounted source. Test: two explicit inspect calls for two chunks on cold read and one on cache hit, versus three cold calls by the old code path. |
| Markdown formula layout | `modules/chat/markdown-math-layout.mjs`, `markdown-viewer.*` | In the viewer, long display and inline MathML reflow at top-level relations/plus/minus. Wrapped lines grow vertically. Indivisible wide structures shrink to fit as a whole; extremely wide matrices may be visually small, so Source and download remain available. No changes to stored TeX or text. |
| Logs and packaging | `panel.html`, `modules/artifact/cli.mjs`, `backend/src/index.mjs`, `backend/src/core/main-core.mjs` | Attachment open/remove/rename events go to existing user log collector, no filenames in event bodies. PDF command start/end retain operation and chain fields. Artifact completion aggregates allowlisted compiler start/end, Worker reuse/release, template cache hit/miss and compiler budget events. PDF index searches record throttled totals for reused and parsed pages, never the query or digest. Comprehensive distributed event-chain verification remains outstanding. |

## MainCore parameters and CLI

`INTERACTION_POLICY`: hold 480 ms, movement tolerance 9 CSS px, adaptive action target width 48 px. Grid stays single-row when possible; otherwise chooses equal-length rows without reordering the controls. In Chat, clicking outside the bottom menu collapses it without consuming the target action; the separate document/image navigation is unchanged. `RENDER_POLICY.pdfViewer`: 32/64/128 MiB canvas budgets, DPR caps 1.5/2/3, viewport preload margins 0/420/760 px. `pdfIndex`: schema 1, 128 KiB per indexed page, 2 MiB memory, 16 MiB cached ciphertext, max 4,096 entries per actor. `PDF_COMPILER_POLICY`: 120 s deadline, 300 ms authorization check, 15 s idle recycling, max eight jobs per worker, 128 MiB checked engine assets; 256 MiB post-job WASM linear-memory ceiling for keeping a worker idle. `PDF_TEMPLATE_POLICY`: existing capacity limits centralized; 1 MiB / 64-entry versioned feature cache. `PDF_QUALITY_POLICY`: deterministic raster caps by profile, 90 s analysis timeout and two model repair attempts per task in this execution context.

Existing `artifact pdf inspect`, `check`, `repair`, `stream-read`, and `template analyze` are reused. No unregistered commands or permission expansion. Indexing is tied to local viewer search and is not externally addressable by CLI; resource status is not added. Command-tree expand/refresh code stays unchanged.

## Measured viewer smoke timings

Single run per case in local headless Chromium. Synthetic text fixtures, same renderer dependencies and viewport; first render includes PDF.js startup. Results are not a statistically supported speedup and are not physical-mobile benchmarks.

| Pages | PDF bytes | V37 ms | V38 ms | V38 initial canvases |
|---:|---:|---:|---:|---:|
| 100 | 15,909 | 151.8 | 159.0 | 2 |
| 500 | 78,309 | 169.8 | 193.6 | 1 |
| 1,000 | 156,325 | 281.3 | 294.9 | 2 |
| 2,000 | 314,325 | 261.4 | 262.3 | 1 |

All V38 cases jump to the final page without rendering every page and release all Canvas elements on close. Reproduce with `python tests/pdf_viewer_scale.py` after build. Not measured: browser-process peak memory, hardware pressure, worker warm/cold statistical timings (single-sample V37/V38 data are in the acceptance report), fresh/cached indexing wall time, stream throughput, production model quality, and template cache hit rate under production load.

## Acceptance boundaries

See [V38 逐項驗收與 Worker 測量](V38-ACCEPTANCE.md) for the scoped twelve-point matrix and reproducible cold/warm readings.

Tests: `tests/attachment_ui.py` (mobile Chromium simulation, nested hold/release, native download, rename, removal limited to one file, favorite preservation, equal grid rows), `tests/pdf_viewer_ui.py` (PDF.js and real Typst fixtures, range access, V36/V37 pinch regression), `tests/pdf_viewer_scale.py`, `tests/pdf_stage_resume_ui.py` (owned IndexedDB recovery across reload, committed-version isolation and cancellation), and `backend/test/pdf-{runtime-v38,viewer-resources,quality}.test.mjs`. Worker lifecycle fixture tests are not physical-device tests. All remaining CI runs are reported separately in the PR.

Standards review: MainCore policy centralization, versioned storage, actor/room scope, authorization, chunk verification, existing plug-in registry, compatibility and bounded rendering were checked against current code and in-repository contracts. The formal cross-environment standards sign-off, physical-phone gestures/memory stress, actual deployed Cloudflare V38, cross-device recovery and resume without recompilation, richer distributed telemetry, model-supported semantic/vision verification, and simultaneous PDF render workers are **not signed off**. No changes to Collab, LPS, Task-Key verification, Database Admin features or other viewer formats.

Commit recovery also has a fault-injection test: the store commits state and receipt, then throws before acknowledging. Repeating the same task and call ID returns committed version 1 rather than making version 2. This covers the local commit, not an external provider delivery guarantee.
