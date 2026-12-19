# V23: Artifact CLI V1 and Markdown attachments

Chat and the Web Commands console dispatch Artifact commands through a bounded,
shell-free registry and the same browser command permission policy. Artifact
permissions are independent of WPS / mounted-file RWXD permissions. AUTO verifies
the current authenticated session and the browser room ownership; QUERY asks for
approval; DENY prevents execution. Use an open room in the same tab before
switching to Web Commands to run an Artifact command.

Example (send the document separately in the tool's `content` field or the Web
CLI's Markdown payload box for the write):

```text
artifact md create --name "Architecture.md"
artifact md write --id <artifact-id> --content-ref content_inline
artifact md validate --id <artifact-id>
artifact md commit --id <artifact-id>
artifact md export --id <artifact-id> --target chat
```

Use append for model-generated chunks. Document bytes, revisions, and idempotency
receipts are encrypted in the same browser IndexedDB as Chat, scoped to actor and
room; room deletion removes the Artifact records. Committed attachments are saved
with the corresponding message, so downloading never requires a new provider
call. Deleting a draft/Artifact via CLI does not silently delete an already
published conversation attachment; delete the corresponding message to remove
that copy. No SQL migration is needed.

Markdown cards support preview, source, search, outline, editing and downloading.
The shared safe renderer does not execute raw source HTML or scripts. Download
returns the complete committed UTF-8 bytes. It is a browser-local feature, not
cross-device cloud sync.

MCP is intentionally not advertised by the current WPS-only OAuth transport:
those tokens contain neither an Artifact grant nor an explicit room binding.
A separate consent/scope and room-bound device pairing are required for MCP.
Browser and backend tests use deterministic provider fixtures, not real
provider calls or a physical phone.
