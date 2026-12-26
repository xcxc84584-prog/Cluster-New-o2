// Unified AI/Chat error, redaction, trace context, and safe audit dispatch contract.
// Pure ESM: safe in Cloudflare Workers, Durable Objects, Node.js 22, and browsers.

export const SUBMISSION_STATES = Object.freeze({
  NOT_SUBMITTED: 'NOT_SUBMITTED',
  SUBMITTED: 'SUBMITTED',
  UNKNOWN: 'UNKNOWN',
});

export const ERROR_STAGES = Object.freeze({
  UI: 'UI',
  INPUT: 'INPUT',
  AUTH: 'AUTH',
  CONFIG: 'CONFIG',
  QUOTA: 'QUOTA',
  BUDGET: 'BUDGET',
  PROVIDER: 'PROVIDER',
  RUNTIME: 'RUNTIME',
  DB: 'DB',
  STREAM: 'STREAM',
  SETTLEMENT: 'SETTLEMENT',
  TOOL: 'TOOL',
  FAILOVER: 'FAILOVER',
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const SAFE_ID_RE = /^[a-zA-Z0-9._:-]{1,128}$/;

export function redactDiagnostic(value, maxLen = 256) {
  if (value === null || value === undefined) return '';
  let text = typeof value === 'string'
    ? value
    : typeof value === 'object'
      ? (typeof value.message === 'string' ? value.message : '')
      : String(value);
  if (!text) return '';
  text = text
    // Strip connection URIs (postgres/postgresql/mysql/redis/mongodb/http userinfo)
    .replace(/\b(?:postgres(?:ql)?|mysql|rediss?|mongodb(?:\+srv)?):\/\/[^\s"'<>]+/gi, '[REDACTED_DSN]')
    .replace(/(https?:\/\/)[^@\s/]+@/gi, '$1[REDACTED]@')
    // Strip bearer tokens, OpenAI/provider keys, query secret parameters
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:sk|pk|rk|api|key|tok)[-_][A-Za-z0-9_-]{12,}\b/g, '[REDACTED_KEY]')
    .replace(/((?:api[_-]?key|token|secret|password|authorization|cookie|credential)[=:]\s*["']?)[^\s"',;}\]]+/gi, '$1[REDACTED]')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  const limit = Number.isInteger(maxLen) && maxLen > 0 ? Math.min(maxLen, 512) : 256;
  return text.length > limit ? text.slice(0, limit) : text;
}

const CODE_RULES = Object.freeze({
  API_KEY_REQUIRED: { stage: ERROR_STAGES.CONFIG, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'API_KEY_REQUIRED' },
  API_KEY_INVALID: { stage: ERROR_STAGES.AUTH, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'API_KEY_INVALID' },
  AUTH_REQUIRED: { stage: ERROR_STAGES.AUTH, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'AUTH_REQUIRED' },
  ACCESS_DENIED: { stage: ERROR_STAGES.AUTH, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'ACCESS_DENIED' },
  PERMISSION_DENIED: { stage: ERROR_STAGES.AUTH, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'PERMISSION_DENIED' },
  SESSION_CLOSED: { stage: ERROR_STAGES.AUTH, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'SESSION_CLOSED' },
  BYOK_BACKGROUND_CONSENT_REQUIRED: { stage: ERROR_STAGES.AUTH, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'BYOK_BACKGROUND_CONSENT_REQUIRED' },
  INVALID_REQUEST: { stage: ERROR_STAGES.INPUT, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'INVALID_REQUEST' },
  INVALID_MODEL: { stage: ERROR_STAGES.CONFIG, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'INVALID_MODEL' },
  MODEL_CAPABILITY_UNSUPPORTED: { stage: ERROR_STAGES.CONFIG, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'MODEL_CAPABILITY_UNSUPPORTED' },
  MODEL_TOKEN_COUNT_UNSUPPORTED: { stage: ERROR_STAGES.CONFIG, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'MODEL_TOKEN_COUNT_UNSUPPORTED' },
  MODEL_TOKEN_COUNT_UNAVAILABLE: { stage: ERROR_STAGES.PROVIDER, retryable: true, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'MODEL_TOKEN_COUNT_UNAVAILABLE' },
  MODEL_TOKEN_COUNT_RATE_LIMITED: { stage: ERROR_STAGES.PROVIDER, retryable: true, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'MODEL_TOKEN_COUNT_RATE_LIMITED' },
  MODEL_TOKEN_COUNT_AUTH_FAILED: { stage: ERROR_STAGES.AUTH, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'MODEL_TOKEN_COUNT_AUTH_FAILED' },
  MODEL_TOKEN_COUNT_INVALID_RESPONSE: { stage: ERROR_STAGES.PROVIDER, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'MODEL_TOKEN_COUNT_INVALID_RESPONSE' },
  DAILY_QUOTA_EXCEEDED: { stage: ERROR_STAGES.QUOTA, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'DAILY_QUOTA_EXCEEDED' },
  COLLAB_BUDGET_EXCEEDED: { stage: ERROR_STAGES.BUDGET, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'COLLAB_BUDGET_EXCEEDED' },
  AI_PROFILE_BUDGET_EXCEEDED: { stage: ERROR_STAGES.BUDGET, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'AI_PROFILE_BUDGET_EXCEEDED' },
  AI_TASK_BUSY: { stage: ERROR_STAGES.RUNTIME, retryable: true, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'AI_TASK_BUSY' },
  AI_TASK_TIMEOUT: { stage: ERROR_STAGES.RUNTIME, retryable: false, submissionState: SUBMISSION_STATES.UNKNOWN, legacyCode: 'AI_TASK_TIMEOUT' },
  AI_SNAPSHOT_MISMATCH: { stage: ERROR_STAGES.INPUT, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'AI_SNAPSHOT_MISMATCH' },
  MODEL_RATE_LIMITED: { stage: ERROR_STAGES.PROVIDER, retryable: true, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'MODEL_RATE_LIMITED' },
  MODEL_AUTH_FAILED: { stage: ERROR_STAGES.AUTH, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'MODEL_AUTH_FAILED' },
  MODEL_PROVIDER_FAILED: { stage: ERROR_STAGES.PROVIDER, retryable: false, submissionState: SUBMISSION_STATES.SUBMITTED, legacyCode: 'MODEL_PROVIDER_FAILED' },
  MODEL_PROVIDER_UNAVAILABLE: { stage: ERROR_STAGES.PROVIDER, retryable: true, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'MODEL_PROVIDER_UNAVAILABLE' },
  MODEL_TIMEOUT: { stage: ERROR_STAGES.PROVIDER, retryable: false, submissionState: SUBMISSION_STATES.UNKNOWN, legacyCode: 'MODEL_TIMEOUT' },
  MODEL_OUTPUT_LIMIT_REACHED: { stage: ERROR_STAGES.BUDGET, retryable: false, submissionState: SUBMISSION_STATES.SUBMITTED, legacyCode: 'MODEL_INCOMPLETE' },
  MODEL_INCOMPLETE: { stage: ERROR_STAGES.STREAM, retryable: false, submissionState: SUBMISSION_STATES.SUBMITTED, legacyCode: 'MODEL_INCOMPLETE' },
  MODEL_USAGE_UNAVAILABLE: { stage: ERROR_STAGES.SETTLEMENT, retryable: false, submissionState: SUBMISSION_STATES.UNKNOWN, legacyCode: 'MODEL_USAGE_UNAVAILABLE' },
  MODEL_USAGE_MISMATCH: { stage: ERROR_STAGES.SETTLEMENT, retryable: false, submissionState: SUBMISSION_STATES.SUBMITTED, legacyCode: 'MODEL_USAGE_MISMATCH' },
  STREAM_INTERRUPTED: { stage: ERROR_STAGES.STREAM, retryable: false, submissionState: SUBMISSION_STATES.UNKNOWN, legacyCode: 'STREAM_INTERRUPTED' },
  STREAM_MALFORMED: { stage: ERROR_STAGES.STREAM, retryable: false, submissionState: SUBMISSION_STATES.UNKNOWN, legacyCode: 'STREAM_MALFORMED' },
  STREAM_DUPLICATE_TERMINAL: { stage: ERROR_STAGES.STREAM, retryable: false, submissionState: SUBMISSION_STATES.SUBMITTED, legacyCode: 'STREAM_DUPLICATE_TERMINAL' },
  CHAT_STORAGE_UNAVAILABLE: { stage: ERROR_STAGES.DB, retryable: true, submissionState: SUBMISSION_STATES.UNKNOWN, legacyCode: 'CHAT_STORAGE_UNAVAILABLE' },
  DB_PLUGIN_SCHEDULER_UNAVAILABLE: { stage: ERROR_STAGES.DB, retryable: true, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'CHAT_STORAGE_UNAVAILABLE' },
  DB_PLUGIN_STATE_UNAVAILABLE: { stage: ERROR_STAGES.DB, retryable: true, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'CHAT_STORAGE_UNAVAILABLE' },
  DB_PLUGIN_OVERLOADED: { stage: ERROR_STAGES.DB, retryable: true, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'AI_TASK_BUSY' },
  RUNTIME_UNAVAILABLE: { stage: ERROR_STAGES.RUNTIME, retryable: true, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'RUNTIME_UNAVAILABLE' },
  RUNTIME_LEASE_REJECTED: { stage: ERROR_STAGES.FAILOVER, retryable: false, submissionState: SUBMISSION_STATES.UNKNOWN, legacyCode: 'RUNTIME_LEASE_REJECTED' },
  RUNTIME_FENCE_REJECTED: { stage: ERROR_STAGES.FAILOVER, retryable: false, submissionState: SUBMISSION_STATES.UNKNOWN, legacyCode: 'RUNTIME_FENCE_REJECTED' },
  FAILOVER_BLOCKED_UNKNOWN_OUTCOME: { stage: ERROR_STAGES.FAILOVER, retryable: false, submissionState: SUBMISSION_STATES.UNKNOWN, legacyCode: 'UNKNOWN_OUTCOME' },
  FAILOVER_COOLDOWN_ACTIVE: { stage: ERROR_STAGES.FAILOVER, retryable: true, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'RUNTIME_UNAVAILABLE' },
  UNKNOWN_OUTCOME: { stage: ERROR_STAGES.SETTLEMENT, retryable: false, submissionState: SUBMISSION_STATES.UNKNOWN, legacyCode: 'UNKNOWN_OUTCOME' },
  WAITING_FOREGROUND: { stage: ERROR_STAGES.TOOL, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'WAITING_FOREGROUND' },
  CANCELLED: { stage: ERROR_STAGES.RUNTIME, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'CANCELLED' },
  CHAT_MODEL_ATTACHMENT_UNSUPPORTED: { stage: ERROR_STAGES.CONFIG, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'CHAT_MODEL_ATTACHMENT_UNSUPPORTED' },
  CHAT_ATTACHMENT_MISSING: { stage: ERROR_STAGES.INPUT, retryable: false, submissionState: SUBMISSION_STATES.NOT_SUBMITTED, legacyCode: 'CHAT_ATTACHMENT_MISSING' },
  TOOL_EXECUTION_FAILED: { stage: ERROR_STAGES.TOOL, retryable: false, submissionState: SUBMISSION_STATES.SUBMITTED, legacyCode: 'TOOL_EXECUTION_FAILED' },
});

function inferFromHttpStatus(status) {
  if (status === 401 || status === 403) return 'MODEL_AUTH_FAILED';
  if (status === 408 || status === 504) return 'MODEL_TIMEOUT';
  if (status === 429) return 'MODEL_RATE_LIMITED';
  if (status === 400 || status === 422) return 'INVALID_REQUEST';
  if (status >= 500 && status <= 599) return 'MODEL_PROVIDER_UNAVAILABLE';
  return null;
}

export function normalizeAiError(input, context = {}) {
  const rawCode = typeof input === 'string'
    ? input
    : typeof input?.code === 'string'
      ? input.code
      : typeof input?.error?.code === 'string'
        ? input.error.code
        : '';
  const upperCode = SAFE_CODE_RE.test(rawCode) ? rawCode : '';
  const httpStatus = Number.isInteger(context.httpStatus)
    ? context.httpStatus
    : Number.isInteger(input?.status)
      ? input.status
      : null;

  let code = upperCode || (httpStatus ? inferFromHttpStatus(httpStatus) : null) || 'MODEL_PROVIDER_FAILED';
  if (code === 'CHAT_FAILED') {
    code = (httpStatus ? inferFromHttpStatus(httpStatus) : null) || (context.stage === ERROR_STAGES.DB ? 'CHAT_STORAGE_UNAVAILABLE' : 'MODEL_PROVIDER_FAILED');
  }
  const rule = Object.hasOwn(CODE_RULES, code) ? CODE_RULES[code] : null;
  const stage = Object.values(ERROR_STAGES).includes(context.stage)
    ? context.stage
    : (rule?.stage || ERROR_STAGES.PROVIDER);

  let submissionState = Object.values(SUBMISSION_STATES).includes(context.submissionState)
    ? context.submissionState
    : Object.values(SUBMISSION_STATES).includes(input?.submissionState)
      ? input.submissionState
      : (rule?.submissionState || SUBMISSION_STATES.UNKNOWN);

  // Critical safety rule: once a paid request has been submitted or is unknown,
  // an HTTP retryable status MUST NOT mark the error safe for blind replay.
  let retryable = typeof context.retryable === 'boolean'
    ? context.retryable
    : typeof input?.retryable === 'boolean'
      ? input.retryable
      : (rule?.retryable ?? false);
  if (submissionState === SUBMISSION_STATES.SUBMITTED || submissionState === SUBMISSION_STATES.UNKNOWN) {
    if (stage === ERROR_STAGES.PROVIDER || stage === ERROR_STAGES.STREAM || stage === ERROR_STAGES.SETTLEMENT || stage === ERROR_STAGES.FAILOVER) {
      retryable = false;
    }
  }

  const rawReqId = context.providerRequestId ?? input?.providerRequestId ?? input?.diagnostic?.provider_request_id ?? null;
  const providerRequestId = typeof rawReqId === 'string' && SAFE_ID_RE.test(rawReqId) ? rawReqId : null;
  const rawTrace = context.traceId ?? input?.traceId ?? null;
  const traceId = typeof rawTrace === 'string' && UUID_RE.test(rawTrace) ? rawTrace.toLowerCase() : null;
  const diagnosticSource = context.diagnostic ?? input?.diagnostic?.hint ?? input?.message ?? '';
  const diagnostic = redactDiagnostic(diagnosticSource);

  return Object.freeze({
    code,
    legacyCode: rule?.legacyCode || code,
    stage,
    retryable,
    submissionState,
    providerRequestId,
    diagnostic,
    traceId,
  });
}

function safeId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return SAFE_ID_RE.test(trimmed) ? trimmed : null;
}

export function buildTraceContext(input = {}) {
  const traceId = typeof input.traceId === 'string' && UUID_RE.test(input.traceId)
    ? input.traceId.toLowerCase()
    : globalThis.crypto.randomUUID();
  const attemptId = typeof input.attemptId === 'string' && UUID_RE.test(input.attemptId)
    ? input.attemptId.toLowerCase()
    : globalThis.crypto.randomUUID();
  return Object.freeze({
    actorId: safeId(input.actorId),
    roomId: safeId(input.roomId),
    taskId: safeId(input.taskId),
    round: Number.isInteger(input.round) && input.round >= 0 ? input.round : 0,
    operationId: safeId(input.operationId),
    attemptId,
    providerId: safeId(input.providerId),
    runtimeId: safeId(input.runtimeId),
    traceId,
    parentSpanId: safeId(input.parentSpanId),
  });
}

// Bounded, non-blocking audit dispatch that never duplicates model calls or
// crashes business execution when the log channel fails.
export async function safeAuditDispatch(auditFn, event, { maxRetries = 1, onLogFailure = null } = {}) {
  if (typeof auditFn !== 'function') return Object.freeze({ ok: false, attempts: 0, errorCode: 'LOG_CHANNEL_MISSING' });
  const retries = Number.isInteger(maxRetries) && maxRetries >= 0 ? Math.min(maxRetries, 3) : 1;
  let attempts = 0;
  let lastError = null;
  for (let i = 0; i <= retries; i++) {
    attempts++;
    try {
      const result = await auditFn(event);
      if (result === false) {
        lastError = 'LOG_REJECTED';
        continue;
      }
      return Object.freeze({ ok: true, attempts, errorCode: null });
    } catch (err) {
      lastError = SAFE_CODE_RE.test(err?.code || '') ? err.code : 'LOG_WRITE_FAILED';
    }
  }
  const failure = Object.freeze({ ok: false, attempts, errorCode: lastError || 'LOG_WRITE_FAILED' });
  if (typeof onLogFailure === 'function') {
    try { onLogFailure(failure); } catch { /* never let failure hook break task */ }
  }
  return failure;
}
