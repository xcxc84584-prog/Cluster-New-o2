# WPS Direct — V3 (architecture V1)

## Scope and contracts

The two browser plugins are `modules/command-core` (registry, parser, policy, approval, task dispatcher and log adapter) and `modules/wps` (data-operation verifier and bounded native browser I/O). The trusted workspace composes them with the existing PermissionRegistry and Mount Registry. The permission bridge remains a configuration-only Fast Path. The new Command Linker checks API version, action, engine, mode and argument contract; operation-level security lives in WPS. The root is `wps`, followed by FATHER, CHILD and ELSE arguments. The registry is the single source for command names, UI descriptions and downloaded CLI list.

LPS, MCP remote transport and MB–TB Streaming are deliberately **not implemented**. No shell, PowerShell, JavaScript evaluation, subprocess, network request or fallback engine can be selected through this CLI. The SHA-256 task is the sole initial X executor and needs both R and X. There is no automatic file-system permission elevation.

## Commands

| Command | Parameters | Notes |
|---|---|---|
| `wps file read` | `--resource ID [--path relative] [--encoding utf8\|base64]` | File or child, direct limit |
| `wps file write` | `--resource ID [--path relative] --data "..." [--encoding utf8\|base64]` | UTF-8 default; base64 binary; update existing file only (W) |
| `wps file execute` | `--resource ID [--path relative] --executor sha256` | R and X |
| `wps file delete` | `--resource ID --path relative --confirm yes` | D, single file under mounted folder; no recursive removal |
| `wps fold list` | `--resource ID [--path relative]` | R; bounded listing |
| `wps fold create` | `--resource ID --path relative` | W; create one child folder |
| `wps permission get` | `--resource ID [--path relative]` | Configuration query only |
| `wps mount list` | | Mount metadata only |
| `wps system status` | | Engine capabilities and active limits |
| `wps command list` | | Registry-generated CLI list |

Obtain mount IDs from the WPS CLI or its mounted-resource selector. The separately granted native browser readwrite capability must be acquired interactively via the selector's write-access button. Browser permission does not grant Cluster RWXD. A single mounted file cannot be deleted via the directory API; mount its parent and explicitly configure D instead.

## Policy, lifecycle and safety

- All registered WPS commands default to AUTO. Unknown commands and engines fail closed. Parent DENY wins; normal descendant overrides inherit the nearest rule; cascade clears descendant overrides and scoped grants. Explicit global AUTO in management is separate from a scoped always grant (account + command + resource + relative path + encoding/executor; any data within the configured limit). An AI cannot write the policy itself; the host-owned authorization callback resolves reject/once/always. Resource QUERY is independently one-shot and can never change RWXD from the command panel.
- Settings and whitelist are local, account-generation scoped. Policy changes use Web Locks; dispatch is serialized per actor across tabs (busy requests are rejected). Local logs preserve real operation IDs, command IDs, status, error source and measured duration; raw commands/arguments and file contents are not recorded. Logs share the original user-log retention (1000 events); interrupted starts are visible as STARTED / UNKNOWN; no automatic replay.
- Browser handle and configured permission are checked before operations and again before write commit or deletion. Paths are relative validated segments, not OS strings. Read/write payload defaults to 8 MiB (1–64 MiB), timeout defaults to 30 seconds (1–300). Base64 expansion consumes the Direct limit. Timeouts and explicit CLI cancellation are checked at safe points; cancellation is disabled logically once a mutation may have started; native writes and deletion cannot be guaranteed cancellable after the commit point. If an operation may have changed storage and fails, the result is UNKNOWN_OUTCOME rather than an assertion of successful rollback. File write checks size and modification stamp before committing, but does not claim a transactional lock against external OS processes; newly created files may remain on failure. Atomic replacement is browser-dependent. No native file access is claimed for unsupported/mobile browsers without FSA capabilities.
- Same-origin code is the trusted domain, not a sandbox for untrusted plugins. XSS or a malicious same-origin script must be addressed at the host boundary before exposing a remote agent endpoint. This implementation does not provide external actor authentication, cross-device durable session resumption, distributed transaction recovery, backups, encryption, or streaming/chunk integrity; these are not part of Direct phase.

## UI and tests

