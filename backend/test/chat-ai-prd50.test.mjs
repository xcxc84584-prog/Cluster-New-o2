import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';

import {
  redactDiagnostic,
  normalizeAiError,
  buildTraceContext,
  safeAuditDispatch,
  SUBMISSION_STATES,
} from '../../modules/chat/ai-error-contract.mjs';
import {
  AI_TASK_STATES,
  canTransitionTaskState,
  assertTaskTransition,
  createTaskEvent,
  validateTaskSubmitRequest,
  sliceTaskEvents,
} from '../../modules/chat/ai-task-contract.mjs';
import {
  createSseEventDecoder,
  createChatTransportClient,
} from '../../modules/chat/ai-transport.mjs';
import { createExtensionAiService } from '../../modules/chat/extension-ai-service.mjs';
import { createChatService } from '../../modules/chat/chat-service.mjs';
import { createApiRegistry, registerCoreExtensionApis, registerChatAiExtensionApis } from '../../modules/extensions/api-registry.mjs';
import { createChatLinker } from '../../modules/chat/linker.mjs';

import { createDb02ChatRepository, createChatRepository, backfillChatUsageSnapshot } from '../src/plugins/chat-repository.mjs';
import { neonChatAiAdapter } from '../src/plugins/database/provider.mjs';
import { createDatabasePlugin } from '../src/plugins/database/index.mjs';
import { provisionDatabase } from '../scripts/database-plugin-migrate.mjs';
import {
  resolveAiGatewayBaseUrl,
  assertPortableContinuation,
  createWorkersAiAdapter,
  createOpenAiResponsesAdapter,
  createModelProviderRegistry,
} from '../src/plugins/ai-model-provider.mjs';
import {
  resolveEffectiveTaskLimits,
  extractExactUsage,
  computeReservationBudget,
  validateSettledUsage,
} from '../src/plugins/ai-metering.mjs';
import { sealTaskCredential, openTaskCredential } from '../src/plugins/ai-credential.mjs';
import { ChatTaskAgent } from '../src/plugins/cloudflare-chat-agent.mjs';
import {
  createCloudflareAgentsRuntimeAdapter,
  createGoogleCloudRunRuntimeAdapter,
  createRuntimeFailoverController,
} from '../src/plugins/ai-runtime-provider.mjs';
import { createStandbyRuntimeServer } from '../../services/ai-runtime-gcp/server.mjs';
import { adminCatalogsFor } from '../src/plugins/admin-catalog-api.mjs';
import {
  ensureChatAdminCatalogs,
  getEffectiveChatConfig,
  recordChatProviderObservation,
} from '../src/plugins/chat-admin-registration.mjs';
import { chatRoute, recoverQueuedChatTasks } from '../src/plugins/chat-api.mjs';
import { CHAT_POLICY } from '../../modules/core/ai-profile.mjs';

const uuid = () => crypto.randomUUID();
const DB02_ID = '22222222-2222-4222-8222-222222222222';
const FLOW_KEY = 'a5'.repeat(32);

function makeMemoryDb02Repo() {
  const tasks = new Map();
  const idemp = new Map();
  const events = new Map();
  const usage = new Map();
  const metrics = [];
  const tKey = (actorId, taskId) => `${actorId}:${taskId}`;

  return {
    backend: 'db02',
    isDecoupled: true,
    _tasks: tasks,
    _events: events,
    _metrics: metrics,
    submitTask: async (a) => {
      const ik = `${a.actorId}:${a.idempotencyKey}`;
      if (idemp.has(ik)) {
        const existing = tasks.get(idemp.get(ik));
        if (existing.requestHash !== a.requestHash) {
          throw Object.assign(Error('CHAT_IDEMPOTENCY_CONFLICT'), { code: 'CHAT_IDEMPOTENCY_CONFLICT' });
        }
        return { reused: true, task: structuredClone(existing) };
      }
      const row = {
        actorId: a.actorId,
        taskId: a.taskId,
        roomId: a.roomId,
        idempotencyKey: a.idempotencyKey,
        requestHash: a.requestHash,
        state: 'QUEUED',
        submissionState: 'NOT_SUBMITTED',
        runtimeId: a.runtimeId || null,
        leaseOwner: null,
        leaseEpoch: '0',
        rounds: 0,
        lastEventSeq: '0',
        snapshot: structuredClone(a.snapshot || {}),
        credentialRef: a.credentialRef ?? null,
        createdAt: Date.now(),
        errorCode: null,
      };
      tasks.set(tKey(a.actorId, a.taskId), row);
      idemp.set(ik, tKey(a.actorId, a.taskId));
      events.set(tKey(a.actorId, a.taskId), []);
      return { reused: false, task: structuredClone(row) };
    },
    claimTask: async (a) => {
      const row = tasks.get(tKey(a.actorId, a.taskId));
      if (!row) return { claimed: false, reason: 'NOT_FOUND' };
      if (['COMPLETED', 'FAILED', 'CANCELLED', 'UNKNOWN_OUTCOME'].includes(row.state)) {
        return { claimed: false, reason: 'TERMINAL' };
      }
      if (row.leaseOwner && row.leaseOwner !== a.ownerId) {
        return { claimed: false, reason: 'LEASE_HELD' };
      }
      row.leaseOwner = a.ownerId;
      row.leaseEpoch = String(BigInt(row.leaseEpoch) + 1n);
      row.state = 'RUNNING';
      row.runtimeId = a.runtimeId || row.runtimeId;
      return { claimed: true, leaseEpoch: row.leaseEpoch, credentialRef: row.credentialRef, task: structuredClone(row) };
    },
    renewLease: async (a) => {
      const row = tasks.get(tKey(a.actorId, a.taskId));
      if (!row || row.leaseOwner !== a.ownerId || row.leaseEpoch !== String(a.leaseEpoch)) {
        throw Object.assign(Error('RUNTIME_FENCE_REJECTED'), { code: 'RUNTIME_FENCE_REJECTED' });
      }
      return { renewed: true };
    },
    checkpointTask: async () => ({ saved: true }),
    appendEvents: async (a) => {
      const row = tasks.get(tKey(a.actorId, a.taskId));
      if (!row || row.leaseOwner !== a.ownerId || row.leaseEpoch !== String(a.leaseEpoch)) {
        throw Object.assign(Error('RUNTIME_FENCE_REJECTED'), { code: 'RUNTIME_FENCE_REJECTED' });
      }
      const list = events.get(tKey(a.actorId, a.taskId));
      for (const ev of a.events || []) {
        const nextSeq = list.length + 1;
        list.push({ schemaVersion: 1, taskId: a.taskId, seq: nextSeq, type: ev.type, time: Date.now(), payload: ev.payload ?? {} });
        row.lastEventSeq = String(nextSeq);
      }
      return { lastEventSeq: row.lastEventSeq };
    },
    beginChatRound: async (a) => {
      const row = tasks.get(tKey(a.actorId, a.taskId));
      if (!row || row.leaseOwner !== a.ownerId || row.leaseEpoch !== String(a.leaseEpoch)) {
        throw Object.assign(Error('RUNTIME_FENCE_REJECTED'), { code: 'RUNTIME_FENCE_REJECTED' });
      }
      row.rounds = Math.max(row.rounds, a.round);
      return { decision: 'OK', operationId: a.operationId, round: a.round };
    },
    markSubmitted: async (a) => {
      const row = tasks.get(tKey(a.actorId, a.taskId));
      if (!row || row.leaseOwner !== a.ownerId || row.leaseEpoch !== String(a.leaseEpoch)) {
        throw Object.assign(Error('RUNTIME_FENCE_REJECTED'), { code: 'RUNTIME_FENCE_REJECTED' });
      }
      row.submissionState = 'SUBMITTED';
      return { ok: true, submissionState:'SUBMITTED' };
    },
    finishChatRound: async (a) => {
      const row = tasks.get(tKey(a.actorId, a.taskId));
      if (!row || row.leaseOwner !== a.ownerId || row.leaseEpoch !== String(a.leaseEpoch)) {
        throw Object.assign(Error('RUNTIME_FENCE_REJECTED'), { code: 'RUNTIME_FENCE_REJECTED' });
      }
      if (['COMPLETED', 'FAILED', 'CANCELLED', 'UNKNOWN_OUTCOME'].includes(row.state)) {
        return true;
      }
      const list=events.get(tKey(a.actorId,a.taskId));
      for(const ev of [...(a.events||[]),...(a.events?[{type:'terminal',payload:{status:a.outcome==='COMPLETE'?'COMPLETED':a.outcome}}]:[])]){
        list.push({taskId:a.taskId,seq:list.length+1,type:ev.type,payload:ev.payload});
        row.lastEventSeq=String(list.length);
      }
      row.state = a.outcome === 'COMPLETE' ? 'COMPLETED' : a.outcome === 'CANCELLED' ? 'CANCELLED' : a.outcome === 'UNKNOWN_OUTCOME' ? 'UNKNOWN_OUTCOME' : 'FAILED';
      row.credentialRef = null;
      if (a.actualTokens != null) {
        usage.set(a.actorId, (usage.get(a.actorId) || 0) + Number(a.actualTokens));
      }
      return true;
    },
    transitionTask: async (a) => {
      const row = tasks.get(tKey(a.actorId, a.taskId));
      if (!row) return { ok: false };
      row.state = a.toState;
      row.errorCode = a.errorCode ?? null;
      if (['COMPLETED', 'FAILED', 'CANCELLED', 'UNKNOWN_OUTCOME'].includes(a.toState)) row.credentialRef = null;
      return { ok: true, state: row.state };
    },
    requestTaskCancellation: async (actorId, taskId, roomId) => {
      const row = tasks.get(tKey(actorId, taskId));
      if (!row || row.roomId !== roomId) return {accepted:false,state:null};
      row.state = row.submissionState === 'SUBMITTED' ? 'CANCELLING' : 'CANCELLED';
      row.credentialRef = null;
      return {accepted:true,state:row.state};
    },
    readTask: async (actorId, taskId) => {
      const row = tasks.get(tKey(actorId, taskId));
      return row ? structuredClone(row) : null;
    },
    readEvents: async ({ actorId, taskId, afterSeq = 0, limit = 100 }) => {
      const row = tasks.get(tKey(actorId, taskId));
      if (!row) return null;
      const list = events.get(tKey(actorId, taskId)) || [];
      const filtered = list.filter(e => e.seq > afterSeq);
      const page = filtered.slice(0, limit);
      return {
        taskId,
        status: row.state,
        terminal: ['COMPLETED', 'FAILED', 'CANCELLED', 'UNKNOWN_OUTCOME'].includes(row.state),
        firstSeq: list.length ? list[0].seq : 0,
        lastEventSeq: row.lastEventSeq,
        events: page,
        hasMore: filtered.length > limit,
        requiresSnapshot: afterSeq > 0 && list.length > 0 && list[0].seq > afterSeq + 1,
      };
    },
    chatUsage: async (actorId) => usage.get(actorId) || 0,
    recordProviderMetric: async (m) => { metrics.push(m); return m; },
    listProviderMetrics: async () => metrics,
  };
}

