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

## MCP: explicit room grant

1. In the browser tab holding the target Chat room, open **Web Commands →
   Settings → MCP Artifact room access**. Select the already linked agent,
   verify the room and capabilities, and confirm. The short-lived grant (at
   most five minutes, bounded by the Agent Session) is shown only on that
   confirmation screen. Share it only with the intended MCP client, not in
   ordinary chat or a log.
2. Invoke `artifact_cli` with `grant`, `command`, optional `content`, and
   preferably a UUID `request_id`. The command returns a `task_id`; poll
   with `{grant, task_id}`. Reuse exactly the same `request_id` when retrying
   the same submission. A queued task can be cancelled with
   `{grant, cancel_task_id}` while the grant is valid.
3. Keep the granting browser tab active for its original room (it may show
   Web Commands instead of Chat). Opening a different room, revoking in
   settings, or closing the tab prevents future claims and execution via
   that grant. Already delivered results cannot be recalled. Disable the
   associated Agent Session if you also need to cut off its server-side
   result polling immediately. Jobs not claimed after browser revocation
   expire no later than the grant itself.

An existing WPS OAuth grant alone **cannot** enqueue, poll, or cancel Artifact
commands. The new grant is bound to one account, linked agent session, browser
device and room. The browser applies the Artifact AUTO/QUERY/DENY policy again
before read/write/export. Task bodies and results are encrypted on the server
queue. A sibling tab without the grant cannot claim the task. Artifact commands
never access WPS mounts or execute a shell.

No SQL migration is required. Before rolling back to an older Worker, stop
issuing grants and drain/cancel pending Artifact tasks, or wait for their
at-most-five-minute grants and queued tasks to expire. Old Workers do not
understand the typed Artifact envelope and cannot execute it.

## Acceptance

Chromium can exercise authorization → MCP → encrypted queue fixture → browser
dispatcher → downloadable attachment via `tests/artifact_mcp_ui.py`. This uses
the actual Worker HTTP routes and browser with local OAuth/database fixtures;
it is not a hosted external client or real model test. The opt-in real-model
runner and approved configuration are documented in
[`tests/LIVE_ARTIFACT_ACCEPTANCE.md`](../tests/LIVE_ARTIFACT_ACCEPTANCE.md).
