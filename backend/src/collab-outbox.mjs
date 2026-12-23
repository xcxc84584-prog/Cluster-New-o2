// Trusted, actor-scoped staging dispatcher. No HTTP/MCP route or production timer.
// Completion and durable receiving are one database transaction.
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
 async function drain({limit=32}={}){
  if(!Number.isInteger(limit)||limit<1||limit>128)throw fail('COLLAB_INVALID_OUTBOX_REQUEST');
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
 async function drainBatched({limit=32,claimBatch,finishBatch}={}){
  if(!Number.isInteger(limit)||limit<1||limit>128)throw fail('COLLAB_INVALID_OUTBOX_REQUEST');
  if(typeof claimBatch!=='function'||typeof finishBatch!=='function'){
   const fallback=await drain({limit});
   return Object.freeze({...fallback,round_trips:null,mode:'SINGLE_EVENT_FALLBACK'});
  }
  const result={delivered:0,retried:0,stale:0,round_trips:0,mode:'BATCHED'};
  const claimed=await claimBatch(actor,limit);
  result.round_trips++;
  if(!Array.isArray(claimed)||claimed.length===0)return Object.freeze(result);
  const batch=claimed.slice(0,limit).map(event=>({event,delivered:true}));
  let receipts;
  try{
   receipts=await finishBatch(actor,batch);
   result.round_trips++;
  }catch{
   // Retry marking failed outcomes if batch delivery result was lost.
   receipts=await finishBatch(actor,batch.map(item=>({event:item.event,delivered:false})));
   result.round_trips++;
  }
  for(const receipt of receipts||[]){
   if(receipt?.status==='DELIVERED')result.delivered++;
   else if(receipt?.status==='RETRY_SCHEDULED')result.retried++;
   else result.stale++;
  }
  return Object.freeze(result);
 }
 return Object.freeze({claim,deliver:event=>finish(event,true),retry:event=>finish(event,false),drain,drainBatched});
}
