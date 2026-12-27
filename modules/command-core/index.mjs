import {NATIVE_MERGE_ENABLED} from '../collab/native-merge.mjs';
import {createFactorService} from '../collab/factor.mjs';
import {parse,fail,UI_COMMANDS,commandFor,registeredCommandFor} from './registry.mjs';
import {createPolicy,fullModeDelegable} from './policy.mjs';
import {parseArtifactCommand,mcpArtifactCatalog} from '../artifact/cli.mjs';
import {parsePluginCommand} from '../plugin-core/gateway.mjs';
import {createChatPlugins} from '../chat/plugin-host.mjs';
import {createCommandLinker} from './linker.mjs';
// The trusted host injects the actor, approval UI, audit sink and browser engine.
// Nothing is published on window or accepted from arbitrary postMessage callers.
export function createCommandCore({actorId,storage,engine,approve,audit,collabApi,collabAgentApi=null,artifactApi,mindMapApi,lpsApi=null,extensionCliApi=null,pluginProviders={},verifyPluginSession,locks=globalThis.navigator?.locks,clock=()=>performance.now()}){
 const policy=createPolicy({storage,actorId}),linker=createCommandLinker(engine),factors=createFactorService({storage,actorId});
 let active=true;const activeTasks=new Map(),pluginScopes=new Map();
 let cliPlugins;
 // CLI/MCP share the existing Plugin host, not the mounted filesystem engine.
 // A CLI scope has no implicit Chat room, attachment resolver or mount capability.
 async function runPlugin(command,{taskId,source,agentSession,verify,signal,payload,onProgress,onPhase}){
  if(!cliPlugins)cliPlugins=createChatPlugins({actorId,storage,providers:pluginProviders,audit,getPermissionVersion:()=>policy.read().revision,
   authorize:ctx=>{
    const scope=pluginScopes.get(ctx.taskId);
    if(!scope||ctx.source!==scope.source||ctx.agentSession!==scope.agentSession||ctx.roomId!==null)return 'PLUGIN_PERMISSION_DENIED';
    return authorizePlugin(ctx,{verify:scope.verify,mcpVerified:scope.source==='mcp',signal:scope.signal,onPhase:scope.onPhase});
   }});
  // No implicit room references are accepted from MCP; only supported registry entries reach here.
  pluginScopes.set(taskId,{source,agentSession,verify,signal,onPhase});
  try{cliPlugins.modelServerStore.reload();return await cliPlugins.run({command,source,taskId,agentSession,signal,payload,onProgress});}
  finally{pluginScopes.delete(taskId);}
 }
 const policyLock=fn=>{if(!active)throw fail('SESSION_CLOSED');if(!locks?.request)throw fail('NOT_SUPPORTED');return locks.request('cluster-o2:wps-policy:'+actorId,{},()=>{if(!active)throw fail('SESSION_CLOSED');return fn();});};
 function safeAudit(fields){if(audit(fields)===false)throw fail('AUDIT_UNAVAILABLE');}
 async function execute(text,{agentSession=null,remoteTask=null,verifyRemote=null,remoteTiming=null,remoteBudgetMs=null,onPhase=null,onProgress=null,owner=false,payload=null,chatAgent=null,chatRuntime=null,userSignal=null,extensionOrigin=null}={}){
  const id=crypto.randomUUID(),started=clock(),taskKey=chatAgent?.agentId?('agent:'+chatAgent.agentId+':'+id):(agentSession||(!remoteTask&&owner&&/^wps\s+(?:collab|c)\s+runtime\s+(?:status|inspect|stop)(?:\s|$)/.test(text)?'local-collab-control':'local'));let request,deadline=Infinity,mutating=false,permissionMs=0,hostManagedCollab=false;
  const remoteDeadline=remoteBudgetMs==null?Infinity:started+Math.max(0,remoteBudgetMs);
  const wallDeadline=remoteBudgetMs==null?Infinity:Date.now()+Math.max(0,remoteBudgetMs);
  const timing=()=>({permission_wait_ms:Math.round(permissionMs),execution_ms:Math.max(0,Math.round(clock()-started-permissionMs))});
  const event=(status,error_code=null,extra={})=>({operation_id:id,chain_run_id:chatAgent?.traceId||id,trace_id:chatAgent?.traceId||null,plugin_id:'command-core',task_id:request?.action||'cli.parse',status,error_code,
   event_type:status==='STARTED'?'COMMAND_START':'COMMAND_END',category:'EC',message:status==='STARTED'?'Command started.':status==='SUCCESS'?'Command completed.':'Command did not complete successfully.',
   duration_ms:Math.max(0,clock()-started),attributes:{source:'modules/command-core/index.mjs',command:request?.command||null,engine:request?.engine||'WPS',mode:request?.mode||'DIRECT',source_channel:agentSession?'MCP':chatAgent?.treeId?'COLLAB_AGENT':chatAgent?'CHAT':extensionOrigin?'EXTENSION':'LOCAL',...(extensionOrigin?{module_id:extensionOrigin.moduleId,source_operation_id:extensionOrigin.operationId??null,permission_revision:extensionOrigin.permissionRevision??null}:{}),remote_task_id:remoteTask,agent_session_id:agentSession,agent_id:chatAgent?.agentId||null,tree_id:chatAgent?.treeId||null,...(remoteTiming||{}),...timing(),...extra}});
  if(!active||activeTasks.has(taskKey)){const code=!active?'SESSION_CLOSED':'COMMAND_BUSY';try{safeAudit(event('ERROR',code));}catch{}return {id,status:'ERROR',error:code};}
  const task={cancelled:false,explicitCancel:false,mutation:false,controller:new AbortController()};activeTasks.set(taskKey,task);
  const cancelFromUser=()=>{task.cancelled=true;task.controller.abort()};
  if(userSignal?.aborted)cancelFromUser();else userSignal?.addEventListener('abort',cancelFromUser,{once:true});
  try{
   const settings=policy.read().settings;const claimed=!!agentSession&&!!remoteTask&&typeof verifyRemote==='function'&&Number.isFinite(remoteBudgetMs)&&remoteBudgetMs>0;
   if(/^\s*(?:imagine|web)(?:\s|$)/.test(text)){
    const {spec,params}=parsePluginCommand(text);
    request={command:spec.path,action:spec.id,engine:'Plugin',mode:'PLUGIN',args:params};
    safeAudit(event('STARTED'));
    const remote=Boolean(agentSession||remoteTask);
    if(remote&&(!claimed||owner||![agentSession,remoteTask].every(v=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v||''))))throw fail('SESSION_CLOSED');
    if(remote&&!spec.sources.mcp)throw fail('PLUGIN_MCP_UNAVAILABLE');
    if(!remote&&(!owner||typeof verifyPluginSession!=='function'))throw fail('SESSION_CLOSED');
    if(chatAgent?.treeId){if(chatAgent.actorId!==actorId||typeof verifyRemote!=='function'||spec.rwxd.includes('R')&&!chatAgent.capabilities?.includes('read')||/[WD]/.test(spec.rwxd)&&!chatAgent.capabilities?.includes('write')||spec.rwxd.includes('X')&&!chatAgent.capabilities?.includes('execute'))throw fail('COLLAB_DELEGATION_DENIED');}
    const budget=Math.max(1,Math.ceil(Math.min(settings.timeoutSec*1000,remoteDeadline-clock())));
    const signal=AbortSignal.any([task.controller.signal,AbortSignal.timeout(budget)]);
    const verify=async()=>{if(!active)throw fail('SESSION_CLOSED');signal.throwIfAborted();const checked=await (remote?verifyRemote():verifyPluginSession());if(chatAgent?.treeId)await verifyRemote();if(checked===false)throw fail('SESSION_CLOSED');signal.throwIfAborted();return true;};
    const result=await runPlugin(text,{taskId:remoteTask||id,source:remote?'mcp':'web',agentSession,verify,signal,payload,onProgress,onPhase});
    safeAudit(event(result.status,result.error_code));return {...result,id,timing:timing()};
   }
   request=parse(text,settings.limitMiB,{internal:!agentSession&&!remoteTask||claimed});if(agentSession)request=Object.freeze({...request,agentSession});
   safeAudit(event('STARTED'));
   const factor=request.action.startsWith('factor.'),runtime=request.action.startsWith('runtime.'),collabAgent=request.action.startsWith('agent.'),merge=request.action.startsWith('merge.');
   const claimedRemote=!owner&&typeof verifyRemote==='function'&&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(agentSession||'')&&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(remoteTask||'')&&Number.isFinite(remoteBudgetMs)&&remoteBudgetMs>0;
   const trustedCollabAgent=Boolean(chatAgent&&chatAgent.actorId===actorId&&typeof chatAgent.agentId==='string'&&chatAgent.agentId);
   if(request.engine==='MindMap'&&['mindmap.permission.set','mindmap.permission.unify'].includes(request.action)&&(!owner||agentSession||remoteTask))throw fail('MINDMAP_OWNER_ONLY');
   const remoteArtifact=request.action.startsWith('remoteArtifact.');
   if(remoteArtifact&&!claimedRemote)throw fail('COLLAB_MCP_CLAIM_REQUIRED');
   const scopedAgent=trustedCollabAgent&&chatAgent.treeId&&Number.isSafeInteger(chatAgent.fence)&&typeof verifyRemote==='function';
   const agentLocalMerge=NATIVE_MERGE_ENABLED&&merge&&scopedAgent&&chatAgent.capabilities?.includes('write')&&chatAgent.capabilities?.includes('read');
   const agentCrud=merge&&/^wps collab agent-(?:create|delete) /.test(request.command);
   if(agentCrud&&!agentLocalMerge)throw fail('COLLAB_AUTHORITY_REQUIRED');
   const remoteMerge=merge&&/^wps collab remote-(?:merge|create|delete) /.test(request.command);
   if(remoteMerge&&!claimedRemote)throw fail('COLLAB_MCP_CLAIM_REQUIRED');
   if(merge&&!remoteMerge&&!agentLocalMerge&&(!owner||agentSession||remoteTask||verifyRemote))throw fail('COLLAB_MERGE_OWNER_ONLY');
   const remoteRuntime=runtime&&claimedRemote;
   if(scopedAgent&&['WPS','MindMap'].includes(request.engine)&&!collabAgent&&!runtime){const op=commandFor(request.command)?.operation||'';if(op.includes('R')&&!chatAgent.capabilities?.includes('read')||/[WD]/.test(op)&&!chatAgent.capabilities?.includes('write')||op.includes('X')&&!chatAgent.capabilities?.includes('execute'))throw fail('COLLAB_DELEGATION_DENIED');}
   if(scopedAgent&&request.engine==='MindMap'&&['mindmap.permission.set','mindmap.permission.unify'].includes(request.action))throw fail('MINDMAP_OWNER_ONLY');
   if(scopedAgent&&runtime&&request.action!=='runtime.status')throw fail('COLLAB_RUNTIME_OWNER_ONLY');
   if(scopedAgent&&collabAgent&&request.args['tree-id']!==chatAgent.treeId)throw fail('COLLAB_DELEGATION_DENIED');
   if(scopedAgent&&request.engine==='WPS'&&!merge&&!request.action.startsWith('system.lps.')&&/[WD]/.test(commandFor(request.command)?.operation||''))throw fail('COLLAB_TRANSACTION_REQUIRED');
   if(agentLocalMerge){request=Object.freeze({...request,collabAgentScope:Object.freeze({treeId:chatAgent.treeId,agentId:chatAgent.agentId,fence:chatAgent.fence})});}
   if(runtime&&!remoteRuntime&&!trustedCollabAgent&&(!owner||agentSession||remoteTask||verifyRemote))throw fail('COLLAB_RUNTIME_OWNER_ONLY');
   if(collabAgent&&!trustedCollabAgent&&(!owner||agentSession||remoteTask||verifyRemote))throw fail('COLLAB_RUNTIME_OWNER_ONLY');
   if(factor&&['factor.set','factor.reset'].includes(request.action)&&(!owner||agentSession||remoteTask||verifyRemote))throw fail('COLLAB_FACTOR_OWNER_ONLY');
   const run=async()=>{
    let snapshot=policy.read();const revision=snapshot.revision;
    deadline=clock()+settings.timeoutSec*1000;
    const check=()=>{if(!active)throw fail('SESSION_CLOSED');if(task.cancelled)throw fail('CANCELLED');if(!hostManagedCollab&&(clock()>=remoteDeadline||Date.now()>=wallDeadline))throw fail('TASK_EXPIRED');if(!hostManagedCollab&&clock()>=deadline)throw fail('TIMEOUT');};
    check();if(verifyRemote)await verifyRemote();check();
    const dependent=merge||request.mode==='STREAM'||request.action.startsWith('document.')||['file.append','file.inspect'].includes(request.action);
    if(dependent){
     const crud=merge&&/^merge\.(create|delete)\./.test(request.action)?request.action.split('.')[1]:null;
     const base=crud?['read',crud]:['stream.read','file.inspect','document.index','document.search'].includes(request.action)?['read']:['read','write'];
     const targets=base.map(op=>({...request,command:'wps direct file '+op,action:'file.'+op,mode:'DIRECT'}));
     if(merge){
      const action=crud?request.action.split('.')[2]:request.action.slice(6);
      if(remoteMerge&&policy.effective('wps collab merge '+action,snapshot)==='DENY')throw fail('COMMAND_DENIED');
      for(const operation of action==='prepare'?['open','write','status']:action==='reconcile'?['status']:[action]){
       targets.push({...request,command:'wps stream '+operation,action:'stream.'+operation,mode:'STREAM'});
      }
     }
     for(const target of targets){
      if(policy.effective(target.command,snapshot)==='DENY')throw fail('COMMAND_DENIED');
      if(!policy.allowed(target,snapshot)){
       const decision=await approve({kind:'command',request:target,id,actorId,agentSession,deadlineMs:Math.max(0,Math.min(deadline,remoteDeadline)-clock())});
       check();if(policy.read().revision!==revision)throw fail('POLICY_CHANGED');
       if(!['once','always'].includes(decision))throw fail('COMMAND_DENIED');
      }
     }
    }
    if(policy.effective(request.command,snapshot)==='DENY')throw fail('COMMAND_DENIED');
    let approvedOnce=false;
    // Account-level full LPS grant can suppress the ordinary QUERY wrapper;
    // the gateway still revalidates the actual physical target and definition.
    if(!policy.allowed(request,snapshot)&&['system.lps.register','system.lps.execute','system.lps.list','system.lps.inspect','system.lps.status'].includes(request.action)&&typeof lpsApi==='function'){
     const full=await Promise.resolve().then(()=>lpsApi('full-status',{}, {signal:task.controller.signal})).catch(()=>null);
     check();if(policy.read().revision!==revision)throw fail('POLICY_CHANGED');
     approvedOnce=Boolean(full?.device_ids?.length);
    }
    const runtimeConsent=remoteArtifact||remoteMerge||merge&&request.action.endsWith('.commit')||runtime&&['runtime.create','runtime.run','runtime.stop'].includes(request.action);
    // Explicit owner-selected AUTO skips the command prompt, not the owner,
    // dependent permissions, runtime readiness or mounted writer checks.
    if(!approvedOnce&&!policy.allowed(request,snapshot)||agentLocalMerge&&request.action.endsWith('.commit')){
     const decision=await approve({kind:'command',onceOnly:runtimeConsent||factor&&['factor.set','factor.reset'].includes(request.action),request,id,actorId,agentSession,deadlineMs:Math.max(0,Math.min(deadline,remoteDeadline)-clock())});
     check();if(policy.read().revision!==revision)throw fail('POLICY_CHANGED');
     if(!['once','always'].includes(decision))throw fail('COMMAND_DENIED');
     if(decision==='always'&&(runtimeConsent||factor&&['factor.set','factor.reset'].includes(request.action)))throw fail('COMMAND_DENIED');
     if(decision==='always'){snapshot=await policyLock(()=>policy.grant(request,revision));safeAudit({...event('STARTED'),event_type:'COMMAND_GRANT',category:'SECURITY',message:'Scoped command grant saved.'});}
     else approvedOnce=true;
     safeAudit({...event('STARTED'),event_type:'COMMAND_APPROVED',category:'SECURITY',message:'Command approval accepted.',attributes:{source:'modules/command-core/index.mjs',decision}});
    }
    const authorizedRevision=snapshot.revision;
    const fullPermission=snapshot.fullPermission===true&&fullModeDelegable(request.command);
    const guard=()=>{check();const s=policy.read();if(s.revision!==authorizedRevision||policy.effective(request.command,s)==='DENY'||(!approvedOnce&&!policy.allowed(request,s)))throw fail('POLICY_CHANGED');};
    guard();
    if(request.engine==='Extension'){
     if(typeof extensionCliApi!=='function')throw fail('EXTENSION_CLI_UNAVAILABLE');
     const result=await extensionCliApi(request,{owner,actorId,agentSession,taskId:id,guard,signal:task.controller.signal});
     guard();return result;
    }
    if(request.engine==='MindMap'){
     if(typeof mindMapApi!=='function')throw fail('MINDMAP_UNAVAILABLE');
     if(agentSession&&!claimedRemote)throw fail('MINDMAP_SESSION_REQUIRED');
     const verify=async()=>{guard();if(verifyRemote)await verifyRemote();guard()};
     const result=await mindMapApi(request,{owner,guard,verify,fullPermission,approve:async(operation,resource)=>{
      await verify();const decision=await approve({kind:'resource',onceOnly:true,request:{...request,args:{resource}},operation,id,actorId,agentSession,deadlineMs:Math.max(0,Math.min(deadline,remoteDeadline)-clock())});await verify();return decision==='once';
     },signal:task.controller.signal,markMutation(){mutating=true;task.mutation=true}});
     if(!mutating)await verify();return result;
    }
    if(merge&&!remoteMerge&&!agentLocalMerge&&!['merge.status','merge.reconcile','merge.cancel','merge.close'].includes(request.action)){
     if(!NATIVE_MERGE_ENABLED||typeof collabApi!=='function'||(await collabApi('status',{}, {signal:task.controller.signal})).runtimeEnabled!==true)throw fail('COLLAB_RUNTIME_UNAVAILABLE');
     guard();
    }
    if(remoteArtifact){
     if(typeof artifactApi!=='function')throw fail('ARTIFACT_UNAVAILABLE');
     const op=request.action.slice(15),args=request.args;
     let content,route;
     if(op!=='room'){
      if(!/^[A-Za-z0-9_-]{1,180}$/.test(args.room||''))throw fail('ARTIFACT_ROOM_UNAVAILABLE');
      try{route=parseArtifactCommand(args.command)}catch(e){throw fail(e.artifactCode||"INVALID_ARGUMENT")}
      if(!['md','pdf','text'].includes(route.command.parts[1])||route.command.chatOnly||(op==='run'?['template','reference'].includes(route.command.parts[2]):mcpArtifactCatalog(route.command)!==op))throw fail('COLLAB_MCP_ARTIFACT_UNSUPPORTED');
      if(args['content-base64']!==undefined){
       const value=args['content-base64'];
       if(value.length%4||!/^[A-Za-z0-9+/]*={0,2}$/.test(value))throw fail('INVALID_ARGUMENT');
       try{content=new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(atob(value),c=>c.charCodeAt(0)))}catch{throw fail('INVALID_ARGUMENT')}
      }
     }
     const budget=Math.max(1,Math.ceil(Math.min(deadline,remoteDeadline)-clock()));
     const signal=AbortSignal.any([task.controller.signal,AbortSignal.timeout(budget)]);
     const verify=async()=>{guard();await verifyRemote();guard();signal.throwIfAborted()};
     await verify();await onPhase?.('RUNNING');
     const result=await artifactApi(op,args,{content,signal,verify,guard,sessionId:agentSession,taskId:remoteTask});
     if(result?.status!=='SUCCESS'){if(op==='run'&&['ARTIFACT_STORAGE_FAILED','ARTIFACT_CANCELLED'].includes(result?.error?.code)&&!['read','inspect','check','stream-read'].includes(route?.command.action))throw fail('UNKNOWN_OUTCOME');throw fail(result?.error?.code||'ARTIFACT_UNAVAILABLE');}
     // A remote write/reset may have committed before a late transport loss.
     if(op==='run'&&route&&!['read','inspect','check','stream-read'].includes(route.command.action)){mutating=true;task.mutation=true;}
     await verify();return result;
    }
    if(collabAgent){
     if(typeof collabAgentApi!=='function')throw fail('COLLAB_RUNTIME_UNAVAILABLE');
     const op=request.action.slice(6);
     hostManagedCollab=op==='await'&&trustedCollabAgent&&!scopedAgent&&!agentSession&&!remoteTask&&typeof chatRuntime?.run==='function';
     const budget=Math.max(1,Math.ceil(Math.min(deadline,remoteDeadline)-clock()));
     const signal=hostManagedCollab?task.controller.signal:AbortSignal.any([task.controller.signal,AbortSignal.timeout(budget)]);
     const result=await collabAgentApi(op,request.args,{signal,owner,actorId,chatAgent,taskId:id,guard,chatRuntime});
     guard();
     return result;
    }
    if(runtime){
     if(typeof collabApi!=='function')throw fail('COLLAB_RUNTIME_UNAVAILABLE');
     // Local owner Factor preferences may only narrow the server's current profile.
     const settings=request.action==='runtime.create'?factors.read():null;
     const factorCeilings=settings?.revision>0?settings.values:undefined;
     // Local autonomous execution is fenced by the Worker, not the CLI
     // request timer. READ_ONLY/MCP and all other commands keep their limits.
     hostManagedCollab=request.action==='runtime.run'&&trustedCollabAgent&&!scopedAgent&&!agentSession&&!remoteTask&&typeof chatRuntime?.run==='function';
     const budget=Math.max(1,Math.ceil(Math.min(deadline,remoteDeadline)-clock()));
     const signal=hostManagedCollab?task.controller.signal:AbortSignal.any([task.controller.signal,AbortSignal.timeout(budget)]);
     if(remoteRuntime){await verifyRemote();await onPhase?.('RUNNING');guard();}
     const result=await collabApi(request.action.slice(8),request.args,{signal,factorCeilings,chatRuntime,chatAgent,...(remoteRuntime?{remote:{sessionId:agentSession,taskId:remoteTask}}:{})});
     if(remoteRuntime)await verifyRemote();
     guard();return request.action==='runtime.status'?{...result,localMergeEnabled:NATIVE_MERGE_ENABLED&&result.runtimeEnabled===true,localMergeMode:'OWNER_APPROVED_STREAM',agentMergeEnabled:(Boolean(chatRuntime?.run)||Boolean(scopedAgent))&&result.autonomousSupported===true,mcpMergeEnabled:true,mcpMergeMode:'SESSION_SCOPED_EXPLICIT_POLICY'}:result;
    }
    if(factor){
     const info=factors.execute(request.action,request.args,{guard,owner,
     markMutation(){guard();mutating=true;task.mutation=true;},
     audit(detail){safeAudit({...event('STARTED'),event_type:'COLLAB_FACTOR_CHANGE',category:'SECURITY',
      message:'Collab factor update prepared.',attributes:{source:'modules/collab/factor.mjs',old_values:JSON.stringify(detail.old_values),new_values:JSON.stringify(detail.new_values),old_revision:detail.old_revision,new_revision:detail.new_revision}});}});
     if(['factor.inspect','factor.list'].includes(request.action)&&owner&&typeof collabApi==='function'){
      try{const status=await collabApi('status',{});guard();return {...info,runtimeEnabled:status.runtimeEnabled===true,runtimeMode:status.mode,mergeEnabled:false,localMergeEnabled:NATIVE_MERGE_ENABLED&&status.runtimeEnabled===true}}catch{guard()}
     }
     return info;
    }
    if(request.action.startsWith('system.lps.')){
     if(typeof lpsApi!=='function')throw fail('LPS_UNAVAILABLE');
     const op=request.action.slice(11);
     const result=await lpsApi(op,request.args,{
      owner,actorId,agentSession:chatAgent?.agentId||agentSession,agentId:chatAgent?.agentId||agentSession||null,
      treeId:chatAgent?.treeId||null,traceId:scopedAgent?chatAgent.traceId:request.args['trace-id']||chatAgent?.traceId||id,
      remoteTask,taskId:id,guard,approve,
      signal:task.controller.signal,onProgress,onPhase,cancelRequested:()=>task.explicitCancel,
      resolveWpsPermission:cmd=>{try{return policy.effective(cmd,{...policy.read(),fullPermission:false});}catch{return 'QUERY';}},
     });
     if(op==='execute'&&result?.mutating){mutating=true;task.mutation=true;}
     if(!mutating)guard();
     return result;
    }
    const invoke=()=>linker.invoke(request,{actorId,catalogCompact:Boolean(chatAgent||owner===false&&!agentSession&&!remoteTask),policyRevision:authorizedRevision,fullPermission,chatAgent,progress:(phase,done,total)=>onProgress?.({phase,done,total,operationId:id}),guard,settings,verifyRemote,approve:async detail=>{
     guard();
     if(detail.kind!=='browser'){
      const choice=await approve({...detail,id,actorId,agentSession,request,deadlineMs:Math.max(0,Math.min(deadline,remoteDeadline)-clock())});guard();return choice==='once';
     }
     const waitStart=clock();
     // Native prompts must originate in the existing trusted approval dialog.
     // Pause only the execution budget; the remote task/session still expires.
     try{
      await onPhase?.('WAITING_FOR_PERMISSION');
      const budget=Math.max(0,remoteBudgetMs==null?300000:remoteDeadline-clock());
      if(budget<=0)throw fail('TASK_EXPIRED');
      const choice=await approve({...detail,id,actorId,agentSession,request,deadlineMs:budget});
      return choice==='once';
     }finally{
      const waited=Math.max(0,clock()-waitStart);permissionMs+=waited;deadline+=waited;
      if(verifyRemote)await verifyRemote();guard();
      await onPhase?.('RUNNING');guard();
     }},markMutation(){guard();mutating=true;task.mutation=true;},markRolledBack(){mutating=false;task.mutation=false;}});
    // Until resource arbitration is wired, keep all mount mutations account-scoped.
    const operation=commandFor(request.command)?.operation;
    const writes=typeof operation==='string'&&/[WD]/.test(operation);
    const result=writes?await locks.request('cluster-o2:wps-writer:'+actorId,{ifAvailable:true},lock=>{if(!lock)throw fail('COMMAND_BUSY');guard();return invoke();}):await invoke();
    // Never label an already committed operation cancelled solely because the deadline elapsed.
    if(!mutating)guard();
    return result;
   };
   if(!locks?.request)throw fail('NOT_SUPPORTED');
   const lockName=factor?'cluster-o2:collab-factor:'+actorId:'cluster-o2:wps:'+actorId+':'+taskKey;
   const result=await locks.request(lockName,{ifAvailable:true},lock=>{if(!lock)throw fail('COMMAND_BUSY');return run();});
   safeAudit(event('SUCCESS',null,{bytes:result?.bytes??null}));
   return {id,status:'SUCCESS',result,timing:timing()};
  }catch(error){
   const code=error?.unknownOutcome===true?'UNKNOWN_OUTCOME':task.cancelled?'CANCELLED':typeof error.code==='string'?error.code:error.name==='TimeoutError'?'TIMEOUT':error.name==='AbortError'?'CANCELLED':'IO_ERROR';
   const uncertain=mutating||error?.unknownOutcome===true||code==='UNKNOWN_OUTCOME';
   const status=uncertain?'UNKNOWN_OUTCOME':code==='CANCELLED'?'CANCELLED':(['COMMAND_DENIED','RWXD_DENIED','BROWSER_PERMISSION_REQUIRED','APPROVAL_REQUIRED'].includes(code)?'DENIED':'ERROR');
   const safeDiag=error?.diagnostic&&typeof error.diagnostic==='object'?error.diagnostic:null;
   try{safeAudit(event(status,code,{source:error.source||'modules/command-core/index.mjs',...(error?.operationId?{operation_id:error.operationId}:{}),...(safeDiag?.reason_code?{reason_code:safeDiag.reason_code}:{})}));}catch{/* no false success */}
   return {id,status,error:code,timing:timing(),...(safeDiag?{diagnostic:safeDiag}:{}),...(error?.operationId?{operationId:error.operationId}:{}),...(error?.receipt?{receipt:error.receipt}:{}),...(uncertain?{recovery_required:true,recovery_action:error?.recoveryAction??(request?.action==='runtime.create'?'RETRY_WITH_SAME_OPERATION_ID':'VERIFY_FILE_STATE_BEFORE_RETRY')}:{})};
  }finally{userSignal?.removeEventListener('abort',cancelFromUser);activeTasks.delete(taskKey);}
 }
 // The Artifact engine supplies a trusted, already-scoped invocation. No mount
 // permissions or WPS grants are accepted here; AUTO still verifies the caller.
 async function authorizeArtifact(context,{verify,signal,mcpVerified=false}={}){
  const {commandId,source,roomId,artifactId,taskId,operationId,agentSession}=context;
  const spec=UI_COMMANDS.find(c=>c.commandId===commandId&&c.id.startsWith('artifact '));
  if(!spec)throw fail('UNKNOWN_COMMAND');
  if(typeof verify!=='function'||!roomId||(source==='mcp'?(!mcpVerified||![agentSession,taskId].every(v=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v||''))):agentSession!=null)||!['web','chat','mcp'].includes(source))throw fail('SESSION_CLOSED');
  if(spec.chatOnly&&source!=='chat')throw fail('COMMAND_DENIED');
  const request=Object.freeze({command:spec.id,action:spec.action,source,...(source==='mcp'?{agentSession}:{}),
   args:Object.freeze({id:artifactId??null,room:roomId,...(spec.requiresConsent?{page:context.page,revision:context.revision}:{})})});
  const id=operationId||taskId||crypto.randomUUID();
  const deadline=clock()+policy.read().settings.timeoutSec*1000;
  const check=()=>{if(!active)throw fail('SESSION_CLOSED');if(signal?.aborted)throw fail('CANCELLED');if(clock()>=deadline)throw fail('TIMEOUT');};
  check();if(await verify()===false)throw fail('SESSION_CLOSED');check();
  let snapshot=policy.read(),once=false;
  if(policy.effective(spec.id,snapshot)==='DENY')throw fail('COMMAND_DENIED');
  if(!policy.allowed(request,snapshot)){
   const revision=snapshot.revision;
   const decision=await approve({kind:'artifact-command',onceOnly:!!spec.requiresConsent||source==='mcp',request,id,actorId,agentSession,deadlineMs:Math.max(0,deadline-clock())});
   check();if(await verify()===false)throw fail('SESSION_CLOSED');check();
   if(policy.read().revision!==revision)throw fail('POLICY_CHANGED');
   if(decision==='always'&&!spec.requiresConsent&&source!=='mcp')snapshot=await policyLock(()=>policy.grant(request,revision));
   else if(decision==='once')once=true;
   else throw fail('COMMAND_DENIED');
   const trace=spec.requiresConsent&&taskId?taskId:null;
   safeAudit({operation_id:id,chain_run_id:trace||id,...(trace?{trace_id:trace,span_id:id,parent_span_id:trace}:{}),plugin_id:'command-core',task_id:taskId||spec.id,
    event_type:'COMMAND_APPROVED',category:'SECURITY',status:'SUCCESS',message:'Artifact command approval accepted.',
    attributes:{source:'modules/command-core/index.mjs',command:spec.id,source_channel:source,artifact_id:artifactId??null,decision}});
  }
  const guard=()=>{
   check();const s=policy.read();
   if(s.revision!==snapshot.revision||policy.effective(spec.id,s)==='DENY'||(!once&&!policy.allowed(request,s)))throw fail('POLICY_CHANGED');
   return true;
  };
  guard();
  if(spec.requiresConsent&&!once&&policy.effective(spec.id,snapshot)==='AUTO'){
   safeAudit({operation_id:id,chain_run_id:taskId||id,...(taskId?{trace_id:taskId,span_id:id,parent_span_id:taskId}:{}),plugin_id:'command-core',task_id:taskId||spec.id,
    event_type:'COMMAND_APPROVED',category:'SECURITY',status:'SUCCESS',message:'Explicit AUTO artifact permission applied.',
    attributes:{source:'modules/command-core/index.mjs',command:spec.id,source_channel:source,artifact_id:artifactId??null,decision:'auto'}});
  }
  guard();return guard;
 }
 // Plugin commands use the existing account policy and approval UI. Unlike
 // mount operations, image references are confined to the injected room/store.
 // A successful authorization yields a live guard; it is never cached as true.
 async function authorizePlugin(context,{verify,mcpVerified=false,signal=context.signal,onPhase}={}){
  const spec=registeredCommandFor(context.commandId?.replaceAll('.',' '));
  const {source,actorId:actor,roomId,agentSession,taskId,operationId}=context;
  if(!spec||spec.engine!=='Plugin'||actor!==actorId||typeof verify!=='function'||!['chat','web','mcp'].includes(source)||!spec.sources[source]||
    (source==='chat'?!roomId||agentSession!=null:roomId!=null)||
    (source==='mcp'?(!mcpVerified||!agentSession):agentSession!=null))throw fail('PLUGIN_PERMISSION_DENIED');
  const check=()=>{if(!active)throw fail('SESSION_CLOSED');if(signal?.aborted)throw fail('PLUGIN_CANCELLED');};
  const request={command:spec.id,action:spec.action,mode:'PLUGIN',source,args:{room:roomId,resource:context.resourceKey},agentSession};
  check();if(await verify()===false)throw fail('SESSION_CLOSED');check();
  const snapshot=policy.read(),mode=policy.effective(spec.id,snapshot);
  if(mode==='DENY')throw fail('COMMAND_DENIED');
  if(mode==='QUERY'||spec.requiresConsent){
   await onPhase?.('WAITING_FOR_PERMISSION');
   const choice=await approve({kind:'plugin-command',onceOnly:true,request,id:operationId||taskId,actorId,agentSession,operation:spec.rwxd,deadlineMs:snapshot.settings.timeoutSec*1000});
   check();if(choice!=='once')throw fail('COMMAND_DENIED');
   if(await verify()===false)throw fail('SESSION_CLOSED');check();
   await onPhase?.('RUNNING');
   safeAudit({plugin_id:'command-core',operation_id:operationId,chain_run_id:taskId,event_type:'COMMAND_APPROVED',category:'SECURITY',status:'SUCCESS',message:'Plugin command approval accepted.',attributes:{source:'modules/command-core/index.mjs',command:spec.id,source_channel:source,decision:'once'}});
  }else await onPhase?.('RUNNING');
  const guard=()=>{check();const current=policy.read();if(current.revision!==snapshot.revision||policy.effective(spec.id,current)==='DENY')throw fail('POLICY_CHANGED');return true;};
  guard();return guard;
 }
 async function setRule(id,mode,cascade){return policyLock(()=>{const s=policy.setRule(id,mode,cascade);safeAudit({plugin_id:'command-core',task_id:'policy.update',category:'SECURITY',event_type:'POLICY_UPDATED',status:'SUCCESS',message:'Command policy updated.',attributes:{source:'modules/command-core/policy.mjs',command:id,mode,cascade:!!cascade,revision:s.revision}});return s;});}
 async function setSettings(settings){return policyLock(()=>{const s=policy.settings(settings);safeAudit({plugin_id:'command-core',task_id:'settings.update',category:'SECURITY',event_type:'SETTINGS_UPDATED',status:'SUCCESS',message:'Command settings updated.',attributes:{source:'modules/command-core/policy.mjs',revision:s.revision}});return s;});}
 return Object.freeze({execute,authorizeArtifact,authorizePlugin,cancel(agentSession=null){const task=activeTasks.get(agentSession||'local');if(!task||task.mutation)return false;task.explicitCancel=true;task.cancelled=true;task.controller.abort();return true;},setRule,setSettings,state:policy.read,effective:policy.effective,policyStorageKey:policy.key,dispose(){active=false;for(const task of activeTasks.values())task.controller.abort();}});
}

