// A trusted caller supplies the current tree and verified agent identity.
// Production routes must not expose these methods or the CAS storage to models.
import * as ledger from '../../modules/collab/ledger.mjs';
import {clearingPlan} from '../../modules/collab/workspace-index.mjs';
const fail=code=>Object.assign(Error(code),{code});
export function createLedgerService({store,readTree,actorId,treeId,clock=Date.now}){
 if(!store?.read||!store?.compareAndSwap||typeof readTree!=='function')throw fail('COLLAB_LEDGER_PORT_REQUIRED');
 async function edit(scope,transition,args){
  for(let retry=0;retry<16;retry++){
   const tree=await readTree();
   if(tree?.id!==treeId||tree.actorId!==actorId||tree.deadline<=clock())throw fail('COLLAB_TREE_NOT_FOUND');
   const agent=tree.agents.find(a=>a.id===scope.agentId);
   if(!agent||agent.state==='TERMINATED'||agent.generation!==scope.generation)throw fail('COLLAB_SETTLEMENT_DENIED');
   const before=await store.read(),state=before??ledger.newLedger({actorId,treeId});
   const next=transition(state,{...args,expected:state.revision},agent,tree);
   if(!next.event)return next;
   if(await store.compareAndSwap(before?.revision??null,next.state))return next;
  }
  throw fail('COLLAB_STATE_CONFLICT');
 }
 return Object.freeze({
  submit(scope,{transactionId,operations,protectedInputs=[],taskId,fence}){
   return edit(scope,(state,args,agent,tree)=>{
    const task=tree.tasks.find(t=>t.id===taskId);
    if(!task||task.agentId!==agent.id||task.fence!==fence||task.state!=='SUCCEEDED'||!agent.capabilities.includes('write'))throw fail('COLLAB_SUBMISSION_DENIED');
    return ledger.prepare(state,{...args,ownerId:agent.id});
   },{transactionId,operations,protectedInputs});
  },
  // Derive the submitted lineage ONLY from the successfully completed,
  // fenced task's durable workspace; never accept model-supplied hashes.
  submitWorkspace(scope,{transactionId,taskId,fence,protectedInputs=[]}){
   return edit(scope,(state,args,agent,tree)=>{
    const task=tree.tasks.find(t=>t.id===taskId),w=tree.workspaces?.find(x=>x.taskId===taskId&&x.fence===fence&&x.generation===agent.generation);
    if(!task||task.agentId!==agent.id||task.fence!==fence||task.state!=='SUCCEEDED'||!agent.capabilities.includes('write')||
       !w||w.index.actorId!==actorId||w.index.treeId!==treeId||w.index.agentId!==agent.id)throw fail('COLLAB_SUBMISSION_DENIED');
    const {lineage}=clearingPlan(w.index,{protectedInputs});
    return ledger.prepare(state,{...args,operations:lineage,ownerId:agent.id});
   },{transactionId,protectedInputs});
  },
  settle(scope,{transactionId,recipientId}){
   return edit(scope,(state,args,agent,tree)=>{
    const parent=tree.agents.find(a=>a.id===recipientId);
    if(agent.parent!==recipientId||!parent||parent.state==='TERMINATED')throw fail('COLLAB_SETTLEMENT_DENIED');
    return ledger.settle(state,{...args,senderId:agent.id,isParent:true});
   },{transactionId,recipientId});
  },
  aggregate(scope,{transactionId,sourceIds,protectedInputs=[]}){
   return edit(scope,(state,args,agent)=>ledger.aggregate(state,{...args,ownerId:agent.id}),{transactionId,sourceIds,protectedInputs});
  },
  read:()=>store.read()
 });
}
