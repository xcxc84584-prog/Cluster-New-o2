// Browser executes the same Chat linker with the room's personal key. The
// Worker retains the only authoritative tree, leases and measured token usage.
// No client-provided state, receipt totals or API keys are persisted here.
import * as tree from '../../modules/runtime/tree.mjs';
import {CHAT_POLICY,IMAGINE_WEB_POLICY} from '../../modules/core/ai-main-core.mjs';
const fail=code=>Object.assign(Error(code),{code});
const uuid=/^[0-9a-f-]{36}$/i;
const bytes=v=>new TextEncoder().encode(JSON.stringify(v)).length;
export function createBrowserRuntime({store,actorId,treeId,clock=Date.now}){
 function check(state){
  if(!state||state.id!==treeId||state.actorId!==actorId||state.mode!=='AUTONOMOUS'||state.remoteSessionId)throw fail('COLLAB_AUTHORITY_REQUIRED');
  if(state.stopped||clock()>=state.deadline)throw fail('COLLAB_TASK_EXPIRED');
  return state;
 }
 function current(s,{taskId,fence,generation,agentId},now){
  const t=s.tasks.find(x=>x.id===taskId),a=s.agents.find(x=>x.id===agentId);
  if(!t||!a||t.agentId!==a.id||t.state!=='RUNNING'||t.fence!==fence||a.generation!==generation||a.state==='TERMINATED'||now>=t.expiresAt)throw fail('STALE_FENCING_TOKEN');
  return {t,a};
 }
 async function change(fn){
  for(let i=0;i<16;i++){
   const s=check(await store.read()),now=clock();
   const next=tree.mutateBatch(s,s.revision,draft=>{const result=fn(draft,now,s);if(result?.event){result.event=tree.advanceWorkHorizonInPlace(draft,result.event,now);if(result.event.type==='TASK_CLAIMED'&&draft.renewableTime){const t=draft.tasks.find(t=>t.id===result.event.taskId);t.expiresAt=Math.min(draft.deadline,now+draft.limits.leaseSeconds*1000)}}return result;});
   if(!next.event)return next.state;
   const status=await store.commit(s.revision,next.state,next.event);
   if(status==='COMMITTED')return next.state;
   if(status!=='STATE_CONFLICT')throw fail(status);
  }
  throw fail('COLLAB_STATE_CONFLICT');
 }
 const remaining=(s,a)=>a.budget-a.used-s.agents.filter(x=>x.parent===a.id).reduce((n,x)=>n+x.budget,0);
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
 function validateScope(s,scope,now){check(s);current(s,scope,now);}
 async function verify(scope){
  const s=check(await store.read());const {t}=current(s,scope,clock());return {verified:true,workDeadline:s.deadline,leaseExpiresAt:t.expiresAt,renewableTime:s.renewableTime===true};
 }
 async function renew(scope){
  if(typeof store.renew==='function'){const status=await verify(scope);await store.renew(scope);return status;}
  const s=await change((s,now,original)=>{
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
 // Exact provider input count is authoritative; a child may borrow only
 // unallocated parent tokens while reserving a measured parent continuation.
 // Never increase the tree total, consume siblings' reservations or infer usage.
 async function topUpPreparedModel(scope,body,{inputTokens,outputCap}){
  if(!Number.isSafeInteger(inputTokens)||inputTokens<0||!Number.isSafeInteger(outputCap)||outputCap<CHAT_POLICY.minOutputTokens)throw fail('COLLAB_INVALID_TASK');
  let effective;
  await change((s,now)=>{
   const {t,a}=current(s,scope,now);
   if(t.pendingModel?.requestId!==body.requestId||t.pendingModel.round!==body.round||t.pendingModel.phase!=='PREPARED')throw fail('COLLAB_MODEL_SEQUENCE_INVALID');
   effective=remaining(s,a);
   if(effective>=inputTokens+CHAT_POLICY.minOutputTokens||!a.parent)return {event:null};
   const parent=s.agents.find(x=>x.id===a.parent);
   if(!parent||parent.state==='TERMINATED'||s.tasks.some(x=>x.agentId===parent.id&&x.pendingModel))return {event:null};
   const parentInput=Math.max(inputTokens,...s.tasks.filter(x=>x.agentId===parent.id).map(x=>x.lastModelReceipt?.inputTokens??0));
   const parentReserve=parentInput+CHAT_POLICY.minOutputTokens;
   const free=Math.max(0,remaining(s,parent)-parentReserve);
   const need=inputTokens+CHAT_POLICY.minOutputTokens-effective;
   if(free<need)return {event:null};
   // Reserve bounded useful output headroom (provider cap and measured input),
   // not a guessed exact cost; actual subsequent usage is still settled.
   const target=inputTokens+Math.max(CHAT_POLICY.minOutputTokens,Math.min(outputCap,inputTokens));
   const amount=Math.min(free,target-effective);
   a.budget+=amount;effective+=amount;
   return {event:{type:'COLLAB_CHILD_BUDGET_REALLOCATED',taskId:t.id,fence:t.fence,agentId:a.id,parentId:parent.id,amount,inputTokens,parentReserve}};
  });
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
 async function rejectPreparedModel(scope,body,errorCode){
  await change((s,now)=>{
   const {t}=current(s,scope,now);
   if(t.lastModelReceipt?.requestId===body.requestId&&t.lastModelReceipt.outcome==='REJECTED_BEFORE_SUBMIT')return {event:null};
   if(t.pendingModel?.requestId!==body.requestId||t.pendingModel.round!==body.round||t.pendingModel.phase!=='PREPARED')throw fail('COLLAB_RECONCILIATION_REQUIRED');
   t.modelRound=body.round;t.modelOutcome='FAILED';
   t.lastModelReceipt={requestId:body.requestId,round:body.round,outcome:'REJECTED_BEFORE_SUBMIT',errorCode};
   delete t.pendingModel;
   return {event:{type:'COLLAB_MODEL_REJECTED_BEFORE_SUBMIT',taskId:t.id,fence:t.fence,errorCode}};
  });
 }
 async function finishModel(scope,body,outcome,usage){
  // The callback is invoked only by the existing server-side Chat API after
  // its own authoritative provider round settlement. Null usage stays unknown.
  const used=usage?.total_tokens;
  if(!['READY','COMPLETE','FAILED'].includes(outcome))throw fail('COLLAB_USAGE_UNKNOWN');
  if(!Number.isSafeInteger(used)||used<0||!Number.isSafeInteger(usage.input_tokens)||!Number.isSafeInteger(usage.output_tokens)||usage.input_tokens+usage.output_tokens!==used||outcome==='UNKNOWN_OUTCOME')throw fail('COLLAB_USAGE_UNKNOWN');
  await change((s,now)=>{
   const {t,a}=current(s,scope,now);
   if(t.lastModelReceipt?.requestId===body.requestId&&t.lastModelReceipt.round===body.round&&t.lastModelReceipt.outcome===outcome&&t.lastModelReceipt.usedTokens===used)return {event:null};
   if(t.pendingModel?.requestId!==body.requestId||t.pendingModel.round!==body.round||t.pendingModel.phase!=='SUBMITTED')throw fail('COLLAB_MODEL_SEQUENCE_INVALID');
   if(used>remaining(s,a))throw fail('COLLAB_BUDGET_EXCEEDED');
   a.used+=used;t.usedTokens=(t.usedTokens??0)+used;
   t.modelRound=body.round;t.modelOutcome=outcome;t.lastModelReceipt={requestId:body.requestId,round:body.round,outcome,usedTokens:used,inputTokens:usage.input_tokens};delete t.pendingModel;
   return {event:{type:'COLLAB_MODEL_SETTLED',taskId:t.id,fence:t.fence,usedTokens:used}};
  });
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
   const {t}=current(s,scope,now);
   const receipt=t.imageReceipts?.find(r=>r.requestId===body.requestId&&r.modelRunId===body.taskId);
   if(!receipt||receipt.phase!==from)throw fail('COLLAB_RECONCILIATION_REQUIRED');
   receipt.phase=to;receipt.reportedTokens=Number.isSafeInteger(reportedTokens)&&reportedTokens>=0?reportedTokens:null;
   return {event:{type:'COLLAB_IMAGE_'+to,taskId:t.id,fence:t.fence,reportedTokens:receipt.reportedTokens}};
  });
 }
 async function complete(scope,{outcome,result='',waitFor=[],errorCode=null,receipts=[]}={}){
  if(!['SUCCEEDED','FAILED','WAITING'].includes(outcome)||typeof result!=='string'||bytes(result)>16384||
   !Array.isArray(waitFor)||waitFor.length>256||errorCode!==null&&!/^[A-Z_0-9]{1,64}$/.test(errorCode))throw fail('COLLAB_INVALID_TASK');
  const s=await change((s,now)=>{
   const {t}=current(s,scope,now);
   if(t.pendingModel)throw fail('COLLAB_RECONCILIATION_REQUIRED');
   if(outcome==='SUCCEEDED'&&t.imageReceipts?.some(r=>r.phase==='PREPARED'||r.phase==='SUBMITTED'))throw fail('COLLAB_RECONCILIATION_REQUIRED');
   if(outcome==='SUCCEEDED'&&t.modelOutcome!=='COMPLETE'||outcome==='WAITING'&&t.modelOutcome!=='READY')throw fail('COLLAB_MODEL_SEQUENCE_INVALID');
   const event=tree.releaseAttemptInPlace(s,{taskId:t.id,fence:t.fence,now,outcome,usedTokens:0,waitFor,waitForTerminalChildren:outcome==='WAITING'});
   t.result=result;if(errorCode)t.errorCode=errorCode;
   if(receipts.length)t.lpsReceipts=[...new Map([...(t.lpsReceipts??[]),...receipts].map(r=>[r.task_id,r])).values()];
   if(outcome!=='WAITING')t.finishedAt=now;
   return {event};
  });
  const t=s.tasks.find(x=>x.id===scope.taskId);
  return {taskId:t.id,state:t.state,usedTokens:t.usedTokens??0};
 }
 return Object.freeze({claim,verify,validateScope,renew,beginModel,topUpPreparedModel,markModelSubmitted,rejectPreparedModel,finishModel,beginImage,advanceImage,complete});
}
