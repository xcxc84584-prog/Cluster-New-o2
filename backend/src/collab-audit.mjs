import {COLLAB_AUDIT_POLICY as policy} from '../../modules/core/ai-main-core.mjs';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail=code=>Object.assign(Error(code),{code});

// Internal actor-scoped consumer. This port is not registered in the Worker.
export function createCollabAudit({query,verifiedActorId}){
 if(typeof query!=='function'||typeof verifiedActorId!=='string'||!uuid.test(verifiedActorId))
  throw fail('COLLAB_AUTHORITY_REQUIRED');
 const actor=verifiedActorId.toLowerCase();
 return Object.freeze({async project({limit=policy.batchSize}={}){
  if(!Number.isInteger(limit)||limit<1||limit>policy.maxBatchSize)
   throw fail('COLLAB_INVALID_AUDIT_REQUEST');
  const [row]=await query('SELECT cluster_o2_collab.project_tree_audit($1::uuid,$2::int) AS projected',[actor,limit]);
  if(!Number.isInteger(row?.projected)||row.projected<0||row.projected>limit)
   throw fail('COLLAB_AUDIT_UNKNOWN');
  return Object.freeze({projected:row.projected});
 }});
}
