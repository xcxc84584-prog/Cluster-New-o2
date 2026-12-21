// Trusted, internal staging only; not imported by Worker HTTP/MCP routes.
// The server-provided actor and the full expected scope are always required.
import {COLLAB_CERTIFICATE_POLICY as policy} from '../../modules/core/ai-main-core.mjs';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const label=/^[A-Za-z0-9_-]{1,128}$/;
const match=(r,v)=>typeof v==='string'&&r.test(v);
const fail=code=>Object.assign(Error(code),{code});
const certificateStatuses=new Set(['CERTIFICATE_ISSUED','CERTIFICATE_REPLAYED','CERTIFICATE_REJECTED','CERTIFICATE_REVOKED','CERTIFICATE_VALID',
 'INTENT_RESERVED','INTENT_REPLAYED','RECONCILIATION_REQUIRED','RESOURCE_VERSION_CONFLICT','WRITE_OPERATION_CONFLICT','STALE_LEASE','TASK_UNAVAILABLE']);
export function createCollabCertificates({query,verifiedActorId}){
 if(typeof query!=='function'||!match(uuid,verifiedActorId))throw fail('COLLAB_AUTHORITY_REQUIRED');
 const actor=verifiedActorId.toLowerCase();
 async function run(verb,{resourceId,leaseId,treeId,taskId,generation,certificateId,observedVersion,operationId}){
  const cert=verb==='issue'?crypto.randomUUID():certificateId;
  if(!match(uuid,resourceId)||!match(uuid,leaseId)||!match(uuid,cert)||!match(label,treeId)||!match(label,taskId)||
   !match(/^[1-9][0-9]{0,18}$/,generation)||BigInt(generation)>9223372036854775807n||
   (verb==='reserve'&&(!match(uuid,operationId)||!match(/^[0-9a-f]{64}$/,observedVersion))))throw fail('COLLAB_INVALID_CERTIFICATE_REQUEST');
  const [row]=await query('SELECT cluster_o2_collab.use_lease_certificate($1::uuid,$2::uuid,$3::uuid,$4,$5::uuid,$6,$7,$8::bigint,$9::int,$10,$11::uuid) AS receipt',
   [actor,resourceId,cert,verb,leaseId,treeId,taskId,generation,verb==='issue'?policy.leaseTtlSeconds:null,
    verb==='reserve'?observedVersion:null,verb==='reserve'?operationId:null]);
  if(!certificateStatuses.has(row?.receipt?.status))throw fail('COLLAB_CERTIFICATE_UNKNOWN');
  return Object.freeze(row.receipt);
 }
 return Object.freeze({issueLease:args=>run('issue',args),verifyLease:args=>run('verify',args),
  revokeLease:args=>run('revoke',args),reserveCertifiedIntent:args=>run('reserve',args)});
}