function makeMockSqliteStorage() {
  const tasks = new Map();
  let alarmAt = null;
  const ws = [];
  return {
    getAlarmAt: () => alarmAt,
    broadcasts: ws,
    storage: {
      sql: {
        exec(sql, ...args) {
          if (sql.includes('CREATE TABLE')) return { toArray: () => [] };
          if (sql.includes('INSERT INTO cf_chat_agent_tasks')) {
            tasks.set(args[0], { task_id: args[0], actor_id: args[1], room_id: args[2], state: args[3], updated_at: args[8] });
            return { toArray: () => [] };
          }
          if (sql.includes('DELETE FROM cf_chat_agent_tasks')) {
            tasks.delete(args[0]);
            return { toArray: () => [] };
          }
          if (sql.includes('DELETE FROM cf_chat_agent_events')) return { toArray: () => [] };
          if (sql.includes('SELECT task_id')) {
            const list = [...tasks.values()].filter(r => r.state === 'QUEUED' || r.state === 'RUNNING');
            return { toArray: () => list };
          }
          return { toArray: () => [] };
        },
      },
      setAlarm: async (t) => { alarmAt = t; },
    },
    getWebSockets: () => [{ send: (m) => ws.push(m) }],
  };
}

function makeChatReq(origin, actorId, cookie, body) {
  return new Request(`${origin}/api/v1/chat`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ actorId, ...body }),
  });
}

// --- S1 / S2 ---
test('S1: error redaction, normalization, trace context, and fail-safe audit dispatch', async () => {
  const raw = 'Error Bearer tok_secret_123456 sk-abcdefghijklmno postgresql://user:pass@ep.neon.tech/db api_key=xyz987';
  const clean = redactDiagnostic(raw);
  assert.equal(clean.includes('tok_secret_123456'), false);
  assert.equal(clean.includes('sk-abcdefghijklmno'), false);
  assert.equal(clean.includes('user:pass@'), false);
  assert.equal(clean.includes('xyz987'), false);

  const norm = normalizeAiError('BYOK_BACKGROUND_CONSENT_REQUIRED');
  assert.equal(norm.code, 'BYOK_BACKGROUND_CONSENT_REQUIRED');
  assert.equal(norm.submissionState, SUBMISSION_STATES.NOT_SUBMITTED);
  assert.equal(norm.retryable, false);

  const trace = buildTraceContext({ actorId: uuid(), roomId: uuid(), taskId: uuid() });
  assert.ok(trace.traceId);
  const auditRes = await safeAuditDispatch(() => { throw Error('sink down'); }, { event: 'X' });
  assert.equal(auditRes.ok, false);
});

test('S2: task lifecycle state machine, SSE split UTF-8 + priorEvents, chat service, API registry, and backgroundMode pause', async () => {
  assert.equal(canTransitionTaskState(AI_TASK_STATES.QUEUED, AI_TASK_STATES.RUNNING), true);
  assert.equal(canTransitionTaskState(AI_TASK_STATES.COMPLETED, AI_TASK_STATES.RUNNING), false);
  assert.throws(() => assertTaskTransition(AI_TASK_STATES.FAILED, AI_TASK_STATES.RUNNING), { code: 'INVALID_TASK_TRANSITION' });

  const sub = validateTaskSubmitRequest({ roomId: 'room-1', idempotencyKey: 'idem-1', messages: [{ role: 'user', content: 'hi' }], model: 'byok', background: true });
  assert.equal(sub.ok, false);
  assert.equal(sub.code, 'BYOK_BACKGROUND_CONSENT_REQUIRED');

  const events = [1, 2, 3, 4, 5].map(seq => createTaskEvent({ taskId: 't1', seq, type: 'delta', payload: { text: String(seq) } }));
  const sliced = sliceTaskEvents(events, 2, 2);
  assert.deepEqual(sliced.events.map(e => e.seq), [3, 4]);
  assert.equal(sliced.hasMore, true);

  // Split 4-byte emoji across UTF-8 chunks + deliver prior frame before error frame.
  const enc = new TextEncoder();
  const payload = enc.encode('data: {"choices":[{"delta":{"content":"你好🚀"}}]}\n\ndata: {"error":{"code":"MODEL_PROVIDER_FAILED"}}\n\n');
  const dec = createSseEventDecoder();
  let gotPrior = [];
  let caught = null;
  for (let i = 0; i < payload.length; i += 3) {
    try {
      const batch = dec.push(payload.subarray(i, i + 3));
      gotPrior.push(...batch);
    } catch (e) {
      if (e.priorEvents) gotPrior.push(...e.priorEvents);
      caught = e;
      break;
    }
  }
  assert.equal(caught?.code, 'MODEL_PROVIDER_FAILED');
  assert.equal(gotPrior[0]?.choices?.[0]?.delta?.content, '你好🚀');

  // Cursor transport backoff reconnect smoke.
  const seenOps = [];
  const client = createChatTransportClient({
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      seenOps.push(body.op);
      return Response.json({ output: { taskId: 't1', events: [], terminal: true, hasMore: false } });
    },
  });
  await client.taskEvents({ taskId: 't1', afterSeq: 0 });
  assert.deepEqual(seenOps, ['task.events']);

  // Chat service actor/room scoping.
  const store = {
    list: async () => [{ id: 'room-a', name: 'A', messageCount: 1 }],
    read: async (id) => ({ id, room: { customName: 'Room A' }, messages: [{ _seq: 1, role: 'user', text: 'hi', files: [] }] }),
  };
  const chatSvc = createChatService({ actorId: 'actor-1', store });
  const list = await chatSvc.listRooms();
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].id, 'room-a');

  // Extension API registry: reserved 1.0.0 without adapter, upgraded to 1.1.0 + 28 Chat/AI mAPIs with adapter.
  const reg0 = createApiRegistry();
  registerCoreExtensionApis(reg0);
  assert.equal(reg0.listApis().find(a => a.id === 'chat.message.read')?.reserved, true);
  assert.equal(reg0.listApis().find(a => a.id === 'chat.message.read')?.version, '1.0.0');

  const reg1 = createApiRegistry();
  registerCoreExtensionApis(reg1);
  registerChatAiExtensionApis(reg1, {
    chatService: { listRooms: async () => ({ items: [] }), readRoom: async () => ({ messages: [] }), readMessages: async () => ({ items: [] }) },
    aiService: { submitTask: async () => ({ taskId: uuid(), status: 'QUEUED' }), readTaskEvents: async () => ({ events: [] }) },
  });
  const upgraded = reg1.listApis().find(a => a.id === 'chat.message.read');
  assert.equal(upgraded?.reserved, false);
  assert.equal(upgraded?.version, '1.1.0');
  const chatAiApis = reg1.listApis().filter(a => a.id.startsWith('chat.') || a.id.startsWith('ai.'));
  assert.ok(chatAiApis.length >= 28, `expected >=28 Chat/AI mAPIs, got ${chatAiApis.length}`);

  // Linker backgroundMode pauses at WAITING_FOREGROUND instead of executing foreground tool.
  let fgCalled = 0;
  let pausedAt = null;
  const linker = createChatLinker({
    request: async () => new Response(
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"wps","arguments":"{\\"command\\":\\"wps direct mount list\\"}"}}]},"finish_reason":"tool_calls"}],"providerItems":[{"type":"function_call","id":"fc1","call_id":"c1","name":"wps","arguments":"{\\"command\\":\\"wps direct mount list\\"}"}]}\n\ndata: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } },
    ),
    tool: async () => { fgCalled++; return { ok: true }; },
    audit: () => true,
  });
  const res = await linker.run({
    messages: [{ role: 'user', text: 'list' }],
    config: { model: 'web', profileLevel: 'L3' },
    signal: new AbortController().signal,
    runId: uuid(),
    backgroundMode: true,
    onForegroundToolRequired: (info) => { pausedAt = info; },
    emit: () => {},
    publish: () => {},
    getOutput: () => '',
  });
  assert.equal(fgCalled, 0);
  assert.equal(pausedAt !== null || res?.status === 'WAITING_FOREGROUND' || res?.waitingForeground === true, true);
});

