# V31: Chat token quota

The managed Web model counts each round through the OpenAI
[Responses input-token endpoint](https://developers.openai.com/api/docs/guides/token-counting).
The count includes the identical model, context and tools; JSON size remains
a separate transport guard and is not an input-token estimate. This adds one
provider request per admitted round. If exact counting is unavailable, the
Worker fails closed before generation rather than falling back to an estimate.

The Worker caps generated output (including reasoning) to the exact count
subtracted from the current account balance, also respecting the model and
profile ceilings. PostgreSQL atomically holds input plus the output ceiling
to guard concurrent requests; final provider-reported usage settles that
hold. Retriable/known pre-generation failures do not consume output quota.
Ambiguous transport failures without provider usage still leave a hold
against the original day; it is not confirmed usage. The existing quota
readout includes outstanding holds, not only confirmed settlements.

A quota stop leaves the room and its visible messages intact, preserves any
partial reply or previously published attachment, and restores Send. A new
message starts a new task in the same room; the rejected turn is not
re-injected into model context. Existing committed tool effects are not
rolled back. User-key model modes, daily caps and existing SQL are unchanged.

Node provider/DB fixtures and mobile Chromium cover the code paths. These
are not production model, provider availability or physical-device tests.
