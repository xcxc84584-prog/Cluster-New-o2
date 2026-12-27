// Shared execution contract for Collab and LPS (PRD 11, 12, 14, 17, 26, 27).
// Browser + Worker compatible pure module; holds zero secrets or transport logic.

export const DETERMINISTIC_LPS_ERRORS=Object.freeze([
 'LPS_UNAVAILABLE',
 'LPS_AUTHORITY_UNCONFIGURED',
 'LPS_AUTHORITY_CONFIGURATION',
 'LPS_AUTHORITY_UNAVAILABLE',
 'LPS_COMMAND_DENIED',
 'LPS_PERMISSION_REQUIRED',
 'LPS_PLAN_MISMATCH',
 'LPS_OPERATION_CONFLICT',
 'LPS_INVALID_COMMAND_ID',
 'LPS_INVALID_COMMAND',
 'LPS_INVALID_ARGUMENTS',
 'LPS_INVALID_PATH',
 'LPS_SHELL_INJECTION_REJECTED',
 'LPS_COMMAND_NOT_FOUND',
 'LPS_COMMAND_ALREADY_EXISTS',
 'LPS_COMMAND_NOT_EXECUTABLE',
 'LPS_COMMAND_VERSION_MISMATCH',
 'LPS_EXECUTABLE_NOT_FOUND',
 'LPS_INVALID_EXECUTABLE',
 'LPS_ALIAS_REQUIRES_POWERSHELL',
 'LPS_CMDLET_REQUIRES_POWERSHELL',
 'LPS_WORKING_DIR_DENIED',
 'LPS_DEVICE_NOT_FOUND',
 'LPS_DEVICE_NOT_BOUND',
 'LPS_DEVICE_REVOKED',
 'LPS_DEVICE_EXPIRED',
 'LPS_DEVICE_CAPABILITY_MISSING',
 'LPS_SIGNATURE_TAMPERED',
 'LPS_PROTOCOL_MISMATCH',
 'LPS_INVALID_DURATION',
 'LPS_INVALID_PORT',
 'LPS_BLOCKED_PORT',
 'LPS_TERMINAL_CONFLICT',
 'LPS_WRITE_TARGET_CONFLICT',
 'LPS_GIT_WORKTREE_CONFLICT',
 'LPS_NONZERO_EXIT',
 'LPS_INVALID_ORIGIN',
 'LPS_INVALID_PAIRING',
 'LPS_INVALID_TOKEN',
 'LPS_PAIRING_INVALID',
 'LPS_PAIRING_EXPIRED',
 'LPS_PAIRING_ALREADY_USED',
 'LPS_PORT_MISMATCH',
]);

export const DETERMINISTIC_COLLAB_ERRORS=Object.freeze([
 'COLLAB_AGENT_LIMIT',
 'COLLAB_BUDGET_EXCEEDED',
 'COLLAB_PROFILE_ESCALATION_DENIED',
 'COLLAB_RECONCILIATION_REQUIRED',
 'COLLAB_TASK_NOT_FOUND',
 'COLLAB_DELEGATION_DENIED',
 'COLLAB_INVALID_TASK',
 'COLLAB_TREE_NOT_FOUND',
 'COLLAB_DAG_CYCLE',
 'COLLAB_RUNTIME_OWNER_ONLY',
 'COLLAB_FACTOR_OWNER_ONLY',
 'COLLAB_FACTOR_INVALID',
 'COLLAB_FACTOR_INCOMPATIBLE',
 'COLLAB_MERGE_CONFLICT',
 'COLLAB_COMMAND_NOT_IMPLEMENTED',
 'COLLAB_TRANSACTION_REQUIRED',
 'COLLAB_BROWSER_EXECUTOR_REQUIRED',
 'COLLAB_BYOK_REQUIRED',
 'COLLAB_BYOK_ROOM_REQUIRED',
 'COLLAB_MODEL_SEQUENCE_INVALID',
 'COLLAB_AUTHORITY_REQUIRED',
 'COLLAB_ACTOR_MISMATCH',
 'COLLAB_REMOTE_DENIED',
 'COLLAB_TASK_COUNT_LIMIT',
 'COLLAB_TREE_FINISHED',
 'COMMAND_DENIED',
 'RWXD_DENIED',
]);

