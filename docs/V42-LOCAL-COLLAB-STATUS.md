# V42 · Local Chat Collab Runtime status

The Chat WPS tool enters Command Core through a dedicated port in the browser's authenticated workspace. It no longer has to satisfy the owner or claimed MCP gates for the parameterless `wps collab runtime status` command. The alias `wps c runtime status` resolves to the same registry entry.

- The workspace supplies and revalidates the current authenticated account/session and frame epoch. Command text cannot supply identity or permission metadata.
- DENY denies; QUERY uses the existing consent flow; AUTO skips only that prompt, not session or Worker checks. Session, policy revision and abort are checked before the lookup and before returning its result.
- The Worker call has no tree ID and returns only readiness, read-only mode, and a disabled local Chat merge flag to the model. It cannot access stored tree state or write files.
- Command logs still identify source channel LOCAL and can distinguish the Chat port with `caller_scope=CHAT`. Authorization rejections are DENIED, not transport ERROR.
- Owner-only runtime create/inspect/run/stop, mounted merge, global Factor updates, and exact MCP claim validation are unchanged. This patch does not grant any delegated tool, native or Artifact write authority and does not enable an unready Runtime.

This is the S1-01/S1-02 status repair, not full S1 delegation nor S2–S6. Those need separate authorization, resource and staging contracts, and signed-in end-to-end verification. There is no migration for this patch.
