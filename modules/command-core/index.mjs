import {parse,fail} from './registry.mjs';
import {createPolicy} from './policy.mjs';
import {createCommandLinker} from './linker.mjs';
// The trusted host injects the actor, approval UI, audit sink and browser engine.
// Nothing is published on window or accepted from arbitrary postMessage callers.
export function createCommandCore({actorId,storage,engine,approve,audit,locks=globalThis.navigator?.locks,clock=()=>performance.now()}){
 const policy=createPolicy({storage,actorId}),linker=createCommandLinker(engine);
 let active=true,busy=false,currentTask=null;
 const policyLock=fn=>{if(!active)throw fail('SESSION_CLOSED');if(!locks?.request)throw fail('NOT_SUPPORTED');return locks.request('cluster-o2:wps-policy:'+actorId,{},()=>{if(!active)throw fail('SESSION_CLOSED');return fn();});};
 function safeAudit(fields){if(audit(fields)===false)throw fail('AUDIT_UNAVAILABLE');}
 async function execute(text,{agentSession=null,remoteTask=null,verifyRemote=null,remoteTiming=null}={}){
  const id=crypto.randomUUID(),started=clock();let request,deadline=Infinity,mutating=false;
  const event=(status,error_code=null,extra={})=>({operation_id:id,chain_run_id:id,plugin_id:'command-core',task_id:request?.action||'cli.parse',status,error_code,
   event_type:status==='STARTED'?'COMMAND_START':'COMMAND_END',category:'EC',message:status==='STARTED'?'Command started.':status==='SUCCESS'?'Command completed.':'Command did not complete successfully.',
   duration_ms:Math.max(0,clock()-started),attributes:{source:'modules/command-core/index.mjs',command:request?.command||null,engine:'WPS',mode:'DIRECT',source_channel:agentSession?'MCP':'LOCAL',remote_task_id:remoteTask,...(remoteTiming||{}),...extra}});
  if(!active)return {id,status:'ERROR',error:'SESSION_CLOSED'};
  if(busy)return {id,status:'ERROR',error:'COMMAND_BUSY'};
  busy=true;const task={cancelled:false,mutation:false};currentTask=task;
  try{
   const settings=policy.read().settings;request=parse(text,settings.limitMiB);if(agentSession)request=Object.freeze({...request,agentSession});
   safeAudit(event('STARTED'));
   const run=async()=>{
    let snapshot=policy.read();const revision=snapshot.revision;
    deadline=clock()+settings.timeoutSec*1000;
    const check=()=>{if(!active)throw fail('SESSION_CLOSED');if(task.cancelled)throw fail('CANCELLED');if(clock()>=deadline)throw fail('TIMEOUT');};
    check();if(verifyRemote)await verifyRemote();check();
    if(policy.effective(request.command,snapshot)==='DENY')throw fail('COMMAND_DENIED');
    let approvedOnce=false;
    if(!policy.allowed(request,snapshot)){
     const decision=await approve({kind:'command',request,id,actorId,agentSession,deadlineMs:Math.max(0,deadline-clock())});
     check();if(policy.read().revision!==revision)throw fail('POLICY_CHANGED');
     if(!['once','always'].includes(decision))throw fail('COMMAND_DENIED');
     if(decision==='always'){snapshot=await policyLock(()=>policy.grant(request,revision));safeAudit({...event('STARTED'),event_type:'COMMAND_GRANT',category:'SECURITY',message:'Scoped command grant saved.'});}
     else approvedOnce=true;
    }
    const authorizedRevision=snapshot.revision;
    const guard=()=>{check();const s=policy.read();if(s.revision!==authorizedRevision||policy.effective(request.command,s)==='DENY'||(!approvedOnce&&!policy.allowed(request,s)))throw fail('POLICY_CHANGED');};
    guard();
    const result=await linker.invoke(request,{guard,settings,verifyRemote,approve:async detail=>{
     guard();const choice=await approve({...detail,id,actorId,agentSession,request,deadlineMs:Math.max(0,deadline-clock())});guard();
     return choice==='once';},markMutation(){guard();mutating=true;task.mutation=true;},markRolledBack(){mutating=false;task.mutation=false;}});
    // Never label an already committed operation cancelled solely because the deadline elapsed.
    if(!mutating)guard();
    return result;
   };
   if(!locks?.request)throw fail('NOT_SUPPORTED');
   const result=await locks.request('cluster-o2:wps:'+actorId,{ifAvailable:true},lock=>{if(!lock)throw fail('COMMAND_BUSY');return run();});
   safeAudit(event('SUCCESS',null,{bytes:result?.bytes??null}));
   return {id,status:'SUCCESS',result};
  }catch(error){
   const code=error.code||'IO_ERROR';
   const status=mutating?'UNKNOWN_OUTCOME':code==='CANCELLED'?'CANCELLED':(['COMMAND_DENIED','RWXD_DENIED','BROWSER_PERMISSION_REQUIRED','APPROVAL_REQUIRED'].includes(code)?'DENIED':'ERROR');
   try{safeAudit(event(status,code,{source:error.source||'modules/command-core/index.mjs'}));}catch{/* no false success */}
   return {id,status,error:code};
  }finally{busy=false;currentTask=null;}
 }
 async function setRule(id,mode,cascade){return policyLock(()=>{const s=policy.setRule(id,mode,cascade);safeAudit({plugin_id:'command-core',task_id:'policy.update',category:'SECURITY',event_type:'POLICY_UPDATED',status:'SUCCESS',message:'Command policy updated.',attributes:{source:'modules/command-core/policy.mjs',command:id,mode,cascade:!!cascade,revision:s.revision}});return s;});}
 async function setSettings(settings){return policyLock(()=>{const s=policy.settings(settings);safeAudit({plugin_id:'command-core',task_id:'settings.update',category:'SECURITY',event_type:'SETTINGS_UPDATED',status:'SUCCESS',message:'Command settings updated.',attributes:{source:'modules/command-core/policy.mjs',revision:s.revision}});return s;});}
 return Object.freeze({execute,cancel(){if(!currentTask||currentTask.mutation)return false;currentTask.cancelled=true;return true;},setRule,setSettings,state:policy.read,effective:policy.effective,dispose(){active=false;}});
}
