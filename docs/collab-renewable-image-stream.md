# Collab renewable work and Imagine binary transport

Base: PR #119 / 8edfab3. This change is an incremental repair, not a replacement
of the Collab scheduler or a claim of unlimited resources. 

## Runtime contract
- Local authenticated AUTONOMOUS trees created after DB021 advertise
  `renewableTime`. A rolling work window is calculated from the existing
  model/image and lease policies. Worker-authoritative claim, model/image
  submission & settlement and task transitions advance it by CAS.
- A heartbeat can renew its fenced lease but cannot extend the whole work
  horizon. An expired or stopped tree cannot be revived. The 24-hour ceiling
  applies to each new window, not total collaboration lifetime.
- READ_ONLY, existing trees, and external MCP keep their prior restrictions.
  Local BYOK runtime.run can acknowledge a launch while the actual scheduler
  executes; the originating room owns cancellation, and joined work is
  observed before publication. The ordinary WPS CLI timeout is not used as
  the collaboration lifetime. Existing permissions and tool limits remain.
- Exact provider input-token counts can trigger atomic reallocation from
  unassigned parent budget. Parent measured input/output reserve, sibling
  reservations, spent amounts and the total tree budget are conserved.
  An insufficient or uncertain budget remains a deterministic rejection.

## Imagine
Negotiated stream-v1 decodes the provider base64 incrementally with bounded
metadata and batch budgets; the browser receives a binary manifest, ordered
chunk hashes and a full SHA-256. Invalid/truncated data must not publish.
Legacy clients retain the old JSON response limit. Existing image permission,
provider, cancellation, receipt and attachment paths still apply. Typified
test fixture: 1550 x 1550 PNG, 7,211,318 raw bytes, provider JSON 9,615,158 bytes;
the legacy response exceeds 8 MiB while stream-v1 verifies identical bytes.
This is a local controlled test, not a paid provider or deployed Worker test.

## Deployment: required owner migration DB021
Apply `db/021_collab_renewable_time.sql` after DB020 (and existing DB008/009)
using the database owner, not the Worker runtime role. It is transactional and
idempotent. It changes the session CAS function, adds a readiness marker and
a narrowly scoped READY Chat ledger renewal function. No new table, direct
Worker table privileges or credential changes. The Worker enables renewable
time only if the marker succeeds; prior trees remain fixed. Keep existing
configuration, then deploy Worker and refresh. Verify status
`renewableTimeSupported=true` and create a new tree. Do not apply SQL to an
unrelated database or expose secrets. If rolling back, first disable the
readiness marker and restore DB020's commit function; outstanding renewable
trees cannot extend after rollback. Do not replay uncertain provider calls.

## Remaining acceptance
- The originating generic Chat turn still has its separate AI Profile task
  lifetime; complete independent operation after all browser tabs close is
  not implemented. Per-model/provider time, command permission and token
  budgets remain bounded. No new externally callable runtime.extend command.
- Full cross-isolate recovery of submitted-but-unknown provider settlements,
  re-publication after a network failure and persistent partial-image chunk
  staging are not implemented. The stream path retains one raw image in memory
  per result and uses a bounded batch; it does not make the full provider image
  generation or local attachment encryption fully streaming.
- Actual Neon/Cloudflare deployment, physical-device memory, paid model and
  image-provider acceptance require a configured environment. PostgreSQL
  migration/fence/privilege tests run in the existing PostgreSQL CI service.
  No production DB mutation, paid API call, or unsupported capacity claim.