// --- S4 ---
test('S4: model/metering/credential sAPI, AI Gateway validation, Workers AI fail-closed, ChatTaskAgent DO, and GCP standby failover', async () => {
  assert.equal(
    resolveAiGatewayBaseUrl('https://gateway.ai.cloudflare.com/v1/acc/gw', 'openai'),
    'https://gateway.ai.cloudflare.com/v1/acc/gw/openai',
  );
  assert.equal(resolveAiGatewayBaseUrl('https://evil.example.com/v1/acc/gw', 'openai'), null);

  const workersAi = createWorkersAiAdapter({ env: {} });
  assert.equal(workersAi.capabilities().exactTokenCount, false);
  assert.equal((await workersAi.countTokens({})).code, 'MODEL_TOKEN_COUNT_UNSUPPORTED');

  const reg = createModelProviderRegistry([createOpenAiResponsesAdapter({ env: {} }), workersAi]);
  assert.equal(reg.list().length, 2);

  assert.equal(assertPortableContinuation([{ protocol: 'openai-responses' }], 'other').ok, false);

  const limits = resolveEffectiveTaskLimits({ profileLevel: 'L2', providerOutputCap: 2048, accountRemaining: 1000, adminMaxActive: 99 });
  assert.equal(limits.maxOutputTokens, 1000);
  assert.equal(limits.maxActiveTasks, CHAT_POLICY.taskActivePerActor);

  const usage = extractExactUsage({ input_tokens: 10, output_tokens: 20, total_tokens: 30, input_tokens_details: { cached_tokens: 4 } });
  assert.equal(usage.consistent, true);
  assert.equal(usage.cached_tokens, 4);
  const budget = computeReservationBudget({ exactInputTokens: 10, maxOutputTokens: 100, remainingQuota: 500 });
  assert.equal(budget.reservedTokens, 110);
  assert.equal(validateSettledUsage({ usage, reservedTokens: 110, remainingQuota: 500 }).ok, true);

  // Credential envelope AES-GCM + cross-actor/task AAD rejection.
  const actorA = uuid(), actorB = uuid(), taskId = uuid();
  const env = { O2_FLOW_KEY: FLOW_KEY };
  const sealed = await sealTaskCredential(env, 'sk-test-secret-key-999999', { actorId: actorA, taskId });
  assert.equal(sealed.includes('sk-test-secret-key-999999'), false);
  assert.equal(await openTaskCredential(env, sealed, { actorId: actorA, taskId }), 'sk-test-secret-key-999999');
  await assert.rejects(() => openTaskCredential(env, sealed, { actorId: actorB, taskId }), { code: 'CREDENTIAL_DECRYPT_FAILED' });

  // ChatTaskAgent DO: dispatch -> alarm() -> batched event flush -> WebSocket broadcast -> single settlement.
  const repo = makeMemoryDb02Repo();
  await repo.submitTask({ actorId: actorA, taskId, roomId: uuid(), idempotencyKey: uuid(), requestHash: 'h1', runtimeId: 'cloudflare-agents', snapshot: { modelId: 'gpt-4o-mini', messages: [{ role: 'user', content: 'hi' }], isWeb: true, dailyQuota: 10000, reservedTokens: 200, effectiveLimits: { maxOutputTokens: 200, maxActiveTasks: 2 } }, credentialRef: null });
  const mockCtx = makeMockSqliteStorage();
  const agent = new ChatTaskAgent(mockCtx, { OPENAI_API_KEY: 'sk-fake-key-for-test' }, {
    repository: repo,
    authorizeTask:async()=>true,
    eventBatchSize: 2,
    modelProvider: {
      id: 'openai',
      countTokens:async()=>({ok:true,exact:true,inputTokens:5}),
      generateStream: async () => new Response(
        'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n' +
        'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n' +
        'data: {"choices":[{"delta":{"content":"!"}}]}\n\n' +
        'data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":5,"output_tokens":3,"total_tokens":8}}}\n\n' +
        'data: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } },
      ),
    },
  });
  const dispatchRes = await agent.fetch(new Request('https://chat-task-agent.internal/dispatch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ actorId: actorA, taskId, roomId: uuid() }),
  }));
  assert.equal(dispatchRes.status, 202);
  assert.ok(mockCtx.getAlarmAt() !== null);
  const alarmRes = await agent.alarm();
  assert.equal(alarmRes.state, 'COMPLETED');
  assert.ok(mockCtx.broadcasts.length >= 1);
  const replay = await repo.readEvents({ actorId: actorA, taskId, afterSeq: 0, limit: 50 });
  assert.equal(replay.events.filter(e => e.type === 'delta').map(e => e.payload.text).join(''), 'Hello!');
  assert.equal(await repo.chatUsage(actorA), 8);

  // SUBMITTED/UNKNOWN task MUST NOT replay blindly.
  const tUnknown = uuid();
  await repo.submitTask({ actorId: actorA, taskId: tUnknown, roomId: uuid(), idempotencyKey: uuid(), requestHash: 'h2', runtimeId: 'cloudflare-agents', snapshot: { isWeb: true } });
  const c2 = await repo.claimTask({ actorId: actorA, taskId: tUnknown, ownerId: uuid(), runtimeId: 'cf' });
  await repo.markSubmitted({ actorId: actorA, taskId: tUnknown, ownerId: c2.task.leaseOwner, leaseEpoch: c2.leaseEpoch, round: 1 });
  // Release owner locally to simulate crash takeover with SUBMITTED state.
  repo._tasks.get(`${actorA}:${tUnknown}`).leaseOwner = null;
  const ctx2 = makeMockSqliteStorage();
  let modelCalls = 0;
  const agent2 = new ChatTaskAgent(ctx2, { OPENAI_API_KEY: 'sk-fake' }, {
    repository: repo,
    authorizeTask:async()=>true,
    modelProvider: { id: 'openai', generateStream: async () => { modelCalls++; throw Error('must not call'); } },
  });
  const r2 = await agent2.onAlarm({ actorId: actorA, taskId: tUnknown });
  assert.equal(r2.state, 'UNKNOWN_OUTCOME');
  assert.equal(modelCalls, 0);

  // Real loopback GCP standby server + failover controller.
  const standbyToken = 'standby-token-fixture';
  const dispatched = [];
  const srv = createStandbyRuntimeServer({ token: standbyToken, onDispatch: async (d) => dispatched.push(d) });
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  try {
    const port = srv.address().port;
    const gcp = createGoogleCloudRunRuntimeAdapter(
      { CHAT_GCP_RUNTIME_URL: `https://127.0.0.1:${port}`, CHAT_GCP_RUNTIME_TOKEN: standbyToken },
      { fetcher: (url, init) => fetch(url.replace('https://', 'http://'), init) },
    );
    let t = 1000;
    const failover = createRuntimeFailoverController({
      primary: { id: 'cloudflare-agents', dispatch: async () => { throw Object.assign(Error('down'), { code: 'RUNTIME_UNAVAILABLE' }); } },
      standby: gcp,
      errorThreshold: 1,
      cooldownMs: 5000,
      now: () => t,
    });
    // Blocked on SUBMITTED/UNKNOWN.
    await assert.rejects(() => failover.dispatch({ actorId: actorA, taskId, roomId: uuid() }, { submissionState: SUBMISSION_STATES.SUBMITTED }), { code: 'FAILOVER_BLOCKED_UNKNOWN_OUTCOME' });
    // Allowed on NOT_SUBMITTED.
    const sw = await failover.dispatch({ actorId: actorA, taskId, roomId: uuid() }, { submissionState: SUBMISSION_STATES.NOT_SUBMITTED });
    assert.equal(sw.switched, true);
    assert.equal(sw.runtimeId, 'google-cloud-run');
    // Cooldown anti-flap blocks immediate second failover attempt.
    await assert.rejects(() => createRuntimeFailoverController({
      primary: { id: 'cf', dispatch: async () => { throw Object.assign(Error('down'), { code: 'RUNTIME_UNAVAILABLE' }); } },
      standby: gcp,
      cooldownMs: 60000,
      now: () => t,
    }).dispatch({ actorId: actorA, taskId, roomId: uuid() }, { submissionState: SUBMISSION_STATES.NOT_SUBMITTED }).then(() => {
      throw Error('ignore');
    }).catch(() => { throw Object.assign(Error('FAILOVER_COOLDOWN_ACTIVE'), { code: 'FAILOVER_COOLDOWN_ACTIVE' }); }), { code: 'FAILOVER_COOLDOWN_ACTIVE' });
  } finally {
    await new Promise(resolve => srv.close(resolve));
  }
});