// Only bounded scalar counts and known codes, never prompts, API keys or raw
// provider replies. Use across server receipts, client audit, and task results.
export function sanitizeCollabBudgetDiagnostic(value){
 if(!value||typeof value!=='object')return {};
 const out={};
 for(const k of ['tree_total','agent_allocated','confirmed_used','reserved_children','reclaimed_from_children','unallocated_parent','measured_input','allowed_output','requested_extra','granted_extra','shortfall','parent_reserve','remaining_tokens','input_tokens','min_output_tokens','round']){
  if(Number.isSafeInteger(value[k])&&value[k]>=0)out[k]=value[k];
 }
 for(const k of ['denied_reason','defer_reason'])if(['UNCONFIRMED_CHILD_RESERVE','TREE_BUDGET_EXHAUSTED','PARENT_UNAVAILABLE','PARENT_RESERVE_PROTECTED','PARENT_PENDING_MODEL'].includes(value[k]))out[k]=value[k];
 if(['BUDGET','ADMISSION'].includes(value.stage))out.stage=value.stage;
 // Admission counts are actor-scoped scalar observations, never task IDs.
 if(value.stage==='ADMISSION'){
  for(const k of ['admission_schema_version','active_rounds','ready_tasks','recovered_unknown','retry_after_ms','queue_wait_ms','attempts'])if(Number.isSafeInteger(value[k])&&value[k]>=0)out[k]=value[k];
  if(['ACTOR_CONCURRENCY_LIMIT','WORKER_BACKPRESSURE','LOCAL_ACTOR_CAPACITY'].includes(value.reason_code))out.reason_code=value.reason_code;
  if(value.resource_state==='WAITING_RESOURCE')out.resource_state=value.resource_state;
  if(typeof value.retryable==='boolean')out.retryable=value.retryable;
  if(value.capacity&&typeof value.capacity==='object'){
   const capacity={};
   for(const k of ['actor_limit','collab_limit','outer_reserve'])if(Number.isSafeInteger(value.capacity[k])&&value.capacity[k]>=0)capacity[k]=value.capacity[k];
   if(Object.keys(capacity).length)out.capacity=capacity;
  }
 }
 if(typeof value.provider_request_submitted==='boolean')out.provider_request_submitted=value.provider_request_submitted;
 return out;
}

const LPS_DET_SET=new Set(DETERMINISTIC_LPS_ERRORS);
const COLLAB_DET_SET=new Set(DETERMINISTIC_COLLAB_ERRORS);
const CODE_RE=/^[A-Z][A-Z0-9_]{0,63}$/;

const ERROR_HINTS=Object.freeze({
 LPS_INVALID_COMMAND:'Correct the reported LPS registration fields; fixed-args must be a JSON string array, arg-schema a JSON object. Register before executing.',
 LPS_COMMAND_NOT_FOUND:'Register the exact LPS ROOT command ID first; only execute after registration succeeds.',
 LPS_AUTHORITY_UNCONFIGURED:'Authorize the registered command for the selected paired device in the LPS permission panel.',
 LPS_AUTHORITY_CONFIGURATION:'Trusted relay command configuration is invalid; correct it before executing.',
 LPS_AUTHORITY_UNAVAILABLE:'The authoritative admission store is unavailable; do not fall back to caller plans.',
 LPS_PERMISSION_REQUIRED:'An authoritative approval is required; do not automatically retry.',
 LPS_PLAN_MISMATCH:'The request does not match the trusted command definition.',
 LPS_OPERATION_CONFLICT:'The operation ID was already used with different command content; reconcile instead of repeating.',
 LPS_EXECUTABLE_NOT_FOUND:'Executable does not exist on the bound Windows device; verify PATH or absolute executable path.',
 LPS_INVALID_EXECUTABLE:'Executable contains forbidden characters or path traversal.',
 LPS_ALIAS_REQUIRES_POWERSHELL:'Target is a PowerShell alias; register it with execution_kind="powershell_alias" or invoke via powershell.exe -NoProfile -Command.',
 LPS_CMDLET_REQUIRES_POWERSHELL:'Target is a PowerShell cmdlet/function; register it with execution_kind="powershell_cmdlet" or invoke via powershell.exe -NoProfile -Command.',
 LPS_COMMAND_NOT_EXECUTABLE:'ROOT command has no registered executable or PowerShell target.',
 LPS_COMMAND_VERSION_MISMATCH:'Command specification revision changed; inspect the latest command definition.',
 LPS_WORKING_DIR_DENIED:'Requested working directory is outside the allowed roots for this command.',
 LPS_DEVICE_NOT_BOUND:'Device is still PENDING_BIND; complete manual Port + Token pairing in Cluster first.',
 LPS_BLOCKED_PORT:'Local port is blocked by browser security policy; select another port.',
 LPS_TERMINAL_CONFLICT:'Conflicting terminal state received for an already-finalized task.',
 UNKNOWN_OUTCOME:'Outcome is indeterminate; query authoritative status by operation_id before retrying.',
 COLLAB_AGENT_LIMIT:'Subagent concurrency/tree quota reached for this profile level.',
 COLLAB_BUDGET_EXCEEDED:'Remaining token budget is insufficient for this operation or delegation.',
 COLLAB_DELEGATION_DENIED:'Subagent cannot request capabilities outside its parent scope.',
 COLLAB_DAG_CYCLE:'Task dependency would form a cycle.',
});

