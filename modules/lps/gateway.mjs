// Browser LPS API client + Execution Authorization Gateway (PR-07, PR-18, PR-19).
// Enforces independent LPS ROOT permissions, device selection, conflict guards,
// Execution Signatures, and isolated LPS audit events (never mixed into WPS logs).
import {LPS_POLICY} from '../core/ai-main-core.mjs';
import {
 createAuthoritativeLpsReceipt,
 createExecutionSignature,
 lpsError,
 redactSensitive,
 summarizeOutputHashes,
 validateDurationMinutes,
 validateLocalPort,
 validateRootId,
 verifyExecutionSignature,
} from './contracts.mjs';
import {parseLpsExecutionArgs,resolveLpsExecutionPlan,validateWorkingDirectory,validateLpsRootSpec} from './registry.mjs';
import {selectLpsDevice} from './runtime-lifecycle.mjs';

export function createLpsClient({fetchImpl=(...a)=>fetch(...a),origin=''}={}){
 const base=String(origin||'').replace(/\/$/,'');
 async function call(op,payload={},signal){
  let res;
  try{res=await fetchImpl(`${base}/api/v1/lps`,{
   method:'POST',
   credentials:'same-origin',
   cache:'no-store',
   headers:{'Content-Type':'application/json'},
   body:JSON.stringify({op,...payload}),
   signal,
  });}catch(error){throw Object.assign(lpsError('LPS_UNAVAILABLE'),{ackUnknown:true,cause:error});}
  let json;
  try{json=await res.json();}catch{throw Object.assign(lpsError('LPS_UNAVAILABLE','Invalid JSON response from LPS endpoint'),{ackUnknown:true});}
  if(!res.ok||json?.status!=='OK'){
   const code=typeof json?.error?.code==='string'?json.error.code:'LPS_UNAVAILABLE';
   throw Object.assign(lpsError(code,json?.error?.reason||code),{ackUnknown:res.status>=500&&!['LPS_AUTHORITY_CONFIGURATION','LPS_AUTHORITY_UNAVAILABLE'].includes(code)});
  }
  return json.output;
 }
 return Object.freeze({
  listDevices:({signal}={})=>call('device.list',{},signal),
  fullStatus:({signal}={})=>call('full.status',{},signal),
  setFullAuthority:({deviceIds,expectedGeneration,signal})=>call('full.set',{device_ids:deviceIds,expected_generation:expectedGeneration},signal),
  startPairing:({durationMinutes=LPS_POLICY.defaultDurationMinutes,localPort=LPS_POLICY.defaultLocalPort,name='Windows Device',signal}={})=>
   call('pairing.issue',{duration_minutes:validateDurationMinutes(durationMinutes),local_port:validateLocalPort(localPort),name},signal),
  completePairing:({pairingId=null,pairingToken,localPort,name,signal}={})=>
   call('pairing.complete',{...(pairingId?{pairing_id:pairingId}:{}),pairing_token:pairingToken,local_port:validateLocalPort(localPort),...(name?{name}:{})},signal),
  stopDevice:({deviceId,signal}={})=>call('device.stop',{device_id:deviceId},signal),
  reconnectDevice:({deviceId,durationMinutes=LPS_POLICY.defaultDurationMinutes,signal}={})=>
   call('device.reconnect',{device_id:deviceId,duration_minutes:validateDurationMinutes(durationMinutes)},signal),
  unbindDevice:({deviceId,signal}={})=>call('device.unbind',{device_id:deviceId},signal),
  readAuthority:({deviceId,commandId,signal})=>call('authority.get',{device_id:deviceId,command_id:commandId},signal),
  lookupAuthorities:({commandId,signal})=>call('authority.lookup',{command_id:commandId},signal),
  authorityCatalog:({signal}={})=>call('authority.catalog',{},signal),
  saveAuthority:({deviceId,definition,commandRevision,permission,expectedGeneration,fullGeneration=null,signal})=>call('authority.save',{device_id:deviceId,definition,command_revision:commandRevision,permission,expected_generation:expectedGeneration,non_idempotent:true,...(fullGeneration?{full_generation:fullGeneration}:{})},signal),
  revokeAuthorities:({commandIds,signal})=>call('authority.revoke',{command_ids:commandIds},signal),
  approveOperation:({deviceId,plan,operationId,signal})=>call('authority.approve',{...plan,device_id:deviceId,operation_id:operationId},signal),
  enqueueTask:({deviceId,commandId,commandRevision=1,executionKind='executable',executable=null,argv=[],args,workingDirectory,timeoutSec=null,operationId,traceId=null,agentId=null,nonIdempotent,fullGeneration=null,signal}={})=>
   call('task.enqueue',{
    device_id:deviceId,
    command_id:commandId,
    command_revision:commandRevision,
    execution_kind:executionKind,
    ...(executable?{executable}:{}),
    argv:Array.isArray(argv)?argv:[],
    args:args||{},
    working_directory:workingDirectory||null,
    ...(timeoutSec?{timeout_sec:timeoutSec}:{}),
    operation_id:operationId||null,
    ...(traceId?{trace_id:traceId}:{}),
    ...(agentId?{agent_id:agentId}:{}),
    ...(nonIdempotent===undefined?{}:{non_idempotent:Boolean(nonIdempotent)}),
    ...(fullGeneration?{full_generation:fullGeneration}:{}),
   },signal),
  pollTask:({taskId,signal}={})=>call('task.poll',{task_id:taskId},signal),
  getTaskByOperation:({deviceId=null,operationId,signal}={})=>
   call('task.by_operation',{...(deviceId?{device_id:deviceId}:{}),operation_id:operationId},signal),
  cancelTask:({taskId,signal}={})=>call('task.cancel',{task_id:taskId},signal),
  listTasks:({signal}={})=>call('task.list',{},signal),
  async runtimeManifest({signal}={}){
   const res=await fetchImpl(`${base}/assets/lps/runtime-manifest.json`,{cache:'no-store',signal});
   if(!res.ok)throw lpsError('LPS_RUNTIME_MANIFEST_UNAVAILABLE');
   return res.json();
  },
 });
}