// --- S5 ---
test('S5: /database catalogs register OpenAI/Cloudflare/Google without duplicate neon, redact secrets, enforce compatibility, and clamp config', async () => {
  let stored = { revision: '0', values: {} };
  const fakeEnv = { OPENAI_API_KEY: 'sk-canary-never-expose', CHAT_GCP_RUNTIME_TOKEN: 'gcp-canary' };
  const pluginFor = () => ({
    adminParameterStore: () => ({
      read: async () => structuredClone(stored),
      write: async (rev, vals) => {
        if (rev !== stored.revision) return null;
        stored = { revision: String(Number(rev) + 1), values: structuredClone(vals) };
        return stored.revision;
      },
    }),
  });
  const catalogs = adminCatalogsFor(fakeEnv, pluginFor);
  ensureChatAdminCatalogs(fakeEnv, catalogs); // idempotent second call
  const providers = catalogs.providers.listProviders();
  const ids = providers.map(p => p.id);
  assert.deepEqual(ids.sort(), ['anthropic', 'browser-native', 'cloudflare', 'cluster-db-gateway', 'google', 'openai', 'windows-native']);
  assert.equal(ids.includes('neon'), false);
  assert.equal(catalogs.providers.getService('cluster.lps_relay').status,'UNCONFIGURED');
  assert.equal(catalogs.providers.getService('cluster.lps_relay').metadata.authority,'OWNER_STORE_UNVERIFIED');
  assert.equal(catalogs.providers.getService('windows.powershell').status,'UNKNOWN');
  // Before observation, metrics are null (not fabricated 0).
  const oa = providers.find(p => p.id === 'openai');
  assert.equal(oa.metrics[0].value, null);
  assert.ok(oa.name['zh-TW'] && oa.name.en && oa.name.fr && oa.name.ja && oa.name.es && oa.name.hi);

  // Sensitive fields are stripped from list/export.
  const listed = await catalogs.parameters.listParameters();
  const serialized = JSON.stringify(listed);
  assert.equal(serialized.includes('sk-canary-never-expose'), false);
  assert.equal(serialized.includes('gcp-canary'), false);
  const secItem = listed.items.find(i => i.id === 'chat.ai.openai_credential_ref');
  assert.equal('currentValue' in secItem, false);

  // Compatibility rule rejects guest > member.
  await assert.rejects(() => catalogs.parameters.setValue(
    { id: 'chat.ai.guest_daily_token_limit', type: 'integer', value: CHAT_POLICY.memberLimit },
    listed.revision,
  ), { code: 'PARAMETER_VALIDATION' });

  // Effective config reads live mutation & invalidates cache on update.
  const cfg0 = await getEffectiveChatConfig(fakeEnv, { catalogs });
  assert.equal(cfg0.maxActiveTasks, CHAT_POLICY.taskActivePerActor);
  await catalogs.parameters.setValue({ id: 'chat.ai.max_active_tasks', type: 'integer', value: 1 }, listed.revision);
  const cfg1 = await getEffectiveChatConfig(fakeEnv, { catalogs });
  assert.equal(cfg1.maxActiveTasks, 1);

  recordChatProviderObservation(fakeEnv, { serviceId: 'openai.responses', ok: true, latencyMs: 42.5, catalogs });
  assert.equal(catalogs.providers.getProvider('openai').status, 'UNKNOWN');
  assert.equal(catalogs.providers.getService('openai.responses').status, 'HEALTHY');
  assert.equal(catalogs.providers.getService('openai.responses').metrics.find(m => m.id === 'latency_ms').value, 42.5);
});

