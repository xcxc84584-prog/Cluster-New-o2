# V52 — authenticated read-only Runtime activation

This is a GitHub-only activation candidate. The code-level runtime switch is
**true** for text-only collaboration. The authenticated status endpoint reports
`runtimeEnabled: true` only when the database migration, session, encryption
key and server model configuration are available. It fails closed otherwise.
`O2_COLLAB_RUNTIME=0` is an emergency disable switch. The native mount writer,
Collab Merge, and the older internal writer host remain disabled.

## User workflow

In the local authenticated WPS console (Google account, not a visitor):

```text
wps collab runtime status
wps collab runtime create --prompt "Divide this analysis into three independent tasks" --budget 12000
wps collab runtime run --tree-id UUID
wps collab runtime inspect --tree-id UUID
wps collab runtime run --tree-id UUID
wps collab runtime stop --tree-id UUID
```

Create, run and stop require a fresh user approval. Run advances up to four
ready agents concurrently; it never auto-loops. Use inspect for the results, and
run again for queued descendants. The generic console cancel aborts the current
HTTP request, not the whole durable tree; use inspect followed by stop for an
explicit tree-wide fence. Creation supplies an explicit total-token
ceiling, limited to 100,000 per tree, and every provider call remains subject to
the existing profile and per-account quota. The provider receives only an
agent's own task prompt, no mounted data or tool definitions. The model can
propose child tasks; code assigns IDs and validates remaining budgets, tree
depth and capacity. The results are not automatically synthesized by a parent.

## Authority and privacy

- The API only accepts same-origin requests with the current account and
  session. It is not a second MCP tool. Agent/MCP/Chat tool calls cannot invoke
  the owner-only runtime CLI.
- Migration 018 exposes two narrow session-bound functions to the existing
  worker role. The role cannot directly read or update the runtime tables or
  call the schema owner's raw commit function.
- Task prompts/results are AES-GCM encrypted before PostgreSQL persistence, with
  actor/tree/task/field binding and a derived key from the existing Worker
  secret. They are separate from Chat history; the runtime is not a migration
  of local chat history. Avoid rotating the key without planning decryption
  migration; encrypted existing task contents otherwise become unreadable.
- A completion atomically commits the result, usage and child reservations.
  Unknown provider usage is not refunded or retried automatically. Stop fences
  the whole tree and never recycles reservations. An already transmitted
  provider call may continue until the heartbeat/connection observes the stop;
  the provider's Chat quota ledger remains authoritative for billing.
- No mounted RWXD capability is present in a read-only agent. SQL 018 rejects
  runtime states with nonempty capabilities. The original unsafe write gates
  and the existing account-wide Web Lock are retained.

## Deployment boundary

Migration 018 depends on 001 and 016; use the existing approved migration
sequence (011–018). No production database is modified here. GitHub tests
exercise the production provider protocol using controlled SSE responses and
two independent PostgreSQL connections; they do not call a paid live model.
No Staging, Pages/Worker deployment or main merge is performed.

Remaining: full CP03–CP12 writer certification, cross-device physical-resource
arbitration, actual mounted-artifact integration, recovery/usage reconciliation
service, complete Chat multi-agent UI/message bus, parent synthesis, and
production-load testing. This activation is not full Collab write availability.
