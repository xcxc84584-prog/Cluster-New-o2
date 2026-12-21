// Internal merge executor. No direct file handles or write authority here.
// A trusted writer port must reserve the intent, enforce RWXD and fence,
// stage bytes without publication, and recheck version at publish time.
const fail=code=>Object.assign(Error(code),{code});
const hash=/^[a-f0-9]{64}$/;
export function threeWay(base,ours,theirs){
 if(ours===theirs)return {status:'UNCHANGED',version:ours};
 if(ours===base)return {status:'FAST_FORWARD',version:theirs};
 if(theirs===base)return {status:'KEEP',version:ours};
 throw fail('COLLAB_MERGE_CONFLICT');
}
export function createMergeExecutor({writer,workspace,journal}){
 if(!writer?.verify||!writer?.reserve||!writer?.stage||!writer?.publish||!writer?.observe||!journal?.begin||!journal?.finish)throw fail('COLLAB_MERGE_PORT_REQUIRED');
 function prepare({operationId,certificate,resource,before,after}){
  if(typeof operationId!=='string'||!operationId||!resource||!certificate||
     (before!==null&&!hash.test(before||''))||(after===null&&before===null))throw fail('COLLAB_MERGE_INVALID');
  const kind=before===null?'CREATE':after===null?'DELETE':'UPDATE';
  // Existing UPDATE ports cannot accidentally gain CREATE or DELETE rights.
  if(kind!=='UPDATE'&&(typeof writer.verifyOperation!=='function'||kind==='DELETE'&&typeof writer.stageDelete!=='function'))throw fail('COLLAB_MERGE_PORT_REQUIRED');
  if(after!==null)workspace.validate(after);
  const nextHash=after?.hash??null;
  const intent={operationId,certificate,resource,before,after:nextHash,kind};
  return {intent,record:kind==='UPDATE'?{operationId,certificate,resource,before,after:nextHash}:intent};
 }
 return Object.freeze({async inspect(request){
  if(typeof journal.inspect!=='function')throw fail('COLLAB_MERGE_PORT_REQUIRED');
  const {intent,record}=prepare(request);
  const {certificate,resource,kind,before,after}=intent;
  const guard=async()=>{if(await writer.verify(certificate,resource)===false)throw fail('COLLAB_MERGE_DENIED');if(kind!=='UPDATE'&&await writer.verifyOperation(intent)===false)throw fail('COLLAB_MERGE_DENIED')};
  await guard();const entry=await journal.inspect(record);const observed=await writer.observe(resource);await guard();
  // Matching bytes are evidence, not proof of causation: external editors may
  // have written them. Never mutate the ledger or retry publication here.
  return {status:entry.status,observed,comparison:observed===after?'MATCHES_TARGET':observed===before?'MATCHES_BASELINE':'DIVERGED',requiresReconciliation:entry.status!=='COMMITTED'||observed!==after};
 },async apply(request){
  const {intent,record}=prepare(request);
  const {operationId,certificate,resource,before,kind}=intent,nextHash=intent.after,after=request.after;
  const entry=await journal.begin(record);
  if(entry.status==='COMMITTED')return entry;
  if(entry.status!=='NEW')throw fail('COLLAB_RECONCILIATION_REQUIRED');
  let possibleWrite=false;
  try{
   const guard=async()=>{if(await writer.verify(certificate,resource)===false)throw fail('COLLAB_MERGE_DENIED');if(kind!=='UPDATE'&&await writer.verifyOperation(intent)===false)throw fail('COLLAB_MERGE_DENIED')};
   await guard();
   if(await writer.observe(resource)!==before)throw fail('COLLAB_MERGE_CONFLICT');
   await writer.reserve(intent);
   if(kind==='DELETE')await writer.stageDelete(intent);
   else{
    let complete=false;
    async function* verifiedParts(){yield* workspace.read(after,{guard});complete=true;}
    await writer.stage(operationId,verifiedParts(),nextHash);
    if(!complete)throw fail('COLLAB_CONTENT_INCOMPLETE');
   }
   await guard();
   if(await writer.observe(resource)!==before)throw fail('COLLAB_MERGE_CONFLICT');
   possibleWrite=true;
   await writer.publish(intent);
   if(await writer.observe(resource)!==nextHash)throw fail('COLLAB_WRITE_VERIFY_FAILED');
   return await journal.finish(operationId,'COMMITTED');
  }catch(e){
   await journal.finish(operationId,possibleWrite?'UNKNOWN_OUTCOME':'FAILED');
   throw e;
  }
 }});
}
