# V33 — PDF viewer and command-tree persistence (phase 1)

This branch starts the PDF Plugin V10 work. It is not the complete 112-task implementation and must not be represented as such.

## Implemented
- Existing Chat attachment card opens a PDF viewer. PDF.js 5.4.624 is pinned, served from the Worker assets and lazy-imported, not fetched from an external CDN at runtime.
- Continuous vertical reading, page input, automatic page number tracking, page-level text search and previous/next matches, original-file download. Viewer retains the Markdown UI design and six languages.
- The PDF body uses the BVnote-v4 luminance color matrix (pdf-viewer.js, main at 060214719193477f076f021ff9a8f6f5137f5748). The filter affects the rendered canvas only; original PDF bytes remain unchanged. Colored pictures are also affected; exact original picture-color isolation is not implemented.
- Visible/nearby pages are rendered incrementally; offscreen raster and text layers are removed. Each canvas has a MainCore pixel budget. PDF.js obtains byte ranges from the Blob. Current Chat attachment storage still has its existing upload limit and base64 representation; fully streamed PDF input is a later phase.
- Command tree defaults to collapsed, explicit refresh collapses all and saves closure, browser reload restores saved state, navigation preserves state. Device-local actor-scoped localStorage (same policy key namespace) avoids server traffic. Search/filter expansions are transient.
- Added regression cases for the command tree and real two-page PDF rendering, search, palette and teardown. Local browser executable unavailable; browser CI remains required.

## Build
Run `python3 scripts/build.py` from the repo root, or `wrangler deploy` from `backend/`. The Linux build installs locked npm dependencies when needed, prepares the pinned CJK and math fonts with their licenses, then bundles Worker assets without sudo. The static launcher uses `--pages-only` and needs neither dependency nor font preparation. Static assets include the pinned PDF.js worker, cmap, standard fonts, WASM and license. The chat CSP permits only same-origin workers and WASM compilation (not JS eval).

## Remaining work (not implemented here)
- PDF Artifact CRUD, binary storage lifecycle, immutable committed bytes, Chat model tooling and Stream integration.
- Mounted-document PDF operations with WPS authorization, version checks and safe writeback.
- High-quality Document IR/composition engine, font management, diagrams, pagination, visual inspection/repair, generation progress.
- Registered templates: pure CLI upload (native file picker + IndexedDB), mount path references, text Markdown, exact missing-path diagnostics and unregister commands.
- Read-only GitHub reference templates, version-pinned fetch/cache/license checks, compilation and template composition.
- Full visual/text match highlights, link layer, protected PDF handling, large attachment performance and broader regression tests.
