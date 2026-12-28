# Database admin system, DB02 v18

The Database admin workspace adds administrator privileges and account directory views. It uses the existing database-admin session, origin check, audit, shared catalog components and DB02 scheduler. DB00 supplies only a restricted directory of Google accounts and unexpired visitor generations; DB02 owns the policy, quota ledger and current/historical model rates. No new administrator credentials or public mutation endpoint.

## Deployment

1. Back up DB00 and DB02 using their existing procedures. Run `db/026_admin_directory.sql` as the DB00 owner.
2. Provision the existing DB02 target using `backend/scripts/database-plugin-migrate.mjs` and its existing explicitly targeted configuration; it applies migration 018 and validates schema 18. Deploy the matching Worker/frontend together.
3. Retain `CHAT_DB02_ENABLED=1`, DB02 state and scheduler. DB00 legacy mode deliberately has no administrator write path. Once bonus balances or roles exist, switching quota authority back to DB00 requires explicit reconciliation; the rollback path does not mirror the new policies.
4. Check administrator login, account and rates reads, a test account's small positive/negative grant, reset, role, and paid Web model request; verify audit records before use.

## Quota contract

* A role override is separate from authentication type. A previously unclassified visitor is visitor, a registered account ordinary user. Ordinary and member users share the existing registered daily configuration for now. Blacklisted accounts cannot admit DB02 Chat rounds. No change to Google authentication, visitor lifetime, LPS or cloud storage entitlement in this release.
* Daily quotas derive from the existing Chat parameters (defaults: visitor 10,000; registered 100,000). Reset advances the daily window rather than deleting usage; active reservations remain counted. The bonus balance survives daily reset/UTC rollover, is consumed first, and unused reserved bonus is refunded on known settlement. Unknown provider outcomes preserve reservation, as before. Signed administrator adjustments cannot produce negative available bonus or overflow the supported exact integer range.
* Admin mutations carry a request UUID and receipt; batches are atomic, with a current directory bound of 2,000 accounts (explicit failure rather than truncation). Visitor roles/balances apply to the current visitor generation, not a future generation after expiry.
* Direct BYOK model calls remain outside platform quota. Non-token provider operations keep their existing billing behavior. UI progress represents daily usage only.
* The 2×2 usage panel remains Token-based, with display-only compact numbers. Underlying integer values are not rounded.

## Rate contract — preparation only

```json
{
  "currency": "USD",
  "unit_tokens": 1000000,
  "rates": [
    {"model": "example-model", "input": "1.25", "output": "5", "cached_input": null}
  ]
}
```

No default prices are invented. Rates are exact, nonnegative decimal strings (up to 12 decimal places). Model identifiers are exact and unique; provider-qualified IDs such as `openai/example-model` are permitted. Cached input price null explicitly means unspecified, not free. Export includes the current revision and effective time; import replaces the active table with optimistic revision checking, preserving older snapshots. Initial revision 0 is an empty table.

A future billing implementation must resolve the provider/model and effective rate revision at the actual request/usage time, not use today's prices for past events. Cached tokens are a subset of input tokens; avoid double billing. Missing rates/usage must be marked unavailable rather than treated as zero. No USD calculation, monetary balances, historical bill backfill, or Token/USD switch is implemented here.
