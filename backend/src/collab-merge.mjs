// Internal merge executor. No direct file handles or write authority here.
// A trusted writer port must reserve the intent, enforce RWXD and fence,
// stage bytes without publication, and recheck version at publish time.
const fail=code=>Object.assign(Error(code),{code});
export function threeWay(base,ours,theirs){
 if(ours===theirs)return {status:'UNCHANGED',version:ours};
 if(ours===base)return {status:'FAST_FORWARD',version:theirs};
 if(theirs===base)return {status:'KEEP',version:ours};
 throw fail('COLLAB_MERGE_CONFLICT');
}
export function createMergeExecutor({writer,workspace,journal}){
 if(!writer?.verify||!writer?.reserve||!writer?.stage||!writer?.publish||!writer?.observe||!journal?.begin||!journal?.finish)throw fail('COLLAB_MERGE_PORT_REQUIRED');
 return Object.freeze({async apply({operationId,certificate,resource,before,after}){
  if(typeof operationId!=='string'||!operationId||!resource||!certificate||!after)throw fail('COLLAB_MERGE_INVALID');
  workspace.validate(after);
  const entry=await journal.begin({operationId,certificate,resource,before,after:after.hash});
  if(entry.status==='COMMITTED')return entry;
  if(entry.status!=='NEW')throw fail('COLLAB_RECONCILIATION_REQUIRED');
  let possibleWrite=false;
  try{
   await writer.verify(certificate,resource);
   if(await writer.observe(resource)!==before)throw fail('COLLAB_MERGE_CONFLICT');
   await writer.reserve({operationId,certificate,resource,before,after:after.hash});
   const guard=()=>writer.verify(certificate,resource);
   let complete=false;
   async function* verifiedParts(){yield* workspace.read(after,{guard});complete=true;}
   await writer.stage(operationId,verifiedParts(),after.hash);
   if(!complete)throw fail('COLLAB_CONTENT_INCOMPLETE');
   await guard();
   if(await writer.observe(resource)!==before)throw fail('COLLAB_MERGE_CONFLICT');
   possibleWrite=true;
   await writer.publish({operationId,certificate,resource,before,after:after.hash});
   if(await writer.observe(resource)!==after.hash)throw fail('COLLAB_WRITE_VERIFY_FAILED');
   return await journal.finish(operationId,'COMMITTED');
  }catch(e){
   await journal.finish(operationId,possibleWrite?'UNKNOWN_OUTCOME':'FAILED');
   throw e;
  }
 }});
}