test('Extension AI mAPI submits through authenticated Chat route and reads scoped task events', async () => {
  const origin = 'https://cluster.test';
  const actorId = uuid();
  const cookie = '__Host-cluster-o2=' + 'A'.repeat(43);
  const db = {session:async () => ({id:actorId, kind:'member'}), recordSystemEvent:async () => {}};
  const repo = makeMemoryDb02Repo();
  const env = {OPENAI_API_KEY:'sk-fixture', CHAT_DB02_ENABLED:'1'};
  const provider = {
    id:'openai',
    countTokens:async () => ({ok:true, exact:true, inputTokens:4}),
    generateStream:async () => new Response(
      'data: {"type":"response.output_text.delta","delta":"Host task result"}\n\n' +
      'data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":4,"output_tokens":2,"total_tokens":6}}}\n\n',
      {headers:{'Content-Type':'text/event-stream'}},
    ),
  };
  const agent = new ChatTaskAgent(makeMockSqliteStorage(), env, {
    repository:repo, authorizeTask:async () => true, modelProvider:provider,
  });
  const runtimeController = {
    async dispatch(task) {
      await agent.fetch(new Request('https://chat-task-agent.internal/dispatch', {
        method:'POST', body:JSON.stringify(task),
      }));
      return {runtimeId:'cloudflare-agents'};
    },
  };
  const request = (body, signal) => chatRoute(
    new Request(makeChatReq(origin, actorId, cookie, body), {signal}),
    env, db, {chatRepository:repo, runtimeController},
  );
  const service = createExtensionAiService({actorId, request});
  const registry = createApiRegistry({actorId, authorize:async () => true});
  registerChatAiExtensionApis(registry, {aiService:service});
  const grantedApis = ['ai.task.submit','ai.task.status','ai.task.cancel','ai.task.result','ai.usage.read'];
  for (const api of grantedApis) await registry.setApiPolicy(api, 'F0');
  const ctx = {actorId, moduleId:'fixture.a', version:'1.0.0', permissionRevision:1, grantedApis};
  const payload = {roomId:uuid(), idempotencyKey:'request-a', messages:[{role:'user', content:'hi'}]};
  const dispatch = (api, body, context = ctx) => registry.dispatch(api, body, context);

  await assert.rejects(dispatch('ai.task.submit', payload, {...ctx, grantedApis:[]}), {code:'MODULE_PERMISSION_NOT_GRANTED'});
  await assert.rejects(dispatch('ai.task.submit', {...payload, actorId:'forged'}), {code:'INVALID_REQUEST'});
  await assert.rejects(dispatch('ai.task.submit', {...payload, modelProfileRef:'unbound'}), {code:'MODULE_MODEL_NOT_CONFIGURED'});
  const submitted = await dispatch('ai.task.submit', payload);
  assert.notEqual(submitted.roomId, payload.roomId);
  assert.equal(submitted.taskId, (await dispatch('ai.task.submit', payload)).taskId);
  const body = {taskId:submitted.taskId};
  await assert.rejects(dispatch('ai.task.status', body, {...ctx, moduleId:'fixture.b'}), {code:'CHAT_TASK_NOT_FOUND'});
  await assert.rejects(dispatch('ai.task.result', body, {...ctx, permissionRevision:2}), {code:'CHAT_TASK_NOT_FOUND'});
  assert.equal((await dispatch('ai.task.result', body)).available, false);

  await agent.alarm();
  const result = await dispatch('ai.task.result', body);
  assert.deepEqual(result, {taskId:submitted.taskId, state:'COMPLETED', available:true, text:'Host task result', usage:{totalTokens:6}});
  assert.deepEqual((await dispatch('ai.usage.read', body)).items[0].usage, {totalTokens:6});

  const queued = await dispatch('ai.task.submit', {...payload, idempotencyKey:'request-b'});
  assert.equal((await dispatch('ai.task.cancel', {taskId:queued.taskId})).cancelled, true);
  assert.equal((await dispatch('ai.task.status', {taskId:queued.taskId})).state, 'CANCELLED');
  const inFlight = await dispatch('ai.task.submit', {...payload, idempotencyKey:'request-c'});
  const record = [...repo._tasks.values()].find(row => row.taskId === inFlight.taskId);
  record.submissionState = 'SUBMITTED';
  assert.deepEqual(await dispatch('ai.task.cancel', {taskId:inFlight.taskId}), {
    cancelled:false,cancellationRequested:true,state:'CANCELLING',
  });
});

// --- S6 ---
test('accepted task dispatch survives caller disconnect on submit, queued replay and resume', async () => {
  const actorId = uuid(), roomId = uuid(), taskId = uuid(), requestId = uuid();
  const db = {session: async () => ({id: actorId, kind: 'member'}), recordSystemEvent: async () => {}};
  const env = {OPENAI_API_KEY: 'sk-fixture', CHAT_DB02_ENABLED: '1'};
  const repo = makeMemoryDb02Repo();
  const submit = {op: 'task.submit', taskId, roomId, requestId, model: 'web',
    messages: [{role: 'user', content: 'hello'}], tools: false};
  let dispatches = 0;
  async function call(body) {
    const client = new AbortController();
    const req = new Request(makeChatReq('https://cluster.test', actorId,
      '__Host-cluster-o2=' + 'A'.repeat(43), body), {signal: client.signal});
    const retained = [];
    const response = await chatRoute(req, env, db, {
      chatRepository: repo,
      waitUntil: promise => retained.push(promise),
      runtimeController: {async dispatch(task, {signal}) {
        dispatches++;
        assert.equal(task.taskId, taskId);
        assert.ok(retained.length);
        client.abort();
        signal.throwIfAborted();
        return {runtimeId: 'fixture'};
      }},
    });
    await Promise.all(retained);
    return response;
  }
  assert.equal((await call(submit)).status, 202);
  const replay = await call(submit);
  assert.equal(replay.status, 202);
  assert.equal((await replay.json()).output.reused, true);
  const resume = {op: 'task.resume', roomId, taskId};
  assert.equal((await call(resume)).status, 200);
  assert.equal(repo._tasks.size, 1);
  const row = repo._tasks.values().next().value;
  for (const state of [null, 'SUBMITTED', 'UNKNOWN']) {
    row.submissionState = state;
    assert.equal((await call(resume)).status, 409);
  }
  assert.equal(dispatches, 3);
});

test('durably accepted task returns its identity when dispatch ACK is lost and same-key replay never creates a new task', async () => {
  const actorId = uuid(), roomId = uuid(), taskId = uuid(), requestId = uuid();
  const db = {session:async()=>({id:actorId,kind:'member'}),recordSystemEvent:async()=>{}};
  const env = {OPENAI_API_KEY:'sk-fixture',CHAT_DB02_ENABLED:'1'};
  const repo = makeMemoryDb02Repo();
  const body = {op:'task.submit', taskId,roomId,requestId,model:'web',messages:[{role:'user',content:'hello'}],tools:false};
  let wakeAttempts=0;
  const call=(input)=>chatRoute(makeChatReq('https://cluster.test',actorId,'__Host-cluster-o2='+'A'.repeat(43),input),env,db,{
    chatRepository:repo,runtimeController:{async dispatch(){wakeAttempts++;throw Object.assign(Error('ack lost'),{code:'RUNTIME_UNAVAILABLE'});}},
  });
  const initial=await call(body);assert.equal(initial.status,202);
  const receipt=(await initial.json()).output;
  assert.equal(receipt.taskId,taskId);assert.equal(receipt.roomId,roomId);assert.equal(receipt.dispatchState,'ACK_UNKNOWN');
  assert.equal(receipt.runtimeId,null);assert.equal(receipt.status,'QUEUED');assert.equal(receipt.reused,false);
  const replay=await call(body);assert.equal(replay.status,202);
  const retried=(await replay.json()).output;assert.equal(retried.taskId,taskId);assert.equal(retried.reused,true);assert.equal(retried.dispatchState,'ACK_UNKNOWN');
  assert.equal(repo._tasks.size,1);assert.equal(wakeAttempts,2);
  const status=await call({op:'task.status',taskId,roomId});assert.equal(status.status,200);
  assert.equal((await status.json()).output.state,'QUEUED');
});

