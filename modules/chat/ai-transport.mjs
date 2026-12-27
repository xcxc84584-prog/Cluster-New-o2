// Transport & hardened SSE framing contract shared by legacy streaming and
// 4-layer detached background task submit/status/events/control APIs (PRD 10, 40).
// Pure ESM: safe in browsers, Workers, Durable Objects, and Node.js 22.

import { CHAT_POLICY } from '../core/ai-profile.mjs';
import { normalizeAiError, ERROR_STAGES, SUBMISSION_STATES } from './ai-error-contract.mjs';

const makeTransportError = (code, hint, submissionState = SUBMISSION_STATES.UNKNOWN) => {
  const norm = normalizeAiError(code, { stage: ERROR_STAGES.STREAM, submissionState, diagnostic: hint });
  return Object.assign(Error(norm.code), {
    code: norm.code,
    diagnostic: {
      stage: norm.stage,
      retryable: norm.retryable,
      submission_state: norm.submissionState,
      hint: norm.diagnostic,
    },
  });
};

// Hardened SSE event decoder:
// - UTF-8 multibyte character splits across chunks (TextDecoder { stream: true })
// - CRLF / LF line endings and multiline `data:` blocks
// - Malformed JSON rejection (never swallowed)
// - Duplicate terminal event rejection
// - Truncated stream detection (must see [DONE] or explicit finish marker)
export function createSseEventDecoder({
  maxEventBytes = CHAT_POLICY.maxProviderEventBytes,
  onEvent = null,
  onDone = null,
  onError = null,
} = {}) {
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let buffer = '';
  let dataLines = [], dataChars=0;
  let done = false;
  let terminalSeen = false;
  let failed = false;

  const emitError = (err, priorEvents = null) => {
    failed = true;
    if (priorEvents?.length) err.priorEvents = priorEvents.slice();
    if (typeof onError === 'function') onError(err);
    throw err;
  };

  const dispatchFrame = (emitted) => {
    if (!dataLines.length) return;
    const raw = dataLines.join('\n').trim();
    dataLines = [];dataChars=0;
    if (raw.length>maxEventBytes||/[^\x00-\x7f]/.test(raw)&&new TextEncoder().encode(raw).byteLength>maxEventBytes)emitError(makeTransportError('STREAM_LIMIT','SSE frame exceeded maxProviderEventBytes.'),emitted);
    if (!raw) return;
    if (raw === '[DONE]') {
      done = true;
      if (typeof onDone === 'function') onDone();
      return;
    }
    let event;
    try {
      event = JSON.parse(raw);
    } catch {
      emitError(makeTransportError('STREAM_MALFORMED', 'Received malformed JSON in SSE frame.'), emitted);
    }
    if (event?.error) {
      const code = typeof event.error === 'string' ? event.error : (event.error.code || 'MODEL_PROVIDER_FAILED');
      const err = Object.assign(Error(code), {
        code,
        diagnostic: event.error.diagnostic ?? null,
      });
      if (emitted.length) err.priorEvents = emitted.slice();
      failed = true;
      if (typeof onError === 'function') onError(err);
      throw err;
    }
    const isTerminal = event?.choices?.[0]?.finish_reason != null || event?.type === 'terminal';
    if (isTerminal) {
      if (terminalSeen) {
        emitError(makeTransportError('STREAM_DUPLICATE_TERMINAL', 'Duplicate terminal event received in stream.', SUBMISSION_STATES.SUBMITTED), emitted);
      }
      terminalSeen = true;
    }
    emitted.push(event);
    if (typeof onEvent === 'function') onEvent(event);
  };

  const processLine = (rawLine, emitted) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') {
      dispatchFrame(emitted);
      return;
    }
    if (line.startsWith(':')) return; // SSE comment / keepalive
    if (line.startsWith('data:')) {
      const value = line.slice(5);
      dataChars+=value.length+1;
      if(dataChars>maxEventBytes+1)emitError(makeTransportError('STREAM_LIMIT','SSE data exceeded maxProviderEventBytes.'),emitted);
      dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
    }
    // Note: ignore event:/id:/retry: metadata lines cleanly without breaking multiline data.
  };

  return Object.freeze({
    push(chunk) {
      if (failed || done) return [];
      const emitted = [];
      buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
      let idx,start=0;
      // A received network chunk may contain multiple valid events. Apply
      // frame bounds after splitting, rather than to the entire chunk.
      while ((idx=buffer.indexOf('\n',start))>=0) {
        if(idx-start>maxEventBytes+8)emitError(makeTransportError('STREAM_LIMIT','SSE line exceeded maxProviderEventBytes.'),emitted);
        processLine(buffer.slice(start,idx),emitted);
        start=idx+1;
        if(done)break;
      }
      buffer=buffer.slice(start);
      if(!done&&buffer.length>maxEventBytes+8)emitError(makeTransportError('STREAM_LIMIT','SSE buffer exceeded maxProviderEventBytes.'),emitted);
      return emitted;
    },
    finish({ requireDone = true } = {}) {
      if (failed) return [];
      const emitted = [];
      if (!done) {
        buffer += decoder.decode();
        if (buffer.length > 0) {
          processLine(buffer, emitted);
          buffer = '';
        }
        if (dataLines.length && !done) {
          dispatchFrame(emitted);
        }
      }
      if (requireDone && !done) {
        emitError(makeTransportError('STREAM_INTERRUPTED', 'Stream ended before completion marker.'));
      }
      return emitted;
    },
    get isDone() { return done; },
    get hasTerminal() { return terminalSeen; },
  });
}

const defaultSleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason || Object.assign(Error('CANCELLED'), { code: 'CANCELLED' })); return; }
  const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
  const onAbort = () => { clearTimeout(timer); reject(signal.reason || Object.assign(Error('CANCELLED'), { code: 'CANCELLED' })); };
  signal?.addEventListener('abort', onAbort, { once: true });
});

export function createChatTransportClient({
  fetchImpl = globalThis.fetch,
  baseUrl = '/api/v1/chat',
  signal = undefined,
  sleep = defaultSleep,
  maxReconnectAttempts = 3,
  baseBackoffMs = 250,
} = {}) {
  const callJson = async (body, callSignal = signal) => {
    const res = await fetchImpl(baseUrl, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: callSignal,
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      const errCode = typeof json?.error === 'string' ? json.error : (json?.error?.code || 'API_ERROR');
      const norm = normalizeAiError(errCode, { httpStatus: res.status, diagnostic: json?.error?.diagnostic?.hint });
      throw Object.assign(Error(norm.code), { code: norm.code, diagnostic: json?.error?.diagnostic ?? norm, status: res.status });
    }
    return json?.output ?? json;
  };

  return Object.freeze({
    // Legacy streaming submission (preserves full backward compatibility)
    async stream(body, callSignal = signal) {
      return fetchImpl(baseUrl, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, op: 'stream' }),
        signal: callSignal,
      });
    },
    // 4-layer background task operations (Request / Buffer / Response)
    submitTask: (payload, s) => callJson({ ...payload, op: 'task.submit' }, s),
    taskStatus: (taskId, s, roomId) => callJson({ op: 'task.status', taskId, roomId }, s),
    taskEvents: ({ taskId, roomId, afterSeq = 0, limit = 100 }, s) => callJson({ op: 'task.events', taskId, roomId, afterSeq, limit }, s),
    pauseTask: (taskId, s) => callJson({ op: 'task.pause', taskId }, s),
    resumeTask: (taskId, s) => callJson({ op: 'task.resume', taskId }, s),
    cancelTask: (taskId, s, roomId) => callJson({ op: 'task.cancel', taskId, roomId }, s),
    injectTask: ({ taskId, idempotencyKey, text }, s) => callJson({ op: 'task.inject', taskId, idempotencyKey, text }, s),
    // Read-only bounded reconnect loop with exponential backoff using afterSeq cursor.
    async reconnectEvents({ taskId, roomId, afterSeq = 0, limit = 100, maxPages = 8, onEvents = () => {}, onSnapshotNeeded = () => {}, signal: callSignal = signal }) {
      if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) throw makeTransportError('CHAT_EVENT_CURSOR_INVALID');
      let cursor = afterSeq;
      let attempts = 0, pages = 0;
      const cap = Math.max(1, Math.min(32, Number.isSafeInteger(maxPages) ? maxPages : 8));
      while (!callSignal?.aborted && pages < cap) {
        let page;
        try {
          page = await callJson({ op: 'task.events', taskId, roomId, afterSeq: cursor, limit }, callSignal);
          attempts = 0;
        } catch (err) {
          if (callSignal?.aborted || attempts >= maxReconnectAttempts) throw err;
          attempts++;
          const delay = Math.min(4000, baseBackoffMs * (2 ** (attempts - 1)));
          await sleep(delay, callSignal);
          continue;
        }
        // Validate the whole page before applying any event; a corrupt, foreign,
        // truncated or missing page cannot advance the persisted transcript.
        if (page?.taskId !== taskId || !Array.isArray(page.events) || typeof page.hasMore !== 'boolean')
          throw makeTransportError('CHAT_EVENT_PAGE_INVALID');
        const next = [];
        let nextSeq = cursor;
        let gap = Boolean(page.requiresSnapshot || page.gapDetected);
        for (const event of page.events) {
          if (event?.taskId !== taskId || !Number.isSafeInteger(event.seq) || event.seq < 1)
            throw makeTransportError('CHAT_EVENT_PAGE_INVALID');
          if (event.seq <= nextSeq) continue;
          if (event.seq !== nextSeq + 1) gap = true;
          next.push(event);
          nextSeq = event.seq;
        }
        const authoritativeSeq = Number(page.lastEventSeq ?? page.nextSeq);
        if (!Number.isSafeInteger(authoritativeSeq) || authoritativeSeq < nextSeq ||
            (page.hasMore ? !next.length || authoritativeSeq <= nextSeq : authoritativeSeq !== nextSeq)) gap = true;
        if (gap) {
          await onSnapshotNeeded(page);
          return { nextSeq: cursor, status: page.status || null, terminal: false, requiresSnapshot: true, hasMore: false };
        }
        if (callSignal?.aborted) break;
        if (next.length) await onEvents(next);
        cursor = nextSeq;
        pages++;
        // Terminal state describes the task, not the page. Drain remaining
        // events first, including the final delta, usage and terminal receipt.
        if (!page.hasMore) return { nextSeq: cursor, status: page.status || null, terminal: Boolean(page.terminal), hasMore: false };
      }
      return { nextSeq: cursor, status: null, terminal: false, hasMore: !callSignal?.aborted };

    },
  });
}
