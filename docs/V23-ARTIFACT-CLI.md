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

## Internal-only access

- In Chat, model tools operate on the immutable account and room selected when
  the user sent the request. An API key authenticates the model API, not a chat
  room. The model cannot choose a different room.
- The authenticated Web Commands console uses the room already open in the
  same tab. The same registry and AUTO/QUERY/DENY policy apply to both paths.
- External MCP advertises only the existing WPS tool. It cannot submit
  Artifact commands, open or select chats, or read or export their Markdown
  files. No room pairing or second token is required by either internal path.

Standard Chromium CI uses deterministic provider fixtures. The
[opt-in real-model acceptance test](../tests/LIVE_ARTIFACT_ACCEPTANCE.md)
requires a dedicated, approved Responses credential and model.
