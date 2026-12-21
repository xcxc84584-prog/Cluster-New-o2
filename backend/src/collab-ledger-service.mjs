// A trusted caller supplies the current tree and verified agent identity.
// Production routes must not expose these methods or the CAS storage to models.
import * as ledger from '../../modules/collab/ledger.mjs';
import {digest} from '../../modules/stream/core.mjs';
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
  // Session-independent deterministic transaction ID. Both preparation and
  // transfer to the verified parent occur within one ledger CAS.
  async settleCompleted(scope){
   const transactionId='ws_'+digest(JSON.stringify([treeId,scope.taskId,scope.fence]));
   const result=await edit(scope,(state,args,agent,tree)=>{
    const task=tree.tasks.find(t=>t.id===scope.taskId),w=tree.workspaces?.find(x=>x.taskId===scope.taskId&&x.fence===scope.fence&&x.generation===scope.generation);
    if(!task||task.agentId!==agent.id||task.fence!==scope.fence||task.state!=='SUCCEEDED')throw fail('COLLAB_SUBMISSION_DENIED');
    if(!w||!w.index.operations.length)return {state,event:null};
    if(!agent.capabilities.includes('write')||w.index.actorId!==actorId||w.index.treeId!==treeId||w.index.agentId!==agent.id)throw fail('COLLAB_SUBMISSION_DENIED');
    const {lineage}=clearingPlan(w.index);
    let next=ledger.prepare(state,{...args,transactionId,ownerId:agent.id,operations:lineage});
    if(!agent.parent)return next;
    const parent=tree.agents.find(a=>a.id===agent.parent);
    if(!parent||parent.state==='TERMINATED')throw fail('COLLAB_SETTLEMENT_DENIED');
    const tx=next.state.transactions.find(t=>t.id===transactionId);
    if(tx.status==='CONSUMED'&&tx.recipientId===parent.id)return {state,event:null};
    const settled=ledger.settle(next.state,{expected:next.state.revision,transactionId,senderId:agent.id,recipientId:parent.id,isParent:true});
    if(!settled.event)return next;
    settled.state.revision=state.revision+1;settled.event.revision=settled.state.revision;return settled;
   },{});
   const tx=result.state.transactions.find(t=>t.id===transactionId);
   return tx?{status:tx.status,transactionId,manifestHash:tx.manifest.manifestHash}:{status:'NO_CHANGES'};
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