V11 reference: compact command tree, AUTO/QUERY/DENY listing, cascade editor, square X buttons, three command authorization choices, registry-derived Markdown download, real execution history and Direct help. The WPS CLI is collapsed by default; management is mobile-first. The existing global palette and six languages are reused. Sidebar is one overlay at all widths, controlled by its upper-left button; the edge only resizes. Refresh closes all folds.

Unit tests use controlled file-handle fixtures and assert parser, inherited policy, file IO, independent RWXD, mount revision checks, scoped approvals, audit failure, and unknown outcome. Build and browser workflow test authentic workspace navigation and actual command dispatch. A physical local filesystem/OS permission prompt requires manual browser acceptance testing.

## V6: Create and MCP recovery

`wps direct file create --resource ID --path relative [--data text] [--encoding utf8|base64]` requires both W and X on the effective target and parent. Missing data creates an empty file; existing names return FILE_ALREADY_EXISTS. File write no longer creates files (FILE_NOT_FOUND). Inheritance is resolved from the current ancestor rules, without persisting a separate ACL. Native read/write permission is requested when necessary; if the browser needs a gesture, use the native permission prompt in the existing authorization dialog. Native denial is distinct from RWXD_DENIED.

The browser FSA API has no atomic exclusive name creation or crash-safe create-with-data primitive. WPS serializes tasks per actor, checks for existing names immediately before creation, writes through a temporary writable stream, and compensates by removing only the same unchanged empty entry on recoverable failure. External filesystem races or interrupted/uncertain rollback are not guaranteed atomic; inspect UNKNOWN_OUTCOME before retrying.

MCP polling exposes queue/claim waiting reasons and task age/expiry without asserting that an unclaimed browser is online. Completed calls record claim time, queue time, execution duration and remote expiry. The configurable local command timeout (default 30s) is independent of remote TTL (default 360s), session TTL (60min), MCP JSON maximum (8 MiB) and local Direct maximum (64 MiB). No SQL migration is needed.

## V7: browser permission wait and desktop layout

The desktop WPS workspace now uses available width; settings retain all existing
controls and palette, with three columns on desktop and the original mobile layout.
Writable directory mounts use the browser picker readwrite mode; mount and restore
probe native permissions without starting background write authorization. If a
mutation requires authorization, WPS uses its existing approval dialog and requests
native access only on a user click.

MCP polling reports WAITING_FOR_PERMISSION (USER_BROWSER_PERMISSION_REQUIRED)
while that dialog is pending, then RUNNING. The underlying database task stays
CLAIMED, preserving the single active task constraint without a schema migration.
The execution deadline excludes permission waiting, but task/session expiry is
still enforced, including a fresh authorization check before mutation. A completed
task is never re-executed; only result delivery is retried. Unknown mutation
outcomes must be verified by a subsequent read/list rather than replayed.
Server-side completion timestamps and separate permission_wait_ms, execution_ms,
and queue_ms avoid browser wall-clock skew. Native DOM errors use symbolic codes.
Browser-native security prompts may still occur; they cannot be bypassed by RWXD.

## V8: remote queue recovery and force cancellation

MCP: call `wps` with `{"command":"wps direct task cancel --task-id UUID --force"}`
or `{"cancel_task_id":"UUID"}`. This is a remote control command handled by the
authenticated server, not a local file command. It is never itself queued.
Only the submitting Agent Session can cancel its QUEUED task. A successful
cancel returns CANCELLED / TASK_CANCELLED and releases the single active slot.
Repeating the cancellation is idempotent. CLAIMED, WAITING_FOR_PERMISSION and
RUNNING reject cancellation with TASK_ALREADY_CLAIMED. Finished tasks cannot
be cancelled. Force does not override ownership, RWXD, or browser permissions.

Poll remote tasks using their task ID, honoring poll_after_ms. COMMAND_BUSY
now includes the active task ID/state when available. Unclaimed expired tasks
return EXPIRED; expired claimed tasks return UNKNOWN_OUTCOME (never replay
writes automatically). Poll and enqueue reconcile expiration using database
time; a five-minute scheduled sweep reconciles abandoned tasks and prunes
terminal records after 24 hours. Existing schema is sufficient.
Browser claim requests are authenticated heartbeats with bounded idle/error
backoff; online/focus/visibility/storage events wake recovery. CLAIM_OBSERVED
means a claim was observed, not proof the browser is currently online.
An open authenticated workspace in the same browser profile as OAuth consent
is still required; closed/suspended tabs cannot access local file handles.