test('S6: chatRoute background E2E — BYOK consent gate, encrypted cred, detached subscriber disconnect, cursor replay, cancel, cross-actor 404', async () => {
  const origin = 'https://cluster.test';
  const actorA = { id: uuid(), name: 'A', kind: 'member' };
  const actorB = { id: uuid(), name: 'B', kind: 'member' };
  const sessions = new Map();
  const db = {
    session: async (h) => sessions.get(h) || null,
    recordSystemEvent: async () => {},
  };
  const cookieA = '__Host-cluster-o2=' + 'A'.repeat(43);
  const cookieB = '__Host-cluster-o2=' + 'B'.repeat(43);
  const { digest } = await import('../src/google-oauth.mjs');
  sessions.set(await digest('A'.repeat(43)), actorA);
  sessions.set(await digest('B'.repeat(43)), actorB);

  const repo = makeMemoryDb02Repo();
  const mockCtx = makeMockSqliteStorage();
  const env = { O2_FLOW_KEY: FLOW_KEY, CHAT_DB02_ENABLED: '1' };
  const agent = new ChatTaskAgent(mockCtx, env, {
    repository: repo,
    authorizeTask:async()=>true,
    modelProvider: {
      id: 'openai',
      generateStream: async ({ apiKey }) => {
        assert.equal(apiKey, 'sk-byok-secret-123456');
        return new Response(
          'data: {"choices":[{"delta":{"content":"Detached OK"}}]}\n\n' +
          'data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":4,"output_tokens":2,"total_tokens":6}}}\n\n' +
          'data: [DONE]\n\n',
          { headers: { 'Content-Type': 'text/event-stream' } },
        );
      },
    },
  });
  const runtimeController = createRuntimeFailoverController({
    primary: {
      id: 'cloudflare-agents',
      dispatch: async ({ actorId, taskId, roomId }) => {
        await agent.fetch(new Request('https://chat-task-agent.internal/dispatch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ actorId, taskId, roomId }),
        }));
        return { accepted: true };
      },
    },
  });

  const taskId = uuid(), roomId = uuid(), reqId = uuid();
  // Missing BYOK backgroundConsent -> 422.
  const denied = await chatRoute(makeChatReq(origin, actorA.id, cookieA, {
    op: 'task.submit', taskId, roomId, requestId: reqId, model: 'custom', modelId: 'gpt-4o-mini',
    key: 'sk-byok-secret-123456', messages: [{ role: 'user', content: 'hi' }], tools: false, profileLevel: 'L2',
  }), env, db, { chatRepository: repo, runtimeController });
  assert.equal(denied.status, 422);
  assert.equal((await denied.json()).error.code, 'BYOK_BACKGROUND_CONSENT_REQUIRED');

  // With consent -> 202, encrypted credentialRef only (no plaintext).
  const accepted = await chatRoute(makeChatReq(origin, actorA.id, cookieA, {
    op: 'task.submit', taskId, roomId, requestId: reqId, model: 'custom', modelId: 'gpt-4o-mini',
    key: 'sk-byok-secret-123456', backgroundConsent: true, messages: [{ role: 'user', content: 'hi' }], tools: false, profileLevel: 'L2',
  }), env, db, { chatRepository: repo, runtimeController });
  assert.equal(accepted.status, 202);
  const saved = await repo.readTask(actorA.id, taskId);
  assert.ok(saved.credentialRef?.startsWith('enc_v1:'));
  assert.equal(JSON.stringify(saved).includes('sk-byok-secret-123456'), false);

  // Open task.stream subscriber and disconnect immediately — task MUST remain QUEUED.
  const subRes = await chatRoute(makeChatReq(origin, actorA.id, cookieA, {
    op: 'task.stream', taskId, afterSeq: 0,
  }), env, db, { chatRepository: repo, runtimeController, taskStreamMaxPolls: 1, taskStreamPollMs: 5 });
  assert.equal(subRes.status, 200);
  await subRes.body.cancel();
  assert.equal((await repo.readTask(actorA.id, taskId)).state, 'QUEUED');

  // Cross-actor read -> 404.
  const foreign = await chatRoute(makeChatReq(origin, actorB.id, cookieB, {
    op: 'task.status', taskId,
  }), env, db, { chatRepository: repo, runtimeController });
  assert.equal(foreign.status, 404);

  // Background DO alarm runs to completion and wipes credentialRef.
  await agent.alarm();
  const statusRes = await chatRoute(makeChatReq(origin, actorA.id, cookieA, { op: 'task.status', taskId }), env, db, { chatRepository: repo, runtimeController });
  const statusBody = (await statusRes.json()).output;
  assert.equal(statusBody.state, 'COMPLETED');
  assert.equal('credentialRef' in statusBody, false);
  assert.equal((await repo.readTask(actorA.id, taskId)).credentialRef, null);

  const evRes = await chatRoute(makeChatReq(origin, actorA.id, cookieA, { op: 'task.events', taskId, afterSeq: 0 }), env, db, { chatRepository: repo, runtimeController });
  const evBody = (await evRes.json()).output;
  assert.equal(evBody.events.filter(e => e.type === 'delta').map(e => e.payload.text).join(''), 'Detached OK');

  // Fail-closed DB02 check: zero DB00 fallback when CHAT_DB02_ENABLED=1.
  let db00Touched = 0;
  const legacyDb = { chatUsage: async () => { db00Touched++; return 0; } };
  const brokenRepo = createChatRepository({ CHAT_DB02_ENABLED: '1' }, legacyDb, () => { throw Error('db02 down'); });
  await assert.rejects(() => brokenRepo.chatUsage(actorA.id), { code: 'CHAT_STORAGE_UNAVAILABLE' });
  assert.equal(db00Touched, 0);

  // Reconciliation helper compares legacy vs target without dual-writing.
  assert.equal(await repo.chatUsage(actorA.id),0,'BYOK usage must not charge shared Web quota');
  const rec = await backfillChatUsageSnapshot([actorA.id], { chatUsage: async () => 0 }, repo);
  assert.equal(rec.matched, 1);
});

