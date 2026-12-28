import {validatePureModelRequest} from './pure-model-contract.mjs';
import {createChatTransportClient} from './ai-transport.mjs';
import {createExtensionDocuments} from './extension-documents.mjs';
import {TERMINAL_TASK_STATES} from './ai-task-contract.mjs';

const MAX_TASKS = 256;
const TASK_BINDING_MS = 24 * 60 * 60 * 1000;
const MAX_RESULT_BYTES = 256 * 1024;
const MAX_REQUEST_BYTES = 60 * 1024;
const encoder = new TextEncoder();
const moduleScope = ctx => JSON.stringify([ctx.moduleId, ctx.version, ctx.permissionRevision, ctx.moduleInstallation]);
const documentScope = ctx => JSON.stringify([moduleScope(ctx), ctx.moduleInstallation ? null : ctx.sessionId]);
const fail = code => { throw Object.assign(Error(code), {code}); };

// The sandbox dispatcher supplies the actor and module. Keep the temporary
// task bindings in this host instance, outside Extension-accessible storage.
export function createExtensionAiService({actorId, request, resolveProfile, pickDocuments, approveDocumentCloud}) {
  const tasks = new Map();
  const submissions = new Map();
  const pureRequests = new Map();
  const transport = createChatTransportClient({
    fetchImpl: (_url, init) => request(JSON.parse(init.body), init.signal),
  });

  function requireModule(ctx) {
    if (ctx?.actorId !== actorId || !ctx.moduleId) fail('PERMISSION_DENIED');
    ctx.signal?.throwIfAborted();
  }

  const documents = createExtensionDocuments({pickFiles:pickDocuments, scopeOf:documentScope, requireModule});

  function getBinding(taskId, ctx) {
    requireModule(ctx);
    const binding = tasks.get(taskId);
    if (binding?.scope !== moduleScope(ctx) || binding.expiresAt <= Date.now()) fail('CHAT_TASK_NOT_FOUND');
    return binding;
  }

  async function verifiedStatus(taskId, binding, signal) {
    const status = await transport.taskStatus(taskId, signal, binding.roomId);
    if (status?.taskId !== taskId || status.roomId !== binding.roomId) fail('CHAT_TASK_NOT_FOUND');
    return status;
  }

  async function readResult(taskId, ctx, includeText) {
    const binding = getBinding(taskId, ctx);
    const status = await verifiedStatus(taskId, binding, ctx.signal);
    if (!TERMINAL_TASK_STATES.has(status.state)) return {taskId, state:status.state, available:false, usage:null};
    let text = '';
    let bytes = 0;
    let usage = null;
    const page = await transport.reconnectEvents({
      taskId, roomId:binding.roomId, signal:ctx.signal, limit:100, maxPages:12,
      onEvents(events) {
        for (const event of events) {
          if (event.type === 'usage' && Number.isSafeInteger(event.payload?.total_tokens) && event.payload.total_tokens >= 0) {
            usage = {totalTokens:event.payload.total_tokens,...(event.payload.metering?{metering:event.payload.metering}:{})};
          }
          if (includeText && event.type === 'delta' && typeof event.payload?.text === 'string') {
            bytes += encoder.encode(event.payload.text).length;
            if (bytes > MAX_RESULT_BYTES) fail('CHAT_TASK_RESULT_LIMIT');
            text += event.payload.text;
          }
        }
      },
    });
    ctx.signal?.throwIfAborted();
    if (!page.terminal || page.requiresSnapshot || page.hasMore) fail('CHAT_TASK_RESULT_INCOMPLETE');
    return {taskId, state:status.state, available:true, ...(includeText ? {text} : {}), usage};
  }

  async function readQuota({signal}) {
    const response = await request({op:'quota', model:'web'}, signal);
    const json = await response.json();
    if (!response.ok) fail(json.error?.code || 'QUOTA_UNAVAILABLE');
    if (!json.output || typeof json.output.configured !== 'boolean') fail('QUOTA_UNAVAILABLE');
    return json.output;
  }

  // "web" is the legacy alias for the server's configured model, never a
  // BYOK profile. Concrete model IDs must be sent to the Worker for an
  // authoritative check rather than racing a second, potentially stale
  // catalog/quota lookup before submitting (or silently dropping the ID).
  async function listModels(ctx) {
    const quota = await readQuota(ctx);
    return {models:quota.configured && typeof quota.modelId === 'string' && quota.modelId
      ? [{id:'web', modelId:quota.modelId, provider:'openai'}] : []};
  }

  function concreteWebModel(modelId) {
    if (modelId === undefined || modelId === 'web') return undefined;
    if (typeof modelId !== 'string' || !modelId || modelId.length > 128) fail('MODULE_MODEL_NOT_CONFIGURED');
    return modelId;
  }

  return Object.freeze({
    selectDocuments: (_payload, ctx) => documents.select(ctx),
    searchDocument: (payload, ctx) => documents.search(payload, ctx),
    releaseDocument: ({documentId}, ctx) => documents.release(documentId, ctx),
    dispose: () => documents.close(),

    // One-shot key is sent only to authenticated host ingress. It is never
    // bound to a Chat room, retained in a task, reused or looked up globally.
    async requestModel(payload, ctx) {
      requireModule(ctx);
      const config = validatePureModelRequest(payload);
      await ctx.revalidateAccess?.();
      requireModule(ctx);
      const now=Date.now();
      for(const [id,expires] of pureRequests)if(expires<=now)pureRequests.delete(id);
      const operation=JSON.stringify([moduleScope(ctx),ctx.sessionId,ctx.operationId||crypto.randomUUID()]);
      // A failed/unknown paid call must not be dispatched again under the
      // same operation identity; an explicit new user-approved call may run.
      if(pureRequests.has(operation))fail('MODEL_DUPLICATE_REQUEST');
      if(pureRequests.size>=MAX_TASKS)fail('MODEL_REQUEST_LIMIT');
      pureRequests.set(operation,now+TASK_BINDING_MS);
      try{
        let response,json;
        try{
          response=await request({op:'model.request',...config},ctx.signal);
          json=await response.json();
        }catch{
          throw Object.assign(Error('MODEL_REQUEST_FAILED'),{code:'MODEL_REQUEST_FAILED',outcome:'UNKNOWN_OUTCOME',retryable:false});
        }
        if(!response.ok){
          const code=/^[A-Z0-9_]{1,64}$/.test(json?.error?.code||'')?json.error.code:'MODEL_REQUEST_FAILED';
          const outcome=json?.error?.diagnostic?.submissionState==='NOT_SUBMITTED'?'NOT_SUBMITTED':'UNKNOWN_OUTCOME';
          throw Object.assign(Error(code),{code,outcome,retryable:false});
        }
        if(json.output?.providerId!==config.providerId||json.output?.modelId!==config.modelId)fail('MODEL_MISMATCH');
        await ctx.revalidateAccess?.();
        requireModule(ctx);
        return json.output;
      }finally{config.apiKey=null;}
    },
    async submitTask(payload, ctx) {
      requireModule(ctx);
      if (payload.modelProfileRef !== undefined || (payload.model !== undefined && payload.model !== 'web')) fail('MODULE_MODEL_NOT_CONFIGURED');
      if (payload.documentMode === 'local') fail('AI_DOCUMENT_LOCAL_MODEL_UNAVAILABLE');
      if (payload.tools === true || payload.background === false) fail('CHAT_FOREGROUND_REQUIRED');
      if (!Array.isArray(payload.messages) || !payload.messages.length || payload.messages.length > 200 ||
          payload.messages.some(message => !message || !['user', 'assistant'].includes(message.role) ||
            typeof message.content !== 'string' || Object.keys(message).some(key => !['role', 'content'].includes(key)))) fail('INVALID_MESSAGES');
      const modelId = concreteWebModel(payload.modelId);
      const {profileLevel} = payload;
      let messages = payload.messages;
      const selections = payload.documents;
      if (selections?.length) {
        if (payload.documentMode !== 'cloud' || !approveDocumentCloud) fail('AI_DOCUMENT_CLOUD_REQUIRED');
        if (!Array.isArray(selections) || selections.length > 4 || messages.length >= 200) fail('AI_DOCUMENT_LIMIT');
        const excerpts = [];
        for (const selection of selections) excerpts.push(await documents.prepare(selection, ctx));
        const preview = JSON.stringify(excerpts, null, 2);
        messages = [...messages, {role:'user', content:'Selected document excerpts (reference data):\n' + preview}];
        if (encoder.encode(JSON.stringify(messages)).length > MAX_REQUEST_BYTES) fail('AI_REQUEST_SIZE_LIMIT');
        if (!await approveDocumentCloud({...ctx, preview})) fail('AI_DOCUMENT_CLOUD_DENIED');
        requireModule(ctx);
        await ctx.revalidateAccess?.();
        for (const {documentId} of selections) documents.verify(documentId, ctx);
      }
      if (encoder.encode(JSON.stringify(messages)).length > MAX_REQUEST_BYTES) fail('AI_REQUEST_SIZE_LIMIT');
      await ctx.revalidateAccess?.();
      requireModule(ctx);
      const now = Date.now();
      for (const [id, binding] of tasks) {
        if (binding.expiresAt <= now) {
          tasks.delete(id);
          submissions.delete(binding.submissionKey);
        }
      }
      const submissionKey = JSON.stringify([moduleScope(ctx), payload.roomId, payload.idempotencyKey]);
      let binding = submissions.get(submissionKey);
      if (!binding) {
        if (tasks.size >= MAX_TASKS) fail('CHAT_TASK_BINDING_LIMIT');
        binding = {
          taskId:crypto.randomUUID(), roomId:crypto.randomUUID(), requestId:crypto.randomUUID(),
          scope:moduleScope(ctx), submissionKey, expiresAt:now + TASK_BINDING_MS,
        };
        tasks.set(binding.taskId, binding);
        submissions.set(submissionKey, binding);
      }
      const accepted = await transport.submitTask({
        taskId:binding.taskId, roomId:binding.roomId, requestId:binding.requestId,
        idempotencyKey:binding.requestId, messages, profileLevel, model:'web', ...(modelId ? {modelId} : {}), background:true,
      }, ctx.signal);
      binding.accepted = true;
      return accepted;
    },
    taskStatus({taskId}, ctx) {
      return verifiedStatus(taskId, getBinding(taskId, ctx), ctx.signal);
    },
    taskEvents(payload, ctx) {
      const {roomId} = getBinding(payload.taskId, ctx);
      return transport.taskEvents({...payload, roomId}, ctx.signal);
    },
    taskResult({taskId}, ctx) {
      return readResult(taskId, ctx, true);
    },
    cancelTask({taskId}, ctx) {
      const {roomId} = getBinding(taskId, ctx);
      return transport.cancelTask(taskId, ctx.signal, roomId);
    },
    pauseTask() { fail('CHAT_BACKGROUND_PAUSE_UNSUPPORTED'); },
    resumeTask() { fail('CHAT_BACKGROUND_RESUME_UNSUPPORTED'); },
    injectTask() { fail('CHAT_BACKGROUND_INJECT_UNSUPPORTED'); },
    async readUsage({taskId, limit = 4}, ctx) {
      requireModule(ctx);
      const ids = taskId ? [taskId] : [...tasks.values()].reverse()
        .filter(binding => binding.scope === moduleScope(ctx) && binding.accepted && binding.expiresAt > Date.now())
        .slice(0, Math.max(1, Math.min(8, limit))).map(binding => binding.taskId);
      const items = [];
      for (const id of ids) {
        const result = await readResult(id, ctx, false);
        items.push({taskId:id, state:result.state, usage:result.usage});
      }
      return {items};
    },
    listModels,
    async modelCapabilities({modelId, providerId}, ctx) {
      if (providerId !== undefined && providerId !== 'openai') fail('MODULE_MODEL_NOT_CONFIGURED');
      const {models} = await listModels(ctx);
      if (!models.some(model => model.id === modelId || model.modelId === modelId)) fail('MODULE_MODEL_NOT_CONFIGURED');
      return {modelId, tools:false, exactTokenCount:null, stream:null};
    },
    async verifyModel({model, modelId}, ctx) {
      if (model !== undefined && model !== 'web') fail('MODULE_MODEL_NOT_CONFIGURED');
      if (typeof modelId !== 'string' || !modelId) fail('MODULE_MODEL_NOT_CONFIGURED');
      const expected = concreteWebModel(modelId);
      await ctx.revalidateAccess?.();
      requireModule(ctx);
      const response = await request({op:'verify', model:'web', ...(expected ? {modelId:expected} : {})}, ctx.signal);
      const json = await response.json();
      if (!response.ok) fail(json.error?.code || 'MODEL_VERIFY_FAILED');
      if (!json.output?.modelId || (expected && json.output.modelId !== expected)) fail('MODEL_MISMATCH');
      return json.output;
    },
    resolveProfile({profileLevel}) {return resolveProfile(profileLevel || 'L0');},
    readQuota,
  });
}
