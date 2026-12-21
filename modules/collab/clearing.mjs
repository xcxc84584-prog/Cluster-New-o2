import {digest} from '../stream/core.mjs';
const fail=code=>{throw Object.assign(Error(code),{code})};
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const validId=x=>typeof x==='string'&&/^[a-zA-Z0-9_.:-]{1,128}$/.test(x);
// Only simple file operations with a verified canonical resource ID are
// supported in this first planner. MOVE, patch merging and side effects must
// go through a future explicit resolver. Caller supplies verified snapshots.
export function netOperations(operations,{protectedInputs=[]}={}){
 if(!Array.isArray(operations)||!Array.isArray(protectedInputs))fail('COLLAB_MANIFEST_INVALID');
 const seen=new Set(),groups=new Map(),protectedSet=new Set(protectedInputs),lineage=[];
 for(const o of operations){
  if(!validId(o.id)||seen.has(o.id)||!validId(o.resource)||!['CREATE','UPDATE','DELETE'].includes(o.kind)||
    (o.kind==='CREATE'?o.before!==null:!hash(o.before))||
    (o.kind==='DELETE'?o.after!==null:!hash(o.after)))fail('COLLAB_MANIFEST_INVALID');
  if(Object.keys(o).some(k=>!['id','resource','kind','before','after','predecessor'].includes(k)))fail('COLLAB_MANIFEST_INVALID');
  const normalized={id:o.id,resource:o.resource,kind:o.kind,before:o.before,after:o.after,...(o.predecessor!==undefined?{predecessor:o.predecessor}:{})};
  seen.add(o.id);lineage.push(normalized);
  const list=groups.get(o.resource)||[];
  if(!list.length&&o.predecessor!==undefined)fail('COLLAB_CLEARING_CONFLICT');
  list.push(normalized);groups.set(o.resource,list);
 }
 if([...protectedSet].some(k=>!seen.has(k)))fail('COLLAB_MANIFEST_INVALID');
 let plan=[];
 for(const [resource,ops] of groups){
  const first=ops[0],last=ops.at(-1);
  for(let i=1;i<ops.length;i++){
   // Both an explicit predecessor and matching hash are required. Hash
   // equality alone is not a causal ordering certificate.
   if(ops[i].predecessor!==ops[i-1].id||ops[i].before!==ops[i-1].after)fail('COLLAB_CLEARING_CONFLICT');
  }
  // DELETE -> CREATE may change identity even when content hashes match.
  if(ops.some((o,i)=>o.kind==='CREATE'&&i>0)||ops.some(o=>protectedSet.has(o.id))){
   plan.push(...ops.map(o=>({...o})));continue;
  }
  if(first.before===last.after)continue;
  plan.push({resource,kind:first.before===null?'CREATE':last.after===null?'DELETE':'UPDATE',
    before:first.before,after:last.after,sourceIds:ops.map(o=>o.id)});
 }
 // A referenced intermediate state requires preservation of global sequence.
 if(protectedSet.size)plan=lineage.map(o=>({...o}));
 const preserved=[...protectedSet].sort();
 const content=JSON.stringify({lineage,plan,protectedInputs:preserved});
 return {schema:1,lineage,plan,protectedInputs:preserved,manifestHash:digest(content)};
}
