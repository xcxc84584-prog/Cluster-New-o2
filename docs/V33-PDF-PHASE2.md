# V33 PDF — composition, Artifact and mounted operations

## Artifact commands
PDF drafts contain declarative Markdown, rather than executable HTML or scripts.
Create with `artifact pdf create --name example.pdf --style academic`; styles
are academic (default), technical and business. Use write/compose/append with
`--content-ref content_inline`, then validate/render, commit, and export
`--target chat`. Read returns source, inspect returns source, rendered and committed
metadata, and delete removes the draft, not exported messages.
The worker embeds the Noto Sans CJK TC font with PDFKit 0.17.1, paginates A4,
and the host validates page structure using PDF.js before SHA-256 and commit.
PDF attachments store encrypted binary chunks; the draft/commit store retains
bounded whole-room JSON/base64 pending the independent streaming artifact store.
The renderer supports headings, lists, quotes, rules, tables and code; it does
not yet implement images, TeX math or full visual layout repair.

## Mounted documents
Internal commands (not a separate authorization policy):
- `pdf file inspect --resource ID --path relative.pdf`
- `pdf file read --resource ID --path relative.pdf [--offset N --length N] [--if-version SHA]`
- `pdf file create --resource ID --path relative.pdf --data BASE64`
- `pdf file write --resource ID --path relative.pdf --data BASE64 --if-version SHA`
- `pdf file delete --resource ID --path relative.pdf --confirm yes --if-version SHA`

Use the existing WPS Stream stage and commit commands for larger mounted files.
All aliases share the underlying WPS Direct permission keys, native filesystem
permissions, and RWXD checks. Direct writes accept binary PDF signature, not a
guarantee of complete PDF structure; PDF Artifact output receives separate
PDF.js verification. Direct create/write require a payload under the configured
Direct wire limit; this release does not provide a dedicated export-to-mount
Artifact command, and large first-time mounted creation is not yet streamed.

## Remaining
User-registered CLI templates (upload, mounted reference, text and missing-path
diagnostics), GitHub reference templates, full document IR and graphics,
streamed Artifact draft and commit persistence, and deployment browser CI.
The three style presets are not the registered or GitHub reference templates.
