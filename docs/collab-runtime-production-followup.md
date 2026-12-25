# Collab runtime production follow-up (after #122)

## Observed evidence
The 23-event user error export (12:42 Taipei time) identifies two separate
trees. The first rejected three model rounds before generation with
`COLLAB_BUDGET_EXCEEDED`. The outer Chat of the second tree ended with
`AI_TOOL_LOOP` after 27 model rounds / 26 tools / 345,689 tokens
(326,754 cached input included in that total). Three child/root chain failures
`CHAT_FOREGROUND_REQUIRED` followed 122–338 ms later. The specific rejected
budget numbers were absent from the export. The Imagine errors were older
events, not evidence of a new #122 generation.

## Repairs
- An ordinary outer model error must not release the origin-room execution guard
  until already-started collaboration runners have reached their authoritative
  settlement boundary. Explicit user stop, room/actor disposal and revoked
  permissions still apply. Failure of the outer reply is not rewritten to
  success; record the child settlement outcomes separately.
- Await the asynchronous completion request before aborting its controller in
  finally. This closes a concrete race independent of the log hypothesis.
- Browser outer agent await now waits for requested tasks using local progress
  pulses and a 10-second fallback refresh, not new provider/model polling
  rounds. Optional timeout is respected at the waiting boundary. Scoped
  subagent await still releases its lease, and collect remains read-only.
- Registered WPS signatures canonicalize parsed arguments; do not evade
  repeat protection via flag order. Model instructions prefer await and
  explain actual task states. Invalid JSON flags are classified, not IO_ERROR.
- An explicit `--budget auto` for AUTONOMOUS create obtains the smaller of
  the configured/Profile effective tree ceiling and existing 200,000-token
  default; spawn auto allocates up to half of currently unallocated parent
  budget, protecting the last actual measured input plus minimum output.
  Explicit integer budgets never increase. All actual model rounds still
  count input at the provider before submission; unknown usage and active
  reservations are not reclaimed. READ_ONLY/remote auto creation is rejected.
- Preserve safe numerical budget diagnosis in Worker log, local chain log,
  last rejected model receipt and task collection. Invalid or oversized
  capability/dependency parameters fail closed. No new provider or SQL.

## Verification
Production-shaped fixture: three agents each have measured 6,500 input tokens
and 100 output tokens; an explicit 9,000 tree budget correctly rejects
all three without generation. An auto-budget tree resolves to 200,000 at INF,
allocates 100,000 and 50,000 to children, and all three complete with exactly
19,800 reported tokens. Tests also cover idempotent auto allocation, owner
ceiling, async complete signal, non-polling await and outer loop failure.
Provider and database are fixtures; runtime after browser shutdown and live
provider/Neon/Cloudflare performance remain unverified.
