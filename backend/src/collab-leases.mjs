// Internal staging-only port. The result cannot authorize a file write.
import {COLLAB_FACTOR} from '../../modules/core/ai-main-core.mjs';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const valid=(r,v)=>typeof v==='string'&&r.test(v);
const id=/^[A-Za-z0-9_-]{1,128}$/;
const version=/^[0-9a-f]{64}$/;
const fail=code=>Object.assign(Error(code),{code});
const statuses=new Set(['LEASE_ACQUIRED','LEASE_REPLAYED','LEASE_REQUEST_CONFLICT','RESOURCE_BUSY',
 'STALE_LEASE','TASK_UNAVAILABLE','LEASE_RELEASED','RESOURCE_VERSION_CONFLICT','WRITE_OPERATION_CONFLICT',
 'INTENT_RESERVED','INTENT_REPLAYED','RECONCILIATION_REQUIRED','LEASE_RENEWED']);
export function createCollabLeases({query,verifiedActorId}){
 if(typeof query!=='function'||!valid(uuid,verifiedActorId))throw fail('COLLAB_AUTHORITY_REQUIRED');
 const actor=verifiedActorId.toLowerCase();
 async function run(verb,{resourceId,treeId,taskId,leaseId,generation,baseVersion,observedVersion,operationId,
  durationSeconds=COLLAB_FACTOR.leaseSeconds.default}){
  const leaseDuration=['acquire','renew'].includes(verb);
  const {min,max}=COLLAB_FACTOR.leaseSeconds, v=verb==='acquire'?baseVersion:verb==='reserve'?observedVersion:null;
  if(!valid(uuid,resourceId)||!valid(uuid,leaseId)||!valid(id,treeId)||!valid(id,taskId)||
   (verb!=='acquire'&&(!valid(/^[1-9][0-9]{0,18}$/,generation)||BigInt(generation)>9223372036854775807n))||
   (['acquire','reserve'].includes(verb)&&!valid(version,v))||
   (leaseDuration&&(!Number.isInteger(durationSeconds)||durationSeconds<min||durationSeconds>max))||
   (verb==='reserve'&&!valid(uuid,operationId)))throw fail('COLLAB_INVALID_LEASE_REQUEST');
  const [row]=await query('SELECT cluster_o2_collab.change_lease($1::uuid,$2::uuid,$3,$4::uuid,$5,$6,$7::bigint,$8,$9::int,$10::uuid) AS receipt',
   [actor,resourceId,verb,leaseId,treeId,taskId,verb==='acquire'?null:generation,v,leaseDuration?durationSeconds:null,verb==='reserve'?operationId:null]);
  if(!statuses.has(row?.receipt?.status))throw fail('COLLAB_LEASE_UNKNOWN');
  return Object.freeze(row.receipt);
 }
 return Object.freeze({acquire:args=>run('acquire',args),renew:args=>run('renew',args),
  release:args=>run('release',args),reserveWriteIntent:args=>run('reserve',args)});
}
