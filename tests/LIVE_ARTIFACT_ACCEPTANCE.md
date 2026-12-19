# V23 real-model Artifact acceptance (opt-in, not ordinary CI)

This runs the built V23 UI in **Chromium**, the repository's real Worker routes in
a loopback HTTPS server, and the real OpenAI Responses API at
**https://api.openai.com/v1/responses**. The login session, quotas, and DB audit
store are ephemeral fixtures with a synthetic actor; the real Chat Worker,
browser authorization, encrypted IndexedDB, Artifact dispatcher, viewer, and
download are not mocked. This is not a live Google, Neon, Cloudflare deployment,
or MCP acceptance test. WPS actions are denied for the synthetic browser actor.

## Authorized operator setup

1. Check out the exact V23 PR commit you intend to accept and review
   `tests/fixtures/live-artifact-worker.mjs`. Install the repo's Node backend
   dependencies, Playwright Chromium, and OpenSSL, then build assets:

       npm --prefix backend ci --ignore-scripts
       python -m pip install playwright==1.62.0
       python -m playwright install chromium
       python scripts/build.py

2. Obtain explicit authorization to send the synthetic prompt to OpenAI and
   incur the one-run API cost. Use a dedicated, short-lived OpenAI project
   credential with Responses access and a budget alert/limit appropriate for
   the approved test. Choose an enabled Responses model that supports strict
   function calling and streaming. Neither a ChatGPT subscription nor an MCP
   token works as this credential.
3. In the authorized terminal, load the key into `O2_LIVE_OPENAI_API_KEY` via
   the team's secret manager or a non-echoing shell input. **Never** put it
   into a command line argument, GitHub comment, CI log, or source file. Set
   `O2_LIVE_OPENAI_MODEL` to the approved API model ID. Run only once when
   authorized:

       O2_RUN_REAL_PROVIDER=approved python tests/artifact_live_acceptance.py

   Optional: set `CHROMIUM_EXECUTABLE` to a trusted Chromium build. The
   harness does not accept alternate endpoints, insecure provider TLS, fallback
   or fixture model responses. It makes at most ten real Responses requests for
   one synthetic chat. Seven are expected (six tool rounds, plus the final reply).
   The app already requests `store:false`; the fixture does not assert an
   external provider retention policy.

Without the `approved` gate the script prints **SKIP** and does not start a
browser, fixture, or network request. Regular CI does not run it. Incorrect
configuration or a failed live test is nonzero. Keep its default sanitized
output; do not enable a browser trace, Node HTTP debug, or HTTP proxy logging
that could print request headers or bodies.

## Pass criteria

The fixture observes successful native Responses streams carrying actual API
request IDs, including the final reply. The browser sends no synthetic model
packets. The six real browser dispatcher results must reach Responses as tool
outputs and have matching START/END entries in the existing Chat audit log.
The assistant's actual Markdown attachment opens in the viewer; its download
matches the final commit SHA-256, size, predetermined UTF-8 bytes, and the
download after reloading the room. Output gives only the safe request count or
a failure stage. Record the checkout SHA, approved model, and test status in
the release notes, not the credential or document contents. A local offline or
fixture run cannot substitute for this gate.
