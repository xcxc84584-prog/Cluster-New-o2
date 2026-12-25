import {createAgentBridge} from './agent-bridge.mjs';
import {resolveCollabRoomProfile} from './core/ai-profile.mjs';
// Composition boundary: only the UI gets mutation APIs; other modules get the bridge.
import {createPermissionRegistry} from './permission-registry/index.mjs';
import {openPermissionStorage} from './permission-registry/storage.mjs';
import {createMountRegistry} from './permission-registry/mounts.mjs';
import {resourceParts} from './permission-registry/resource-id.mjs';
import {openMountStorage} from './permission-registry/mount-storage.mjs';
import {mountPermissionPanel} from './permission-registry/panel.mjs';
import {createPermissionBridge} from './permission-registry/bridge.mjs';
import {createCommandCore} from './command-core/index.mjs';
import {parseArtifactCommand} from './artifact/cli.mjs';
import {isValidTextAttachment} from './artifact/text-engine.mjs';
import {createMindMapApi} from './mind-map-note/cli.mjs';
import {createWps} from './wps/index.mjs';
import {mountWpsPanel} from './wps/panel.mjs';
import {createLpsCommandStore} from './lps/store.mjs';
import {createLpsConflictGuard} from './lps/conflict-guard.mjs';
import {createLpsClient,createLpsGateway} from './lps/gateway.mjs';
import {mountLpsPanel} from './lps/panel.mjs';
export async function attachPermissionWorkspace(host,{account,language,wpsHost,lpsHost,collector,executeArtifact,executeExtensionCli,verifyPluginSession,onProgress=()=>{},onEvent=()=>{}}){
 // The authenticated host provides id; visitor id is the generation, not visitor_id.
 const actorId=JSON.stringify([account.kind||'google',account.id]);
 let store,memory,registry,mounts,bridge,panel,wps,lps,lpsStore,lpsGateway,lpsClient,lpsConflict,core,agent,mountEditor=null,mountEditorPromise=null,mountEditorLang=language;
 const remoteArtifacts=new Map();
 const denied=()=>Object.assign(Error('SESSION_CLOSED'),{code:'SESSION_CLOSED'});
 const dispose=()=>{mountEditor?.dispose();mountEditor=null;mountEditorPromise=null;agent?.dispose();core?.dispose();wps?.dispose();lps?.dispose();panel?.dispose();bridge?.dispose();mounts?.dispose();registry?.dispose();memory?.close();store?.close();};
 async function getMountEditor(){
  if(mountEditor)return mountEditor;
  if(!mountEditorPromise){
   mountEditorPromise=(async()=>{
    if(!document.querySelector('link[href="/assets/chat/code-editor.css"]')){
     const link=document.createElement('link');link.rel='stylesheet';link.href='/assets/chat/code-editor.css';document.head.append(link);
    }
    const [{createCodeEditor},{createMountedFileIoAdapter}]=await Promise.all([
     import('/assets/chat/code-editor.mjs'),
     import('/assets/code-editor/session.mjs'),
    ]);
    mountEditor=createCodeEditor({
     language:mountEditorLang,
     actorId,
     source:'mount',
     audit:event=>collector?.addEvent(event),
    });
    mountEditor._createIo=createMountedFileIoAdapter;
    return mountEditor;
   })().catch(err=>{mountEditorPromise=null;throw err;});
  }
  return mountEditorPromise;
 }
 async function openMountedFile(item){
  if(!item||item.kind!=='file'||item.state!=='granted')return;
  const parts=resourceParts(item.id);
  const editor=await getMountEditor();
  const io=editor._createIo({
   mountRootId:parts.root,
   relativePath:parts.path,
   resourceId:item.id,
   mounts,
   permissions:registry,
   approve:detail=>wps?wps.authorization(detail):Promise.resolve(false),
  });
  await editor.open({
   file:{name:item.name,size:0,type:''},
   io,
   source:'mount',
   editable:true,
  });
 }
 try{
   store=await openPermissionStorage();memory=await openMountStorage();onProgress();
   registry=createPermissionRegistry({store,actorId});mounts=createMountRegistry({store:memory,actorId});
   bridge=createPermissionBridge(registry);
   panel=await mountPermissionPanel(host,{registry,mounts,language,viewKey:'cluster-o2:permission-view:'+actorId,canOpenFile:r=>r.kind==='file'&&isValidTextAttachment({name:r.name,size:0}),openFile:r=>void openMountedFile(r),audit:(event,status)=>collector?.addEvent({plugin_id:'permission-registry',task_id:event,category:'SECURITY',event_type:event,status,message:event,attributes:{source:'modules/permission-registry/panel.mjs'}})});onProgress();
   if(wpsHost&&collector){
     lpsStore=createLpsCommandStore({storage:localStorage,actorId});
     lpsConflict=createLpsConflictGuard();
     lpsClient=createLpsClient();
     lpsGateway=createLpsGateway({
      store:lpsStore,
      client:lpsClient,
      conflictGuard:lpsConflict,
      actorId,
      approve:detail=>wps?wps.authorization(detail):Promise.resolve('reject'),
      audit:event=>collector.addEvent(event),
      onChange:kind=>{if(kind==='commands')lps?.refreshCommands();else if(kind==='logs')lps?.refreshLogs();},
     });
     const postCollab=async(body,{signal,timeoutMs=30000,isCreate=false}={})=>{
      const reqSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]):AbortSignal.timeout(timeoutMs);
      let response;
      try{
       response=await fetch('/api/v1/collab',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:reqSignal});
      }catch(e){
       const timedOut=e?.name==='TimeoutError'||(reqSignal.aborted&&!signal?.aborted);
       const code=timedOut?'COLLAB_REQUEST_TIMEOUT':signal?.aborted?'CANCELLED':'COLLAB_TRANSPORT_ERROR';
       const err=Object.assign(Error(code),{code});
       if(isCreate&&!signal?.aborted){
        err.unknownOutcome=true;
        err.operationId=body.operationId||null;
        err.diagnostic={code,phase:'TRANSPORT',operation_id:body.operationId||null,retry_with_same_operation_id:true};
       }
       throw err;
      }
      let data;
      try{data=await response.json()}catch{
       const err=Object.assign(Error('COLLAB_RESPONSE_INVALID'),{code:'COLLAB_RESPONSE_INVALID',httpStatus:response.status});
       if(isCreate){err.unknownOutcome=true;err.operationId=body.operationId||null;err.diagnostic={code:'COLLAB_RESPONSE_INVALID',phase:'RESPONSE_JSON',http_status:response.status,operation_id:body.operationId||null,retry_with_same_operation_id:true};}
       throw err;
      }
      if(!response.ok){const code=typeof data.error==='string'?data.error:data.error?.code||'COLLAB_RUNTIME_UNAVAILABLE';throw Object.assign(Error(code),{code,httpStatus:response.status,...(data.diagnostic?{diagnostic:data.diagnostic}:{})});}
      return data;
     };
     const collabAgentApi=async(op,args,{signal,chatAgent,chatRuntime,guard}={})=>{
       const parseField=key=>{try{return JSON.parse(args[key])}catch{throw Object.assign(Error('COLLAB_INVALID_TASK'),{code:'COLLAB_INVALID_TASK',diagnostic:{reason_code:'INVALID_JSON_ARGUMENT',invalid_fields:[key]}})}};
      const body={op,actorId:account.id,treeId:args['tree-id'],...(chatAgent?.roomId?{originRoomId:chatAgent.roomId}:{}),...(chatAgent?.lease?{scope:chatAgent.lease}:{})};
      if(op==='spawn'){body.callerAgentId=chatAgent?.lease?chatAgent.agentId:chatAgent?undefined:args.parent||undefined;body.prompt=args.prompt;body.budget=args.budget==='auto'?'auto':Number(args.budget);if(args.capabilities)body.capabilities=parseField('capabilities');if(args.depends)body.depends=parseField('depends');if(args.priority!==undefined)body.priority=Number(args.priority);if(args.context)body.context=parseField('context');if(args['auto-terminate']==='yes'||args['auto-terminate']==='true')body.autoTerminate=true;if(args['operation-id'])body.operationId=args['operation-id'];}
      else if(op==='dispatch'){body.callerAgentId=chatAgent?.lease?chatAgent.agentId:chatAgent?undefined:args.parent||undefined;body.targetAgentId=args['agent-id'];body.prompt=args.prompt;if(args.depends)body.depends=parseField('depends');if(args.priority!==undefined)body.priority=Number(args.priority);if(args.context)body.context=parseField('context');if(args['operation-id'])body.operationId=args['operation-id'];}
      else if(op==='collect'){body.callerAgentId=chatAgent?.lease?chatAgent.agentId:null;body.taskIds=String(args['task-ids']||'').split(',').map(x=>x.trim()).filter(Boolean);}
      else if(op==='cancel'){body.taskId=args['task-id'];if(args.reason)body.reason=args.reason;}
      else if(op==='terminate'){body.agentId=args['agent-id'];}
      else if(op==='status'||op==='list'){body.op='inspect';}
      else if(op==='await'){
       body.op='collect';body.taskIds=String(args['task-ids']||'').split(',').map(x=>x.trim()).filter(Boolean);
       if(!body.taskIds.length)throw Object.assign(Error('COLLAB_INVALID_TASK'),{code:'COLLAB_INVALID_TASK'});
       if(!chatAgent?.lease&&typeof chatRuntime?.awaitTasks==='function'){
         const timeoutMs=args['timeout-ms']===undefined?null:Number(args['timeout-ms']);
         return chatRuntime.awaitTasks(body.treeId,{taskIds:body.taskIds,signal,timeoutMs,commandGuard:guard,
          collect:waitSignal=>postCollab(body,{signal:waitSignal,timeoutMs:30000})});
        }
        if(!chatAgent?.lease&&typeof chatRuntime?.start==='function')await chatRuntime.start(body.treeId,{signal});
       else if(!chatAgent?.lease&&chatRuntime?.run)await chatRuntime.run(body.treeId,{signal});
      }
      const data=await postCollab(body,{signal,timeoutMs:30000});
      if(op==='cancel')chatRuntime?.signalCancel?.(body.treeId,{taskId:body.taskId});
      if(op==='terminate')chatRuntime?.signalCancel?.(body.treeId,{agentId:body.agentId});
      if(op==='await'){
       const runnerStatus=chatRuntime?.getStatus?.(body.treeId)||null;
       if(chatAgent?.lease&&!data.allDone)return {...data,collabWait:true,waitFor:body.taskIds,runnerStatus};
       return {...data,runnerStatus};
      }
      if(op==='collect'&&!chatAgent?.lease&&data.allDone===false)return {...data,hint:'Use agent await for these task IDs instead of polling collect.'};
      return data;
     };
     core=createCommandCore({actorId,storage:localStorage,engine:createWps({permissions:registry,mounts}),
       approve:detail=>wps.authorization(detail),audit:event=>collector.addEvent(event),verifyPluginSession,mindMapApi:createMindMapApi({actorId,registry}),lpsApi:lpsGateway,collabAgentApi,
       extensionCliApi:async(request,ctx)=>{
        if(typeof executeExtensionCli!=='function')throw Object.assign(Error('EXTENSION_CLI_UNAVAILABLE'),{code:'EXTENSION_CLI_UNAVAILABLE'});
        return executeExtensionCli(request,ctx);
       },
       artifactApi:async(op,args,{content,signal,verify,guard,sessionId,taskId})=>{
        if(typeof executeArtifact!=='function')throw denied();
        await verify();
        if(op==='room')return executeArtifact({discover:true,remote:{sessionId,taskId},signal});
        if(remoteArtifacts.has(taskId))throw denied();
        const controller=new AbortController(),combined=AbortSignal.any([signal,controller.signal]);
        const catalog=op==='run'?null:op;
        const lease={roomId:args.room,sessionId,catalog,commandId:parseArtifactCommand(args.command).command.id,verify,guard,signal:combined};
        remoteArtifacts.set(taskId,lease);
        let checking=false;
        const heartbeat=setInterval(async()=>{if(checking)return;checking=true;try{await verify()}catch{controller.abort()}finally{checking=false}},2000);
        try{return await executeArtifact({command:args.command,content,signal:combined,remote:{sessionId,taskId,roomId:args.room,catalog}});}
        finally{clearInterval(heartbeat);remoteArtifacts.delete(taskId);controller.abort();}
       },
       collabApi:async(op,args,{signal,factorCeilings,remote,chatRuntime,chatAgent}={})=>{
        const body={op,actorId:account.id,...(remote?{remote}:{}),...(chatAgent?.roomId?{originRoomId:chatAgent.roomId}:{})};
        if(op==='create'){
         body.operationId=args['operation-id']||crypto.randomUUID();
         body.prompt=args.prompt;body.budget=args.budget==='auto'?'auto':Number(args.budget);
         if(args.profile!==undefined)body.profileLevel=args.profile;
         if(factorCeilings!==undefined)body.factorCeilings=factorCeilings;
         if(args.mode!==undefined){body.mode=args.mode.toUpperCase();if(body.mode==='AUTONOMOUS'){if(!chatRuntime?.run||!chatAgent?.roomId)throw Object.assign(Error('COLLAB_BYOK_REQUIRED'),{code:'COLLAB_BYOK_REQUIRED'});body.originRoomId=chatAgent.roomId;body.profileLevel=resolveCollabRoomProfile(chatAgent.profileLevel,args.profile);}}
         if(args.capabilities!==undefined)body.capabilities=JSON.parse(args.capabilities);
        }
        else if(op!=='status'){body.treeId=args['tree-id'];if(op==='run'&&args.drain!==undefined){if(!['yes','no'].includes(args.drain))throw Object.assign(Error('INVALID_REQUEST'),{code:'INVALID_REQUEST'});body.drain=args.drain==='yes'}}
        if(op==='run'&&!remote&&chatRuntime?.run){
          const data=await postCollab({op:'inspect',actorId:account.id,treeId:body.treeId,originRoomId:chatAgent?.roomId},{signal,timeoutMs:10000});
          if(data.tree?.mode==='AUTONOMOUS')return typeof chatRuntime.start==='function'?chatRuntime.start(body.treeId,{signal,inspected:data.tree}):chatRuntime.run(body.treeId,{signal,inspected:data.tree});
        }
        const data=await postCollab(body,{signal,timeoutMs:op==='run'?360000:10000,isCreate:op==='create'});
        if(op==='stop')chatRuntime?.signalCancel?.(body.treeId);
        return data;
       }});
     agent=createAgentBridge(account,core,onEvent);
     wps=mountWpsPanel(wpsHost,{core,mounts,agent,readLogs:collector.read,removeLogs:collector.remove,executeArtifact,language});
     if(lpsHost){
      lps=mountLpsPanel(lpsHost,{store:lpsStore,client:lpsClient,readLogs:collector.read,removeLogs:collector.remove,language});
     }
   }
   onProgress();onEvent('PERMISSION_OPEN','Permission workspace opened.');
   return Object.freeze({api:bridge.invoke,authorizePlugin(context,verify){if(!core||context.source!=='chat')throw denied();return core.authorizePlugin(context,{verify,signal:context.signal});},authorizeArtifact(context,verify){if(!core)throw Error("ARTIFACT_UNAVAILABLE");if(context.source!=='mcp')return core.authorizeArtifact(context,{verify,signal:context.signal});
    const lease=remoteArtifacts.get(context.taskId);
    if(!lease||lease.roomId!==context.roomId||lease.sessionId!==context.agentSession||lease.commandId!==context.commandId||lease.catalog!==(context.mcpCatalog??null))throw denied();
    const live=()=>{if(remoteArtifacts.get(context.taskId)!==lease||lease.signal.aborted)throw denied();lease.guard();};
    const combinedVerify=async()=>{live();await lease.verify();await verify();live();};
    return core.authorizeArtifact(context,{verify:combinedVerify,signal:lease.signal,mcpVerified:true}).then(check=>()=>{live();return check();});},refreshArtifactHistory(){wps?.refreshHistory();},executeChatWps(command,verifyRemote,onProgress,extra={}){if(!core)throw Error("WPS_UNAVAILABLE");return core.execute(command,{verifyRemote,onProgress,remoteBudgetMs:360000,userSignal:extra.signal,...(extra?.chatAgent?{chatAgent:extra.chatAgent}:{}),...(extra?.chatRuntime?{chatRuntime:extra.chatRuntime}:{})});},executeWps(command,extra={}){if(!core)throw Error("WPS_UNAVAILABLE");return core.execute(command,{userSignal:extra.signal});},setLanguage(i){mountEditorLang=i;mountEditor?.setLanguage(i);panel.setLanguage(i);wps?.setLanguage(i);lps?.setLanguage(i);},refreshWps(){wps?.refresh();},refreshLps(){lps?.refresh();},savePosition:panel.savePosition,restorePosition:panel.restorePosition,dispose});
 }catch(e){dispose();throw e;}
}


