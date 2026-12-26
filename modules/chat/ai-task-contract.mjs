// Unified AI task lifecycle state machine, event contract, and submission validation.
// Pure ESM: safe in Cloudflare Workers, Durable Objects, Node.js 22, and browsers.

import { normalizeAiError, ERROR_STAGES, SUBMISSION_STATES } from './ai-error-contract.mjs';

export const AI_TASK_STATES = Object.freeze({
  QUEUED: 'QUEUED',
  RUNNING: 'RUNNING',
  WAITING_FOREGROUND: 'WAITING_FOREGROUND',
  PAUSING: 'PAUSING',
  PAUSED: 'PAUSED',
  CANCELLING: 'CANCELLING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
  UNKNOWN_OUTCOME: 'UNKNOWN_OUTCOME',
});

export const TERMINAL_TASK_STATES = Object.freeze(new Set([
  AI_TASK_STATES.COMPLETED,
  AI_TASK_STATES.FAILED,
  AI_TASK_STATES.CANCELLED,
  AI_TASK_STATES.UNKNOWN_OUTCOME,
]));

export const LEGAL_TASK_TRANSITIONS = Object.freeze({
  QUEUED: Object.freeze(['RUNNING', 'PAUSED', 'CANCELLING', 'CANCELLED', 'FAILED', 'UNKNOWN_OUTCOME']),
  RUNNING: Object.freeze(['WAITING_FOREGROUND', 'PAUSING', 'PAUSED', 'CANCELLING', 'COMPLETED', 'FAILED', 'CANCELLED', 'UNKNOWN_OUTCOME']),
  WAITING_FOREGROUND: Object.freeze(['RUNNING', 'PAUSED', 'CANCELLING', 'CANCELLED', 'FAILED', 'UNKNOWN_OUTCOME']),
  PAUSING: Object.freeze(['PAUSED', 'CANCELLING', 'COMPLETED', 'FAILED', 'CANCELLED', 'UNKNOWN_OUTCOME']),
  PAUSED: Object.freeze(['QUEUED', 'RUNNING', 'CANCELLING', 'CANCELLED', 'FAILED']),
  CANCELLING: Object.freeze(['CANCELLED', 'COMPLETED', 'FAILED', 'UNKNOWN_OUTCOME']),
  COMPLETED: Object.freeze([]),
  FAILED: Object.freeze([]),
  CANCELLED: Object.freeze([]),
  UNKNOWN_OUTCOME: Object.freeze([]),
});

