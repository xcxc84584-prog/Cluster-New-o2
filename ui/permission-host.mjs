import {createAgentBridge} from './agent-bridge.mjs';
// Composition boundary: only the UI gets mutation APIs; other modules get the bridge.
import {createPermissionRegistry} from './permission-registry/index.mjs';
import {openPermissionStorage} from './permission-registry/storage.mjs';
import {createMountRegistry} from './permission-registry/mounts.mjs';
import {openMountStorage} from './permission-registry/mount-storage.mjs';
import {mountPermissionPanel} from './permission-registry/panel.mjs';
import {createPermissionBridge} from './permission-registry/bridge.mjs';
import {createCommandCore} from './command-core/index.mjs';
import {createWps} from './wps/index.mjs';
import {mountWpsPanel} from './wps/panel.mjs';
export async function attachPermissionWorkspace(host,{account,language,wpsHost,collector,executeArtifact,onProgress=()=>{},onEvent=()=>{}}){
 // The authenticated host provides id; visitor id is the generation, not visitor_id.
 const actorId=JSON.stringify([account.kind||'google',account.id]);
 let store,memory,registry,mounts,bridge,panel,wps,core,agent;
 const dispose=()=>{agent?.dispose();core?.dispose();wps?.dispose();panel?.dispose();bridge?.dispose();mounts?.dispose();registry?.dispose();memory?.close();store?.close();};
 try{
   store=await openPermissionStorage();memory=await openMountStorage();onProgress();
   registry=createPermissionRegistry({store,actorId});mounts=createMountRegistry({store:memory,actorId});
   bridge=createPermissionBridge(registry);
   panel=await mountPermissionPanel(host,{registry,mounts,language,viewKey:'cluster-o2:permission-view:'+actorId,audit:(event,status)=>collector?.addEvent({plugin_id:'permission-registry',task_id:event,category:'SECURITY',event_type:event,status,message:event,attributes:{source:'modules/permission-registry/panel.mjs'}})});onProgress();
   if(wpsHost&&collector){
     core=createCommandCore({actorId,storage:localStorage,engine:createWps({permissions:registry,mounts}),
       approve:detail=>wps.authorization(detail),audit:event=>collector.addEvent(event),
       collabApi:async(op,args,{signal,factorCeilings,remote}={})=>{
        const body={op,actorId:account.id,...(remote?{remote}:{})};
        if(op==='create'){body.prompt=args.prompt;body.budget=Number(args.budget);if(args.profile!==undefined)body.profileLevel=args.profile;if(factorCeilings!==undefined)body.factorCeilings=factorCeilings}
        else if(op!=='status'){body.treeId=args['tree-id'];if(op==='run'&&args.drain!==undefined){if(!['yes','no'].includes(args.drain))throw Object.assign(Error('INVALID_REQUEST'),{code:'INVALID_REQUEST'});body.drain=args.drain==='yes'}}
        const response=await fetch('/api/v1/collab',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(op==='run'?360000:10000)]):AbortSignal.timeout(op==='run'?360000:10000)});
        const data=await response.json();if(!response.ok)throw Object.assign(Error(data.error||'COLLAB_RUNTIME_UNAVAILABLE'),{code:data.error||'COLLAB_RUNTIME_UNAVAILABLE'});
        return data;
       }});
     agent=createAgentBridge(account,core,onEvent);
     wps=mountWpsPanel(wpsHost,{core,mounts,agent,readLogs:collector.read,removeLogs:collector.remove,executeArtifact,language});
   }
   onProgress();onEvent('PERMISSION_OPEN','Permission workspace opened.');
   return Object.freeze({api:bridge.invoke,authorizeArtifact(context,verify){if(!core)throw Error("ARTIFACT_UNAVAILABLE");return core.authorizeArtifact(context,{verify,signal:context.signal});},refreshArtifactHistory(){wps?.refreshHistory();},executeChatWps(command,verifyRemote,onProgress){if(!core)throw Error("WPS_UNAVAILABLE");return core.execute(command,{verifyRemote,onProgress,remoteBudgetMs:360000});},setLanguage(i){panel.setLanguage(i);wps?.setLanguage(i);},refreshWps(){wps?.refresh();},savePosition:panel.savePosition,restorePosition:panel.restorePosition,dispose});
 }catch(e){dispose();throw e;}
}


