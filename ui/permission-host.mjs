// Composition boundary: only the UI gets mutation APIs; other modules get the bridge.
import {createPermissionRegistry} from './permission-registry/index.mjs';
import {openPermissionStorage} from './permission-registry/storage.mjs';
import {createMountRegistry} from './permission-registry/mounts.mjs';
import {openMountStorage} from './permission-registry/mount-storage.mjs';
import {mountPermissionPanel} from './permission-registry/panel.mjs';
import {createPermissionBridge} from './permission-registry/bridge.mjs';
export async function attachPermissionWorkspace(host,{account,language,onEvent=()=>{}}){
 // The authenticated host provides id; visitor id is the generation, not visitor_id.
 const actorId=JSON.stringify([account.kind||'google',account.id]);
 let store,memory,registry,mounts,bridge,panel;
 const dispose=()=>{panel?.dispose();bridge?.dispose();mounts?.dispose();registry?.dispose();memory?.close();store?.close();};
 try{
   store=await openPermissionStorage();memory=await openMountStorage();
   registry=createPermissionRegistry({store,actorId});mounts=createMountRegistry({store:memory,actorId});
   bridge=createPermissionBridge(registry);
   panel=await mountPermissionPanel(host,{registry,mounts,language,viewKey:'cluster-o2:permission-view:'+actorId});
   onEvent('PERMISSION_OPEN','Permission workspace opened.');
   return Object.freeze({api:bridge.invoke,setLanguage:panel.setLanguage,savePosition:panel.savePosition,restorePosition:panel.restorePosition,dispose});
 }catch(e){dispose();throw e;}
}