export const AI_EVENT_TYPES = Object.freeze({
  delta: 'delta',
  tool: 'tool',
  usage: 'usage',
  snapshot: 'snapshot',
  progress: 'progress',
  error: 'error',
  terminal: 'terminal',
  heartbeat: 'heartbeat',
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_KEY_RE = /^[a-zA-Z0-9._:-]{1,128}$/;

export function canTransitionTaskState(from, to) {
  if (typeof from !== 'string' || typeof to !== 'string') return false;
  if (!Object.hasOwn(LEGAL_TASK_TRANSITIONS, from)) return false;
  return LEGAL_TASK_TRANSITIONS[from].includes(to);
}

export function assertTaskTransition(from, to) {
  if (!canTransitionTaskState(from, to)) {
    const err = Object.assign(Error(`INVALID_TASK_TRANSITION:${from}->${to}`), {
      code: 'INVALID_TASK_TRANSITION',
      from,
      to,
      ...normalizeAiError('INVALID_REQUEST', { stage: ERROR_STAGES.RUNTIME, submissionState: SUBMISSION_STATES.NOT_SUBMITTED }),
    });
    throw err;
  }
  return to;
}

export function createTaskEvent({
  taskId,
  seq,
  type,
  payload = {},
  traceId = null,
  attemptId = null,
  runtimeId = null,
  providerId = null,
  time = Date.now(),
} = {}) {
  if (typeof taskId !== 'string' || !taskId.trim()) {
    throw Object.assign(Error('INVALID_TASK_EVENT'), { code: 'INVALID_TASK_EVENT' });
  }
  if (!Number.isSafeInteger(seq) || seq < 1) {
    throw Object.assign(Error('INVALID_EVENT_SEQ'), { code: 'INVALID_EVENT_SEQ' });
  }
  if (typeof type !== 'string' || !Object.hasOwn(AI_EVENT_TYPES, type)) {
    throw Object.assign(Error('INVALID_EVENT_TYPE'), { code: 'INVALID_EVENT_TYPE' });
  }
  const ts = Number.isSafeInteger(time) && time >= 0 ? time : Date.now();
  return Object.freeze({
    schemaVersion: 1,
    taskId,
    seq,
    type,
    time: ts,
    ...(traceId ? { traceId } : {}),
    ...(attemptId ? { attemptId } : {}),
    ...(runtimeId ? { runtimeId } : {}),
    ...(providerId ? { providerId } : {}),
    payload: payload && typeof payload === 'object' ? structuredClone(payload) : { value: payload ?? null },
  });
}

export function validateTaskSubmitRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, code: 'INVALID_REQUEST' };
  }
  const roomId = typeof input.roomId === 'string' && SAFE_KEY_RE.test(input.roomId) ? input.roomId : null;
  if (!roomId) return { ok: false, code: 'INVALID_REQUEST' };
  const idempotencyKey = typeof input.idempotencyKey === 'string' && SAFE_KEY_RE.test(input.idempotencyKey)
    ? input.idempotencyKey
    : null;
  if (!idempotencyKey) return { ok: false, code: 'INVALID_REQUEST' };
  const taskId = input.taskId === undefined || input.taskId === null
    ? null
    : (typeof input.taskId === 'string' && UUID_RE.test(input.taskId) ? input.taskId.toLowerCase() : false);
  if (taskId === false) return { ok: false, code: 'INVALID_REQUEST' };
  const model = input.model === 'web' || input.model === 'byok' ? input.model : 'web';
  const modelId = typeof input.modelId === 'string' && input.modelId.trim() && input.modelId.length <= 128
    ? input.modelId.trim()
    : null;
  const messages = Array.isArray(input.messages) ? input.messages : null;
  if (!messages || !messages.length || messages.length > 200) {
    return { ok: false, code: 'INVALID_MESSAGES' };
  }
  const profileLevel = typeof input.profileLevel === 'string' && /^(L[0-7]|INF)$/.test(input.profileLevel)
    ? input.profileLevel
    : 'L0';
  const backgroundConsent = input.backgroundConsent === true;
  if (model === 'byok' && input.background === true && !backgroundConsent) {
    return { ok: false, code: 'BYOK_BACKGROUND_CONSENT_REQUIRED' };
  }
  return {
    ok: true,
    value: {
      taskId,
      roomId,
      idempotencyKey,
      model,
      modelId,
      profileLevel,
      messages,
      tools: Boolean(input.tools),
      plugins: Array.isArray(input.plugins) ? input.plugins.slice(0, 16) : null,
      background: input.background !== false,
      backgroundConsent,
    },
  };
}

// Bounded cursor slice with explicit gap detection so reconnecting clients can
// request a snapshot when older events have been evicted or compacted.
export function sliceTaskEvents(events, afterSeq = 0, limit = 100) {
  const cursor = Number.isSafeInteger(afterSeq) && afterSeq >= 0 ? afterSeq : 0;
  const cap = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 500) : 100;
  if (!Array.isArray(events) || !events.length) {
    return Object.freeze({ events: [], nextSeq: cursor, gapDetected: false, requiresSnapshot: false });
  }
  const sorted = [...events]
    .filter(e => e && Number.isSafeInteger(e.seq) && e.seq >= 1)
    .sort((a, b) => a.seq - b.seq);
  // Deduplicate by seq (first occurrence wins for authoritative replay).
  const deduped = [];
  let prevSeq = 0;
  for (const ev of sorted) {
    if (ev.seq === prevSeq) continue;
    deduped.push(ev);
    prevSeq = ev.seq;
  }
  const firstSeq = deduped[0]?.seq ?? 1;
  const gapDetected = cursor > 0 && firstSeq > cursor + 1;
  const filtered = deduped.filter(ev => ev.seq > cursor);
  // Detect internal holes inside returned slice.
  let expected = gapDetected ? firstSeq : (cursor + 1);
  let internalGap = false;
  const slice = [];
  for (const ev of filtered) {
    if (slice.length >= cap) break;
    if (ev.seq > expected) internalGap = true;
    slice.push(ev);
    expected = ev.seq + 1;
  }
  const nextSeq = slice.length ? slice[slice.length - 1].seq : cursor;
  const gap = gapDetected || internalGap;
  return Object.freeze({
    events: slice,
    nextSeq,
    gapDetected: gap,
    requiresSnapshot: gapDetected,
    hasMore: filtered.length > slice.length,
  });
}
