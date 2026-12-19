# V10 WPS agent management

The device is a browser profile, identified by a random account-scoped local
channel UUID. It is not a hardware fingerprint. OAuth consent binds a separate
client channel to that profile. V9 sessions can be adopted only with the
existing login and locally held channel. A different browser profile (including
an embedded OAuth webview) is an independent device; no implicit cross-device
transfer is permitted.

The WPS settings panel lists actual server sessions, client name, abbreviated
session ID and recent browser heartbeat. Claims are batched per profile with
one SQL query, and heartbeat writes are limited to once per 15 seconds per
session. Online means the server observed a claim heartbeat in the last 45
seconds, not that a remote MCP client is connected or the mobile OS guarantees
background execution. Foreground/online/storage events immediately wake polling.

Revoke one agent or all agents on this browser profile; account reset revokes
all account agent sessions and pending OAuth codes, restores remote WPS
defaults and current-browser local execution defaults. It does not erase the
account, files, mounts, command rules or RWXD. Local settings in other browser
profiles are not reset. All selected sessions are locked before checking
claimed tasks; a live claimed task rejects the whole operation. Queued tasks
are removed with their revoked session. No automatic retry of a claimed write.

## Deployment
Apply db/007_agent_devices.sql as schema owner after 006, before deploying the
V10 Worker; schema changes are additive and compatible with the V9 worker.
Do not deploy the V10 Worker before the migration. Existing test fixtures run
the migration twice and exercise claim, heartbeat, revocation and account reset.
Browser and backend tests simulate MCP clients; device/browser isolation does not
guarantee mobile cross-webview pairing or OS background execution. Explicit
one-time cross-profile pairing and WebSocket transport are not part of this
approved control-panel iteration.