export function createLpsGateway({
 store,
 client=null,
 conflictGuard=null,
 actorId,
 approve=async()=>'reject',
 audit=()=>true,
 now=Date.now,
 pollIntervalMs=400,
 onChange=()=>{},
}){
 if(!store)throw new TypeError('LPS_GATEWAY_STORE_REQUIRED');

 function parseOptionalJson(raw,code='LPS_INVALID_COMMAND',field='json'){
  if(raw===undefined||raw===null||raw==='')return null;
  if(typeof raw!=='string')return raw;
  try{return JSON.parse(raw);}catch{throw Object.assign(lpsError(code,'Invalid JSON parameter'),{diagnostic:{reason_code:'INVALID_JSON_ARGUMENT',invalid_fields:[field]}});}
 }

 function registrationFields(error){
  const reason=String(error?.reason||'');
  if(/fixed_args/.test(reason))return ['fixed-args'];
  if(/arg_schema|enum|regex|pattern|maxLength/.test(reason))return ['arg-schema'];
  if(/source_command/.test(reason))return ['source'];
  if(/timeout_sec/.test(reason))return ['timeout-sec'];
  if(/display name|command name/.test(reason))return ['name'];
  if(/Description/.test(reason))return ['description'];
  if(error.code==='LPS_INVALID_COMMAND_ID')return ['id'];
  if(error.code==='LPS_INVALID_EXECUTABLE')return ['executable','kind'];
  if(error.code==='LPS_INVALID_PATH')return ['working-dir','allowed-dirs'];
  if(error.code==='LPS_SHELL_INJECTION_REJECTED')return ['fixed-args','name'];
  return [];
 }
 function emitAudit({operationId,taskId,commandId,traceId=null,agentId=null,status,errorCode=null,durationMs=0,attributes={}}){
  try{
   audit({
    plugin_id:'lps',
    operation_id:operationId,
    chain_run_id:traceId||taskId||operationId,
    task_id:taskId||operationId,
    category:'EC',
    event_type:status==='STARTED'?'LPS_TASK_START':'LPS_TASK_END',
    status,
    error_code:errorCode,
    duration_ms:Math.max(0,Math.round(durationMs)),
    message:status==='STARTED'?'LPS command started.':status==='SUCCESS'?'LPS command completed.':'LPS command ended with '+status,
    attributes:redactSensitive({
     source:'modules/lps/gateway.mjs',
     source_channel:'LPS',
     command:commandId||null,
     actor_id:actorId||null,
     ...(traceId?{trace_id:traceId}:{}),
     ...(agentId?{agent_id:agentId}:{}),
     ...attributes,
    }),
   });
  }catch{/* Do not crash execution path on non-fatal audit failures */}
 }

 function resolveAndVerifySignature(task,{remoteTaskId,sessionLeaseId,deviceId,agentId,traceId,commandId,commandRevision,effectiveWorkDir,startedIso,finishedIso,outputSummary}){
  if(task?.signature&&typeof task.signature==='object'){
   verifyExecutionSignature(task.signature);
   return task.signature;
  }
  return createExecutionSignature({
   signature_id:task.signature_id||undefined,
   task_id:remoteTaskId,
   operation_id:task.operation_id||remoteTaskId,
   trace_id:task.trace_id||traceId||null,
   session_id:task.session_id||sessionLeaseId,
   device_id:deviceId,
   actor_id:actorId||'',
   agent_id:task.agent_id||agentId||null,
   command:commandId,
   command_revision:commandRevision,
   working_directory:effectiveWorkDir,
   started_at:task.started_at||startedIso,
   finished_at:task.finished_at||finishedIso,
   status:task.state,
   exit_code:task.exit_code??null,
   error_code:task.error_code||null,
   stdout_sha256:outputSummary.stdout_sha256,
   stderr_sha256:outputSummary.stderr_sha256,
  });
 }

 async function reconcileOperation({deviceId=null,operationId,signal}={}){
  if(!client||typeof client.getTaskByOperation!=='function'){
   throw lpsError('LPS_UNAVAILABLE','LPS operation reconciliation is not available');
  }
  const task=await client.getTaskByOperation({deviceId,operationId,signal});
  if(task?.signature)verifyExecutionSignature(task.signature);
  const receipt=createAuthoritativeLpsReceipt(task,{signature:task.signature||null,outputSummary:task.output_summary||null});
  return Object.freeze({...task,receipt});
 }

 const authoritySpec=entry=>({...entry.definition,id:entry.command_id,permission:entry.permission,revision:entry.revision});
 // Execution identity excludes local-only catalog names, dates and descriptions,
 // but retains parameter order, executable, working-directory policy and timeout.
 function definitionIdentity(spec){
  const {execution_kind,executable,fixed_args,arg_schema,default_working_directory,allowed_working_directories,timeout_sec}=validateLpsRootSpec(spec);
  return JSON.stringify([execution_kind,executable,fixed_args,arg_schema,default_working_directory,allowed_working_directories,timeout_sec]);
 }
 async function lookup(commandId,signal){
  if(!client?.lookupAuthorities)return null;
  const result=await client.lookupAuthorities({commandId,signal});
  if(!Array.isArray(result?.entries))throw lpsError('LPS_AUTHORITY_UNAVAILABLE');
  return result;
 }
 function summarizeAuthorities(rows){
  return rows.map(({device_id,command_id,generation,revision,permission})=>({device_id,command_id,generation,revision,permission}));
 }
 async function execute(args,ctx={}){
  const started=now();
  const opId=ctx.operationId||ctx.taskId||('lps_'+crypto.randomUUID().replaceAll('-',''));
  if(ctx.treeId&&(args['agent-id']&&args['agent-id']!==ctx.agentId||args['trace-id']&&args['trace-id']!==ctx.traceId))throw lpsError('COLLAB_DELEGATION_DENIED');
  const traceId=ctx.treeId?ctx.traceId:args['trace-id']||ctx.traceId||ctx.trace_id||opId;
  const agentId=ctx.treeId?ctx.agentId:args['agent-id']||ctx.agentId||ctx.agentSession||null;
  const cmdId=validateRootId(args.id);
  const localSpec=store.inspect(cmdId);
  const initialRev=store.state().revision;
  if(localSpec?.permission==='DENY'){
   emitAudit({operationId:opId,taskId:ctx.taskId,commandId:cmdId,traceId,agentId,status:'DENIED',errorCode:'COMMAND_DENIED',durationMs:now()-started});
   throw lpsError('COMMAND_DENIED',`LPS command "${cmdId}" is blocked`);
  }
  const assertLocalPolicy=()=>{
   const latest=store.inspect(cmdId);
   if(localSpec?(!latest||latest.revision!==localSpec.revision||latest.permission!==localSpec.permission||definitionIdentity(latest)!==definitionIdentity(localSpec)):Boolean(latest))
    throw lpsError('POLICY_CHANGED','LPS command changed during authorization');
  };
  const nonIdempotent=args['non-idempotent']==='yes'||args['non-idempotent']==='true';
  const reqId=args['operation-id']||opId;
  const gitRepo=validateWorkingDirectory(args['git-repo']);
  let spec=localSpec,plan,workingDir,selected,authority=null,needsEnroll=false,fullGeneration=null;
  const buildPlan=()=>{plan=resolveLpsExecutionPlan(spec,args.args,{workingDirectory:args['working-dir'],expectedRevision:args['command-revision']??null});workingDir=plan.working_directory;};
  await ctx.onPhase?.('LPS_AUTHORIZING');
  await ctx.onProgress?.({phase:'LPS_AUTHORIZING',tool:'lps',action:cmdId,state:'running'});
  async function askQuery(deviceId,{enroll=false,deviceName=null}={}){
   const details={id:cmdId,executable:plan.executable,execution_kind:plan.execution_kind,device:deviceId,device_name:deviceName,working_directory:workingDir,argv:[...plan.argv],timeout_sec:plan.timeout_sec};
   if(enroll){details.definition=validateLpsRootSpec(spec);details.permission=spec.permission;details.non_idempotent=true;}
   const decision=await (ctx.approve||approve)({
    kind:enroll?'lps-authority-enroll':'lps-command',
    onceOnly:true,
    request:{command:`lps ${cmdId}`,engine:'LPS',mode:'ROOT',action:cmdId,args:details},
    id:opId,actorId,agentSession:agentId,deadlineMs:LPS_POLICY.defaultTaskTimeoutSec*1000,
   });
   ctx.signal?.throwIfAborted?.();ctx.guard?.();assertLocalPolicy();
   if(store.state().revision!==initialRev)throw lpsError('POLICY_CHANGED','LPS command policy changed during approval');
   if(decision!=='once'){
    emitAudit({operationId:opId,taskId:ctx.taskId,commandId:cmdId,traceId,agentId,status:'DENIED',errorCode:'COMMAND_DENIED',durationMs:now()-started});
    throw lpsError('COMMAND_DENIED','LPS execution was not approved');
   }
  }
  if(!client){
   if(!localSpec)throw lpsError('LPS_COMMAND_NOT_FOUND',`ROOT command "${cmdId}" is not registered`);
   buildPlan();
   if(spec.permission==='QUERY')await askQuery(args.device??null);
   throw lpsError('LPS_UNAVAILABLE','LPS device transport is not configured');
  }
  await ctx.onPhase?.('LPS_CONNECTING');
  await ctx.onProgress?.({phase:'LPS_CONNECTING',tool:'lps',action:cmdId,state:'running'});
  const devices=await client.listDevices({signal:ctx.signal});
  const catalog=await lookup(cmdId,ctx.signal);
  const entries=catalog?.entries||[];
  const full=catalog?.full_authority;
  const fullIds=new Set(full?.device_ids||[]);
  const fullFor=id=>fullIds.has(id)?full?.generation:null;
  const scoped=args.device?entries.filter(e=>e.device_id===args.device):entries;
  const approved=scoped.filter(e=>e.permission!=='DENY'&&e.definition);
  if(approved.length){
   const matching=localSpec?approved.filter(e=>definitionIdentity(authoritySpec(e))===definitionIdentity(localSpec)):approved;
   if(!matching.length)throw lpsError('LPS_COMMAND_VERSION_MISMATCH','Local and account-authorized command definitions differ');
   if(!localSpec&&!args.device&&new Set(matching.map(e=>definitionIdentity(authoritySpec(e)))).size>1)
    throw lpsError('LPS_COMMAND_VERSION_MISMATCH','Different authorized command definitions; specify a target device');
   const candidates=devices.filter(d=>matching.some(e=>e.device_id===d.device_id));
   const preferred=candidates.filter(d=>fullFor(d.device_id)||matching.some(e=>e.device_id===d.device_id&&e.permission==='AUTO'&&localSpec?.permission!=='QUERY'));
   if(!args.device&&preferred.length){try{selected=selectLpsDevice(preferred,{nowMs:now()});}catch{/* fallback to eligible QUERY */}}
   selected??=selectLpsDevice(candidates,{deviceId:args.device||null,nowMs:now()});
   authority=matching.find(e=>e.device_id===selected.device_id);
   spec=authoritySpec(authority);
  }else{
   if(scoped.some(e=>e.permission==='DENY'))throw lpsError('LPS_COMMAND_DENIED');
   // Explicit target selection may not borrow another physical device's authority.
   if(args.device&&entries.length&&!fullFor(args.device))throw lpsError('LPS_AUTHORITY_UNCONFIGURED','The selected device is not authorized for this command');
   if(!localSpec)throw lpsError('LPS_COMMAND_NOT_FOUND',`ROOT command "${cmdId}" is not registered or authorized on this account`);
   const fullCandidates=devices.filter(d=>fullFor(d.device_id)&&!entries.some(e=>e.device_id===d.device_id&&e.permission==='DENY'));
   if(!args.device&&fullCandidates.length){try{selected=selectLpsDevice(fullCandidates,{nowMs:now()});}catch{/* fallback to explicit enrollment */}}
   selected??=selectLpsDevice(devices,{deviceId:args.device||null,nowMs:now()});
   if(entries.some(e=>e.device_id===selected.device_id&&e.permission==='DENY'))throw lpsError('LPS_COMMAND_DENIED');
   if((!catalog||catalog.legacy_configured)&&!fullFor(selected.device_id)){
    authority=typeof client.readAuthority==='function'?await client.readAuthority({deviceId:selected.device_id,commandId:cmdId,signal:ctx.signal}):null;
    if(authority?.permission==='DENY')throw lpsError('LPS_COMMAND_DENIED');
    if(authority&&authority.revision!==spec.revision)throw lpsError('LPS_COMMAND_VERSION_MISMATCH');
   }else{
    // A local AUTO setting is not a device grant. Ask the trusted host UI
    // once, explicitly naming the device and the lasting permission scope.
    if(!client.saveAuthority)throw lpsError('LPS_AUTHORITY_UNAVAILABLE');
    needsEnroll=true;
   }
  }
  buildPlan();assertLocalPolicy();
  fullGeneration=needsEnroll||localSpec?.permission==='QUERY'||spec.permission==='QUERY'||authority?.permission==='QUERY'?fullFor(selected.device_id):null;
  if(needsEnroll){
   if(!fullGeneration)await askQuery(selected.device_id,{enroll:true,deviceName:selected.name});
   // Full mode does not permanently promote the underlying command to AUTO.
   // On revocation, the newly enrolled definition falls back to QUERY.
   const permission=fullGeneration?'QUERY':spec.permission;
   const saved=await client.saveAuthority({deviceId:selected.device_id,definition:validateLpsRootSpec(spec),commandRevision:spec.revision,permission,expectedGeneration:null,fullGeneration,signal:ctx.signal});
   if(!saved||saved.permission!==permission||saved.revision!==spec.revision)throw lpsError('LPS_AUTHORITY_UNAVAILABLE');
   authority={...saved,device_id:selected.device_id};
  }else if(!fullGeneration&&(localSpec?.permission==='QUERY'||spec.permission==='QUERY'||authority?.permission==='QUERY')){
   await askQuery(selected.device_id,{deviceName:selected.name});
  }
  if(authority?.permission==='QUERY'&&!fullGeneration){
   if(!client.approveOperation)throw lpsError('LPS_AUTHORITY_UNAVAILABLE');
   await client.approveOperation({deviceId:selected.device_id,plan,operationId:reqId,signal:ctx.signal});
  }
  // 3. Acquire per-target write / Git worktree conflict guard (no device-level mutex).
  const sessionLeaseId=ctx.taskId||opId;
  let worktreePlan=null;
  try{
   if(conflictGuard&&workingDir){
    conflictGuard.acquireWriteTarget({deviceId:selected.device_id,sessionId:sessionLeaseId,path:workingDir,expectedVersion:args['if-version']||null});
   }
   if(conflictGuard&&gitRepo){
    worktreePlan=conflictGuard.prepareGitWorktreePlan({deviceId:selected.device_id,sessionId:sessionLeaseId,repoPath:gitRepo,branch:args.branch||'HEAD'});
   }
   const effectiveWorkDir=worktreePlan?.worktreeDir||workingDir;
   emitAudit({operationId:opId,taskId:ctx.taskId,commandId:cmdId,traceId,agentId,status:'STARTED',attributes:{device_id:selected.device_id,executable:plan.executable,execution_kind:plan.execution_kind,working_directory:effectiveWorkDir}});

   await ctx.onPhase?.('LPS_EXECUTING');
   await ctx.onProgress?.({phase:'LPS_EXECUTING',tool:'lps',action:cmdId,state:'running'});
   ctx.signal?.throwIfAborted();
   assertLocalPolicy();ctx.guard?.();
   const unresolved=(taskId=null)=>Object.assign(lpsError('UNKNOWN_OUTCOME','Confirm the existing LPS operation using its receipt'),{
    unknownOutcome:true,operationId:reqId,recoveryAction:'RECONCILE_LPS_OPERATION',
    receipt:{taskId,operationId:reqId,deviceId:selected.device_id,state:'UNKNOWN_OUTCOME'},
   });
   let enqueued;
   try{enqueued=await client.enqueueTask({
    deviceId:selected.device_id,
    commandId:plan.command_id,
    commandRevision:plan.command_revision,
    executionKind:plan.execution_kind,
    executable:plan.executable,
    argv:[...plan.argv],
    args:plan.args,
    workingDirectory:effectiveWorkDir,
    timeoutSec:plan.timeout_sec,
    operationId:reqId,
    traceId,
    agentId,
    nonIdempotent:authority?undefined:nonIdempotent,
    fullGeneration:authority?fullGeneration:null,
    signal:ctx.signal,
   });}catch(error){
    if(error?.ackUnknown||!error?.code||ctx.signal?.aborted)throw unresolved();
    throw error;
   }
   const remoteTaskId=enqueued.task_id;
   const pollDeadline=now()+plan.timeout_sec*1000;
   let task=enqueued;
   let interval=Math.max(1,pollIntervalMs);
   while(!['COMPLETED','FAILED','CANCELLED','EXPIRED','UNKNOWN_OUTCOME'].includes(task.state)){
    if(ctx.signal?.aborted){
     if(ctx.cancelRequested?.()){
      await client.cancelTask({taskId:remoteTaskId,signal:AbortSignal.timeout(5000)}).catch(()=>{});
     }
     throw unresolved(remoteTaskId);
    }
    if(now()>=pollDeadline)throw unresolved(remoteTaskId);
    await new Promise(r=>setTimeout(r,interval));
    interval=Math.min(2000,Math.round(interval*1.5));
    if(ctx.signal?.aborted)continue;
    try{task=await client.pollTask({taskId:remoteTaskId,signal:ctx.signal});}
    catch{
     if(ctx.signal?.aborted)continue;
     throw unresolved(remoteTaskId);
    }
    if(task.state==='STREAMING'||task.state==='RUNNING'){
     await ctx.onPhase?.('LPS_STREAMING');
     await ctx.onProgress?.({phase:'LPS_STREAMING',tool:'lps',action:cmdId,state:'running'});
    }
   }
   // 4. Final authorization re-check before returning result.
   assertLocalPolicy();
   const stdout=redactSensitive(String(task.stdout||''));
   const stderr=redactSensitive(String(task.stderr||''));
   const outputSummary=task.output_summary||summarizeOutputHashes(stdout,stderr);
   const finishedAt=new Date(now()).toISOString();
   const signature=resolveAndVerifySignature(task,{
    remoteTaskId,
    sessionLeaseId,
    deviceId:selected.device_id,
    agentId,
    traceId,
    commandId:cmdId,
    commandRevision:plan.command_revision,
    effectiveWorkDir,
    startedIso:new Date(started).toISOString(),
    finishedIso:finishedAt,
    outputSummary,
   });
   const durationMs=Number.isFinite(task.duration_ms)?task.duration_ms:(now()-started);
   const receipt=createAuthoritativeLpsReceipt({
    task_id:remoteTaskId,
    operation_id:task.operation_id||reqId,
    trace_id:task.trace_id||traceId,
    actor_id:actorId||null,
    agent_id:task.agent_id||agentId,
    device_id:selected.device_id,
    session_id:task.session_id||sessionLeaseId,
    command_id:cmdId,
    command_revision:plan.command_revision,
    state:task.state,
    exit_code:task.exit_code??null,
    error_code:task.error_code||(task.state==='EXPIRED'?'LPS_DEVICE_EXPIRED':null),
    duration_ms:durationMs,
    started_at:task.started_at||signature.started_at,
    finished_at:task.finished_at||finishedAt,
    deduplicated:Boolean(task.deduplicated),
   },{signature,outputSummary});
   const auditStatus=task.state==='COMPLETED'?'SUCCESS':task.state==='CANCELLED'?'CANCELLED':task.state==='UNKNOWN_OUTCOME'?'UNKNOWN_OUTCOME':'ERROR';
   emitAudit({
    operationId:opId,
    taskId:remoteTaskId,
    commandId:cmdId,
    traceId:receipt.trace_id,
    agentId:receipt.agent_id,
    status:auditStatus,
    errorCode:receipt.error_code,
    durationMs,
    attributes:{
     device_id:selected.device_id,
     session_id:task.session_id||null,
     signature_id:signature.signature_id,
     signature_digest:signature.digest,
     command_revision:plan.command_revision,
     executable:plan.executable,
     execution_kind:plan.execution_kind,
     exit_code:task.exit_code??null,
     working_directory:effectiveWorkDir,
     stdout_bytes:outputSummary.stdout_bytes,
     stderr_bytes:outputSummary.stderr_bytes,
     output_truncated:outputSummary.truncated,
    },
   });
   onChange('logs');
   if(task.state!=='COMPLETED'){
    const code=task.state==='EXPIRED'?'LPS_DEVICE_EXPIRED':task.state==='CANCELLED'?'CANCELLED':task.state==='UNKNOWN_OUTCOME'?'UNKNOWN_OUTCOME':(task.error_code||'LPS_EXECUTION_FAILED');
    const errObj=lpsError(code,stderr||code);
    errObj.receipt=receipt;
    errObj.signature=signature;
    throw errObj;
   }
   await ctx.onProgress?.({phase:'LPS_COMPLETED',tool:'lps',action:cmdId,state:'done'});
   return Object.freeze({
    task_id:remoteTaskId,
    operation_id:receipt.operation_id,
    trace_id:receipt.trace_id,
    agent_id:receipt.agent_id,
    device_id:selected.device_id,
    session_id:task.session_id||null,
    command:cmdId,
    command_revision:plan.command_revision,
    execution_kind:plan.execution_kind,
    state:task.state,
    exit_code:task.exit_code??0,
    duration_ms:durationMs,
    stdout,
    stderr,
    signature,
    receipt,
    worktree:worktreePlan,
    mutating:Boolean(workingDir||gitRepo||task?.non_idempotent||nonIdempotent),
   });
  }catch(err){
   const code=err?.code||'LPS_EXECUTION_FAILED';
   if(code!=='COMMAND_DENIED'&&!err?.receipt){
    const status=code==='CANCELLED'?'CANCELLED':code==='UNKNOWN_OUTCOME'?'UNKNOWN_OUTCOME':'ERROR';
    emitAudit({operationId:opId,taskId:ctx.taskId,commandId:cmdId,traceId,agentId,status,errorCode:code,durationMs:now()-started,attributes:{device_id:selected.device_id}});
    onChange('logs');
   }
   throw err;
  }finally{
   conflictGuard?.releaseSession(sessionLeaseId);
  }
 }

 return async function lpsApi(op,args={},ctx={}){
  if(op==='register'){
   let entry;try{entry=store.register({
    id:args.id,
    name:args.name,
    description:args.description,
    sourceCommand:args.source||null,
    executable:args.executable??null,
    executionKind:args.kind||args['execution-kind']||'executable',
    fixedArgs:parseOptionalJson(args['fixed-args'],'LPS_INVALID_COMMAND','fixed-args'),
    argSchema:parseOptionalJson(args['arg-schema'],'LPS_INVALID_COMMAND','arg-schema'),
    defaultWorkingDirectory:args['working-dir']??null,
    allowedWorkingDirectories:parseOptionalJson(args['allowed-dirs'],'LPS_INVALID_PATH','allowed-dirs'),
    timeoutSec:args['timeout-sec']??null,
    resolveSourcePermission:ctx.resolveWpsPermission||null,
    registeredBy:ctx.agentSession||actorId||'owner',
   });}catch(error){if(!error.diagnostic)error.diagnostic={reason_code:'LPS_REGISTRATION_VALIDATION',invalid_fields:registrationFields(error)};throw error;}
   onChange('commands');
   return {registered:true,command:entry,next_command:'wps direct system lps execute --id '+entry.id};
  }
  if(op==='unregister'){
   if(client?.revokeAuthorities)await client.revokeAuthorities({commandIds:[validateRootId(args.id)],signal:ctx.signal});
   const res=store.unregister(args.id);
   onChange('commands');
   return {unregistered:true,...res};
  }
  if(op==='list'){
   const commands=[...store.list({filter:args.filter||'',query:args.query||''})];
   const allLocal=new Set(store.state().commands.map(c=>c.id));
   const remote=client?.authorityCatalog?await client.authorityCatalog({signal:ctx.signal}):null;
   const grouped=new Map();
   for(const row of remote?.entries||[]){
    if(allLocal.has(row.command_id))continue;
    if(!grouped.has(row.command_id))grouped.set(row.command_id,[]);
    grouped.get(row.command_id).push(row);
   }
   for(const [id,rows] of grouped){
    const permission=rows.some(r=>r.permission==='AUTO')?'AUTO':rows.some(r=>r.permission==='QUERY')?'QUERY':'DENY';
    const q=String(args.query||'').trim().toLowerCase(),f=String(args.filter||'').trim().toUpperCase();
    if((q&&!id.toLowerCase().includes(q))||(f&&f!=='ALL'&&permission!==f))continue;
    commands.push({id,name:id,permission,account_authorized:true,devices:summarizeAuthorities(rows)});
   }
   return {commands,count:commands.length,revision:store.state().revision};
  }
  if(op==='inspect'){
   const id=validateRootId(args.id),entry=store.inspect(id);
   const remote=await lookup(id,ctx.signal),rows=remote?.entries||[];
   if(entry)return {command:entry,authorized_devices:summarizeAuthorities(rows)};
   const available=rows.filter(r=>r.definition&&r.permission!=='DENY');
   if(!available.length)throw lpsError(rows.length?'LPS_COMMAND_DENIED':'LPS_COMMAND_NOT_FOUND',`ROOT command "${id}" not authorized on this account`);
   const variantCount=new Set(available.map(r=>definitionIdentity(authoritySpec(r)))).size;
   if(variantCount>1)return {command:{id,account_authorized:true,variant_count:variantCount,requires_device:true},authorized_devices:summarizeAuthorities(rows)};
   return {command:{...authoritySpec(available[0]),account_authorized:true},authorized_devices:summarizeAuthorities(rows)};
  }
  if(op==='full-status')return client?.fullStatus?await client.fullStatus({signal:ctx.signal}):null;
  if(op==='status'){
   if(!client)return {available:false,reason:'LPS_UNAVAILABLE',devices:[]};
   const devices=await client.listDevices({signal:ctx.signal});
   const filtered=args.device?devices.filter(d=>d.device_id===args.device):devices;
   return {available:true,devices:filtered,count:filtered.length};
  }
  if(op==='reconcile'){
   return reconcileOperation({deviceId:args.device||null,operationId:args['operation-id']||args.operation_id||ctx.operationId,signal:ctx.signal});
  }
  if(op==='execute')return execute(args,ctx);
  throw lpsError('UNKNOWN_COMMAND',`Unknown LPS system operation: ${op}`);
 };
}
