// Model Provider sAPI (PRD 20-23).
// Encapsulates provider wire formats (/responses, /responses/input_tokens),
// optional Cloudflare AI Gateway proxying (CHAT_AI_GATEWAY_URL), optional
// Workers AI adapter (explicit exactTokenCount: false), SSRF/redirect checks,
// and shared HTTP/terminal classifiers.

import { CHAT_POLICY } from '../../../modules/core/ai-profile.mjs';

export const OPENAI_DEFAULT_ORIGIN = 'https://api.openai.com/v1';

const safeToken = (v) => (typeof v === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(v) ? v : null);

export function classifyTokenCountHttpError(status) {
  if (status >= 300 && status < 400) return { code: 'MODEL_REDIRECT_BLOCKED', status: 502, retryable: false, hint: 'Upstream redirected /responses/input_tokens; redirect blocked.' };
  if (status === 401) return { code: 'API_KEY_INVALID', status: 422, retryable: false, hint: 'Check the configured provider API key.' };
  if (status === 403) return { code: 'MODEL_ACCESS_DENIED', status: 422, retryable: false, hint: 'API key lacks access to this model or token counting endpoint.' };
  if (status === 404 || status === 405 || status === 501) return { code: 'MODEL_TOKEN_COUNT_UNSUPPORTED', status: 422, retryable: false, hint: 'Provider or model does not support /responses/input_tokens; switch to a Responses-compatible provider.' };
  if (status === 400 || status === 422) return { code: 'MODEL_TOKEN_COUNT_INVALID_REQUEST', status: 422, retryable: false, hint: 'Request payload is incompatible with provider token counting.' };
  if (status === 429) return { code: 'MODEL_RATE_LIMITED', status: 429, retryable: true, hint: 'Provider rate-limited token counting; retry after cooldown.' };
  return { code: 'MODEL_TOKEN_COUNT_UNAVAILABLE', status: 503, retryable: status >= 500, hint: 'Token counting endpoint temporarily unavailable.' };
}

export function classifyProviderHttpError(status) {
  if (status === 401) return { code: 'API_KEY_INVALID', status: 422, retryable: false, hint: 'Check the configured provider API key.' };
  if (status === 403) return { code: 'MODEL_ACCESS_DENIED', status: 422, retryable: false, hint: 'API key lacks access to this model.' };
  if (status === 404 || status === 405 || status === 501) return { code: 'MODEL_ENDPOINT_UNSUPPORTED', status: 422, retryable: false, hint: 'Provider does not support the OpenAI Responses API (/v1/responses).' };
  if (status === 429) return { code: 'MODEL_RATE_LIMITED', status: 429, retryable: true, hint: 'Provider rate-limited the request; retry after cooldown.' };
  if (status >= 500) return { code: 'PROVIDER_UNAVAILABLE', status: 503, retryable: true, hint: 'Provider service temporarily unavailable.' };
  return { code: 'PROVIDER_REJECTED', status: 502, retryable: false, hint: 'Provider rejected the request.' };
}

export function classifyTerminalFailure({ terminal, usage = null, budgetSource = null } = {}) {
  const type = terminal?.type;
  const r = terminal?.response;
  const reason = safeToken(r?.incomplete_details?.reason);
  const providerErr = safeToken(terminal?.error?.code || terminal?.error?.type || r?.error?.code || r?.error?.type);
  const reasoningExhausted = Boolean(usage && usage.reasoning_tokens > 0 && usage.output_tokens !== null && usage.reasoning_tokens >= usage.output_tokens);
  const tokenMeta = {
    ...(budgetSource ? { budget_source: budgetSource } : {}),
    ...(usage?.reasoning_tokens !== null && usage?.reasoning_tokens !== undefined ? { reasoning_tokens: usage.reasoning_tokens } : {}),
    ...(usage?.output_tokens !== null && usage?.output_tokens !== undefined ? { output_tokens: usage.output_tokens } : {}),
  };
  if (type === 'response.incomplete' && reason === 'max_output_tokens') {
    return {
      code: 'MODEL_OUTPUT_LIMIT_REACHED',
      diagnostic: {
        stage: 'MODEL_TERMINAL', reason: 'max_output_tokens', retryable: true,
        reasoning_exhausted: reasoningExhausted, ...tokenMeta,
        hint: reasoningExhausted ? 'Reasoning tokens consumed the output limit before text completed.' : 'Output reached max_output_tokens cap; raise profile level or shorten the request.',
      },
    };
  }
  if (type === 'response.incomplete') {
    return {
      code: 'MODEL_INCOMPLETE',
      diagnostic: {
        stage: 'MODEL_TERMINAL', ...(reason ? { reason } : {}), retryable: false,
        reasoning_exhausted: reasoningExhausted, ...tokenMeta,
        hint: 'Model returned an incomplete response.',
      },
    };
  }
  if (type === 'response.failed' || providerErr) {
    const retryable = providerErr === 'rate_limit_exceeded' || providerErr === 'server_error' || providerErr === 'overloaded';
    return {
      code: 'MODEL_PROVIDER_FAILED',
      diagnostic: {
        stage: 'MODEL_TERMINAL', ...(providerErr ? { provider_error: providerErr } : {}),
        retryable, hint: 'Model provider reported a failure while generating the response.',
      },
    };
  }
  return {
    code: 'MODEL_INCOMPLETE',
    diagnostic: {
      stage: 'MODEL_TERMINAL', ...(reason ? { reason } : {}), retryable: false,
      ...tokenMeta, hint: 'Model did not reach completed status.',
    },
  };
}

