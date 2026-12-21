// Trusted lock coordinator on an actor-wide CAS store. A resolver must map
// mount aliases to verified physical identities; a raw model path is rejected.
import * as domain from '../../modules/collab/resource-coordinator.mjs';
const fail=code=>Object.assign(Error(code),{code});
export function createResourceService({store,resolve,clock=Date.now}){
 if(!store?.read||!store?.compareAndSwap||typeof resolve!=='function')throw fail('COLLAB_RESOURCE_PORT_REQUIRED');
 async function change(fn,args){
  for(let i=0;i<16;i++){
   const previous=await store.read(),state=previous??domain.createResources();
   const result=fn(state,{...args,expected:state.revision,now:clock()});
   if(!result.event)return result;
   if(await store.compareAndSwap(previous?.revision??null,result.state))return result;
  }
  throw fail('COLLAB_STATE_CONFLICT');
 }
 return Object.freeze({
  async acquire({resources,...args}){
   const verified=await Promise.all(resources.map(r=>resolve(r)));
   if(verified.some(r=>!r))throw fail('COLLAB_RESOURCE_UNVERIFIED');
   return change(domain.acquire,{...args,resources:verified});
  },
  renew:args=>change(domain.renew,args),
  release:args=>change(domain.release,args),
  recover:args=>change(domain.recoverExpired,args),
  async verify(certificate,resource){
   const r=await resolve(resource);if(!r)throw fail('COLLAB_RESOURCE_UNVERIFIED');
   const s=await store.read();if(!s)throw fail('STALE_FENCING_TOKEN');
   return domain.validateWriter(s,{...certificate,now:clock()},r);
  },
  // Restrict the current rights without mutating the underlying ACL.
  async effectiveRights(resource,rights){
   const r=await resolve(resource);if(!r)throw fail('COLLAB_RESOURCE_UNVERIFIED');
   const state=await store.read(),path=r.path.map(p=>p.normalize('NFC').toLowerCase());
   const blocked=state?.locks.some(l=>l.resources.some(x=>x.physicalRoot===r.physicalRoot&&
    x.path.slice(0,Math.min(x.path.length,path.length)).every((p,i)=>p===path[i])));
   return blocked?{...rights,W:'-',D:'-',X:'-'}:{...rights};
  }
 });
}
