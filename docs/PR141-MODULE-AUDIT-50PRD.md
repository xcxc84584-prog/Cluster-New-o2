# PR #141 / 50-PRD implementation checkpoint

Baseline: main `4a8130e1e78c46aba6e77cadac383f8341c48478` (PR140); continued open PR141 at `5378fe9d5ec82e6b83b0d7b0f9640d8d73429e8d`. Scope: user's 2026-12-27 50 PRD. This is a checkpoint, **not a 50/50 completion statement**.

## Implemented changes and remaining boundaries

- DB02 v16: cron recovery now covers a detached task with an expired first claim and no round record, as well as never-claimed admissions. Active leases, any recorded round, non-detached snapshots, expired tasks and uncertain submissions excluded. Stable HTTP 202 admission receipt survives lost scheduling ACK; idempotent replay retains original task. PostgreSQL fixture covers two claimants, cancelled work, lease re-acquisition and failed ACK. Original pending migration 016 changed on this unmerged branch only; run the existing role/checksum-verifying migration runner before deployment. If an operator has already applied the *original* 016, do not alter its checksum; create an additive migration instead.
- `ai.model.request@1.0.0`: authenticated /chat ingress, separate synchronous pure BYOK route, existing OpenAI Responses adapter at official HTTPS origin only, no tool registry/Chat history/task/Agent/profile/system injection or fallback key. Module grant + X policy + per-request consent (even Full Permission). Six-language descriptions and preview show destination, model, text and output limit, not key. One-shot key not stored; bounded UTF-8 body and exact provider usage where available; no automatic retry, unknown upstream outcome preserved; normalized errors. Existing bridge deadline 15s, provider cap 13s. OpenAI only, text only, synchronous only; streaming handle, other providers, live paid-key verification and full backend Module BYOK Agent path remain separate gaps.
- `file.mount.list@1.1.0`: previously reserved; real host adapter through actor-bound permission workspace; default DENY, module API grant required, resource R=A plus current native read grant, revision recheck, no prompts. 1–50 metadata items by lexical resource-ID cursor. No FileSystemHandle, contents or raw IndexedDB. It filters mounted-root metadata, not children; QUERY resources excluded until independently authorized. Root metadata snapshot still scans/sorts local roots, and concurrent changes have normal live-cursor semantics (not snapshot isolation). Directory-level pagination and CLI integration not claimed.
- Chat virtual viewport: cached immutable height prefix/index and message-key lookup; rebuild on list/content/measurement/width change, disposal or view change. Query O(log n) after O(n) index construction; bounded visible nodes and original anchor preserved. No claim of whole-Chat FPS, memory or TTI gain.

## PRD 01–50 checkpoint

Legend: **Implemented** = this slice has connected source and targeted fixtures; real device/provider CI/deployment still gated. **Partial** = some code/contracts exist, full acceptance outstanding. **Pending** = not completed here; **Unconfigured** = real executor/provider unavailable for verification. Prior PR code is not automatically counted as fully accepted.

