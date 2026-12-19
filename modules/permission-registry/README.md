# PermissionRegistry · configuration API v1.0
This isolated module is not a data-access verifier. It encodes RWXD as -/Q/A,
supports RWXDA bit conversion, and returns configuration only. In particular,
RA does **not** imply that a read has been authorized or performed.

The host creates the registry with a trusted identity scope (stable account
identifier, plus visitor generation for temporary accounts). It never derives
the scope from a request payload. The dedicated browser storage adapter saves
only permission configuration and resource IDs locally. No SQL migration.

The owner UI owns the write API (registry.set). Other components receive only
the bridge invoke API: permission.get, permission.list, data.read, data.write,
data.execute, data.delete. Every data.* success contains verified:false and
executed:false. No raw handles or file content are stored or returned here.
Close the adapter and dispose the registry/bridge on session change. This is
an architectural separation, not a sandbox against arbitrary same-origin JS.

Internal fast path: PermissionBridge checks only the API contract and directly
routes to the registry. It does not repeat business/security verification.
Cross-trust-boundary, network-capable and actual data-operation services
must use their dedicated verifiers at the relevant boundary. No such services
are introduced here.

The browser mount adapter keeps native handles private and lists child names
and kinds only (never reads contents). A child inherits unset configuration;
explicit overrides are capped by parent configuration. Cascade applies a
parent policy while atomically retaining stricter descendant overrides.
Permission configuration is not a grant or proof of actual OS access.
Authorization verification, certificates and all content I/O are out of scope.
Browser picker limitations and real permission recovery must be respected.

V7 UI uses two uppercase hex digits: the high nibble is the Q mask, the low
nibble is the A mask; RWXD each use 8/4/2/1. Overlapping masks are invalid.
The existing bridge and data-operation responses retain the original codes.
The owner-only unified editor computes the per-operation minimum of mounted
roots and their persisted overrides. Explicit save atomically sets all chosen
roots and removes their descendant overrides so they inherit the new policy.
Unmounted roots and other actors are excluded. No native grants are changed.

On panel load, return and focus, remembered read handles are queried; pending
handles get one automatic recovery attempt per pending interval/panel lifetime.
Browser activation restrictions are respected; a blocked automatic attempt
remains Recover, a missing handle becomes Lost, and manual recovery remains
available. Native permission state is separate from policy configuration.

V2 keeps a live native handle per mounted resource within the active account
session, while IndexedDB remembers it across reloads. A re-mount revision
replaces the live handle; status-only updates cannot resurrect deleted entries.
Permission probing runs in the foreground; interrupted probes are retried on
return, and an enumeration error does not itself invalidate a mounted root.
The browser still controls actual native grants and may request user consent.
