// Owner-only PostgreSQL ports for internal runtime. All keys are tenant-scoped.
import {digest} from '../../modules/stream/core.mjs';
const fail=code=>Object.assign(Error(code),{code});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hash=/^[a-f0-9]{64}$/;
function toBase64(bytes){
 const chunk=8192;
 const parts=[];
 for(let i=0;i<bytes.length;i+=chunk){
  parts.push(String.fromCharCode(...bytes.subarray(i,i+chunk)));
 }
 return btoa(parts.join(''));
}
function fromBase64(str){
 const bin=atob(str.replace(/\s+/g,''));
 const out=new Uint8Array(bin.length);
 for(let i=0;i<bin.length;i++)out[i]=bin.charCodeAt(i);
 return out;
}
export function createCollabStorage({query,verifiedActorId}){
 if(typeof query!=='function'||!uuid.test(verifiedActorId||''))throw fail('COLLAB_AUTHORITY_REQUIRED');
 const actor=verifiedActorId.toLowerCase();
 function domain(name,scope){
  if(!['resources','ledger'].includes(name)||!/^[A-Za-z0-9_-]{1,128}$/.test(scope))throw fail('COLLAB_INVALID_DOMAIN');
  if(name==='resources'&&scope!=='account')throw fail('COLLAB_INVALID_DOMAIN');
  return Object.freeze({
   async read(){const [row]=await query('SELECT state FROM cluster_o2_collab_runtime.runtime_domain WHERE actor_id=$1::uuid AND domain=$2 AND scope=$3',[actor,name,scope]);return row?.state??null;},
   async compareAndSwap(expected,state){
    if(!Number.isSafeInteger(state?.revision)||state.revision!==(expected===null?1:expected+1)||name==='ledger'&&(state.actorId!==actor||state.treeId!==scope))throw fail('COLLAB_INVALID_DOMAIN');
    const args=[actor,name,scope,state.revision,JSON.stringify(state)];
    const sql=expected===null?'INSERT INTO cluster_o2_collab_runtime.runtime_domain VALUES($1::uuid,$2,$3,$4::int,$5::jsonb) ON CONFLICT DO NOTHING RETURNING revision':
     'UPDATE cluster_o2_collab_runtime.runtime_domain SET revision=$4::int,state=$5::jsonb WHERE actor_id=$1::uuid AND domain=$2 AND scope=$3 AND revision=$6::int RETURNING revision';
    return (await query(sql,expected===null?args:[...args,expected])).length===1;
   }
  });
 }
 const blobs=Object.freeze({
  async putIfAbsent(key,bytes){
   if(!hash.test(key)||!(bytes instanceof Uint8Array)||bytes.length>1048576||digest(bytes)!==key)throw fail('COLLAB_CONTENT_CORRUPT');
   await query("INSERT INTO cluster_o2_collab_runtime.content_chunk(actor_id,hash,bytes) VALUES($1::uuid,$2,decode($3,'base64')) ON CONFLICT DO NOTHING",[actor,key,toBase64(bytes)]);
  },
  async get(key){
   if(!hash.test(key))throw fail('COLLAB_CONTENT_CORRUPT');
   const [row]=await query("SELECT encode(bytes,'base64') AS data FROM cluster_o2_collab_runtime.content_chunk WHERE actor_id=$1::uuid AND hash=$2",[actor,key]);
   return row?fromBase64(row.data):null;
  }
 });
 const manifests=Object.freeze({
  async get(snapshotId){
   if(!uuid.test(snapshotId||''))throw fail('COLLAB_MANIFEST_INVALID');
   const [row]=await query('SELECT manifest FROM cluster_o2_collab_runtime.content_manifest WHERE actor_id=$1::uuid AND snapshot_id=$2::uuid',[actor,snapshotId]);
   return row?.manifest??null;
  },
  async pin(snapshotId,manifest){
   if(!uuid.test(snapshotId||'')||!Array.isArray(manifest?.chunks)||manifest.chunks.length>512||!hash.test(manifest.hash)||manifest.chunks.some(c=>!hash.test(c.hash)))throw fail('COLLAB_MANIFEST_INVALID');
   const payload=JSON.stringify(manifest),keys=[...new Set(manifest.chunks.map(c=>c.hash))];
   // One statement: a missing chunk rolls back both the manifest and references.
   const [row]=await query(`WITH inserted AS (
     INSERT INTO cluster_o2_collab_runtime.content_manifest VALUES($1::uuid,$2::uuid,$3::jsonb) ON CONFLICT DO NOTHING RETURNING snapshot_id
    ), refs AS (
     INSERT INTO cluster_o2_collab_runtime.content_reference SELECT $1::uuid,i.snapshot_id,h FROM inserted i CROSS JOIN unnest($4::text[]) h RETURNING hash
    ) SELECT EXISTS(SELECT 1 FROM inserted) AS created`,[actor,snapshotId,payload,keys]);
   if(row?.created)return true;
   const [prior]=await query('SELECT manifest=$3::jsonb AS same FROM cluster_o2_collab_runtime.content_manifest WHERE actor_id=$1::uuid AND snapshot_id=$2::uuid',[actor,snapshotId,payload]);
   if(!prior?.same)throw fail('IDEMPOTENCY_CONFLICT');return false;
  },
  async release(snapshotId){
   if(!uuid.test(snapshotId||''))throw fail('COLLAB_MANIFEST_INVALID');
   return (await query('DELETE FROM cluster_o2_collab_runtime.content_manifest WHERE actor_id=$1::uuid AND snapshot_id=$2::uuid RETURNING snapshot_id',[actor,snapshotId])).length===1;
  },
  // Old unreferenced uploads only; the FK protects concurrent pinning. A pin
  // racing with collection fails atomically and must re-upload missing chunks.
  async collect(limit=100){
   if(!Number.isSafeInteger(limit)||limit<1||limit>1000)throw fail('COLLAB_CONTENT_LIMIT');
   return (await query(`DELETE FROM cluster_o2_collab_runtime.content_chunk c WHERE c.actor_id=$1::uuid AND c.hash IN
    (SELECT x.hash FROM cluster_o2_collab_runtime.content_chunk x WHERE x.actor_id=$1::uuid AND x.created_at<clock_timestamp()-interval '24 hours'
     AND NOT EXISTS(SELECT 1 FROM cluster_o2_collab_runtime.content_reference r WHERE r.actor_id=x.actor_id AND r.hash=x.hash)
     ORDER BY x.created_at LIMIT $2::int FOR UPDATE SKIP LOCKED) RETURNING hash`,[actor,limit])).length;
  }
 });
 const journal=Object.freeze({
  async inspect(intent){
   if(!uuid.test(intent.operationId||''))throw fail('COLLAB_MERGE_INVALID');
   const [row]=await query('SELECT status,fingerprint FROM cluster_o2_collab_runtime.merge_journal WHERE actor_id=$1::uuid AND operation_id=$2::uuid',[actor,intent.operationId]);
   if(!row)throw fail('COLLAB_MERGE_NOT_FOUND');
   if(row.fingerprint!==digest(JSON.stringify(intent)))throw fail('IDEMPOTENCY_CONFLICT');
   return {status:row.status};
  },
  async begin(intent){
   if(!uuid.test(intent.operationId||''))throw fail('COLLAB_MERGE_INVALID');
   const fingerprint=digest(JSON.stringify(intent));
   const records=await query("INSERT INTO cluster_o2_collab_runtime.merge_journal VALUES($1::uuid,$2::uuid,$3,'PENDING') ON CONFLICT DO NOTHING RETURNING status",[actor,intent.operationId,fingerprint]);
   if(records.length===1)return {status:'NEW'};
   const [row]=await query('SELECT status,fingerprint FROM cluster_o2_collab_runtime.merge_journal WHERE actor_id=$1::uuid AND operation_id=$2::uuid',[actor,intent.operationId]);
   if(row?.fingerprint!==fingerprint)throw fail('IDEMPOTENCY_CONFLICT');
   return {status:row.status};
  },
  async finish(operationId,status){
   if(!uuid.test(operationId||'')||!['COMMITTED','FAILED','UNKNOWN_OUTCOME'].includes(status))throw fail('COLLAB_MERGE_INVALID');
   const [row]=await query("UPDATE cluster_o2_collab_runtime.merge_journal SET status=$3 WHERE actor_id=$1::uuid AND operation_id=$2::uuid AND status='PENDING' RETURNING status",[actor,operationId,status]);
   if(!row)throw fail('COLLAB_RECONCILIATION_REQUIRED');return row;
  }
 });
 return Object.freeze({domain,blobs,manifests,journal});
}
