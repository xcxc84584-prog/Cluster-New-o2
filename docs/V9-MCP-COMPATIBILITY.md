# V9 MCP interoperability

Endpoint: existing Worker origin plus /mcp. In Claude choose OAuth; use Claude's
published identity (CIMD) or automatic registration (DCR). Sign in to Cluster
in the same browser profile; if prompted in a separate tab, return and reload
the consent page. Explicit consent is still required.

V8 reproduced defects: unauthenticated GET /mcp returned 405 without an OAuth
challenge; URL-shaped Claude client identifiers were rejected; the unique
(owner_digest,channel) constraint prevented authorizing two different clients
through a single browser channel.

V9 discovery advertises the CIMD capability for the exact published Claude
metadata URLs. The server fetches them without redirects, with timeout and
bounded JSON, and validates exact client_id, public-client method, and
registered redirect URIs. Arbitrary URL fetching is not supported (SSRF);
other MCP clients use public DCR. Only authorization_code with S256 PKCE and
refresh_token are implemented; extra grants in a metadata document are not
enabled. Existing client credentials, DB schema, exact resource validation,
token rotation, browser owner binding, RWXD and CREATE WX remain unchanged.
Consent logs record only stages and outcomes, never credentials or commands.

Per-client browser channels are stored separately under the existing account
scope. The legacy V8 channel is retained, and the bridge claims and completes
tasks on their original channel. Each OAuth session retains its separate task
slot and token isolation; the browser bridge executes one task at a time.
The existing WPS revoke button revokes all channels belonging to this browser
and owner session. Up to 16 additional client channels are supported; clear
them by revoking through WPS settings (no need to clear site storage).
Do not clear site storage casually: it may contain mounted file handles.
No DB migration is required. Refresh and reauthorization do not broaden RWXD.

Streamable HTTP supports JSON-RPC initialization for 2025-03-26, 2025-06-18 and
2025-11-25, protocol version validation, JSON replies, individual SSE replies
for SSE-only requests, and 202 for notifications. Unauthenticated GET/POST
return 401 with discovery; authenticated GET returns 405 (standalone server
event stream is optional). Legacy 2024-11-05 HTTP+SSE and 2026-07-28 modern
stateless protocol are not implemented. Tool schema remains a top-level object
with exactly one of command/task_id/cancel_task_id enforced on the server.

Reference: https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization
and https://modelcontextprotocol.io/specification/2025-11-25/basic/transports.
Claude setup: https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp

Tests use a simulated Claude CIMD document and multiple DCR clients; they do
not prove that the Claude product itself completed real sign-in.