export function classifyExecutionError(error){
 const raw=typeof error==='string'?error:(typeof error?.code==='string'?error.code:(typeof error?.error_code==='string'?error.error_code:'EXECUTION_FAILED'));
 const code=CODE_RE.test(raw)?raw:'EXECUTION_FAILED';
 const isLps=code.startsWith('LPS_');
 const isCollab=code.startsWith('COLLAB_');
 const isUnknown=code==='UNKNOWN_OUTCOME'||code==='LPS_DISCONNECTED'||code==='LPS_TASK_TIMEOUT'||code==='TIMEOUT';
 const deterministic=LPS_DET_SET.has(code)||COLLAB_DET_SET.has(code)||code==='INVALID_ARGUMENT'||code==='INVALID_TOOL_ARGUMENT'||code==='UNKNOWN_COMMAND'||code==='UNKNOWN_TOOL';
 const retryable=!deterministic&&!isUnknown&&/UNAVAILABLE|RATE_LIMITED|OFFLINE|BUSY|CONFLICT|INTERRUPTED|NETWORK/.test(code);
 const category=isLps?'LPS':isCollab?'COLLAB':(code==='COMMAND_DENIED'||code==='RWXD_DENIED'?'SECURITY':'EXECUTION');
 const stage=typeof error?.stage==='string'&&CODE_RE.test(error.stage)?error.stage:(isLps?'LPS_EXECUTE':isCollab?'COLLAB_RUNTIME':'EXECUTE');
 const hint=ERROR_HINTS[code]||(typeof error?.hint==='string'?error.hint.slice(0,240):null);
 return Object.freeze({code,deterministic,retryable,indeterminate:isUnknown,category,stage,hint});
}

export function createTraceContext({
 traceId=null,
 spanId=null,
 parentSpanId=null,
 actorId=null,
 treeId=null,
 agentId=null,
 parentAgentId=null,
 taskId=null,
 operationId=null,
}={}){
 const tid=traceId||taskId||operationId||crypto.randomUUID();
 const sid=spanId||crypto.randomUUID();
 return Object.freeze({
  trace_id:String(tid),
  span_id:String(sid),
  parent_span_id:parentSpanId?String(parentSpanId):null,
  actor_id:actorId?String(actorId):null,
  tree_id:treeId?String(treeId):null,
  agent_id:agentId?String(agentId):null,
  parent_agent_id:parentAgentId?String(parentAgentId):null,
  task_id:taskId?String(taskId):null,
  operation_id:operationId?String(operationId):null,
 });
}

export function childTraceContext(parent,overrides={}){
 const base=parent||{};
 return createTraceContext({
  traceId:overrides.traceId??base.trace_id??null,
  spanId:overrides.spanId??crypto.randomUUID(),
  parentSpanId:overrides.parentSpanId??base.span_id??null,
  actorId:overrides.actorId??base.actor_id??null,
  treeId:overrides.treeId??base.tree_id??null,
  agentId:overrides.agentId??base.agent_id??null,
  parentAgentId:overrides.parentAgentId??base.agent_id??base.parent_agent_id??null,
  taskId:overrides.taskId??base.task_id??null,
  operationId:overrides.operationId??base.operation_id??null,
 });
}

export function createExecutionReceipt({
 kind='LPS',
 authoritative=true,
 taskId=null,
 operationId=null,
 traceId=null,
 actorId=null,
 agentId=null,
 deviceId=null,
 sessionId=null,
 commandId=null,
 commandRevision=null,
 status='UNKNOWN_OUTCOME',
 exitCode=null,
 errorCode=null,
 durationMs=null,
 startedAt=null,
 finishedAt=null,
 outputSummary=null,
 signature=null,
 deduplicated=false,
}={}){
 const verified=Boolean(authoritative&&status==='COMPLETED'&&(kind!=='LPS'||exitCode===0));
 return Object.freeze({
  schema_version:1,
  kind,
  authoritative:Boolean(authoritative),
  execution_verified:verified,
  task_id:taskId?String(taskId):null,
  operation_id:operationId?String(operationId):(taskId?String(taskId):null),
  trace_id:traceId?String(traceId):(taskId?String(taskId):null),
  actor_id:actorId?String(actorId):null,
  agent_id:agentId?String(agentId):null,
  device_id:deviceId?String(deviceId):null,
  session_id:sessionId?String(sessionId):null,
  command_id:commandId?String(commandId):null,
  command_revision:Number.isInteger(commandRevision)?commandRevision:null,
  status:String(status||'UNKNOWN_OUTCOME'),
  exit_code:Number.isInteger(exitCode)?exitCode:null,
  error_code:errorCode?String(errorCode):null,
  duration_ms:Number.isFinite(durationMs)?Math.max(0,Math.round(durationMs)):null,
  started_at:startedAt?String(startedAt):null,
  finished_at:finishedAt?String(finishedAt):null,
  output_summary:outputSummary&&typeof outputSummary==='object'?Object.freeze({...outputSummary}):null,
  signature:signature||null,
  deduplicated:Boolean(deduplicated),
 });
}

export function linkAbortSignals(...signals){
 const valid=signals.filter(Boolean);
 if(!valid.length)return undefined;
 if(valid.length===1)return valid[0];
 if(typeof AbortSignal.any==='function')return AbortSignal.any(valid);
 const controller=new AbortController();
 for(const sig of valid){
  if(sig.aborted){controller.abort(sig.reason);break;}
  sig.addEventListener('abort',()=>controller.abort(sig.reason),{once:true});
 }
 return controller.signal;
}
