// Cloudflare Runtime Provider Adapter — SQLite-backed Durable Object `ChatTaskAgent`.
// Compatible with Cloudflare Agents SDK Lifecycle (`onStart`, `onRequest`, `onAlarm`,
// optional `installAgentsLifecycle` hook when running under workerd with Agents SDK),
// without statically importing `cloudflare:workers` or bundling heavy build-time deps.
//
// Authority model:
// - DB02 v14 is the cross-provider authoritative source for task state, lease/fence,
//   events, and quota settlement.
// - Durable Object SQLite holds ONLY ephemeral local execution buffer and alarm state
//   (`cf_chat_agent_tasks`, `cf_chat_agent_events`) and purges completed rows after TTL.

import { createSseEventDecoder } from '../../../modules/chat/ai-transport.mjs';
import { normalizeAiError, ERROR_STAGES, SUBMISSION_STATES } from '../../../modules/chat/ai-error-contract.mjs';
import { extractExactUsage } from './ai-metering.mjs';
import { createDb02ChatRepository } from './chat-repository.mjs';
import { createOpenAiResponsesAdapter } from './ai-model-provider.mjs';
import { openTaskCredential } from './ai-credential.mjs';

const SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS cf_chat_agent_tasks (
    task_id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL,
    room_id TEXT NOT NULL,
    state TEXT NOT NULL,
    lease_epoch TEXT,
    owner_id TEXT,
    submission_state TEXT NOT NULL DEFAULT 'NOT_SUBMITTED',
    attempt_id TEXT,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS cf_chat_agent_events (
    task_id TEXT NOT NULL,
    local_seq INTEGER NOT NULL,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    flushed INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (task_id, local_seq)
  )`,
];

const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

export class ChatTaskAgent {
  constructor(ctx, env, deps = {}) {
    this.ctx = ctx;
    this.env = env;
    this.deps = deps; // injectable repository, modelProvider, decryptCredential, now, eventBatchSize, flushIntervalMs
    this.initialized = false;
    this.runtimeId = 'cloudflare-agents-do';
    this.activeControllers = new Map();
    if (typeof deps.installAgentsLifecycle === 'function') {
      try { deps.installAgentsLifecycle(this); } catch { /* fall back to direct DO handlers */ }
    }
  }

  async onStart() {
    if (this.initialized) return;
    const sql = this.ctx?.storage?.sql;
    if (sql && typeof sql.exec === 'function') {
      for (const stmt of SCHEMA_SQL) sql.exec(stmt);
    }
    this.initialized = true;
  }

  async fetch(request) {
    await this.onStart();
    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket' && typeof this.ctx?.acceptWebSocket === 'function') {
      // Hibernating WebSocket notification channel (zero idle duration billing).
      const pair = new globalThis.WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }
    return this.onRequest(request);
  }

  async onRequest(request) {
    await this.onStart();
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname.endsWith('/health')) {
      return jsonRes({ ok: true, runtimeId: this.runtimeId, active: this.activeControllers.size });
    }
    if (request.method !== 'POST') return jsonRes({ error: { code: 'METHOD_NOT_ALLOWED' } }, 405);
    let body;
    try { body = await request.json(); } catch { return jsonRes({ error: { code: 'INVALID_REQUEST' } }, 400); }

    if (url.pathname.endsWith('/dispatch')) {
      return this.#handleDispatch(body);
    }
    if (url.pathname.endsWith('/cancel')) {
      return this.#handleCancel(body);
    }
    return jsonRes({ error: { code: 'ROUTE_NOT_FOUND' } }, 404);
  }

  async #handleDispatch(body) {
    const { actorId, taskId, roomId } = body || {};
    if (!actorId || !taskId || !roomId) return jsonRes({ error: { code: 'INVALID_REQUEST' } }, 400);
    const now = (this.deps.now || Date.now)();
    this.#saveLocalTask({ taskId, actorId, roomId, state: 'QUEUED', submissionState: 'NOT_SUBMITTED', now });
    // Arm durable alarm so execution runs completely detached from HTTP lifecycle.
    if (typeof this.ctx?.storage?.setAlarm === 'function') {
      await this.ctx.storage.setAlarm(now + 10);
      return jsonRes({ accepted: true, runtimeId: this.runtimeId, taskId, scheduledVia: 'alarm' }, 202);
    }
    // Fallback for unit-test harnesses without alarm scheduler: still runs via onAlarm().
    await this.onAlarm({ actorId, taskId });
    return jsonRes({ accepted: true, runtimeId: this.runtimeId, taskId, scheduledVia: 'direct' }, 202);
  }

  async #handleCancel(body) {
    const { taskId } = body || {};
    const controller = this.activeControllers.get(taskId);
    if (controller) {
      controller.abort(Object.assign(Error('CANCELLED'), { code: 'CANCELLED' }));
      this.activeControllers.delete(taskId);
    }
    return jsonRes({ ok: true, taskId, signalled: Boolean(controller) });
  }

  webSocketMessage(ws, message) {
    // Lightweight keepalive/ack only; clients pull authoritative events via cursor API.
    if (message === 'ping') {
      try { ws.send('pong'); } catch {}
    }
  }

  webSocketClose() {}
  webSocketError() {}

  #broadcast(msg) {
    if (typeof this.ctx?.getWebSockets !== 'function') return;
    const text = typeof msg === 'string' ? msg : JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(text); } catch {}
    }
  }

  #saveLocalTask(row) {
    const sql = this.ctx?.storage?.sql;
    if (!sql || typeof sql.exec !== 'function') return;
    sql.exec(
      `INSERT INTO cf_chat_agent_tasks (task_id, actor_id, room_id, state, lease_epoch, owner_id, submission_state, attempt_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(task_id) DO UPDATE SET
         state=excluded.state, lease_epoch=excluded.lease_epoch, owner_id=excluded.owner_id,
         submission_state=excluded.submission_state, attempt_id=excluded.attempt_id, updated_at=excluded.updated_at`,
      row.taskId, row.actorId, row.roomId, row.state, row.leaseEpoch ?? null, row.ownerId ?? null,
      row.submissionState || 'NOT_SUBMITTED', row.attemptId ?? null, row.now
    );
  }

  #purgeLocalTask(taskId) {
    const sql = this.ctx?.storage?.sql;
    if (!sql || typeof sql.exec !== 'function') return;
    sql.exec('DELETE FROM cf_chat_agent_events WHERE task_id = ?', taskId);
    sql.exec('DELETE FROM cf_chat_agent_tasks WHERE task_id = ?', taskId);
  }

  #nextPendingTask() {
    const sql = this.ctx?.storage?.sql;
    if (!sql || typeof sql.exec !== 'function') return null;
    const rows = sql.exec(`SELECT task_id, actor_id, room_id FROM cf_chat_agent_tasks WHERE state IN ('QUEUED','RUNNING') ORDER BY updated_at ASC LIMIT 1`);
    const list = typeof rows?.toArray === 'function' ? rows.toArray() : (Array.isArray(rows) ? rows : []);
    return list[0] ? { taskId: list[0].task_id, actorId: list[0].actor_id, roomId: list[0].room_id } : null;
  }

  async alarm() {
    return this.onAlarm();
  }

  async onAlarm(explicitTarget = null) {
    await this.onStart();
    const target = explicitTarget || this.#nextPendingTask();
    if (!target) return { processed: 0 };
    const { actorId, taskId } = target;
    let repository = this.deps.repository || null;
    if (!repository && this.env?.CHAT_DB02_ENABLED === '1') {
      try { repository = createDb02ChatRepository(this.env); } catch { repository = null; }
    }
    const modelProvider = this.deps.modelProvider || createOpenAiResponsesAdapter({ env: this.env });
    const now = this.deps.now || Date.now;
    if (!repository || !modelProvider) return { processed: 0, errorCode: 'RUNTIME_MISCONFIGURED' };

    const ownerId = this.deps.ownerId || globalThis.crypto.randomUUID();
    const claim = await repository.claimTask({ actorId, taskId, ownerId, runtimeId: this.runtimeId, leaseMs: 60000 });
    if (!claim?.claimed) {
      if (claim?.reason === 'TERMINAL' || claim?.reason === 'EXPIRED' || claim?.reason === 'UNKNOWN_OUTCOME') {
        this.#purgeLocalTask(taskId);
      }
      return { processed: 0, reason: claim?.reason || 'UNCLAIMED' };
    }

    const leaseEpoch = String(claim.leaseEpoch);
    const task = claim.task;
    const round = Math.max(1, (Number(task?.rounds) || 0) + 1);
    const operationId = globalThis.crypto.randomUUID();
    const requestId = globalThis.crypto.randomUUID();
    const attemptId = globalThis.crypto.randomUUID();
    const abortController = new AbortController();
    this.activeControllers.set(taskId, abortController);
    this.#saveLocalTask({ taskId, actorId, roomId: task.roomId, state: 'RUNNING', leaseEpoch, ownerId, submissionState: 'NOT_SUBMITTED', attemptId, now: now() });

    const batchSize = Math.max(1, Math.min(64, this.deps.eventBatchSize || 8));
    const eventBuffer = [];
    const flushEvents = async () => {
      if (!eventBuffer.length) return;
      const chunk = eventBuffer.splice(0, eventBuffer.length);
      await repository.appendEvents({ actorId, taskId, ownerId, leaseEpoch, events: chunk });
      this.#broadcast({ type: 'events_available', taskId });
    };

    try {
      // Never blindly re-submit a round whose prior submission state is SUBMITTED/UNKNOWN.
      if (task.submissionState === 'SUBMITTED' || task.submissionState === 'UNKNOWN') {
        await repository.transitionTask({ actorId, taskId, ownerId, leaseEpoch, toState: 'UNKNOWN_OUTCOME', errorCode: 'FAILOVER_BLOCKED_UNKNOWN_OUTCOME' });
        eventBuffer.push({ type: 'error', payload: normalizeAiError('FAILOVER_BLOCKED_UNKNOWN_OUTCOME') });
        await flushEvents();
        this.#purgeLocalTask(taskId);
        return { processed: 1, state: 'UNKNOWN_OUTCOME' };
      }

      const apiKey = claim.credentialRef
        ? (typeof this.deps.decryptCredential === 'function'
          ? await this.deps.decryptCredential(claim.credentialRef, { actorId, taskId })
          : await openTaskCredential(this.env, claim.credentialRef, { actorId, taskId }))
        : (this.env.OPENAI_API_KEY || this.env.O2_CHAT_WEB_KEY || null);
      if (!apiKey) {
        await repository.transitionTask({ actorId, taskId, ownerId, leaseEpoch, toState: 'FAILED', errorCode: 'API_KEY_REQUIRED' });
        eventBuffer.push({ type: 'error', payload: normalizeAiError('API_KEY_REQUIRED') });
        await flushEvents();
        this.#purgeLocalTask(taskId);
        return { processed: 1, state: 'FAILED' };
      }

      const snap = task.snapshot || {};
      const payload = {
        model: snap.modelId || this.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini',
        input: snap.messages || [],
        max_output_tokens: snap.effectiveLimits?.maxOutputTokens || 1024,
      };
      const admitted = await repository.beginChatRound({
        actorId, taskId, ownerId, leaseEpoch, round, requestId, operationId, attemptId,
        providerId: modelProvider.id || 'openai', runtimeId: this.runtimeId,
        requestBytes: new TextEncoder().encode(JSON.stringify(payload)).byteLength,
        reservedTokens: snap.reservedTokens || 0,
        dailyQuota: snap.dailyQuota || 100000,
        maxActive: snap.effectiveLimits?.maxActiveTasks || 4,
      });
      if (admitted?.decision !== 'OK') {
        const code = admitted?.decision || 'AI_TASK_BUSY';
        await repository.transitionTask({ actorId, taskId, ownerId, leaseEpoch, toState: 'FAILED', errorCode: code });
        eventBuffer.push({ type: 'error', payload: normalizeAiError(code, { submissionState: SUBMISSION_STATES.NOT_SUBMITTED }) });
        await flushEvents();
        this.#purgeLocalTask(taskId);
        return { processed: 1, state: 'FAILED', errorCode: code };
      }

      // Persist SUBMITTED intent BEFORE firing the external paid inference request.
      await repository.markSubmitted({ actorId, taskId, ownerId, leaseEpoch, round, providerRequestId: null });
      this.#saveLocalTask({ taskId, actorId, roomId: task.roomId, state: 'RUNNING', leaseEpoch, ownerId, submissionState: 'SUBMITTED', attemptId, now: now() });

      const response = await modelProvider.generateStream({ apiKey, payload, signal: abortController.signal, idempotencyKey: operationId });
      if (!response?.ok || !response.body) {
        const norm = normalizeAiError(null, { httpStatus: response?.status || 503, stage: ERROR_STAGES.PROVIDER, submissionState: SUBMISSION_STATES.SUBMITTED });
        await repository.finishChatRound({ actorId, taskId, ownerId, leaseEpoch, round, outcome: 'FAILED', usage: null, actualTokens: null, errorCode: norm.code });
        eventBuffer.push({ type: 'error', payload: norm });
        await flushEvents();
        this.#purgeLocalTask(taskId);
        return { processed: 1, state: 'FAILED', errorCode: norm.code };
      }

      const reader = response.body.getReader();
      let usage = null;
      let terminalSeen = false;
      const decoder = createSseEventDecoder({
        onEvent: (ev) => {
          const delta = ev?.choices?.[0]?.delta?.content ?? ev?.delta;
          if (typeof delta === 'string' && delta) {
            eventBuffer.push({ type: 'delta', payload: { text: delta, round } });
          }
          if (ev?.type === 'response.completed' || ev?.choices?.[0]?.finish_reason === 'stop') {
            terminalSeen = true;
            if (ev?.response?.usage) usage = extractExactUsage(ev.response.usage);
          }
          if (ev?.usage) usage = extractExactUsage(ev.usage);
        },
      });
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          decoder.push(value);
          if (eventBuffer.length >= batchSize) await flushEvents();
        }
        decoder.finish({ requireDone: !terminalSeen });
      } finally {
        try { reader.releaseLock(); } catch {}
      }

      if (usage) eventBuffer.push({ type: 'usage', payload: usage });
      const actual = usage?.consistent ? usage.total_tokens : null;
      const outcome = actual !== null || !snap.isWeb ? 'COMPLETE' : 'UNKNOWN_OUTCOME';
      await repository.finishChatRound({
        actorId, taskId, ownerId, leaseEpoch, round, outcome,
        usage: usage || null, actualTokens: actual,
        errorCode: outcome === 'UNKNOWN_OUTCOME' ? 'MODEL_USAGE_UNAVAILABLE' : null,
      });
      eventBuffer.push({ type: 'terminal', payload: { status: outcome === 'COMPLETE' ? 'COMPLETED' : 'UNKNOWN_OUTCOME', round } });
      await flushEvents();
      this.#purgeLocalTask(taskId);
      return { processed: 1, state: outcome === 'COMPLETE' ? 'COMPLETED' : 'UNKNOWN_OUTCOME' };
    } catch (err) {
      const cancelled = abortController.signal.aborted || err?.code === 'CANCELLED';
      const outcome = cancelled ? 'CANCELLED' : 'UNKNOWN_OUTCOME';
      const code = cancelled ? 'CANCELLED' : (err?.code || 'UNKNOWN_OUTCOME');
      try {
        await repository.finishChatRound({ actorId, taskId, ownerId, leaseEpoch, round, outcome, usage: null, actualTokens: null, errorCode: code });
        eventBuffer.push({ type: cancelled ? 'terminal' : 'error', payload: normalizeAiError(code, { submissionState: cancelled ? SUBMISSION_STATES.NOT_SUBMITTED : SUBMISSION_STATES.UNKNOWN }) });
        await flushEvents();
      } catch { /* DB02 fence or transient error already protects state */ }
      this.#purgeLocalTask(taskId);
      return { processed: 1, state: outcome, errorCode: code };
    } finally {
      this.activeControllers.delete(taskId);
    }
  }
}
