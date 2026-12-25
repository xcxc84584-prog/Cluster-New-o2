import {sanitizeCollabBudgetDiagnostic} from '../../modules/core/execution-contract.mjs';
// Browser executes the same Chat linker with the room's personal key. The
// Worker retains the only authoritative tree, leases and measured token usage.
// No client-provided state, receipt totals or API keys are persisted here.
import * as tree from '../../modules/runtime/tree.mjs';
import {CHAT_POLICY,IMAGINE_WEB_POLICY} from '../../modules/core/ai-main-core.mjs';
const fail=code=>Object.assign(Error(code),{code});
const uuid=/^[0-9a-f-]{36}$/i;
const bytes=v=>new TextEncoder().encode(JSON.stringify(v)).length;
export function createBrowserRuntime({store,actorId,treeId,clock=Date.now}){
 function check(state,{allowCancelRequested=false,allowStopped=false}={}){
  if(!state||state.id!==treeId||state.actorId!==actorId||state.mode!=='AUTONOMOUS'||state.remoteSessionId)throw fail('COLLAB_AUTHORITY_REQUIRED');
  if(!allowStopped&&state.stopped||clock()>=state.deadline)throw fail('COLLAB_TASK_EXPIRED');
  if(!allowCancelRequested&&state.cancelRequested)throw fail('COLLAB_CANCEL_REQUESTED');
  return state;
 }
 function current(s,{taskId,fence,generation,agentId},now,{allowCancelRequested=false,allowExpired=false}={}){
  const t=s.tasks.find(x=>x.id===taskId),a=s.agents.find(x=>x.id===agentId);
  if(!t||!a||t.agentId!==a.id||t.state!=='RUNNING'||t.fence!==fence||a.generation!==generation||a.state==='TERMINATED'||(!allowExpired&&now>=t.expiresAt))throw fail('STALE_FENCING_TOKEN');
  if(!allowCancelRequested&&t.cancelRequested)throw fail('COLLAB_CANCEL_REQUESTED');
  return {t,a};
 }
 async function change(fn,opts={}){
  for(let i=0;i<16;i++){
   const s=check(await store.read(),opts),now=clock();
   const next=tree.mutateBatch(s,s.revision,draft=>{const result=fn(draft,now,s);if(result?.event){result.event=tree.advanceWorkHorizonInPlace(draft,result.event,now);if(result.event.type==='TASK_CLAIMED'&&draft.renewableTime){const t=draft.tasks.find(t=>t.id===result.event.taskId);t.expiresAt=Math.min(draft.deadline,now+draft.limits.leaseSeconds*1000)}}return result;});
   if(!next.event)return next.state;
   const status=await store.commit(s.revision,next.state,next.event);
   if(status==='COMMITTED')return next.state;
   if(status!=='STATE_CONFLICT')throw fail(status);
  }
  throw fail('COLLAB_STATE_CONFLICT');
 }
 const remaining=(s,a)=>a.budget-a.used-s.agents.filter(x=>x.parent===a.id).reduce((n,x)=>n+x.budget,0);
 const reservedChildren=(s,a)=>s.agents.filter(x=>x.parent===a.id).reduce((n,x)=>n+x.budget,0);
 const hasUnconfirmedChildReserve=(s,parentId)=>{
  const kids=s.agents.filter(x=>x.parent===parentId);
  return kids.some(c=>c.budget>c.used&&!tree.isAgentBudgetReclaimable(s,c));
 };
 async function claim(){
  const modelRunId=crypto.randomUUID();let selected;
  const s=await change((draft,now,original)=>{
   const next=tree.claimReady(original,{expected:original.revision,now});
   const t=next.state.tasks.find(x=>x.id===next.event.taskId);
   // The previous uncertain provider request or writer is never replayed.
   if(t.pendingModel)throw fail('COLLAB_RECONCILIATION_REQUIRED');
   Object.assign(draft,{tasks:next.state.tasks});
   t.modelRunId=modelRunId;t.modelRound=0;t.modelOutcome=null;delete t.lastModelReceipt;
   selected=t.id;return {event:next.event};
  });
  const t=s.tasks.find(x=>x.id===selected),a=s.agents.find(x=>x.id===t.agentId);
  const children=(t.terminalChildDependencies||[]).map(id=>s.tasks.find(x=>x.id===id)).filter(Boolean).map(x=>({taskId:x.id,status:x.state,result:x.result??null}));
  return {scope:{actorId,treeId,taskId:t.id,agentId:a.id,parentAgentId:a.parent,fence:t.fence,generation:a.generation,round:t.attempt,modelRunId,profileLevel:s.profileLevel,renewableTime:s.renewableTime===true,capabilities:a.capabilities,prompt:t.prompt,budget:remaining(s,a)},context:t.context??null,heartbeatSeconds:s.limits.heartbeatSeconds,workDeadline:s.deadline,renewableTime:s.renewableTime===true,leaseExpiresAt:t.expiresAt,previous:t.attempt>1?{result:t.result??null,children}:null};
 }
 function validateScope(s,scope,now,opts={}){check(s,opts);current(s,scope,now,opts);}
 async function verify(scope){
  const s=check(await store.read());const {t}=current(s,scope,clock());return {verified:true,workDeadline:s.deadline,leaseExpiresAt:t.expiresAt,renewableTime:s.renewableTime===true};
 }
 async function renew(scope){
  if(typeof store.renew==='function'){const status=await verify(scope);await store.renew(scope);return status;}
  const s=await change((s,now)=>{
   const {t}=current(s,scope,now);
   t.expiresAt=Math.min(s.deadline,now+s.limits.leaseSeconds*1000);
   return {event:{type:'TASK_LEASE_RENEWED',taskId:t.id,fence:t.fence}};
  });return {verified:true,workDeadline:s.deadline,leaseExpiresAt:s.tasks.find(t=>t.id===scope.taskId).expiresAt,renewableTime:s.renewableTime===true};
 }
 async function beginModel(scope,body){
  if(!uuid.test(body?.requestId||'')||!Number.isSafeInteger(body.round)||body.round<1)throw fail('COLLAB_INVALID_TASK');
  let budget;
  await change((s,now)=>{
   const {t,a}=current(s,scope,now);
   if(body.taskId!==t.modelRunId||body.roomId!==treeId||body.profileLevel!==s.profileLevel||body.round!==t.modelRound+1||t.pendingModel||t.modelOutcome&&t.modelOutcome!=='READY')throw fail('COLLAB_MODEL_SEQUENCE_INVALID');
   budget=remaining(s,a);
   if(budget<0)throw fail('COLLAB_BUDGET_EXCEEDED');
   t.pendingModel={requestId:body.requestId,round:body.round,phase:'PREPARED'};
   return {event:{type:'COLLAB_MODEL_PENDING',taskId:t.id,fence:t.fence}};
  });
  return budget;
 }
 // Exact provider input count is authoritative; first reclaim unused budget from
 // confirmed settled terminal children (allowing Main/Root recovery), then borrow
 // only unallocated parent tokens while reserving a measured parent continuation.
 // Never increase tree_total, consume live/unknown reserves or infer usage.
 async function topUpPreparedModel(scope,body,{inputTokens,outputCap,onDiagnostic=null}){
  if(!Number.isSafeInteger(inputTokens)||inputTokens<0||!Number.isSafeInteger(outputCap)||outputCap<CHAT_POLICY.minOutputTokens)throw fail('COLLAB_INVALID_TASK');
  let effective,diag=null;
  await change((s,now)=>{
   const {t,a}=current(s,scope,now);
   if(t.pendingModel?.requestId!==body.requestId||t.pendingModel.round!==body.round||t.pendingModel.phase!=='PREPARED')throw fail('COLLAB_MODEL_SEQUENCE_INVALID');
   effective=remaining(s,a);
   const ownReclaim=effective<inputTokens+CHAT_POLICY.minOutputTokens
    ?tree.reclaimSettledChildrenInPlace(s,a.id,now,'reclaim:'+body.requestId)
    :{reclaimed:0,agents:[]};
   if(ownReclaim.reclaimed>0)effective=remaining(s,a);
   const baseDiag=(extra={})=>({
    tree_total:s.tokenBudget,
    agent_allocated:a.budget,
    confirmed_used:a.used,
    reserved_children:reservedChildren(s,a),
    reclaimed_from_children:ownReclaim.reclaimed,
    unallocated_parent:a.parent?remaining(s,s.agents.find(x=>x.id===a.parent)):null,
    measured_input:inputTokens,
    allowed_output:Math.max(0,effective-inputTokens),
    requested_extra:Math.max(0,inputTokens+CHAT_POLICY.minOutputTokens-effective),
    granted_extra:0,
    shortfall:Math.max(0,inputTokens+CHAT_POLICY.minOutputTokens-effective),
    denied_reason:null,
    round:body.round,
    ...extra,
   });
   if(effective>=inputTokens+CHAT_POLICY.minOutputTokens){
    diag=baseDiag({granted_extra:ownReclaim.reclaimed,shortfall:0});
    return ownReclaim.reclaimed>0
     ?{event:{type:'COLLAB_BUDGET_RECLAIMED',taskId:t.id,fence:t.fence,agentId:a.id,reclaimed:ownReclaim.reclaimed,agents:ownReclaim.agents}}
     :{event:null};
   }
   if(!a.parent){
    diag=baseDiag({denied_reason:hasUnconfirmedChildReserve(s,a.id)?'UNCONFIRMED_CHILD_RESERVE':'TREE_BUDGET_EXHAUSTED'});
    return ownReclaim.reclaimed>0
     ?{event:{type:'COLLAB_BUDGET_RECLAIMED',taskId:t.id,fence:t.fence,agentId:a.id,reclaimed:ownReclaim.reclaimed,agents:ownReclaim.agents}}
     :{event:null};
   }
   const parent=s.agents.find(x=>x.id===a.parent);
   if(!parent||parent.state==='TERMINATED'){
    diag=baseDiag({denied_reason:'PARENT_UNAVAILABLE'});
    return ownReclaim.reclaimed>0?{event:{type:'COLLAB_BUDGET_RECLAIMED',taskId:t.id,fence:t.fence,agentId:a.id,reclaimed:ownReclaim.reclaimed}}: {event:null};
   }
   const sibReclaim=tree.reclaimSettledChildrenInPlace(s,parent.id,now,'reclaim-sib:'+body.requestId);
   const totalReclaimed=ownReclaim.reclaimed+sibReclaim.reclaimed;
   const parentInput=Math.max(inputTokens,...s.tasks.filter(x=>x.agentId===parent.id).map(x=>x.lastModelReceipt?.inputTokens??0));
   const parentReserve=parentInput+CHAT_POLICY.minOutputTokens;
   const parentFree=remaining(s,parent);
   const free=Math.max(0,parentFree-parentReserve);
   const need=inputTokens+CHAT_POLICY.minOutputTokens-effective;
   if(free<need){
    const denied_reason=hasUnconfirmedChildReserve(s,parent.id)?'UNCONFIRMED_CHILD_RESERVE':parentFree>=need?'PARENT_RESERVE_PROTECTED':'TREE_BUDGET_EXHAUSTED';
    diag=baseDiag({reclaimed_from_children:totalReclaimed,unallocated_parent:parentFree,parent_reserve:parentReserve,denied_reason});
    return totalReclaimed>0?{event:{type:'COLLAB_BUDGET_RECLAIMED',taskId:t.id,fence:t.fence,agentId:parent.id,reclaimed:totalReclaimed}}:{event:null};
   }
   if(s.tasks.some(x=>x.agentId===parent.id&&x.pendingModel)){
    diag=baseDiag({reclaimed_from_children:totalReclaimed,unallocated_parent:parentFree,parent_reserve:parentReserve,defer_reason:'PARENT_PENDING_MODEL',denied_reason:'PARENT_PENDING_MODEL'});
    return totalReclaimed>0?{event:{type:'COLLAB_BUDGET_RECLAIMED',taskId:t.id,fence:t.fence,agentId:parent.id,reclaimed:totalReclaimed}}:{event:null};
   }
   // Reserve bounded useful output headroom (provider cap and measured input),
   // not a guessed exact cost; actual subsequent usage is still settled.
   const target=inputTokens+Math.max(CHAT_POLICY.minOutputTokens,Math.min(outputCap,inputTokens));
   const amount=Math.min(free,target-effective);
   a.budget+=amount;effective+=amount;
   diag=baseDiag({
    agent_allocated:a.budget,
    reclaimed_from_children:totalReclaimed,
    unallocated_parent:remaining(s,parent),
    parent_reserve:parentReserve,
    allowed_output:Math.max(0,effective-inputTokens),
    granted_extra:amount,
    shortfall:0,
   });
   return {event:{type:'COLLAB_CHILD_BUDGET_REALLOCATED',taskId:t.id,fence:t.fence,agentId:a.id,parentId:parent.id,amount,inputTokens,parentReserve,reclaimed:totalReclaimed}};
  });
  if(diag&&typeof onDiagnostic==='function')onDiagnostic(diag);
  return effective;
 }
 // Only Worker-side code can advance the request boundary. A committed
 // SUBMITTED marker means recovery must never blindly replay provider work.
 async function markModelSubmitted(scope,body){
  await change((s,now)=>{
   const {t}=current(s,scope,now);
   if(t.pendingModel?.requestId!==body.requestId||t.pendingModel.round!==body.round||t.pendingModel.phase!=='PREPARED')throw fail('COLLAB_MODEL_SEQUENCE_INVALID');
   t.pendingModel.phase='SUBMITTED';
   return {event:{type:'COLLAB_MODEL_SUBMITTED',taskId:t.id,fence:t.fence}};
  });
 }
 async function deferPreparedModel(scope,body,reasonCode,retryAfterMs=250){
  await change((s,now)=>{
   const {t}=current(s,scope,now,{allowCancelRequested:true});
   if(t.pendingModel?.requestId!==body.requestId||t.pendingModel.round!==body.round||t.pendingModel.phase!=='PREPARED')throw fail('COLLAB_RECONCILIATION_REQUIRED');
   delete t.pendingModel;
   t.resourceWait={reason:reasonCode,since:now,retryAfterMs,attempts:(t.resourceWait?.attempts||0)+1};
   return {event:{type:'TASK_WAITING_RESOURCE',taskId:t.id,fence:t.fence,reasonCode}};
  },{allowCancelRequested:true});
 }
 async function rejectPreparedModel(scope,body,errorCode,diagnostic=null){
  await change((s,now)=>{
   const {t}=current(s,scope,now,{allowCancelRequested:true});
   if(t.lastModelReceipt?.requestId===body.requestId&&t.lastModelReceipt.outcome==='REJECTED_BEFORE_SUBMIT')return {event:null};
   if(t.pendingModel?.requestId!==body.requestId||t.pendingModel.round!==body.round||t.pendingModel.phase!=='PREPARED')throw fail('COLLAB_RECONCILIATION_REQUIRED');
   t.modelRound=body.round;t.modelOutcome='FAILED';
   t.lastModelReceipt={requestId:body.requestId,round:body.round,outcome:'REJECTED_BEFORE_SUBMIT',errorCode,...(errorCode==='COLLAB_BUDGET_EXCEEDED'?{budgetDiagnostic:sanitizeCollabBudgetDiagnostic(diagnostic)}:{})};
   delete t.pendingModel;
   return {event:{type:'COLLAB_MODEL_REJECTED_BEFORE_SUBMIT',taskId:t.id,fence:t.fence,errorCode}};
  },{allowCancelRequested:true});
 }
 async function finishModel(scope,body,outcome,usage){
  // The callback is invoked only by the existing server-side Chat API after
  // its own authoritative provider round settlement. Null usage stays unknown.
  const used=usage?.total_tokens;
  if(!['READY','COMPLETE','FAILED'].includes(outcome))throw fail('COLLAB_USAGE_UNKNOWN');
  if(!Number.isSafeInteger(used)||used<0||!Number.isSafeInteger(usage.input_tokens)||!Number.isSafeInteger(usage.output_tokens)||usage.input_tokens+usage.output_tokens!==used||outcome==='UNKNOWN_OUTCOME')throw fail('COLLAB_USAGE_UNKNOWN');
  await change((s,now)=>{
   const {t,a}=current(s,scope,now,{allowCancelRequested:true});
   if(t.lastModelReceipt?.requestId===body.requestId&&t.lastModelReceipt.round===body.round&&t.lastModelReceipt.outcome===outcome&&t.lastModelReceipt.usedTokens===used)return {event:null};
   if(t.pendingModel?.requestId!==body.requestId||t.pendingModel.round!==body.round||t.pendingModel.phase!=='SUBMITTED')throw fail('COLLAB_MODEL_SEQUENCE_INVALID');
   if(used>remaining(s,a))throw fail('COLLAB_BUDGET_EXCEEDED');
   a.used+=used;t.usedTokens=(t.usedTokens??0)+used;
   t.modelRound=body.round;t.modelOutcome=outcome;t.lastModelReceipt={requestId:body.requestId,round:body.round,outcome,usedTokens:used,inputTokens:usage.input_tokens};delete t.pendingModel;delete t.resourceWait;
   return {event:{type:'COLLAB_MODEL_SETTLED',taskId:t.id,fence:t.fence,usedTokens:used}};
  },{allowCancelRequested:true});
 }
 // Image charges are a separate resource domain: reserve observed image
 // count in the authoritative tree, retain exact reported usage when present,
 // and never infer text-token usage or price. A submitted unknown receipt stays.
 async function beginImage(scope,body){
  if(!/^op_[a-f0-9]{32}$/.test(body?.requestId||'')||typeof body.callId!=='string'||!body.callId||body.callId.length>180||!Number.isSafeInteger(body.count)||body.count<1||body.count>IMAGINE_WEB_POLICY.maxImagesPerTask)throw fail('IMAGINE_INVALID_ARGUMENTS');
  await change((s,now)=>{
   const {t,a}=current(s,scope,now);
   if(!a.capabilities.includes('write')||body.taskId!==t.modelRunId||body.roomId!==s.originRoomId||body.profileLevel!==s.profileLevel||t.modelOutcome!=='READY'||t.pendingModel)throw fail('COLLAB_DELEGATION_DENIED');
   const entries=t.imageReceipts??[];
   if(entries.some(r=>r.requestId===body.requestId||r.callId===body.callId&&r.modelRunId===t.modelRunId))throw fail('IMAGINE_DUPLICATE_REQUEST');
   if(entries.some(r=>r.phase==='SUBMITTED'||r.phase==='PREPARED'))throw fail('COLLAB_RECONCILIATION_REQUIRED');
   if(entries.length>=IMAGINE_WEB_POLICY.maxImagesPerTask*2||entries.filter(r=>r.phase!=='REJECTED_BEFORE_SUBMIT').reduce((n,r)=>n+r.count,0)+body.count>IMAGINE_WEB_POLICY.maxImagesPerTask)throw fail('IMAGINE_BUDGET_EXCEEDED');
   t.imageReceipts=[...entries,{requestId:body.requestId,callId:body.callId,modelRunId:t.modelRunId,count:body.count,phase:'PREPARED',reportedTokens:null}];
   return {event:{type:'COLLAB_IMAGE_PREPARED',taskId:t.id,fence:t.fence}};
  });
 }
 async function advanceImage(scope,body,from,to,reportedTokens=null){
  await change((s,now)=>{
   const {t}=current(s,scope,now,{allowCancelRequested:true});
   const receipt=t.imageReceipts?.find(r=>r.requestId===body.requestId&&r.modelRunId===body.taskId);
   if(!receipt||receipt.phase!==from)throw fail('COLLAB_RECONCILIATION_REQUIRED');
   receipt.phase=to;receipt.reportedTokens=Number.isSafeInteger(reportedTokens)&&reportedTokens>=0?reportedTokens:null;
   return {event:{type:'COLLAB_IMAGE_'+to,taskId:t.id,fence:t.fence,reportedTokens:receipt.reportedTokens}};
  },{allowCancelRequested:true});
 }
 async function complete(scope,{outcome,result='',waitFor=[],errorCode=null,receipts=[]}={}){
  if(!['SUCCEEDED','FAILED','WAITING','CANCELLED'].includes(outcome)||typeof result!=='string'||bytes(result)>16384||
   !Array.isArray(waitFor)||waitFor.length>256||errorCode!==null&&!/^[A-Z_0-9]{1,64}$/.test(errorCode))throw fail('COLLAB_INVALID_TASK');
  let priorModelOutcome=null,modelRound=0,modelRunId=null,reclaimedBudget=0;
  const s=await change((s,now)=>{
   const {t,a}=current(s,scope,now,{allowCancelRequested:true});
   if(t.pendingModel)throw fail('COLLAB_RECONCILIATION_REQUIRED');
   if((outcome==='SUCCEEDED'||outcome==='CANCELLED')&&t.imageReceipts?.some(r=>r.phase==='PREPARED'||r.phase==='SUBMITTED'))throw fail('COLLAB_RECONCILIATION_REQUIRED');
   if(outcome==='SUCCEEDED'&&t.modelOutcome!=='COMPLETE'||outcome==='WAITING'&&t.modelOutcome!=='READY')throw fail('COLLAB_MODEL_SEQUENCE_INVALID');
   if(outcome==='CANCELLED'&&!s.cancelRequested&&!t.cancelRequested)throw fail('COLLAB_CANCEL_REQUESTED');
   priorModelOutcome=t.modelOutcome??null;modelRound=t.modelRound??0;modelRunId=t.modelRunId??null;
   let event;
   if(outcome==='CANCELLED'){
    t.state='CANCELLED';t.fence++;t.expiresAt=0;t.reconciliationStatus='CONFIRMED_CANCELLED';
    if(a.autoTerminate&&a.parent!==null&&!s.tasks.some(x=>x.agentId===a.id&&!['SUCCEEDED','FAILED','CANCELLED'].includes(x.state))&&!s.agents.some(x=>x.parent===a.id&&x.state!=='TERMINATED')){
     a.state='TERMINATED';a.generation++;a.terminatedAt=now;
    }
    if(a.terminateRequested&&!s.tasks.some(x=>x.agentId===a.id&&!['SUCCEEDED','FAILED','CANCELLED'].includes(x.state))&&!s.agents.some(x=>x.parent===a.id&&x.state!=='TERMINATED')){
     a.state='TERMINATED';a.generation++;a.terminatedAt=now;
    }
    if(s.cancelRequested&&!s.tasks.some(x=>x.state==='RUNNING')){s.stopped=true;s.stoppedAt=now;}
    event={type:'TASK_CANCELLED',taskId:t.id,fence:t.fence};
   }else{
    event=tree.releaseAttemptInPlace(s,{taskId:t.id,fence:t.fence,now,outcome,usedTokens:0,waitFor,waitForTerminalChildren:outcome==='WAITING'});
   }
   t.result=result;if(errorCode)t.errorCode=errorCode;
   delete t.resourceWait;
   if(receipts.length)t.lpsReceipts=[...new Map([...(t.lpsReceipts??[]),...receipts].map(r=>[r.task_id,r])).values()];
   if(outcome!=='WAITING')t.finishedAt=now;
   if(outcome!=='WAITING'&&a.parent!==null&&a.state==='TERMINATED'&&tree.isAgentBudgetReclaimable(s,a)){
    const rec=tree.reclaimUnusedBudgetInPlace(s,{childAgentId:a.id,operationId:'reclaim:'+a.id+':'+t.id+':'+t.fence,now});
    reclaimedBudget=rec.reclaimed;
   }
   return {event};
  },{allowCancelRequested:true});
  const t=s.tasks.find(x=>x.id===scope.taskId);
  const a=t?s.agents.find(x=>x.id===t.agentId):null;
  return {taskId:t.id,agentId:t.agentId,fence:t.fence,generation:a?.generation??scope.generation,state:t.state,usedTokens:t.usedTokens??0,priorModelOutcome,modelRound,modelRunId,reclaimedBudget};
 }
 async function reconcile(taskId,{confirmedStopped=false}={}){
  if(!taskId||typeof taskId!=='string')throw fail('COLLAB_INVALID_TASK');
  let outcome=null,reconciliationStatus=null,reclaimedBudget=0,reconciled=false;
  const s=await change((s,now)=>{
   const r=tree.reconcileTask(s,{expected:s.revision,taskId,now,confirmedStopped});
   if(!r.event)return {event:null};
   const prevRevision=s.revision;
   Object.assign(s,r.state,{revision:prevRevision});
   outcome=r.outcome;reconciliationStatus=r.reconciliationStatus;reconciled=r.reconciled;
   const t=s.tasks.find(x=>x.id===taskId),a=t?s.agents.find(x=>x.id===t.agentId):null;
   if(a&&a.parent!==null&&a.state==='TERMINATED'&&r.reconciliationStatus==='CONFIRMED_CANCELLED'&&tree.isAgentBudgetReclaimable(s,a)){
    const rec=tree.reclaimUnusedBudgetInPlace(s,{childAgentId:a.id,operationId:'reclaim:'+a.id+':'+t.id+':'+t.fence,now});
    reclaimedBudget=rec.reclaimed;
   }
   return {event:r.event};
  },{allowCancelRequested:true,allowStopped:true});
  const t=s.tasks.find(x=>x.id===taskId),a=t?s.agents.find(x=>x.id===t.agentId):null;
  return {taskId,agentId:t?.agentId??null,fence:t?.fence??null,generation:a?.generation??null,reconciled,outcome,reconciliationStatus,reclaimedBudget,tree:s};
 }
 return Object.freeze({claim,verify,validateScope,renew,beginModel,topUpPreparedModel,markModelSubmitted,deferPreparedModel,rejectPreparedModel,finishModel,beginImage,advanceImage,complete,reconcile});
}
