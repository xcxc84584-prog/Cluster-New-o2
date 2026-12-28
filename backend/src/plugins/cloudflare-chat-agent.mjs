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
import { extractExactUsage, computeReservationBudget, validateSettledUsage } from './ai-metering.mjs';
import { CHAT_POLICY } from '../../../modules/core/ai-profile.mjs';
import { storeFor } from '../google-store.mjs';
import {readAccountQuota} from './admin-system.mjs';
import { createDb02ChatRepository } from './chat-repository.mjs';
import { createOpenAiResponsesAdapter, classifyProviderHttpError, classifyTerminalFailure } from './ai-model-provider.mjs';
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
    if(this.activeControllers.has(taskId))return jsonRes({accepted:true,runtimeId:this.runtimeId,taskId,reused:true},202);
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
    const target=explicitTarget||this.#nextPendingTask();
    if(!target)return {processed:0};
    const {actorId,taskId}=target;
    if(this.activeControllers.has(taskId))return {processed:0,reason:'ACTIVE'};
    const repository=this.deps.repository||(this.env?.CHAT_DB02_ENABLED==='1'?createDb02ChatRepository(this.env):null);
    const provider=this.deps.modelProvider||createOpenAiResponsesAdapter({env:this.env});
    const now=this.deps.now||Date.now;
    if(!repository||!provider)throw Object.assign(Error('RUNTIME_MISCONFIGURED'),{code:'RUNTIME_MISCONFIGURED'});
    const ownerId=this.deps.ownerId||crypto.randomUUID();
    // One text-only round is bounded by the model hard maximum (10 minutes).
    // A 15-minute DB02 fence covers the bounded round plus cleanup, unlike the
    // former 60s lease that could expire during a perfectly healthy stream.
    const claim=await repository.claimTask({actorId,taskId,ownerId,runtimeId:this.runtimeId,leaseMs:900000});
    if(!claim?.claimed){
      if(['TERMINAL','EXPIRED','UNKNOWN_OUTCOME','NOT_FOUND'].includes(claim?.reason))this.#purgeLocalTask(taskId);
      else if(typeof this.ctx?.storage?.setAlarm==='function')await this.ctx.storage.setAlarm(now()+60000);
      return {processed:0,reason:claim?.reason||'UNCLAIMED'};
    }
    const leaseEpoch=String(claim.leaseEpoch),task=claim.task,snap=task.snapshot||{};
    const round=Math.max(1,(Number(task?.rounds)||0)+1);
    const operationId=crypto.randomUUID(),requestId=crypto.randomUUID(),attemptId=crypto.randomUUID();
    const ac=new AbortController();this.activeControllers.set(taskId,ac);
    this.#saveLocalTask({taskId,actorId,roomId:task.roomId,state:'RUNNING',leaseEpoch,ownerId,submissionState:'NOT_SUBMITTED',attemptId,now:now()});
    const fence={actorId,taskId,ownerId,leaseEpoch};
    const batchSize=Math.max(1,Math.min(64,Number(this.deps.eventBatchSize||snap.eventBatchSize)||8));
    let buffer=[],bufferBytes=0,admitted=false,submitted=false,actual=null,usage=null,settlementStarted=false;
    const append=(type,payload)=>{const ev={type,payload};buffer.push(ev);bufferBytes+=new TextEncoder().encode(JSON.stringify(ev)).byteLength;};
    const notify=()=>this.#broadcast({type:'events_available',taskId});
    const flush=async()=>{
      while(buffer.length){
        const chunk=buffer.splice(0,batchSize);
        await repository.appendEvents({...fence,events:chunk});
        notify();
      }
      bufferBytes=0;
    };
    const finalize=async(outcome,code=null)=>{
      settlementStarted=true;
      if(code)append('error',normalizeAiError(code,{submissionState:submitted?SUBMISSION_STATES.UNKNOWN:SUBMISSION_STATES.NOT_SUBMITTED}));
      // Only trailing events enter the atomic finish RPC. Earlier deltas
      // are flushed in bounded batches; SQL itself derives terminal status.
      while(buffer.length>batchSize){
        const chunk=buffer.splice(0,batchSize);await repository.appendEvents({...fence,events:chunk});
      }
      if(admitted){
        const done=await repository.finishChatRound({...fence,round,outcome,usage,actualTokens:actual,errorCode:code,events:buffer});
        if(done!==true)throw Object.assign(Error('CHAT_STORAGE_UNAVAILABLE'),{code:'CHAT_STORAGE_UNAVAILABLE'});
      }else{
        // No paid inference and no reservation exists. Publish diagnostic
        // before transition, as terminal transition invalidates the fence.
        await flush();
        await repository.transitionTask({...fence,toState:outcome==='COMPLETE'?'COMPLETED':outcome,errorCode:code});
      }
      buffer=[];bufferBytes=0;notify();this.#purgeLocalTask(taskId);
      return {processed:1,state:outcome==='COMPLETE'?'COMPLETED':outcome,...(code?{errorCode:code}:{})};
    };
    const error=(code)=>Object.assign(Error(code),{code});
    const authorize=async()=>{
      if(typeof this.deps.authorizeTask==='function')return this.deps.authorizeTask({actorId,taskId,snapshot:snap});
      if(typeof snap.authSessionHash!=='string'||!(/^[a-f0-9]{64}$/).test(snap.authSessionHash))return false;
      return (await storeFor(this.env).session(snap.authSessionHash))?.id===actorId;
    };
    try{
      if(task.submissionState==='SUBMITTED'||task.submissionState==='UNKNOWN')return await finalize('UNKNOWN_OUTCOME','FAILOVER_BLOCKED_UNKNOWN_OUTCOME');
      if(round!==1||snap.tools||!Array.isArray(snap.messages)||!snap.messages.length||snap.messages.some(m=>!['user','assistant'].includes(m?.role)||typeof m.content!=='string'))return await finalize('FAILED','CHAT_FOREGROUND_REQUIRED');
      if(!await authorize())return await finalize('FAILED','AUTH_REQUIRED');
      const apiKey=snap.isWeb===true?(this.env.OPENAI_API_KEY||this.env.O2_CHAT_WEB_KEY||null):
        claim.credentialRef?(typeof this.deps.decryptCredential==='function'?await this.deps.decryptCredential(claim.credentialRef,{actorId,taskId}):await openTaskCredential(this.env,claim.credentialRef,{actorId,taskId})):null;
      if(!apiKey)return await finalize('FAILED','API_KEY_REQUIRED');
      const maxMs=Math.min(CHAT_POLICY.maxModelMs,Number(snap.effectiveLimits?.modelMs)||CHAT_POLICY.maxModelMs);
      const expires=Date.parse(task.expiresAt);const remaining=Number.isFinite(expires)?expires-now():maxMs;
      if(remaining<=0)return await finalize('FAILED','AI_TASK_TIMEOUT');
      const signal=AbortSignal.any([ac.signal,AbortSignal.timeout(Math.max(1,Math.min(maxMs,remaining)))]);
      const payload={model:snap.modelId,input:snap.messages,store:false,max_output_tokens:Math.min(CHAT_POLICY.unverifiedOutputCap,Math.max(1,Number(snap.effectiveLimits?.maxOutputTokens)||1024))};
      let reserved=0,quota=null;
      if(snap.isWeb===true){
        quota=Number(snap.dailyQuota);
        if(!Number.isSafeInteger(quota)||quota<1||typeof provider.countTokens!=='function')return await finalize('FAILED','MODEL_TOKEN_COUNT_UNAVAILABLE');
        const account=await readAccountQuota(repository,{id:actorId,kind:snap.accountKind},{guestDailyTokenLimit:snap.quotaDefaults?.guestDailyTokenLimit??quota,memberDailyTokenLimit:snap.quotaDefaults?.memberDailyTokenLimit??quota},signal);
        if(account.role==='blacklist')return await finalize('FAILED','ACCESS_DENIED');
        quota=account.limit;
        const counted=await provider.countTokens({apiKey,payload:{model:payload.model,input:payload.input},signal});
        if(counted?.ok!==true||counted.exact!==true)return await finalize('FAILED',counted?.code||'MODEL_TOKEN_COUNT_UNAVAILABLE');
        const budget=computeReservationBudget({exactInputTokens:counted.inputTokens,maxOutputTokens:payload.max_output_tokens,remainingQuota:account.available});
        if(!budget.ok)return await finalize('FAILED',budget.code);
        reserved=budget.reservedTokens;payload.max_output_tokens=budget.outputLimit;
      }
      signal.throwIfAborted();
      const receipt=await repository.beginChatRound({...fence,round,requestId,operationId,attemptId,providerId:provider.id||'openai',runtimeId:this.runtimeId,requestBytes:new TextEncoder().encode(JSON.stringify(payload)).byteLength,reservedTokens:reserved,dailyQuota:quota||0,maxActive:Math.min(CHAT_POLICY.taskActivePerActor,Number(snap.effectiveLimits?.maxActiveTasks)||CHAT_POLICY.taskActivePerActor)});
      if(receipt?.decision!=='OK')return await finalize('FAILED',receipt?.decision||'AI_TASK_BUSY');
      admitted=true;
      if(!await authorize()){actual=0;return await finalize('FAILED','AUTH_REQUIRED');}
      signal.throwIfAborted();
      // A mark may have committed even when the ACK was lost. From this
      // point on use unknown-outcome settlement unless exact receipt exists.
      submitted=true;
      const marked=await repository.markSubmitted({...fence,round,providerRequestId:null},signal);
      if(marked?.ok!==true)throw error('CHAT_STORAGE_UNAVAILABLE');
      signal.throwIfAborted();
      this.#saveLocalTask({taskId,actorId,roomId:task.roomId,state:'RUNNING',leaseEpoch,ownerId,submissionState:'SUBMITTED',attemptId,now:now()});
      const response=await provider.generateStream({apiKey,payload,signal,idempotencyKey:operationId});
      if(!response?.ok||!response.body){
        await response?.body?.cancel?.().catch(()=>{});
        const norm=classifyProviderHttpError(response?.status||503);
        actual=response?.status>=400&&response.status<500&&response.status!==408?0:null;
        return await finalize(actual===null?'UNKNOWN_OUTCOME':'FAILED',norm.code);
      }
      if(!response.headers?.get('content-type')?.includes('text/event-stream')){await response.body.cancel().catch(()=>{});return await finalize('UNKNOWN_OUTCOME','MODEL_RESPONSE_INVALID');}
      let terminal=null,received=0,lastFlush=now();
      const decoder=createSseEventDecoder({onEvent:ev=>{
        if(terminal)throw error('STREAM_DUPLICATE_TERMINAL');
        const delta=ev?.choices?.[0]?.delta?.content??(ev?.type==='response.output_text.delta'?ev.delta:null);
        if(typeof delta==='string'&&delta){
          // Keep each JSON payload below the DB's 64 KiB event constraint,
          // even for escaped control characters and multibyte UTF-8.
          let chunk='';for(const cp of delta){chunk+=cp;if(chunk.length>=8192){append('delta',{text:chunk,round});chunk='';}}
          if(chunk)append('delta',{text:chunk,round});
        }
        if(['response.completed','response.failed','response.incomplete'].includes(ev?.type))terminal=ev;
        if(ev?.type==='response.output_item.added'&&ev?.item?.type==='function_call')throw error('CHAT_FOREGROUND_REQUIRED');
      }});
      const reader=response.body.getReader();
      try{
        while(true){
          signal.throwIfAborted();const {done,value}=await reader.read();if(done)break;
          received+=value.byteLength;if(received>CHAT_POLICY.maxProviderStreamBytes)throw error('AI_STREAM_LIMIT');
          decoder.push(value);
          if(buffer.length>=batchSize||bufferBytes>=32768||now()-lastFlush>=Math.max(50,Number(snap.streamFlushIntervalMs)||250)){await flush();lastFlush=now();}
        }
        decoder.finish({requireDone:false});
      }finally{try{await reader.cancel();}catch{}try{reader.releaseLock();}catch{}}
      if(!terminal)return await finalize('UNKNOWN_OUTCOME','STREAM_INTERRUPTED');
      usage=extractExactUsage(terminal.response?.usage,received);
      actual=snap.isWeb===true?(usage.consistent?usage.total_tokens:null):0;
      if(usage.consistent)append('usage',usage);
      if(terminal.type!=='response.completed'||terminal.response?.status!=='completed'){
        const classified=classifyTerminalFailure({terminal,usage});
        return await finalize(actual===null?'UNKNOWN_OUTCOME':'FAILED',classified.code);
      }
      if(terminal.response?.output?.some(x=>x.type==='function_call'))return await finalize(actual===null?'UNKNOWN_OUTCOME':'FAILED','CHAT_FOREGROUND_REQUIRED');
      const validation=validateSettledUsage({usage,reservedTokens:reserved,isWeb:snap.isWeb===true});
      if(!validation.ok)return await finalize(validation.outcome,validation.code);
      if(usage.output_tokens!==null&&usage.output_tokens>payload.max_output_tokens)return await finalize('FAILED','AI_PROFILE_BUDGET_EXCEEDED');
      actual=validation.actual;
      return await finalize('COMPLETE');
    }catch(err){
      const code=ac.signal.aborted?'CANCELLED':(typeof err?.code==='string'?err.code:'UNKNOWN_OUTCOME');
      // Never replay a submitted model. If settlement ACK is ambiguous retain
      // the local wake; DB02 claim/sweep will fence the old attempt.
      if(!settlementStarted){
        try{
          if(!submitted)actual=0;
          return await finalize(submitted?'UNKNOWN_OUTCOME':ac.signal.aborted?'CANCELLED':'FAILED',code);
        }catch{}
      }
      if(typeof this.ctx?.storage?.setAlarm==='function')await this.ctx.storage.setAlarm(now()+60000);
      return {processed:1,state:'UNKNOWN_OUTCOME',errorCode:'CHAT_STORAGE_UNAVAILABLE'};
    }finally{this.activeControllers.delete(taskId);}
  }
}
