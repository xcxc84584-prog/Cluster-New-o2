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

Parent/child mounting, browser authorization recovery and UI integration are
separate unfinished tasks. Authorization verification, certificates and all
actual content I/O are intentionally out of scope for this release.
