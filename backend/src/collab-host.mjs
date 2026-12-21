// Internal composition point used by isolated CI fixtures and future trusted
// executors. No public route calls this. All ports are actor-scoped.
import {createRuntimeStore} from './collab-runtime-store.mjs';
import {createCollabStorage} from './collab-storage.mjs';
import {createCollabRuntime} from './collab-runtime.mjs';
import {createResourceService} from './collab-resources.mjs';
import {createWorkspace} from './collab-workspace.mjs';
import {createLedgerService} from './collab-ledger-service.mjs';
import {createMergeExecutor} from './collab-merge.mjs';
export function createInternalCollab({query,verifiedActorId,treeId,model,contexts,resolve,writer,clock,limits}){
 const store=createRuntimeStore({query,verifiedActorId,treeId});
 const storage=createCollabStorage({query,verifiedActorId});
 const runtime=createCollabRuntime({store,model,contexts,clock,limits});
 const resources=createResourceService({store:storage.domain('resources','account'),resolve,clock});
 const workspace=createWorkspace({blobs:storage.blobs});
 const ledger=createLedgerService({store:storage.domain('ledger',treeId),readTree:runtime.read,actorId:verifiedActorId.toLowerCase(),treeId,clock});
 // Merge verification is conjunctive: resource fence and the actual writer's
 // independent identity, RWXD, native permission and version checks.
 const merge=writer?createMergeExecutor({workspace,journal:storage.journal,writer:{
  verify:async(certificate,resource)=>{await resources.verify(certificate,resource);return writer.verify(certificate,resource)},
  observe:resource=>writer.observe(resource),reserve:args=>writer.reserve(args),
  stage:(id,parts,hash)=>writer.stage(id,parts,hash),
  publish:async args=>{await resources.verify(args.certificate,args.resource);await writer.verify(args.certificate,args.resource);return writer.publish(args)}
 }}):null;
 return Object.freeze({runtime,resources,workspace,ledger,merge,manifests:storage.manifests,runtimeEnabled:false});
}
