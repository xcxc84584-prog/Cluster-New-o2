import {createAgentBridge} from './agent-bridge.mjs';
import {resolveCollabRoomProfile} from './core/ai-profile.mjs';
// Composition boundary: only the UI gets mutation APIs; other modules get the bridge.
import {createPermissionRegistry} from './permission-registry/index.mjs';
import {openPermissionStorage} from './permission-registry/storage.mjs';
import {createMountRegistry,listAuthorizedMountMetadata} from './permission-registry/mounts.mjs';
import {resourceParts} from './permission-registry/resource-id.mjs';
import {openMountStorage} from './permission-registry/mount-storage.mjs';
import {mountPermissionPanel} from './permission-registry/panel.mjs';
import {createPermissionBridge} from './permission-registry/bridge.mjs';
import {createCommandCore} from './command-core/index.mjs';
import {parseArtifactCommand} from './artifact/cli.mjs';
import {isValidTextAttachment} from './artifact/text-engine.mjs';
import {RENDER_POLICY,CODE_EDITOR_POLICY} from './core/ai-main-core.mjs';
import {createMindMapApi} from './mind-map-note/cli.mjs';
import {createWps} from './wps/index.mjs';
import {createWpsApproval,mountWpsPanel} from './wps/panel.mjs';
import {createLpsCommandStore} from './lps/store.mjs';
import {createLpsConflictGuard} from './lps/conflict-guard.mjs';
import {createLpsClient,createLpsGateway} from './lps/gateway.mjs';
import {mountLpsPanel} from './lps/panel.mjs';
export async function createPermissionWorkspace({account,language,collector,executeArtifact,executeExtensionCli,
 verifyPluginSession,onProgress=()=>{},onEvent=()=>{},storage=globalThis.localStorage,locks=globalThis.navigator?.locks,
 clock,openPermissions=openPermissionStorage,openMounts=openMountStorage,approve,document:approvalDocument,
 startAgentBridge=createAgentBridge,fetcher=globalThis.fetch}){
 const actorId=JSON.stringify([account.kind||'google',account.id]);
 let store,memory,registry,mounts,bridge,panel,wps,lps,lpsStore,lpsGateway,lpsClient,core,agent,approval;
 let mountEditor=null,mountEditorPromise=null,viewLoading=null,viewEpoch=0,closed=false,currentLanguage=language;
 let mountPreview=null,mountPreviewAction=null,moduleViewer=null,openingModuleViewer=false;
 const remoteArtifacts=new Map();
 const denied=()=>Object.assign(Error('SESSION_CLOSED'),{code:'SESSION_CLOSED'});
 const requireCore=()=>{
  if(closed)throw denied();
  if(!core)throw Object.assign(Error('WPS_UNAVAILABLE'),{code:'WPS_UNAVAILABLE'});
  return core;
 };
 const authorize=detail=>{
  if(closed)return 'reject';
  if(approve)return approve(detail);
  if(!approvalDocument)return 'reject';
  approval??=createWpsApproval({document:approvalDocument,language:currentLanguage});
  return approval.authorization(detail);
 };
 const startAgent=()=>{
  return agent??=startAgentBridge(account,requireCore(),onEvent);
 };
 function unmountViews(){
  viewEpoch++;
  viewLoading=null;
  mountPreviewAction?.abort();mountPreview?.dispose();mountPreview=null;moduleViewer=null;
  mountEditor?.dispose();mountEditor=null;mountEditorPromise=null;
  wps?.dispose();wps=null;
  lps?.dispose();lps=null;
  panel?.dispose();panel=null;
 }
 function dispose(){
  if(closed)return;
  closed=true;
  agent?.dispose();core?.dispose();approval?.dispose();unmountViews();
  bridge?.dispose();mounts?.dispose();registry?.dispose();memory?.close();store?.close();
 }
 async function getMountEditor(){
  if(closed)throw denied();
  if(mountEditor)return mountEditor;
  if(!mountEditorPromise){
   const epoch=viewEpoch;
   mountEditorPromise=(async()=>{
    if(!document.querySelector('link[href="/assets/chat/code-editor.css"]')){
     const link=document.createElement('link');link.rel='stylesheet';link.href='/assets/chat/code-editor.css';document.head.append(link);
    }
    const {createCodeEditor}=await import('/assets/chat/code-editor.mjs');
    if(closed||epoch!==viewEpoch)throw denied();
    mountEditor=createCodeEditor({
     language:currentLanguage,
     actorId,
     source:'mount',
     audit:event=>collector?.addEvent(event),
    });
    return mountEditor;
   })().catch(err=>{if(epoch===viewEpoch)mountEditorPromise=null;throw err;});
  }
  return mountEditorPromise;
 }
 async function openMountedFile(item){
  if(!item||item.kind!=='file'||item.state!=='granted')return;
  const epoch=viewEpoch;
  const parts=resourceParts(item.id);
  if(openingModuleViewer||document.querySelector('dialog:modal'))return;
  mountPreviewAction?.abort();mountPreview?.close();
  const action=mountPreviewAction=new AbortController();
  const alive=()=>!closed&&epoch===viewEpoch&&!action.signal.aborted;
  const {createMountedFileIoAdapter}=await import('/assets/code-editor/session.mjs');
  if(!alive())return;
  const io=mountIo(createMountedFileIoAdapter,item.id,parts,alive);
  if(/\.(pdf|md|markdown|png|jpe?g)$/i.test(item.name)){
   await openMountedPreview(io,action,alive);return;
  }
  const editor=await getMountEditor();
  if(!alive())return;
  await editor.open({
   signal:action.signal,
   file:{name:item.name,size:0,type:''},
   io,
   source:'mount',
   editable:true,
  });
 }
 function mountIo(createMountedFileIoAdapter,resourceId,parts,alive,{fullPermission=false,verifyAuthority}={}){
  return createMountedFileIoAdapter({
   mountRootId:parts.root,
   relativePath:parts.path,
   resourceId,
   mounts,
   permissions:fullPermission?{get:async()=>({R:'A',W:'A',X:'A',D:'A'})}:registry,
   verifyAuthority,
   async approve({operation,resource}){
    const action=operation==='R'?'file.read':'file.write';
    const deadlineMs=requireCore().state().settings.timeoutSec*1000;
    const decision=await authorize({
     kind:'resource',onceOnly:true,actorId,operation,deadlineMs,
     request:{action,command:'wps direct '+action.replace('.',' '),args:{resource}},
    });
    return alive()&&decision==='once';
   },
  });
 }
 async function openMountedPreview(io,action,alive,{requireReady=false,signal=action.signal}={}){
  const source=await io.openPreview({signal});
  if(!alive())return;
  const [{resolveMountedViewer},{createViewerReadSession,normalizeViewerLang,decodeViewerText}]=await Promise.all([
   import('/assets/chat/viewer-service.mjs'),import('/assets/chat/viewer-shell.mjs'),
  ]);
  const kind=resolveMountedViewer(source.file);
  if(!['pdf','markdown','image'].includes(kind))throw Error('VIEWER_SOURCE_INVALID');
  function loadStyle(name){
   const href='/assets/chat/'+name+'.css';
   if(document.querySelector(`link[href="${href}"]`))return;
   const link=document.createElement('link');link.rel='stylesheet';link.href=href;document.head.append(link);
  }
  loadStyle(kind+'-viewer');
  if(kind==='pdf')loadStyle('markdown-viewer');
  const language=normalizeViewerLang(currentLanguage);
  const download=async()=>{
   const file=await source.download();
   if(!alive())return;
   const url=URL.createObjectURL(file),link=document.createElement('a');
   link.href=url;link.download=file.name;link.click();
   setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  if(kind==='pdf'){
   const {createPdfViewer}=await import('/assets/chat/pdf-viewer.mjs');
   if(!alive())return;
   mountPreview?.dispose();
   mountPreview=createPdfViewer({getRange:()=>source.read,download,language});
   const view=mountPreview;
   const loaded=await view.open(source.file,{alive,signal});
   if(requireReady&&loaded.status!=='READY'){
    view.dispose();
    if(mountPreview===view)mountPreview=null;
    throw Object.assign(Error('VIEWER_OPEN_FAILED'),{code:loaded.status==='CANCELLED'?'CANCELLED':'VIEWER_OPEN_FAILED'});
   }
  }else if(kind==='image'){
   const {createImageViewer,validateLocalImageBlob}=await import('/assets/chat/image-viewer.mjs');
   const blob=await validateLocalImageBlob(source.file,await source.download());
   if(!alive())return;
   mountPreview?.dispose();
   mountPreview=createImageViewer({language:()=>normalizeViewerLang(currentLanguage),load:async()=>blob,download});
   mountPreview.open([{...source.file,_viewable:true}]);
  }else{
   const [{createMarkdownViewer},{renderMarkdown}]=await Promise.all([
    import('/assets/chat/markdown-viewer.mjs'),import('/assets/chat/markdown-parser/task.mjs'),
   ]);
   if(!alive())return;
   const view=createViewerReadSession(source.file.size,source.read,{alive});
   let text;
   try{
    const size=source.file.size;
    const limit=size>RENDER_POLICY.markdownRenderBytes?RENDER_POLICY.markdownSourcePreviewBytes:size;
    const bytes=await view.read(0,limit);
    text=decodeViewerText(bytes,{truncated:limit<size});
   }finally{view.close();}
   if(!alive())return;
   mountPreview?.dispose();
   mountPreview=createMarkdownViewer({renderMarkdown,download,language});
   mountPreview.open({file:source.file,text});
  }
  return mountPreview;
 }
 async function viewer(api,payload,scope){
  const {actorId:caller,moduleId,sessionId,signal,verify,fullPermission}=scope||{};
  const error=code=>Object.assign(Error(code),{code});
  if(closed||caller!==actorId||!moduleId||!sessionId||typeof verify!=='function')throw denied();
  const {mountedViewerDescriptors,resolveMountedViewer}=await import('/assets/chat/viewer-service.mjs');
  await verify();
  if(api==='viewer.list')return {viewers:mountedViewerDescriptors};
  const descriptor=id=>mountedViewerDescriptors.find(entry=>entry.id===id)??null;
  if(api==='viewer.resolve')return {viewer:descriptor(resolveMountedViewer(payload))};
  if(api==='viewer.capabilities'){
   const value=descriptor(payload.viewerId);
   if(!value)throw error('VIEWER_UNAVAILABLE');
   return value;
  }
  if(api==='viewer.close'){
   const active=moduleViewer;
   if(!active||active.id!==payload.sessionId||active.moduleId!==moduleId||active.sessionId!==sessionId)throw error('VIEWER_SESSION_NOT_FOUND');
   const dialog=active.view.getDialog();
   // Only the person in the trusted editor can confirm discarding a draft.
   if(active.editable&&dialog.querySelector('#codev-confirm:not([hidden])'))return {closed:false};
   active.view.close();
   return {closed:!dialog.open};
  }
  if(api!=='viewer.open'&&api!=='viewer.edit')throw error('VIEWER_UNAVAILABLE');
  if(openingModuleViewer||document.querySelector('dialog:modal'))throw error('VIEWER_BUSY');
  openingModuleViewer=true;
  mountPreviewAction?.abort();
  const action=mountPreviewAction=new AbortController(),epoch=viewEpoch;
  const alive=()=>!closed&&viewEpoch===epoch&&!action.signal.aborted&&!signal?.aborted;
  const authority=async()=>{
   if(!alive())throw denied();
   await verify();
   if(!alive())throw denied();
  };
  let view;
  try{
   const {resourceId}=payload,parts=resourceParts(resourceId);
   const root=(await mounts.list()).find(row=>row.id===parts.root&&row.state==='granted');
   if(!root)throw error('MOUNT_UNAVAILABLE');
   const name=parts.path.at(-1)??root.name;
   const {createMountedFileIoAdapter}=await import('/assets/code-editor/session.mjs');
   const basePermissions=fullPermission?null:registry;
   const io=mountIo(createMountedFileIoAdapter,resourceId,parts,alive,{fullPermission,verifyAuthority:async()=>{
    await authority();
    if(basePermissions&&(await basePermissions.get(resourceId)).R==='-')throw error('RWXD_DENIED');
   }});
   const editable=api==='viewer.edit';
   const access=await io.checkAccess({requireNativeWrite:editable});
   if(!access.canRead||editable&&!access.canWrite)throw error('RWXD_DENIED');
   const stat=await io.stat({signal});
   const file={name:stat.name||name,size:stat.size,type:stat.type};
   const viewerId=resolveMountedViewer(file);
   if(!viewerId||editable&&(!descriptor(viewerId)?.editable||file.size>CODE_EDITOR_POLICY.maxEditableBytes))throw error('VIEWER_FORMAT_UNSUPPORTED');
   await authority();
   if(document.querySelector('dialog:modal'))throw error('VIEWER_BUSY');
   if(!editable&&viewerId!=='text'){
    view=await openMountedPreview(io,action,alive,{requireReady:true,signal:signal?AbortSignal.any([signal,action.signal]):action.signal});
   }else{
    view=await getMountEditor();
    await authority();
    if(document.querySelector('dialog:modal'))throw error('VIEWER_BUSY');
    // The adapter already inspected this file. Keep its original mount/entry
    // binding and avoid repeating CodeEditor's preliminary metadata read.
    const {stat:_stat,...boundIo}=io;
    const opened=await view.open({file,io:boundIo,source:'mount',editable,allowMarkdown:true,signal});
    if(!opened||!view.getDialog().open||editable&&view.getSessionState()?.readonly!==false)throw error('VIEWER_OPEN_FAILED');
   }
   await authority();
   if(!view?.getDialog().open)throw error('VIEWER_OPEN_FAILED');
   const lease={id:crypto.randomUUID(),moduleId,sessionId,view,editable};
   moduleViewer=lease;
   view.getDialog().addEventListener('close',()=>{
    if(moduleViewer===lease&&!view.getDialog().open){moduleViewer=null;action.abort();}
   },{once:true});
   return {sessionId:lease.id,viewerId,editable};
  }catch(err){
   action.abort();
   view?.close();
   throw err;
  }finally{openingModuleViewer=false;}
 }
 try{
   store=await openPermissions();memory=await openMounts();onProgress();
   registry=createPermissionRegistry({store,actorId});mounts=createMountRegistry({store:memory,actorId});
   bridge=createPermissionBridge(registry);
   if(collector){
     lpsStore=createLpsCommandStore({storage,actorId});
     const lpsConflict=createLpsConflictGuard();
     lpsClient=createLpsClient({fetchImpl:fetcher});
     lpsGateway=createLpsGateway({
      store:lpsStore,
      client:lpsClient,
      conflictGuard:lpsConflict,
      actorId,
      approve:authorize,
      audit:event=>collector.addEvent(event),
      onChange:kind=>{if(kind==='commands')lps?.refreshCommands();else if(kind==='logs')lps?.refreshLogs();},
     });
     const postCollab=async(body,{signal,timeoutMs=30000,isCreate=false}={})=>{
      const reqSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]):AbortSignal.timeout(timeoutMs);
      let response;
      try{
       response=await fetcher('/api/v1/collab',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:reqSignal});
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
     core=createCommandCore({actorId,storage,locks,clock,engine:createWps({permissions:registry,mounts,execution:Object.freeze({runtime:'BROWSER_LOCAL',policy:'LOCAL_FIRST',durable:false})}),
       approve:authorize,audit:event=>collector.addEvent(event),verifyPluginSession,mindMapApi:createMindMapApi({actorId,registry}),lpsApi:lpsGateway,collabAgentApi,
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
   }
   onProgress();
   function mountViews({host,wpsHost,lpsHost}){
    if(closed)throw denied();
    if(viewLoading)return viewLoading;
    if(panel)return Promise.resolve();
    const epoch=viewEpoch;
    const job=(async()=>{
     const view=await mountPermissionPanel(host,{registry,mounts,language:currentLanguage,
      viewKey:'cluster-o2:permission-view:'+actorId,
      canOpenFile:r=>r.kind==='file'&&(/\.(pdf|md|markdown|png|jpe?g)$/i.test(r.name)||isValidTextAttachment({name:r.name,size:0})),
      openFile:openMountedFile,
      audit:(event,status)=>collector?.addEvent({plugin_id:'permission-registry',task_id:event,category:'SECURITY',event_type:event,status,message:event,attributes:{source:'modules/permission-registry/panel.mjs'}})
     });
     if(closed||epoch!==viewEpoch){view.dispose();throw denied();}
     panel=view;
     if(wpsHost&&core){
      wps=mountWpsPanel(wpsHost,{core,mounts,agent:startAgent(),readLogs:collector.read,removeLogs:collector.remove,
       executeArtifact,language:currentLanguage,approval:{authorization:authorize}});
     }
     if(lpsHost&&core){
      lps=mountLpsPanel(lpsHost,{store:lpsStore,client:lpsClient,readLogs:collector.read,removeLogs:collector.remove,language:currentLanguage});
     }
     onEvent('PERMISSION_OPEN','Permission workspace opened.');
    })().catch(error=>{if(epoch===viewEpoch)unmountViews();throw error;}).finally(()=>{
     if(viewLoading===job)viewLoading=null;
    });
    viewLoading=job;
    return job;
   }
   return Object.freeze({
    api:bridge.invoke,mountViews,unmountViews,startAgent,dispose,viewer,
    authorizePlugin(context,verify){
     if(context.source!=='chat')throw denied();
     return requireCore().authorizePlugin(context,{verify,signal:context.signal});
    },
    authorizeArtifact(context,verify){
     const authority=requireCore();
     if(context.source!=='mcp')return authority.authorizeArtifact(context,{verify,signal:context.signal});
     const lease=remoteArtifacts.get(context.taskId);
     if(!lease||lease.roomId!==context.roomId||lease.sessionId!==context.agentSession||
        lease.commandId!==context.commandId||lease.catalog!==(context.mcpCatalog??null))throw denied();
     const live=()=>{if(remoteArtifacts.get(context.taskId)!==lease||lease.signal.aborted)throw denied();lease.guard();};
     const combinedVerify=async()=>{live();await lease.verify();await verify();live();};
     return authority.authorizeArtifact(context,{verify:combinedVerify,signal:lease.signal,mcpVerified:true}).then(check=>()=>{live();return check();});
    },
    executeChatWps(command,verifyRemote,onProgress,{signal,chatAgent,chatRuntime}={}){
     return requireCore().execute(command,{verifyRemote,onProgress,remoteBudgetMs:360000,userSignal:signal,chatAgent,chatRuntime});
    },
    listAuthorizedMounts(payload,{actorId:caller,moduleId,signal}={}){
     if(closed||!moduleId||caller!==actorId)throw denied();
     return listAuthorizedMountMetadata({mounts,permissions:registry,payload,signal,isActive:()=>!closed});
    },
    executeWps(command,{signal,moduleId,actorId:caller,operationId,permissionRevision}={}){
     if(moduleId&&caller!==actorId)throw denied();
     const auditOperation=typeof operationId==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(operationId)?operationId:null;
     const extensionOrigin=moduleId?{moduleId,operationId:auditOperation,permissionRevision}:null;
     return requireCore().execute(command,{userSignal:signal,extensionOrigin});
    },
    setLanguage(i){
     currentLanguage=i;
     mountEditor?.setLanguage(i);
     mountPreview?.setLanguage(['zh','en','fr','ja','es','hi'][i]??'en');
     panel?.setLanguage(i);
     approval?.setLanguage(i);
     wps?.setLanguage(i);
     lps?.setLanguage(i);
    },
    refreshArtifactHistory(){wps?.refreshHistory();},
    refreshWps(){wps?.refresh();},
    refreshLps(){lps?.refresh();},
    savePosition(){panel?.savePosition();},
    restorePosition(){panel?.restorePosition();},
   });
 }catch(e){dispose();throw e;}
}


