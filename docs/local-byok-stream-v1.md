# Local-first BYOK and model/WPS stream repair

## Failure and scope

The reported production failure combined an interrupted model SSE stream and a
successfully performed local tool. Five Cloudflare CPU-limit invocations were
observed in the five-minute interval corresponding to three failed model tasks;
the individual invocation-to-task join is not available. Do not presume that
those already submitted rounds were never executed or billed.

This change does not migrate DB tables or clear uncertain production rounds.

## Routes

- The authenticated workspace receives a nonsecret capability from the session
  response. `O2_LOCAL_BYOK=1` enables new personal-key Chat runs by default on
  deployment. If a custom Cloudflare AI Gateway is configured or the output-cap
  configuration is invalid, the existing Worker route remains selected.
- Personal-key (Luna/Sol/custom) foreground/document-owned model requests use
  the fixed OpenAI HTTPS Responses endpoint. Authorization uses the already
  bound personal key, never the shared Web key. No cookies, redirects, provider
  key in URLs, cloud model POST, or automatic fallback after submission.
- The selected route is pinned in the encrypted run before the first model
  checkpoint/POST; preexisting cloud resumptions retain their original route.
  Transport loss is UNKNOWN, not proof of provider failure or authorization to
  resend. An explicit new request remains possible under existing controls.
- Local WPS Direct/Stream and room Artifact work use the active authenticated
  local workspace, existing room ownership, mounted-file identity, command
  policy, RWXD, consent, version fences, and local checkpoint. No repeated
  Cloudflare session query is necessary for a local command.
- LPS, Collab, Extension commands, external/MCP and remote plugin execution
  retain live cloud authority. Collab children continue using the existing
  server model route. Shared Web retains all server admission, quota,
  settlement and metric-permit barriers. Native Web Search uses deployment
  capability and counts observed provider output; prices are not estimated.
- No new background agent engine: a browser-close or OS-termination-safe
  local/native executor is not provided here. Existing remote runtime and
  cloud-recovery paths remain unchanged. A disconnected provider is not
  available offline; cloud failure alone does not stop a supported active
  browser/local BYOK task. Re-login, newly bound keys and cloud-only commands
  still need their actual services. No key was used in a real paid test.

## Streams

Worker and browser share the bounded UTF-8/SSE decoder and Responses
tool/context/error contract. Complete frames are bounded individually; total
provider bytes are bounded independently. Text deltas are coalesced across
chunks for at most 20ms or 16Ki characters (MainCore). The terminal event
settles immediately without waiting for upstream socket closure or optional
audit writes; required Web permits still settle before completion. Malformed,
truncated or cancelled streams never release unvalidated tools.

WPS Stream remains local encrypted chunk staging, with hashes, version
verification, idempotency and existing commit journal. Use native Base64
codecs when present, or a preallocated linear decoding loop when unavailable.
No skipped hash/identity checks or base64-in-JSON limit bypass.

## Measurements (synthetic)

Worker SSE parser/aggregation benchmark, Node, 50,000 small deltas: median
93.27ms → 44.66ms (2.09×), 50,000 → 728 normalized frames,
2,481,250 → 214,738 emitted bytes. No production Worker CPU claim.
1MiB WPS decode, Node fallback median of nine groups of five operations:
110.64ms → 3.29ms (~33.6×); encoding unchanged on this runtime (native
codec unavailable). Native browser implementation is used when supported.
Numbers vary by device, chunking, and workload.

## Validation

Node fault injection and browser tests use intercepted provider responses.
The Chromium test performs real local WPS and Artifact operations with the
Worker session and model API intentionally unavailable; it asserts no
cloud model dispatch or local-tool authorization round trip.
See CI for the actual release check status. A live provider/CORS/key smoke
test and Cloudflare load test remain separate deployment verification.
