# Imagine production response compatibility

## Evidence (2026-12-25, Taipei)
After PR #121, two direct generation requests failed after 31.334 s and
32.006 s. The exported seven-event User Log identifies
`IMAGINE_INVALID_RESPONSE / PROVIDER_METADATA_LIMIT`; the error is received by
`createWorkerImagineProvider` before attachment publication. The exact
upstream field is unobserved because the browser gateway removed the stream
diagnostics. No claim is made that the actual response body was inspected.

OpenAI's current [Images generate response schema](https://developers.openai.com/api/reference/resources/images/methods/generate)
documents optional `data[].encrypted_edit_state` on eligible generations.
It is opaque continuation state for the edits endpoint, not the generated
image. Treating a potentially large string as 256 KiB metadata is a plausible
specific cause. The implementation addresses that documented response shape.

## Repair
- Strict structural parser decodes only `data[i].b64_json`. At the same
  canonical item path, it validates and discards the optional opaque
  edit-state string incrementally without storing, decoding or transmitting
  that content. No automatic provider retry or new paid request.
- Existing decoded image limits (20 MiB/image and 32 MiB/batch),
  256 KiB retained metadata cap, depth, count, base64, MIME/framing, SHA-256
  and binary transport limits remain. The opaque field has its own bounded
  wire allowance, derived from the existing batch budget (44,739,244 bytes);
  the overall wire cap includes this allowance. No unrelated arbitrary field
  is exempted. Malformed strings, duplicate keys, misplaced values and
  excess opaque-state bytes are rejected before publication.
- A shared schema-only sanitizer preserves phase, byte counts, field
  summary, limit field and HTTP status across browser Gateway/tool results,
  User Log and Worker System Log. Unknown provider field names are masked;
  no raw image, opaque edit-state, prompt, key or URL values are logged.
  Successful binary image generation records the discarded byte count on
  the existing audit event. No SQL change or new audit request.
- Existing image edits are unchanged; retaining an edit-state for edit
  continuation would need a separate authorized storage contract, not this fix.

## Verification
Local synthetic fixtures cover optional edit state before and after image,
multi-image, split UTF-8 and JSON escapes, malformed/truncated/duplicate state,
misplaced state, oversize bounded discard cancellation, SHA-verified output,
authorized Chat/Worker/Provider/attachment integration, and safe diagnostics
across both logs. Existing metadata-overflow rejection test remains.
Live paid Provider response and Cloudflare resource consumption require
production verification after CI and deployment. Do not repeat a failed paid
generation automatically.