// Validate optional Cloudflare AI Gateway URL strictly (HTTPS, Cloudflare host, no credentials/query/hash).
export function resolveAiGatewayBaseUrl(rawUrl, providerSegment = 'openai') {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  let parsed;
  try { parsed = new URL(rawUrl.trim()); } catch { return null; }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (parsed.hostname !== 'gateway.ai.cloudflare.com') return null;
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (!/^\/v1\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+$/.test(cleanPath)) return null;
  return `${parsed.origin}${cleanPath}/${providerSegment}`;
}

export function assertPortableContinuation(providerItems, targetProtocol) {
  if (!Array.isArray(providerItems) || !providerItems.length) return { ok: true, items: [] };
  const scoped = providerItems.filter(it => !it?.protocol || it.protocol === targetProtocol);
  if (scoped.length !== providerItems.length) {
    return { ok: false, code: 'MODEL_CONTEXT_PROTOCOL_MISMATCH', items: [] };
  }
  return { ok: true, items: scoped };
}

export function createOpenAiResponsesAdapter({
  env = {},
  baseUrl = null,
  fetcher = globalThis.fetch,
} = {}) {
  const gatewayUrl = resolveAiGatewayBaseUrl(env.CHAT_AI_GATEWAY_URL, 'openai');
  const resolvedBase = (baseUrl || gatewayUrl || OPENAI_DEFAULT_ORIGIN).replace(/\/+$/, '');
  const viaGateway = Boolean(!baseUrl && gatewayUrl);
  const capabilities = Object.freeze({
    protocol: 'openai-responses',
    exactTokenCount: true,
    stream: true,
    tools: true,
    attachments: true,
    vision: true,
    nativeWebSearch: true,
    nativeImage: false,
    opaqueContinuation: true,
    viaAiGateway: viaGateway,
  });

  const authHeaders = (apiKey, extra = {}) => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
    ...(viaGateway && env.CHAT_AI_GATEWAY_TOKEN ? { 'cf-aig-authorization': `Bearer ${env.CHAT_AI_GATEWAY_TOKEN}` } : {}),
    ...extra,
  });

  return Object.freeze({
    id: 'openai',
    version: '1.0.0',
    protocol: 'openai-responses',
    baseUrl: resolvedBase,
    capabilities: () => capabilities,
    async verify({ apiKey, modelId, signal }) {
      const targetModel = modelId || env.OPENAI_MODEL?.trim() || env.O2_CHAT_WEB_MODEL?.trim() || CHAT_POLICY.defaultWebModel;
      const res = await fetcher(`${resolvedBase}/models/${encodeURIComponent(targetModel)}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
        redirect: 'manual',
        signal,
      });
      if (!res.ok) {
        const cls = classifyProviderHttpError(res.status);
        return { ok: false, code: cls.code, status: cls.status, retryable: cls.retryable, hint: cls.hint };
      }
      return { ok: true, providerId: 'openai', modelId: targetModel, capabilities };
    },
    async countTokens({ apiKey, payload, signal }) {
      const res = await fetcher(`${resolvedBase}/responses/input_tokens`, {
        method: 'POST',
        headers: authHeaders(apiKey),
        body: JSON.stringify(payload),
        redirect: 'manual',
        signal,
      });
      if (!res.ok) {
        const cls = classifyTokenCountHttpError(res.status);
        return { ok: false, code: cls.code, status: cls.status, retryable: cls.retryable, hint: cls.hint };
      }
      let data;
      try { data = await res.json(); } catch {
        return { ok: false, code: 'MODEL_TOKEN_COUNT_INVALID_RESPONSE', status: 502, retryable: false, hint: 'Invalid JSON from /responses/input_tokens.' };
      }
      const count = data?.input_tokens;
      if (!Number.isSafeInteger(count) || count < 0) {
        return { ok: false, code: 'MODEL_TOKEN_COUNT_INVALID_COUNT', status: 502, retryable: false, hint: 'Missing or invalid input_tokens count.' };
      }
      return { ok: true, inputTokens: count, exact: true };
    },
    // Same provider wire format, but no Agent continuation or stream parsing.
    async generateResponse({ apiKey, payload, signal }) {
      return fetcher(`${resolvedBase}/responses`, {
        method: 'POST',
        headers: authHeaders(apiKey),
        body: JSON.stringify({ ...payload, stream: false }),
        redirect: 'manual',
        signal,
      });
    },
    async generateStream({ apiKey, payload, signal, idempotencyKey = null }) {
      return fetcher(`${resolvedBase}/responses`, {
        method: 'POST',
        headers: authHeaders(apiKey, idempotencyKey ? { 'X-Client-Request-Id': idempotencyKey } : {}),
        body: JSON.stringify({ ...payload, stream: true }),
        redirect: 'manual',
        signal,
      });
    },
  });
}

// Optional Cloudflare Workers AI adapter (never replaces OpenAI Responses by default).
// Explicitly declares exactTokenCount: false so callers refuse unsafe exact-quota paths.
export function createWorkersAiAdapter({ env = {} } = {}) {
  const configured = env.CHAT_WORKERS_AI_ENABLED === '1' && typeof env.AI?.run === 'function';
  const capabilities = Object.freeze({
    protocol: 'cloudflare-workers-ai',
    exactTokenCount: false,
    stream: true,
    tools: false,
    attachments: false,
    vision: false,
    nativeWebSearch: false,
    nativeImage: false,
    opaqueContinuation: false,
    configured,
  });

  return Object.freeze({
    id: 'workers-ai',
    version: '1.0.0',
    protocol: 'cloudflare-workers-ai',
    capabilities: () => capabilities,
    async verify({ modelId }) {
      if (!configured) return { ok: false, code: 'PROVIDER_UNAVAILABLE', status: 503, retryable: false, hint: 'Workers AI binding not configured.' };
      return { ok: true, providerId: 'workers-ai', modelId: modelId || '@cf/meta/llama-3.1-8b-instruct', capabilities };
    },
    async countTokens() {
      return { ok: false, code: 'MODEL_TOKEN_COUNT_UNSUPPORTED', status: 422, retryable: false, hint: 'Workers AI does not expose exact /responses/input_tokens counting.' };
    },
    async generateStream({ modelId, messages, signal }) {
      if (!configured) throw Object.assign(Error('PROVIDER_UNAVAILABLE'), { code: 'PROVIDER_UNAVAILABLE' });
      signal?.throwIfAborted?.();
      const targetModel = modelId || '@cf/meta/llama-3.1-8b-instruct';
      const stream = await env.AI.run(targetModel, { messages, stream: true });
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
    },
  });
}

export function createModelProviderRegistry(adapters = []) {
  const map = new Map();
  for (const a of adapters) {
    if (a?.id) map.set(a.id, a);
  }
  return Object.freeze({
    register(adapter) {
      if (!adapter?.id || typeof adapter.capabilities !== 'function') {
        throw Object.assign(Error('INVALID_MODEL_PROVIDER'), { code: 'INVALID_MODEL_PROVIDER' });
      }
      map.set(adapter.id, adapter);
    },
    get(id) { return map.get(id) || null; },
    list() {
      return [...map.values()].map(a => ({ id: a.id, version: a.version || '1.0.0', protocol: a.protocol, capabilities: a.capabilities() }));
    },
  });
}
