# LPS relay authority rollout

## Required migration before Worker deployment

Apply `db/024_lps_command_authority.sql` to the existing DB00 Google/LPS database (not DB01/02/03). It is additive/idempotent; existing devices, tasks, pairing records and credentials are preserved. The Worker role receives narrowly scoped table privileges. Do not run this migration against a different database; verify the existing LPS tables and role first.

Production no longer requires `LPS_RELAY_COMMANDS_JSON`. The optional deployment-owned allowlist is retained for explicitly configured administrators, never inferred from browser plans. The DB command authority takes precedence, including DENY tombstones. A database read failure refuses admission rather than falling back to the caller plan.

## Owner enrollment and revocation

Open Local PowerShell > command list > the command's existing permission dialog. Review the executable, exact fixed arguments, argument schema, working directories, timeout, and permission. Select an already paired device, then authorize that device. This is an explicit owner action; old registrations are not silently trusted. A change to a local permission or deletion revokes existing durable grants before applying the local change. Authorize the new version when needed. Re-pairing creates a new device ID and requires new authorization. All newly enrolled commands are conservatively non-idempotent.

The management endpoint requires the existing same-origin authenticated browser session; it is not a model tool, MCP operation, device bearer operation, or module mAPI. As with the rest of the owner UI, malicious code executing inside an authenticated owner browser session is outside that trust boundary. The agent cannot use the normal registered-command API to grant itself relay authority. Explicitly confirmed QUERY approvals bind the operation ID, actor, device, generation and SHA-256 of the canonical execution plan. The relay still verifies this exact approval at claim; reusing the operation ID is idempotent and changing arguments is rejected. AUTO skips per-operation consent only after the owner enrolled the full command and its permitted arguments. DENY is definitive. The authority definition is encrypted with the existing LPS encryption and scoped AAD; no command body is logged.

## Deployment and remaining limitations

Existing queued/claimed tasks should drain or reconcile before switching Worker versions. A claimed plan is checked against the current authority generation before release; a command already handed to a daemon cannot be retroactively unexecuted. The daemon's independent device revocation, expiry and cancellation still apply. A browser that closes after a task is accepted does not cancel daemon execution. Complete cloud AI Agent continuation, local IPC/direct transport, dynamic authority synchronization across every browser, and production execution on the user's actual Windows device are separate requirements; CI fixtures do not establish these.

Only the owner can approve existing definitions; if there is no active paired device or no saved command, no migration can manufacture authorization. After merge/deployment, authorize the desired existing commands before submitting new tasks from the updated LPS interface. No Cloudflare secret changes are necessary.
