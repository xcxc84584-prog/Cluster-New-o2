// Browser LPS API client + Execution Authorization Gateway (PR-07, PR-18, PR-19).
// Enforces independent LPS ROOT permissions, device selection, conflict guards,
// Execution Signatures, and isolated LPS audit events (never mixed into WPS logs).
import {LPS_POLICY} from '../core/ai-main-core.mjs';
import {
 createExecutionSignature,
 lpsError,
 redactSensitive,
 validateDurationMinutes,
 validateLocalPort,
 validateRootId,
} from './contracts.mjs';
import {parseLpsExecutionArgs,resolveLpsExecutionPlan,validateWorkingDirectory} from './registry.mjs';
import {selectLpsDevice} from './runtime-lifecycle.mjs';

export function createLpsClient({fetchImpl=(...a)=>fetch(...a),origin=''}={}){
 const base=String(origin||'').replace(/\/$/,'');
 async function call(op,payload={},signal){
  const res=await fetchImpl(`${base}/api/v1/lps`,{
   method:'POST',
   credentials:'same-origin',
   cache:'no-store',
   headers:{'Content-Type':'application/json'},
   body:JSON.stringify({op,...payload}),
   signal,
  });
  let json;
  try{json=await res.json();}catch{throw lpsError('LPS_UNAVAILABLE','Invalid JSON response from LPS endpoint');}
  if(!res.ok||json?.status!=='OK'){
   const code=typeof json?.error?.code==='string'?json.error.code:'LPS_UNAVAILABLE';
   throw lpsError(code,json?.error?.reason||code);
  }
  return json.output;
 }
 return Object.freeze({
  listDevices:({signal}={})=>call('device.list',{},signal),
  startPairing:({durationMinutes=LPS_POLICY.defaultDurationMinutes,localPort=LPS_POLICY.defaultLocalPort,name='Windows Device',signal}={})=>
   call('pairing.issue',{duration_minutes:validateDurationMinutes(durationMinutes),local_port:validateLocalPort(localPort),name},signal),
  completePairing:({pairingId=null,pairingToken,localPort,name,signal}={})=>
   call('pairing.complete',{...(pairingId?{pairing_id:pairingId}:{}),pairing_token:pairingToken,local_port:validateLocalPort(localPort),...(name?{name}:{})},signal),
  stopDevice:({deviceId,signal}={})=>call('device.stop',{device_id:deviceId},signal),
  reconnectDevice:({deviceId,durationMinutes=LPS_POLICY.defaultDurationMinutes,signal}={})=>
   call('device.reconnect',{device_id:deviceId,duration_minutes:validateDurationMinutes(durationMinutes)},signal),
  unbindDevice:({deviceId,signal}={})=>call('device.unbind',{device_id:deviceId},signal),
  enqueueTask:({deviceId,commandId,commandRevision=1,executable=null,argv=[],args,workingDirectory,timeoutSec=null,operationId,nonIdempotent,signal}={})=>
   call('task.enqueue',{
    device_id:deviceId,
    command_id:commandId,
    command_revision:commandRevision,
    ...(executable?{executable}:{}),
    argv:Array.isArray(argv)?argv:[],
    args:args||{},
    working_directory:workingDirectory||null,
    ...(timeoutSec?{timeout_sec:timeoutSec}:{}),
    operation_id:operationId||null,
    non_idempotent:Boolean(nonIdempotent),
   },signal),
  pollTask:({taskId,signal}={})=>call('task.poll',{task_id:taskId},signal),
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

 function parseOptionalJson(raw,code='LPS_INVALID_COMMAND'){
  if(raw===undefined||raw===null||raw==='')return null;
  if(typeof raw!=='string')return raw;
  try{return JSON.parse(raw);}catch{throw lpsError(code,'Invalid JSON parameter');}
 }

 function emitAudit({operationId,taskId,commandId,status,errorCode=null,durationMs=0,attributes={}}){
  try{
   audit({
    plugin_id:'lps',
    operation_id:operationId,
    chain_run_id:taskId||operationId,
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
     ...attributes,
    }),
   });
  }catch{/* Do not crash execution path on non-fatal audit failures */}
 }

 async function execute(args,ctx={}){
  const started=now();
  const opId=ctx.operationId||ctx.taskId||('lps_'+crypto.randomUUID().replaceAll('-',''));
  const cmdId=validateRootId(args.id);
  const spec=store.inspect(cmdId);
  if(!spec)throw lpsError('LPS_COMMAND_NOT_FOUND',`ROOT command "${cmdId}" is not registered`);

  // 1. Pre-execution permission check (independent of WPS).
  const initialRev=store.state().revision;
  if(spec.permission==='DENY'){
   emitAudit({operationId:opId,taskId:ctx.taskId,commandId:cmdId,status:'DENIED',errorCode:'COMMAND_DENIED',durationMs:now()-started});
   throw lpsError('COMMAND_DENIED',`LPS command "${cmdId}" is blocked`);
  }
  const plan=resolveLpsExecutionPlan(spec,args.args,{
   workingDirectory:args['working-dir'],
   expectedRevision:args['command-revision']??null,
  });
  const workingDir=plan.working_directory;
  const gitRepo=validateWorkingDirectory(args['git-repo']);
  const nonIdempotent=args['non-idempotent']==='yes'||args['non-idempotent']==='true';
  const reqId=args['operation-id']||opId;

  await ctx.onPhase?.('LPS_AUTHORIZING');
  await ctx.onProgress?.({phase:'LPS_AUTHORIZING',tool:'lps',action:cmdId,state:'running'});
  if(spec.permission==='QUERY'){
   const decision=await (ctx.approve||approve)({
    kind:'lps-command',
    onceOnly:true,
    request:{command:`lps ${cmdId}`,engine:'LPS',mode:'ROOT',action:cmdId,args:{id:cmdId,executable:plan.executable,device:args.device??null,working_directory:workingDir}},
    id:opId,
    actorId,
    agentSession:ctx.agentSession||null,
    deadlineMs:LPS_POLICY.defaultTaskTimeoutSec*1000,
   });
   ctx.signal?.throwIfAborted?.();
   const afterSpec=store.inspect(cmdId);
   if(!afterSpec||store.state().revision!==initialRev||afterSpec.permission==='DENY'){
    throw lpsError('POLICY_CHANGED','LPS command policy changed during approval');
   }
   if(decision!=='once'){
    emitAudit({operationId:opId,taskId:ctx.taskId,commandId:cmdId,status:'DENIED',errorCode:'COMMAND_DENIED',durationMs:now()-started});
    throw lpsError('COMMAND_DENIED','LPS execution was not approved');
   }
  }
  // 2. Check bound device availability (never silently fake success if client/runtime absent).
  if(!client)throw lpsError('LPS_UNAVAILABLE','LPS device transport is not configured');
  await ctx.onPhase?.('LPS_CONNECTING');
  await ctx.onProgress?.({phase:'LPS_CONNECTING',tool:'lps',action:cmdId,state:'running'});
  const devices=await client.listDevices({signal:ctx.signal});
  const selected=selectLpsDevice(devices,{deviceId:args.device||null,nowMs:now()});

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
   emitAudit({operationId:opId,taskId:ctx.taskId,commandId:cmdId,status:'STARTED',attributes:{device_id:selected.device_id,executable:plan.executable,working_directory:effectiveWorkDir}});

   await ctx.onPhase?.('LPS_EXECUTING');
   await ctx.onProgress?.({phase:'LPS_EXECUTING',tool:'lps',action:cmdId,state:'running'});
   const enqueued=await client.enqueueTask({
    deviceId:selected.device_id,
    commandId:plan.command_id,
    commandRevision:plan.command_revision,
    executable:plan.executable,
    argv:[...plan.argv],
    args:plan.args,
    workingDirectory:effectiveWorkDir,
    timeoutSec:plan.timeout_sec,
    operationId:reqId,
    nonIdempotent,
    signal:ctx.signal,
   });
   const remoteTaskId=enqueued.task_id;
   const pollDeadline=now()+plan.timeout_sec*1000;
   let task=enqueued;
   while(!['COMPLETED','FAILED','CANCELLED','EXPIRED','UNKNOWN_OUTCOME'].includes(task.state)){
    if(ctx.signal?.aborted){
     await client.cancelTask({taskId:remoteTaskId}).catch(()=>{});
     throw lpsError('CANCELLED','LPS command cancelled');
    }
    if(now()>=pollDeadline){
     const code=nonIdempotent?'UNKNOWN_OUTCOME':'TIMEOUT';
     throw lpsError(code,'LPS command timed out');
    }
    await new Promise(r=>setTimeout(r,pollIntervalMs));
    task=await client.pollTask({taskId:remoteTaskId,signal:ctx.signal});
    if(task.state==='STREAMING'||task.state==='RUNNING'){
     await ctx.onPhase?.('LPS_STREAMING');
     await ctx.onProgress?.({phase:'LPS_STREAMING',tool:'lps',action:cmdId,state:'running'});
    }
   }
   // 4. Final authorization re-check before returning result.
   const finalSpec=store.inspect(cmdId);
   if(!finalSpec||finalSpec.permission==='DENY'){
    throw lpsError('POLICY_CHANGED','LPS command permission was revoked');
   }
   const finishedAt=new Date(now()).toISOString();
   const signature=createExecutionSignature({
    signature_id:task.signature_id||undefined,
    task_id:remoteTaskId,
    session_id:task.session_id||sessionLeaseId,
    device_id:selected.device_id,
    actor_id:actorId||'',
    agent_id:ctx.agentSession||null,
    command:cmdId,
    working_directory:effectiveWorkDir,
    started_at:new Date(started).toISOString(),
    finished_at:finishedAt,
    status:task.state,
    exit_code:task.exit_code??null,
   });
   const durationMs=Number.isFinite(task.duration_ms)?task.duration_ms:(now()-started);
   const auditStatus=task.state==='COMPLETED'?'SUCCESS':task.state==='CANCELLED'?'CANCELLED':task.state==='UNKNOWN_OUTCOME'?'UNKNOWN_OUTCOME':'ERROR';
   emitAudit({
    operationId:opId,
    taskId:remoteTaskId,
    commandId:cmdId,
    status:auditStatus,
    errorCode:task.error_code||(task.state==='EXPIRED'?'LPS_DEVICE_EXPIRED':null),
    durationMs,
    attributes:{
     device_id:selected.device_id,
     session_id:task.session_id||null,
     signature_id:signature.signature_id,
     signature_digest:signature.digest,
     command_revision:plan.command_revision,
     executable:plan.executable,
     exit_code:task.exit_code??null,
     working_directory:effectiveWorkDir,
     stdout:redactSensitive(String(task.stdout||'')).slice(0,4096),
     stderr:redactSensitive(String(task.stderr||'')).slice(0,4096),
    },
   });
   onChange('logs');
   if(task.state!=='COMPLETED'){
    const code=task.state==='EXPIRED'?'LPS_DEVICE_EXPIRED':task.state==='CANCELLED'?'CANCELLED':task.state==='UNKNOWN_OUTCOME'?'UNKNOWN_OUTCOME':(task.error_code||'LPS_EXECUTION_FAILED');
    throw lpsError(code,task.stderr||code);
   }
   await ctx.onProgress?.({phase:'LPS_COMPLETED',tool:'lps',action:cmdId,state:'done'});
   return Object.freeze({
    task_id:remoteTaskId,
    device_id:selected.device_id,
    session_id:task.session_id||null,
    command:cmdId,
    command_revision:plan.command_revision,
    state:task.state,
    exit_code:task.exit_code??0,
    duration_ms:durationMs,
    stdout:redactSensitive(String(task.stdout||'')),
    stderr:redactSensitive(String(task.stderr||'')),
    signature,
    worktree:worktreePlan,
    mutating:Boolean(workingDir||gitRepo||nonIdempotent),
   });
  }catch(err){
   const code=err?.code||'LPS_EXECUTION_FAILED';
   if(code!=='COMMAND_DENIED'){
    const status=code==='CANCELLED'?'CANCELLED':code==='UNKNOWN_OUTCOME'?'UNKNOWN_OUTCOME':'ERROR';
    emitAudit({operationId:opId,taskId:ctx.taskId,commandId:cmdId,status,errorCode:code,durationMs:now()-started,attributes:{device_id:selected.device_id}});
    onChange('logs');
   }
   throw err;
  }finally{
   conflictGuard?.releaseSession(sessionLeaseId);
  }
 }

 return async function lpsApi(op,args={},ctx={}){
  if(op==='register'){
   const entry=store.register({
    id:args.id,
    name:args.name,
    description:args.description,
    sourceCommand:args.source||null,
    executable:args.executable??null,
    fixedArgs:parseOptionalJson(args['fixed-args']),
    argSchema:parseOptionalJson(args['arg-schema']),
    defaultWorkingDirectory:args['working-dir']??null,
    allowedWorkingDirectories:parseOptionalJson(args['allowed-dirs'],'LPS_INVALID_PATH'),
    timeoutSec:args['timeout-sec']??null,
    resolveSourcePermission:ctx.resolveWpsPermission||null,
    registeredBy:ctx.agentSession||actorId||'owner',
   });
   onChange('commands');
   return {registered:true,command:entry};
  }
  if(op==='unregister'){
   const res=store.unregister(args.id);
   onChange('commands');
   return {unregistered:true,...res};
  }
  if(op==='list'){
   const commands=store.list({filter:args.filter||'',query:args.query||''});
   return {commands,count:commands.length,revision:store.state().revision};
  }
  if(op==='inspect'){
   const entry=store.inspect(args.id);
   if(!entry)throw lpsError('LPS_COMMAND_NOT_FOUND',`ROOT command "${args.id}" not found`);
   return {command:entry};
  }
  if(op==='status'){
   if(!client)return {available:false,reason:'LPS_UNAVAILABLE',devices:[]};
   const devices=await client.listDevices({signal:ctx.signal});
   const filtered=args.device?devices.filter(d=>d.device_id===args.device):devices;
   return {available:true,devices:filtered,count:filtered.length};
  }
  if(op==='execute')return execute(args,ctx);
  throw lpsError('UNKNOWN_COMMAND',`Unknown LPS system operation: ${op}`);
 };
}
