// Browser executes the same Chat linker with the room's personal key. The
// Worker retains the only authoritative tree, leases and measured token usage.
// No client-provided state, receipt totals or API keys are persisted here.
import * as tree from '../../modules/runtime/tree.mjs';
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
   const next=tree.mutateBatch(s,s.revision,draft=>fn(draft,now,s));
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
   t.modelRunId=modelRunId;t.modelRound=0;t.modelOutcome=null;
   selected=t.id;return {event:next.event};
  });
  const t=s.tasks.find(x=>x.id===selected),a=s.agents.find(x=>x.id===t.agentId);
  const children=(t.terminalChildDependencies||[]).map(id=>s.tasks.find(x=>x.id===id)).filter(Boolean).map(x=>({taskId:x.id,status:x.state,result:x.result??null}));
  return {scope:{actorId,treeId,taskId:t.id,agentId:a.id,parentAgentId:a.parent,fence:t.fence,generation:a.generation,round:t.attempt,modelRunId,profileLevel:s.profileLevel,capabilities:a.capabilities,prompt:t.prompt,budget:remaining(s,a)},context:t.context??null,heartbeatSeconds:s.limits.heartbeatSeconds,previous:t.attempt>1?{result:t.result??null,children}:null};
 }
 function validateScope(s,scope,now){check(s);current(s,scope,now);}
 async function verify(scope){
  const s=check(await store.read());current(s,scope,clock());return {verified:true};
 }
 async function renew(scope){
  if(typeof store.renew==='function'){await verify(scope);await store.renew(scope);return {verified:true};}
  await change((s,now,original)=>{
   const {t}=current(s,scope,now);
   t.expiresAt=Math.min(s.deadline,now+s.limits.leaseSeconds*1000);
   return {event:{type:'TASK_LEASE_RENEWED',taskId:t.id,fence:t.fence}};
  });return {verified:true};
 }
 async function beginModel(scope,body){
  if(!uuid.test(body?.requestId||'')||!Number.isSafeInteger(body.round)||body.round<1)throw fail('COLLAB_INVALID_TASK');
  let budget;
  await change((s,now)=>{
   const {t,a}=current(s,scope,now);
   if(body.taskId!==t.modelRunId||body.roomId!==treeId||body.profileLevel!==s.profileLevel||body.round!==t.modelRound+1||t.pendingModel||t.modelOutcome&&t.modelOutcome!=='READY')throw fail('COLLAB_MODEL_SEQUENCE_INVALID');
   budget=remaining(s,a);
   if(budget<1)throw fail('COLLAB_BUDGET_EXCEEDED');
   t.pendingModel={requestId:body.requestId,round:body.round};
   return {event:{type:'COLLAB_MODEL_PENDING',taskId:t.id,fence:t.fence}};
  });
  return budget;
 }
 async function finishModel(scope,body,outcome,usage){
  // The callback is invoked only by the existing server-side Chat API after
  // its own authoritative provider round settlement. Null usage stays unknown.
  const used=usage?.total_tokens;
  if(!Number.isSafeInteger(used)||used<0||!Number.isSafeInteger(usage.input_tokens)||!Number.isSafeInteger(usage.output_tokens)||usage.input_tokens+usage.output_tokens!==used||outcome==='UNKNOWN_OUTCOME')throw fail('COLLAB_USAGE_UNKNOWN');
  await change((s,now)=>{
   const {t,a}=current(s,scope,now);
   if(t.pendingModel?.requestId!==body.requestId||t.pendingModel.round!==body.round)throw fail('COLLAB_MODEL_SEQUENCE_INVALID');
   if(used>remaining(s,a))throw fail('COLLAB_BUDGET_EXCEEDED');
   a.used+=used;t.usedTokens=(t.usedTokens??0)+used;
   t.modelRound=body.round;t.modelOutcome=outcome;delete t.pendingModel;
   return {event:{type:'COLLAB_MODEL_SETTLED',taskId:t.id,fence:t.fence,usedTokens:used}};
  });
 }
 async function complete(scope,{outcome,result='',waitFor=[],errorCode=null,receipts=[]}={}){
  if(!['SUCCEEDED','FAILED','WAITING'].includes(outcome)||typeof result!=='string'||bytes(result)>16384||
   !Array.isArray(waitFor)||waitFor.length>256||errorCode!==null&&!/^[A-Z_0-9]{1,64}$/.test(errorCode))throw fail('COLLAB_INVALID_TASK');
  const s=await change((s,now)=>{
   const {t}=current(s,scope,now);
   if(t.pendingModel)throw fail('COLLAB_RECONCILIATION_REQUIRED');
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
 return Object.freeze({claim,verify,validateScope,renew,beginModel,finishModel,complete});
}
