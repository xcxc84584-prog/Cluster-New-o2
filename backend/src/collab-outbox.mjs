// Trusted, actor-scoped staging dispatcher. No HTTP/MCP route or production timer.
// Completion and durable receiving are one database transaction.
import {TEXT_PLUGIN_POLICY as policy} from '../../modules/core/ai-main-core.mjs';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const valid=(r,v)=>typeof v==='string'&&r.test(v);
const fail=code=>Object.assign(Error(code),{code});
export function createCollabOutbox({query,verifiedActorId}){
 if(typeof query!=='function'||!valid(uuid,verifiedActorId))throw fail('COLLAB_AUTHORITY_REQUIRED');
 const actor=verifiedActorId.toLowerCase();
 async function claim(){
  const [row]=await query('SELECT cluster_o2_collab.claim_tree_event($1::uuid,$2::uuid) AS receipt',[actor,crypto.randomUUID()]);
  if(!['EMPTY','CLAIMED'].includes(row?.receipt?.status))throw fail('COLLAB_OUTBOX_UNKNOWN');
  return Object.freeze(row.receipt);
 }
 async function finish(event,delivered){
  if(!valid(/^[A-Za-z0-9_-]{1,128}$/,event?.treeId)||!Number.isInteger(event.revision)||event.revision<0||event.revision>2147483647||
   !valid(uuid,event.claimId)||!valid(/^[1-9][0-9]{0,18}$/,event.attempt)||BigInt(event.attempt)>9223372036854775807n)
   throw fail('COLLAB_INVALID_OUTBOX_REQUEST');
  const [row]=await query('SELECT cluster_o2_collab.finish_tree_event($1::uuid,$2,$3::int,$4::uuid,$5::bigint,$6::boolean) AS receipt',
   [actor,event.treeId,event.revision,event.claimId,event.attempt,delivered]);
  if(!['DELIVERED','RETRY_SCHEDULED','STALE_CLAIM'].includes(row?.receipt?.status))throw fail('COLLAB_OUTBOX_UNKNOWN');
  return Object.freeze(row.receipt);
 }
 async function drain({limit=policy.maxOutboxBatch}={}){
  if(!Number.isInteger(limit)||limit<1||limit>policy.maxOutboxLimit)throw fail('COLLAB_INVALID_OUTBOX_REQUEST');
  const result={delivered:0,retried:0,stale:0};
  for(let i=0;i<limit;i++){
   const event=await claim();
   if(event.status==='EMPTY')break;
   let receipt;
   try{receipt=await finish(event,true);}
   catch{
    // The previous transaction may have committed despite a lost response.
    // Failure cannot revert a delivered receipt. If DB is unavailable, the lease
    // expires and another dispatcher can reclaim; propagate the second error.
    receipt=await finish(event,false);
   }
   if(receipt.status==='DELIVERED')result.delivered++;
   else if(receipt.status==='RETRY_SCHEDULED')result.retried++;
   else result.stale++;
  }
  return Object.freeze(result);
 }
 // The actual receiver is an SQL inbox, not an external side effect. Run
 // bounded claim + durable delivery in one transaction, using the existing
 // actor-scoped, privilege-restricted functions. The recursion sees earlier
 // delivery writes, so successive revisions of the same tree retain order.
 // An unknown response must never be treated as a failed delivery: the
 // next drain sees delivered rows and cannot insert duplicate inbox entries.
 async function drainBatched({limit=policy.maxOutboxBatch,claimBatch,finishBatch}={}){
  if(!Number.isInteger(limit)||limit<1||limit>policy.maxOutboxLimit)throw fail('COLLAB_INVALID_OUTBOX_REQUEST');
  if(claimBatch===undefined&&finishBatch===undefined){
   const claims=Array.from({length:limit},()=>crypto.randomUUID());
   const rows=await query(`WITH RECURSIVE batch(n,receipt) AS (
    SELECT 0, '{"status":"DELIVERED"}'::jsonb
    UNION ALL
    SELECT b.n+1, CASE WHEN c.receipt->>'status'='CLAIMED' THEN
     cluster_o2_collab.finish_tree_event($1::uuid,c.receipt->>'treeId',
      (c.receipt->>'revision')::int,(c.receipt->>'claimId')::uuid,
      (c.receipt->>'attempt')::bigint,true) ELSE c.receipt END
    FROM batch b
    CROSS JOIN LATERAL (
     SELECT CASE WHEN b.n < cardinality($2::uuid[]) AND b.receipt->>'status'='DELIVERED'
      THEN cluster_o2_collab.claim_tree_event($1::uuid,($2::uuid[])[b.n+1])
      ELSE '{"status":"EMPTY"}'::jsonb END AS receipt OFFSET 0
    ) c
    WHERE b.n < cardinality($2::uuid[]) AND b.receipt->>'status'='DELIVERED'
   ) SELECT receipt FROM batch WHERE n>0 ORDER BY n`,[actor,claims]);
   if(!Array.isArray(rows)||rows.length<1||rows.length>limit||rows.some((r,i)=>!['DELIVERED','EMPTY','STALE_CLAIM','RETRY_SCHEDULED'].includes(r?.receipt?.status)||i<rows.length-1&&r.receipt.status!=='DELIVERED'))throw fail('COLLAB_OUTBOX_UNKNOWN');
   return Object.freeze({delivered:rows.filter(r=>r.receipt.status==='DELIVERED').length,
    retried:rows.filter(r=>r.receipt.status==='RETRY_SCHEDULED').length,
    stale:rows.filter(r=>r.receipt.status==='STALE_CLAIM').length,round_trips:1,mode:'SQL_ATOMIC_BATCH'});
  }
  // Explicit adapter is retained for a trusted staging receiver, but must
  // return a complete, unique bounded claim and a receipt for each item.
  if(typeof claimBatch!=='function'||typeof finishBatch!=='function')throw fail('COLLAB_INVALID_OUTBOX_REQUEST');
  const result={delivered:0,retried:0,stale:0,round_trips:1,mode:'BATCHED'};
  const claimed=await claimBatch(actor,limit);
  if(!Array.isArray(claimed)||claimed.length>limit)throw fail('COLLAB_OUTBOX_UNKNOWN');
  if(!claimed.length)return Object.freeze(result);
  const seen=new Set();
  for(const e of claimed){
   if(!valid(/^[A-Za-z0-9_-]{1,128}$/,e?.treeId)||!Number.isInteger(e.revision)||e.revision<0||e.revision>2147483647||
    !valid(uuid,e.claimId)||!valid(/^[1-9][0-9]{0,18}$/,e.attempt)||BigInt(e.attempt)>9223372036854775807n)throw fail('COLLAB_INVALID_OUTBOX_REQUEST');
   const key=JSON.stringify([e.treeId,e.revision]);
   if(seen.has(key))throw fail('COLLAB_OUTBOX_UNKNOWN');seen.add(key);
  }
  const batch=claimed.map(event=>({event,delivered:true}));
  let receipts;
  try{result.round_trips++;receipts=await finishBatch(actor,batch);}
  catch{result.round_trips++;receipts=await finishBatch(actor,batch.map(item=>({event:item.event,delivered:false})));}
  if(!Array.isArray(receipts)||receipts.length!==batch.length||receipts.some(r=>!['DELIVERED','RETRY_SCHEDULED','STALE_CLAIM'].includes(r?.status)))throw fail('COLLAB_OUTBOX_UNKNOWN');
  for(const receipt of receipts){
   if(receipt.status==='DELIVERED')result.delivered++;
   else if(receipt.status==='RETRY_SCHEDULED')result.retried++;
   else result.stale++;
  }
  return Object.freeze(result);
 }
 return Object.freeze({claim,deliver:event=>finish(event,true),retry:event=>finish(event,false),drain,drainBatched});
}
