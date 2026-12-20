# V33 — Typst WASM and template libraries

Typst 0.7.0 JavaScript/WASM compiler wrapper replaces PDFKit as the sole shipped
composition engine; PDF.js remains the viewer and output page-count validator.
The compiler runs in a disposable same-origin worker with a dummy access model,
no external package resolver, and a strict worker CSP. Markdown is translated
to string-valued Typst expressions, not evaluated as native source. Native Typst
is an explicit create option for equations, custom geometry and vector diagrams.

The 28 MB WASM is gzip-compressed at build time and split into parts smaller
than 8 MiB, then decompressed and compiled locally. Noto Sans CJK regular/bold
and DejaVu Math are locally bundled; no CDN is required. First render incurs
font and compiler loading overhead. Font and compiler licenses accompany assets.

## Generation
`artifact pdf create --name Paper.pdf --format typst --style ref-ieee`
or `--format markdown` (default). Then compose/write, validate/render, commit,
export as before. Native source is not permitted to read local files or import
packages. Raw Markdown equations are not automatically converted to Typst math.

## Registered templates (Web CLI for registration and removal)
- `artifact pdf template register-text --name Study --text "Use Traditional Chinese."`
- `artifact pdf template register-upload --name Study --role auto`
  opens native multiselect. The default role is prompt only for a file named
  prompt.md; all others are examples. Explicit --role prompt or example supported.
- `artifact pdf template register-mount --name Study --resource ID --path folder/prompt.md --role prompt`
  for mounted file references; omit path for a directly mounted file.
- Replace --name with --template-id ID to add another file/prompt/example.
- list, inspect, use, read-file (64 KiB base64 slices with offsets), unregister,
  unregister-missing. A template must contain at least one file. The legacy
  text-only registry remains readable.
- Uploaded bodies are encrypted individually in IndexedDB; mounted references
  are not copied and are rechecked with WPS permissions at each use. Missing
  paths are distinguished from denied access, corruption, or temporary errors.
  Bulk removal only unregisters confirmed missing records and does not delete
  original mounted files. Current limits: 16 MiB per example, 1 MiB per prompt,
  64 MiB registered local contents, 16 files/template, 96 templates/account.
- Chat agents may list/read and use prompt text, but not register or unregister.
  Binary example bytes can be read through explicit CLI slices; automatic visual
  interpretation of arbitrary binary formats is not implemented.

## Reference templates: independent and read-only
`artifact pdf reference list` / `artifact pdf reference use --reference-id charged-ieee`.
Five Typst-maintained GitHub projects are pinned to the precise commit
f9eaec673858c77faa31ba1c659fceb42e400849 (MIT-0), with upstream example paths/blob SHAs,
version, original self-contained Cluster style and example, and prompt.
The catalog does not run the upstream package or its sample content. It is a
reference/adaptation, not a byte-identical package implementation. The selected
style is passed to create; AI uses the prompt and example to prepare source.

Remaining: browser CI for true integrated native picker and rendering, automatic
visual extraction for arbitrary binary examples, large artifact persistence
and direct artifact-to-mounted export. User-facing diagnostics are symbolic;
no document source or raw compiler exception is written into system logs.

## Phase 6 — visual analysis, quality loop and binary Stream

- Registered templates automatically extract layout on `use`; explicit
  `artifact pdf template analyze --template-id ID` reruns extraction.
  PDF examples sample up to 12 distributed pages (including first/last), measure
  page size, approximate margins, text size/columns, and raster ink/accent colors.
  Raster images and textual Markdown/Typst examples have format-specific features.
  Other files remain registered and return NO_SAFE_RENDERER instead of invented
  features. Mounted bytes are read in 64 KiB ranges under existing WPS permissions
  and checked against the current content version. Analysis remains local.
- Every generated PDF receives text geometry checks on all pages and rendered
  raster checks on up to 12 pages. Quality feedback reports page numbers,
  overflow, unusually small text, blank pages and edge ink. These are heuristic
  diagnostics, not a proof of visual correctness. The provider tool instructions
  request at most two repair attempts. `artifact pdf repair --id ID --if-revision REV
  --content-ref content_inline` renders the complete candidate before replacing
  the draft; rejects unchanged/worse scores or changed extracted text fingerprint.
  This conservative fingerprint may reject a legitimate reflow with new page
  numbers or reading order. It does not prove graphic or mathematical equivalence.
- `artifact pdf check --id ID` returns the current report. Commit/export remain
  possible with review flags (e.g. intentional full-bleed pages); AI must disclose
  remaining flags. No extra paid vision call or template-management UI.
- IndexedDB schema 5 stores PDF binary blocks separately, AES-GCM per 1 MiB block
  and authenticated manifests bound to actor/room/stream/index. SHA-256 verified
  at staging and export. Atomic metadata commit promotes the staged binary and
  removes obsolete streams; orphan stages collected on next owned read. Existing
  inline PDFs migrate on first access. `artifact pdf stream-read --id ID --offset N
  --length N [--if-version N]` reads up to 64 KiB from a committed PDF with range
  checksum (after policy authorization). Chat attachments remain independent of
  artifact deletion. Typst WASM still materializes source and output in memory;
  PDF.js needs bytes for visual checks, and existing attachment export assembles
  a Blob. This is local binary streaming, not resumable remote WASM compilation.
- Persisted PDF attachment viewer now uses PDF.js byte-range requests directly
  against the encrypted attachment blocks. A page preview no longer decrypts
  the whole PDF to build an intermediate Blob; full download still assembles it.