| PRD | Status | Evidence / remaining acceptance |
|---|---|---|
|01|Implemented|Pinned baseline and branch reviewed, original PR changes and scope identified.|
|02|Partial|Pure model separate route; complete Chat/AI/WPS/Mount boundary inventory pending.|
|03|Partial|Two live Registry APIs; broader catalog and all other APIs not signed off.|
|04|Partial|Actor, module consent, R/native grant, DB02 fence; cross-runtime authority pending.|
|05|Partial|Safe pure-model and dispatch logs; complete common event-chain audit pending.|
|06|Implemented|Pure model Schema, extension host and authenticated backend path, test fixture.|
|07|Implemented|Existing OpenAI Responses wire adapter; fixed official origin; no model/key substitution. Live BYOK not tested.|
|08|Partial|One-shot credential/lifecycle, redaction and revocation tests; all cross-host secret reference cases pending.|
|09|Partial|Bounded synchronous response, UTF-8, cancellation and usage; no long-stream handle.|
|10|Partial|Tool/history/Agent isolation and request-fidelity fixtures; paid BYOK smoke not configured.|
|11|Partial|Existing Chat service; UI/browser-owned run branches remain.|
|12|Partial|Existing Chat services and API registration; complete domain operations unverified.|
|13|Partial|Existing DO for one text round; shared multi-tool executor remains browser-bound.|
|14|Partial|Pure model BYOK is separate from ai.task.submit; non-Web Agent route still incomplete.|
|15|Partial|Existing DB02 settlement and provider usage, no end-to-end Module BYOK settlement proof.|
|16|Pending|Detached attachments/workspace input contract and scope coverage.|
|17|Implemented|Stable 202 durable receipt, same-key replay, crash-after-claim recovery; DB02 PG CI must pass.|
|18|Partial|Existing detached text DO; browser-independent general processing not achieved.|
|19|Pending|Detached executor still supports only first text round; no multi-round cloud tools.|
|20|Pending|Trusted durable tool routing not complete.|
|21|Partial|Existing DB02 state machine; tool/consent waits not fully connected.|
|22|Pending|Durable consent wait/resume integrated with actual Agent Loop.|
|23|Pending|Tool lifecycle wait and durable reactivation.|
|24|Partial|Existing round/fence/receipt; general tool checkpoint replay pending.|
|25|Partial|No-round lease recovery, active and uncertain work excluded; full scheduling matrix pending.|
|26|Partial|Existing status/events/seq and admission receipt; full multi-device/general-Agent replay not verified.|
|27|Partial|Existing control routes; background inject/pause across tool execution not accepted.|
|28|Pending|Collab browser executor independence and child completion wake.|
|29|Pending|Durable branch/dependency scheduling and resource wait.|
|30|Unconfigured|Cloudflare runtime present; GCP real standby executor not configured/verified.|
|31|Partial|Bounded cron wake for safe first claim; event-driven permission/device/tool/child wake pending.|
|32|Partial|Existing WPS gateway and mAPI; full cross-source authorization/receipt matrix pending.|
|33|Pending|Portable WPS cloud workspace versus native-browser handle boundary.|
|34|Partial|Existing WPS chunk/hash/scope contracts; durable tool receipts not accepted end-to-end.|
|35|Partial|Formal root listing implemented; actual native-device smoke, inspect/children APIs pending.|
|36|Partial|Native read grant/revision is checked; durable wait wake after restore/revoke pending.|
|37|Pending|Children enumeration still full; cannot silently truncate existing caller contract.|
|38|Pending|LPS Full mode deliberately remains excluded until trusted command authority exists.|
|39|Pending|Backend must bind command definition/revision, actor, device, policy; do not trust caller executable.|
|40|Partial|Existing registration/Windows flow; background independent results and effective policy unverified.|
|41|Pending|LPS UI and audit only after safe authority implementation.|
|42|Partial|Existing isolate-scope DB metrics; global health semantics and coverage pending.|
|43|Pending|Physical boundary byte events, dedup and scope.|
|44|Pending|Persistent aggregate provider health with freshness; isolate metrics not global.|
|45|Pending|Effective parameter revision verification and drift detection.|
|46|Pending|Durable log aggregation/watermark, backend UI and load control.|
|47|Partial|Reproducible viewport algorithm benchmark; mount/DB paths still not benchmarked.|
|48|Partial|Virtual index released on view disposal; complete lazy load and lifecycle audit pending.|
|49|Partial|Targeted fixture suites, full Node/Python/build and remote CI tracked separately; native/paid runtime smoke unavailable.|
|50|Partial|Source, migration path and gaps documented; CI, merge/deployment and real environment gates remain.|
 
## Validation and benchmark

`node backend/scripts/benchmark-chat-virtual-range.mjs` compares original per-query prefix construction to one index build plus repeated queries (same environment; synthetic algorithm only). Measured 80 rows/50k queries 117.630 ms to 8.709 + 0.129 ms (13.31x); 120 rows/50k queries 157.067 ms to 6.890 + 0.032 ms (22.69x); 10,000 rows/2k queries 1178.297 ms to 1.147 + 2.445 ms (328.04x). These are not end-to-end browser measurements.

Test commands: `node --test backend/test/chat-ai-prd50.test.mjs backend/test/chat-loading.test.mjs backend/test/pure-model-mapi.test.mjs backend/test/permission-mounts.test.mjs backend/test/extension-system.test.mjs`; `npm --prefix backend test`; `python scripts/build.py`; `python -m unittest discover -s tests -p 'test_*.py'`. Real PostgreSQL test requires O2_TEST_PG_URL; local Chromium executable absent. CI must exercise existing real PG and browser tests, including added pure-model sandbox consent test. No production database migration, paid inference, Windows or Cloudflare deployment performed. Do not merge on the basis of this checkpoint alone; follow approved CI and migration gates.