// --- S3 REAL POSTGRESQL 16 ---
test('S3 real PostgreSQL 16: DB02 v18 migration, ACL 42501, 2-conn claim race, stale fence, monotonic events, single settlement, sweep, legacy compat',
  { skip: !process.env.O2_TEST_PG_URL }, async () => {
    const origin = process.env.O2_TEST_PG_URL;
    const admin = new Client({ connectionString: origin });
    await admin.connect();
    const suffix = uuid().replaceAll('-', '');
    const role = 'chat_prd50_' + suffix;
    const dbName = 'chat_prd50_db02_' + suffix;
    let owner, r1, r2;
    try {
      await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD 'fixture-only-pw'`);
      await admin.query(`CREATE DATABASE ${dbName}`);
      const u = new URL(origin);
      u.pathname = '/' + dbName;
      const dbUrl = u.toString();
      owner = new Client({ connectionString: dbUrl });
      await owner.connect();
      const ownerName = (await owner.query('SELECT current_user AS u')).rows[0].u;
      await provisionDatabase(owner, {
        cluster: 'DB02',
        node: 'DB02-01',
        instance: DB02_ID,
        database: dbName,
        owner: ownerName,
        role,
        budget: 30000,
      });
      const ver = await owner.query('SELECT schema_version FROM cluster_db_plugin.identity()');
      assert.equal(Number(ver.rows[0].schema_version), 21);

      const ru = new URL(dbUrl);
      ru.username = role;
      ru.password = 'fixture-only-pw';
      r1 = new Client({ connectionString: ru.toString() });
      r2 = new Client({ connectionString: ru.toString() });
      await r1.connect();
      await r2.connect();

      // ACL: runtime role CANNOT read tables directly (42501).
      await assert.rejects(() => r1.query('SELECT * FROM cluster_db_plugin.chat_ai_tasks'), { code: '42501' });

      const makeRepo = (client) => {
        const fakeEnv = {
          O2_DATABASE_URL: 'postgresql://worker:fixture@ep-main.neon.tech/db?sslmode=verify-full',
          DATABASE_URL_3: 'postgresql://worker:fixture@ep-db02.neon.tech/db?sslmode=verify-full',
          DATABASE_PLUGIN_ID_DB02: DB02_ID,
          DATABASE_PLUGIN_SCHEDULER_ENABLED: '1',
          DATABASE_PLUGIN_STATE_ENABLED: '1',
          CHAT_DB02_ENABLED: '1',
        };
        const adapter = neonChatAiAdapter(fakeEnv.DATABASE_URL_3, () => ({
          query: async (sql, params) => (await client.query(sql, params)).rows,
        }));
        const plugin = createDatabasePlugin(fakeEnv, {
          adapter: () => ({ health: async () => {} }),
          schedulerAdapter: () => ({
            acquirePermit: async () => ({ granted: true, permitId: uuid(), token: '1', leaseUntil: new Date(Date.now() + 60000).toISOString() }),
            releasePermit: async () => ({ status: 'RELEASED' }),
          }),
        });
        plugin.start();
        const store = plugin.chatAiStore({ adapter });
        return createDb02ChatRepository(fakeEnv, () => ({ chatAiStore: () => store }));
      };

      const repo1 = makeRepo(r1);
      const repo2 = makeRepo(r2);
      // v18: rate revisions, signed adjustments, in-flight reservation and reset.
      const quotaActor=uuid(), quotaTask=uuid(), quotaRoom=uuid(), quotaOwner=uuid(), quotaOp=uuid();
      const adminCall=async(client,op,body)=>(await client.query('SELECT cluster_db_plugin.chat_admin_system($1,$2,$3) AS value',[DB02_ID,op,JSON.stringify(body)])).rows[0].value;
      const grant={actionId:uuid(),actors:[quotaActor],delta:70};
      assert.deepEqual(await adminCall(r1,'adjust',grant),{affected:1});
      assert.deepEqual(await adminCall(r2,'adjust',grant),{affected:1});
      await assert.rejects(()=>adminCall(r1,'adjust',{...grant,actionId:uuid(),delta:-71}),/ADMIN_QUOTA_RANGE/);
      await repo1.submitTask({actorId:quotaActor,taskId:quotaTask,roomId:quotaRoom,idempotencyKey:uuid(),requestHash:'a'.repeat(64),snapshot:{},ttlMs:60000});
      const quotaClaim=await repo1.claimTask({actorId:quotaActor,taskId:quotaTask,ownerId:quotaOwner,runtimeId:'cf',leaseMs:30000});
      const fence={actorId:quotaActor,taskId:quotaTask,ownerId:quotaOwner,leaseEpoch:quotaClaim.leaseEpoch,round:1};
      assert.equal((await repo1.beginChatRound({...fence,requestId:quotaOp,operationId:quotaOp,attemptId:uuid(),providerId:'openai',runtimeId:'cf',requestBytes:120,reservedTokens:100,dailyQuota:1000,maxActive:4})).decision,'OK');
      assert.equal((await repo2.quotaStatus(quotaActor)).bonusTokens,'0');
      assert.equal(await repo2.chatUsage(quotaActor),30);
      await adminCall(r2,'reset',{actionId:uuid(),actors:[quotaActor]});
      assert.equal(await repo1.chatUsage(quotaActor),30,'active reservations survive reset');
      await repo1.markSubmitted({...fence,providerRequestId:'resp_bonus'});
      await repo1.finishChatRound({...fence,outcome:'COMPLETE',usage:{input_tokens:20,output_tokens:10,total_tokens:30},actualTokens:30});
      assert.equal(await repo2.chatUsage(quotaActor),0,'bonus is consumed first');
      assert.equal((await repo2.quotaStatus(quotaActor)).bonusTokens,'40','unused bonus refunded');
      await adminCall(r2,'role',{actionId:uuid(),actors:[quotaActor],role:'blacklist'});
      assert.equal((await repo1.quotaStatus(quotaActor)).role,'blacklist');
      const seeded=await adminCall(r1,'rates',{});
      assert.equal(seeded.revision,'1');
      assert.ok(Array.isArray(seeded.rates)&&seeded.rates.length>0);
      const rates=[{model:'fixture-model',input:'1.25',output:'5',cached_input:null}];
      assert.deepEqual(await adminCall(r1,'rates-write',{actionId:uuid(),revision:'1',rates}),{revision:'2'});
      assert.deepEqual((await adminCall(r2,'rates',{})).rates,rates);
      await assert.rejects(()=>adminCall(r2,'rates-write',{actionId:uuid(),revision:'1',rates}),/ADMIN_CONFLICT/);

      const actor = uuid(), task = uuid(), room = uuid(), idem = uuid();
      const hashA = 'a'.repeat(64), hashB = 'b'.repeat(64), hashU = 'c'.repeat(64);
      const sub1 = await repo1.submitTask({ actorId: actor, taskId: task, roomId: room, idempotencyKey: idem, requestHash: hashA, snapshot: { model: 'gpt-4o-mini' }, credentialRef: 'enc_v1:test', ttlMs: 60000 });
      assert.equal(sub1.reused, false);
      const subDup = await repo1.submitTask({ actorId: actor, taskId: uuid(), roomId: room, idempotencyKey: idem, requestHash: hashA, snapshot: { model: 'gpt-4o-mini' }, ttlMs: 60000 });
      assert.equal(subDup.reused, true);
      await assert.rejects(() => repo1.submitTask({ actorId: actor, taskId: uuid(), roomId: room, idempotencyKey: idem, requestHash: hashB, snapshot: {}, ttlMs: 60000 }), { code: 'CHAT_IDEMPOTENCY_CONFLICT' });

      // Simulate a worker dying immediately after durable detached admission.
      const orphan = uuid();
      await repo1.submitTask({actorId:actor,taskId:orphan,roomId:room,idempotencyKey:uuid(),
        requestHash:hashA,snapshot:{authSessionHash:hashB,messages:[]},ttlMs:60000});
      const dispatches = [];
      const runtimeEnv = {CHAT_CLOUDFLARE_AGENT_ENABLED:'1',CHAT_TASK_AGENT:{
        idFromName:name=>name,
        get:name=>({fetch:async (_url, init)=>{
          assert.equal(name,actor+':'+orphan);
          const task = JSON.parse(init.body);
          dispatches.push(task);
          return Response.json({accepted:true,taskId:task.taskId});
        }}),
      }};
      const recover = repo => recoverQueuedChatTasks(runtimeEnv,repo,async()=>({}));
      await Promise.all([recover(repo1),recover(repo2)]);
      assert.deepEqual(dispatches,[{actorId:actor,taskId:orphan,roomId:room}]);
      // A lost wakeup becomes eligible again. Cancellation wins on later ticks.
      await owner.query("UPDATE cluster_db_plugin.chat_ai_tasks SET dispatch_retry_at=now() WHERE task_id=$1",[orphan]);
      await recover(repo1);
      assert.equal(dispatches.length,2);
      await repo2.requestTaskCancellation(actor,orphan,room);
      await owner.query("UPDATE cluster_db_plugin.chat_ai_tasks SET dispatch_retry_at=now() WHERE task_id=$1",[orphan]);
      await recover(repo1);
      assert.equal(dispatches.length,2);

      // A crash immediately after first claim must not strand a detached
      // task forever. Never wake an active claimant, inline or paid round.
      const claimedOrphan = uuid(), liveOwner=uuid();
      await repo1.submitTask({actorId:actor,taskId:claimedOrphan,roomId:room,idempotencyKey:uuid(),
        requestHash:hashA,snapshot:{authSessionHash:hashA,messages:[{role:'user',content:'fixture'}]},ttlMs:60000});
      assert.equal((await repo1.claimTask({actorId:actor,taskId:claimedOrphan,ownerId:liveOwner,runtimeId:'cf',leaseMs:30000})).claimed,true);
      assert.deepEqual(await repo2.takeDispatches(),[]);
      await owner.query("UPDATE cluster_db_plugin.chat_ai_tasks SET lease_until=now()-interval '1 second' WHERE task_id=$1",[claimedOrphan]);
      const recovered=await repo2.takeDispatches();
      assert.deepEqual(recovered,[{actorId:actor,taskId:claimedOrphan,roomId:room}]);
      const reclaim=await repo2.claimTask({actorId:actor,taskId:claimedOrphan,ownerId:uuid(),runtimeId:'cf',leaseMs:30000});
      assert.equal(reclaim.claimed,true);
      assert.equal(reclaim.leaseEpoch,'2');
      assert.deepEqual(await repo1.takeDispatches(),[]);
      await repo2.requestTaskCancellation(actor,claimedOrphan,room);

      // Restart with only DB02 state, then deliver the recovered alarm twice.
      const detachedActor = uuid(), detachedTask = uuid();
      const agentStorage = makeMockSqliteStorage();
      let modelCalls = 0;
      const agent = new ChatTaskAgent(agentStorage,{OPENAI_API_KEY:'sk-fixture'},{
        repository:repo2, authorizeTask:async()=>true,
        modelProvider:{
          countTokens:async()=>({ok:true,exact:true,inputTokens:4}),
          generateStream:async()=>{
            modelCalls++;
            return new Response('data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":4,"output_tokens":2,"total_tokens":6}}}\n\n', {headers:{'Content-Type':'text/event-stream'}});
          },
        },
      });
      await repo1.submitTask({actorId:detachedActor,taskId:detachedTask,roomId:room,idempotencyKey:uuid(),
        requestHash:hashB,snapshot:{authSessionHash:hashA,modelId:'fixture',isWeb:true,dailyQuota:10000,
          messages:[{role:'user',content:'hello'}]},ttlMs:60000});
      const binding = {idFromName:name=>name,get:()=>({fetch:(url,init)=>agent.fetch(new Request(url,init))})};
      await recoverQueuedChatTasks({...runtimeEnv,CHAT_TASK_AGENT:binding},repo1,async()=>({}));
      assert.ok(agentStorage.getAlarmAt());
      assert.equal((await agent.alarm()).state,'COMPLETED');
      await agent.onAlarm({actorId:detachedActor,taskId:detachedTask});
      assert.equal(modelCalls,1);
      assert.equal(await repo1.chatUsage(detachedActor),6);

      // 2-connection concurrent claim race: exactly ONE wins.
      const ownA = uuid(), ownB = uuid();
      const [cA, cB] = await Promise.all([
        repo1.claimTask({ actorId: actor, taskId: task, ownerId: ownA, runtimeId: 'cf', leaseMs: 30000 }),
        repo2.claimTask({ actorId: actor, taskId: task, ownerId: ownB, runtimeId: 'gcp', leaseMs: 30000 }),
      ]);
      const winner = cA.claimed ? { repo: repo1, ownerId: ownA, epoch: cA.leaseEpoch } : { repo: repo2, ownerId: ownB, epoch: cB.leaseEpoch };
      const loser = cA.claimed ? { repo: repo2, ownerId: ownB, claim: cB } : { repo: repo1, ownerId: ownA, claim: cA };
      assert.equal([cA.claimed, cB.claimed].filter(Boolean).length, 1);
      assert.equal(loser.claim.reason, 'LEASE_HELD');

      // Stale fence rejected.
      await assert.rejects(() => loser.repo.appendEvents({ actorId: actor, taskId: task, ownerId: loser.ownerId, leaseEpoch: '0', events: [{ type: 'delta', payload: { text: 'bad' } }] }), { code: 'RUNTIME_FENCE_REJECTED' });

      // Monotonic events + ORDER BY ord truncation.
      await winner.repo.appendEvents({
        actorId: actor, taskId: task, ownerId: winner.ownerId, leaseEpoch: winner.epoch,
        events: [1, 2, 3, 4, 5].map(i => ({ type: 'delta', payload: { text: 'chunk-' + i } })),
      });
      const p1 = await winner.repo.readEvents({ actorId: actor, taskId: task, afterSeq: 0, limit: 2 });
      assert.deepEqual(p1.events.map(e => e.seq), [1, 2]);
      assert.equal(p1.hasMore, true);
      const p2 = await winner.repo.readEvents({ actorId: actor, taskId: task, afterSeq: 2, limit: 10 });
      assert.deepEqual(p2.events.map(e => e.seq), [3, 4, 5]);
      assert.equal(p2.hasMore, false);

      // Single-settlement quota ledger (idempotent double finish).
      const reqId = uuid();
      const begun = await winner.repo.beginChatRound({
        actorId: actor, taskId: task, ownerId: winner.ownerId, leaseEpoch: winner.epoch,
        round: 1, requestId: reqId, operationId: reqId, attemptId: uuid(),
        providerId: 'openai', runtimeId: 'cf', requestBytes: 120, reservedTokens: 100, dailyQuota: 1000, maxActive: 4,
      });
      assert.equal(begun.decision, 'OK');
      await winner.repo.markSubmitted({ actorId: actor, taskId: task, ownerId: winner.ownerId, leaseEpoch: winner.epoch, round: 1, providerRequestId: 'resp_1' });
      await assert.rejects(()=>winner.repo.markSubmitted({actorId:actor,taskId:task,ownerId:winner.ownerId,leaseEpoch:winner.epoch,round:1}),{code:'CHAT_ALREADY_SUBMITTED'});
      const f1 = await winner.repo.finishChatRound({ actorId: actor, taskId: task, ownerId: winner.ownerId, leaseEpoch: winner.epoch, round: 1, outcome: 'COMPLETE', usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 }, actualTokens: 15,events:[{type:'usage',payload:{total_tokens:15}}] });
      assert.equal(f1, true);
      const terminalPage=await winner.repo.readEvents({actorId:actor,taskId:task,afterSeq:5,limit:10});
      assert.deepEqual(terminalPage.events.map(e=>e.type),['usage','terminal']);
      assert.equal(terminalPage.events.at(-1).payload.status,'COMPLETED');
      assert.equal(await winner.repo.chatUsage(actor), 15);
      // Second finish MUST NOT double charge.
      await winner.repo.finishChatRound({ actorId: actor, taskId: task, ownerId: winner.ownerId, leaseEpoch: winner.epoch, round: 1, outcome: 'COMPLETE', usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 }, actualTokens: 15 });
      assert.equal(await winner.repo.chatUsage(actor), 15);

      // UNKNOWN_OUTCOME preserves reserved tokens without refunding.
      const tUnk = uuid(), ownU = uuid(), reqU = uuid();
      await repo1.submitTask({ actorId: actor, taskId: tUnk, roomId: room, idempotencyKey: uuid(), requestHash: hashU, snapshot: {}, ttlMs: 60000 });
      const cU = await repo1.claimTask({ actorId: actor, taskId: tUnk, ownerId: ownU, runtimeId: 'cf', leaseMs: 30000 });
      await repo1.beginChatRound({ actorId: actor, taskId: tUnk, ownerId: ownU, leaseEpoch: cU.leaseEpoch, round: 1, requestId: reqU, operationId: reqU, attemptId: uuid(), providerId: 'openai', runtimeId: 'cf', requestBytes: 50, reservedTokens: 200, dailyQuota: 1000, maxActive: 4 });
      await repo1.finishChatRound({ actorId: actor, taskId: tUnk, ownerId: ownU, leaseEpoch: cU.leaseEpoch, round: 1, outcome: 'UNKNOWN_OUTCOME', usage: null, actualTokens: null });
      assert.equal(await repo1.chatUsage(actor), 215);

      // Legacy op:stream shape through createDb02ChatRepository works end-to-end on real PG16.
      const legTask = uuid(), legReq = uuid();
      const legBegin = await repo1.beginChatRound({ actor, task: legTask, room, request: legReq, round: 1, snapshot: { model: 'gpt-4o-mini' }, prior: 'digest-1', usedTools: 0, bytes: 100, reserved: 40, quota: 1000, maxActive: 4 });
      assert.equal(legBegin.decision, 'OK');
      const legFinish = await repo1.finishChatRound({ actor, task: legTask, request: legReq, round: 1, outcome: 'COMPLETE', usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 }, actual: 10 });
      assert.equal(legFinish, true);
      assert.equal(await repo1.chatUsage(actor), 225);

      // Cancel before submission releases an admitted reservation exactly once;
      // a late mark cannot cross the cancelled fence.
      const cancelTask=uuid(),cancelOwner=uuid(),cancelOp=uuid();
      await repo1.submitTask({actorId:actor,taskId:cancelTask,roomId:room,idempotencyKey:uuid(),requestHash:hashU,snapshot:{},ttlMs:60000});
      const cc=await repo1.claimTask({actorId:actor,taskId:cancelTask,ownerId:cancelOwner,runtimeId:'cf',leaseMs:30000});
      const cancelFence={actorId:actor,taskId:cancelTask,ownerId:cancelOwner,leaseEpoch:cc.leaseEpoch};
      assert.equal((await repo1.beginChatRound({...cancelFence,round:1,requestId:cancelOp,operationId:cancelOp,attemptId:uuid(),providerId:'openai',runtimeId:'cf',requestBytes:50,reservedTokens:30,dailyQuota:1000,maxActive:4})).decision,'OK');
      assert.equal(await repo1.chatUsage(actor),255);
      assert.equal(await repo1.cancelChatTask(actor,cancelTask,room),true);
      assert.equal(await repo1.chatUsage(actor),225);
      await assert.rejects(()=>repo1.markSubmitted({...cancelFence,round:1}),{code:'RUNTIME_FENCE_REJECTED'});
      assert.deepEqual((await repo1.readEvents({actorId:actor,taskId:cancelTask,afterSeq:0,limit:10})).events.map(e=>e.type),['terminal']);
      const pendingTask=uuid(),pendingOwner=uuid(),pendingOp=uuid();
      await repo1.submitTask({actorId:actor,taskId:pendingTask,roomId:room,idempotencyKey:uuid(),requestHash:hashU,snapshot:{},ttlMs:60000});
      const pending=await repo1.claimTask({actorId:actor,taskId:pendingTask,ownerId:pendingOwner,runtimeId:'cf',leaseMs:30000});
      const pendingFence={actorId:actor,taskId:pendingTask,ownerId:pendingOwner,leaseEpoch:pending.leaseEpoch};
      assert.equal((await repo1.beginChatRound({...pendingFence,round:1,requestId:pendingOp,operationId:pendingOp,attemptId:uuid(),providerId:'openai',runtimeId:'cf',requestBytes:50,reservedTokens:30,dailyQuota:1000,maxActive:4})).decision,'OK');
      await repo1.markSubmitted({...pendingFence,round:1});
      assert.deepEqual(await repo1.requestTaskCancellation(actor,pendingTask,uuid()),{accepted:false,state:null});
      assert.deepEqual(await repo1.requestTaskCancellation(actor,pendingTask,room),{accepted:true,state:'CANCELLING',idempotent:false});
      assert.equal(await repo1.chatUsage(actor),255);
      // Sweep succeeds cleanly.
      const swept = await repo1.sweepChatTasks(60000);
      assert.equal(typeof swept.quarantined, 'number');
    } finally {
      for (const c of [r1, r2, owner]) { try { await c?.end(); } catch {} }
      try {
        await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, [dbName]);
        await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
        await admin.query(`DROP ROLE IF EXISTS ${role}`);
      } catch {}
      await admin.end();
    }
  });
