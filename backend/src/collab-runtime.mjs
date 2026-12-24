// Internal orchestration over the existing tree state machine. The model port
// is trusted and receives only the selected agent's context. No mounted writer
// or public route is made available by this module.
import * as tree from '../../modules/runtime/tree.mjs';
const fail=code=>Object.assign(Error(code),{code});
const count=n=>Number.isSafeInteger(n)&&n>=0;
function durableContext(value){
 if(!Array.isArray(value))throw fail('COLLAB_CONTEXT_INVALID');
 let json;try{json=JSON.stringify(value)}catch{throw fail('COLLAB_CONTEXT_INVALID')}
 if(new TextEncoder().encode(json).length>65536)throw fail('COLLAB_CONTEXT_LIMIT');
 return JSON.parse(json);
}
export function createCollabRuntime({store,model,clock=Date.now,contexts,limits,commandGateway,onCompleted,maxTasks=256}){
 if(!store?.read||!store?.commit||typeof model!=='function'||!contexts?.read)throw fail('COLLAB_RUNTIME_PORT_REQUIRED');
 const running=new Map();
 async function change(fn,args){
  for(let i=0;i<16;i++){
   const s=await store.read();if(!s)throw fail('COLLAB_TREE_NOT_FOUND');
   const next=fn(s,{...args,expected:s.revision,now:clock()});
   if(!next.event)return {state:s,event:null};
   const status=await store.commit(s.revision,next.state,next.event);
   if(status==='COMMITTED')return next;
   if(status!=='STATE_CONFLICT')throw fail(status);
  }
  throw fail('COLLAB_STATE_CONFLICT');
 }
 async function init(spec){
  const s=tree.newTree({...spec,now:clock()});
  const status=await store.commit(-1,s,{type:'TREE_CREATED'});
  if(status!=='COMMITTED')throw fail(status);
  return s;
 }
 async function enqueue(args){
  return change((s,a)=>{if(s.tasks.length>=maxTasks)throw fail('COLLAB_TASK_COUNT_LIMIT');return tree.createTask(s,a)},args);
 }
 async function spawn(args){return change(tree.delegate,args)}
 async function claim(){return change(tree.claimReady,{})}
 async function runOne(){
  const {state,event}=await claim();
  const {taskId,agentId,fence,attempt}=event,agent=state.agents.find(a=>a.id===agentId);
  const reserved=state.agents.filter(a=>a.parent===agentId).reduce((n,a)=>n+a.budget,0),budget=Math.min(agent.budget-agent.used-reserved,limits?.outputTokens??Infinity);
  const controller=new AbortController(),key=taskId+':'+fence;
  running.set(key,controller);
  let renewing=false,lost=false;
  const renew=async()=>{if(renewing||controller.signal.aborted)return;renewing=true;try{if(typeof store.renew==='function')await store.renew({taskId,agentId,fence,generation:agent.generation});else await change(tree.heartbeat,{taskId,fence})}catch{lost=true;controller.abort()}finally{renewing=false}};
  const timer=setInterval(()=>void renew(),state.limits.heartbeatSeconds*1000);
  try{
   if(budget<=0)throw fail('COLLAB_BUDGET_EXCEEDED');
   const scope={actorId:state.actorId,treeId:state.id,agentId,taskId,fence,attempt,generation:agent.generation};
   const context=durableContext(agent.context??await contexts.read({actorId:state.actorId,treeId:state.id,agentId,generation:agent.generation})??[]);
   const answer=await model({scope,context,budget,capabilities:[...agent.capabilities],signal:controller.signal,...(commandGateway?{commands:commandGateway.bind(scope,controller.signal)}:{})});
   if(!['SUCCEEDED','FAILED',undefined].includes(answer?.outcome))throw fail('COLLAB_TASK_STATE');
   if(lost||controller.signal.aborted)throw fail('STALE_FENCING_TOKEN');
   if(!count(answer?.usedTokens)||answer.usedTokens>budget)throw fail('COLLAB_USAGE_UNKNOWN');
   // The context port must fence writes using the supplied scope. Never accept
   // context from another agent or arbitrary identity from the model result.
   const latest=await store.read(),current=latest.tasks.find(t=>t.id===taskId);
   if(current?.state!=='RUNNING'||current.fence!==fence||current.expiresAt<=clock()||latest.agents.find(a=>a.id===agentId)?.generation!==agent.generation)throw fail('STALE_FENCING_TOKEN');
   const nextContext=durableContext(answer.context??context);
   const outcome=answer.outcome??'SUCCEEDED';
   if(!['SUCCEEDED','FAILED','WAITING'].includes(outcome))throw fail('COLLAB_TASK_STATE');
   const children=(answer.delegations??[]);
   if(!Array.isArray(children)||(outcome==='FAILED'&&children.length))throw fail('COLLAB_AGENT_LIMIT');
   const childIds=children.map(()=>[crypto.randomUUID(),crypto.randomUUID()]);
   const complete=(s,a)=>tree.mutateBatch(s,a.expected,draft=>{
    const ev=tree.releaseAttemptInPlace(draft,{
     taskId:a.taskId,
     fence:a.fence,
     now:a.now,
     outcome,
     usedTokens:answer.usedTokens,
     ...(outcome==='WAITING'?{waitFor:answer.waitFor||[],waitForTerminalChildren:Boolean(answer.waitForTerminalChildren)}:{}),
    });
    draft.agents.find(x=>x.id===agentId).context=nextContext;
    // The model can propose children, but authority derives the parent from the
    // claimed task, generates IDs, and validates rights, 2^L quota, and budget.
    for(const [index,child] of children.entries()){
     if(draft.tasks.length>=maxTasks)throw fail('COLLAB_TASK_COUNT_LIMIT');
     const [childId,childTaskId]=childIds[index];
     tree.delegateInPlace(draft,{parentId:agentId,childId,capabilities:child.capabilities,budget:child.budget,now:a.now,autoTerminate:Boolean(child.autoTerminate)});
     tree.createTaskInPlace(draft,{agentId:childId,taskId:childTaskId,now:a.now,parentTaskId:a.taskId});
     if(child.context!==undefined||child.prompt!==undefined){
      if(child.prompt!==undefined&&(typeof child.prompt!=='string'||!child.prompt.trim()))throw fail('COLLAB_CONTEXT_INVALID');
      draft.agents.find(x=>x.id===childId).context=durableContext(child.context??[{role:'user',content:child.prompt}]);
     }
    }
    if(outcome==='FAILED'){
     const bad=new Set([taskId]);
     let changed=true;
     while(changed){changed=false;for(const t of draft.tasks)if(['QUEUED','WAITING'].includes(t.state)&&t.depends.some(d=>bad.has(d))){bad.add(t.id);t.state='CANCELLED';t.fence++;changed=true;}}
    }
    return {event:{type:outcome==='FAILED'?'TASK_FAILED':outcome==='WAITING'?'TASK_WAITING':'TASK_SUCCEEDED',taskId,usedTokens:ev.usedTokens}};
   });
   // Context, result authority and child reservations commit together.
   // The optional context port is only an initial seed; no pre-CAS write.
   complete(latest,{expected:latest.revision,now:clock(),taskId,fence});
   await change(complete,{taskId,fence});
   controller.abort();
   let settlement;
   if(onCompleted&&answer.outcome!=='FAILED'){
    // Durable task completion precedes independent, idempotent settlement.
    // An ambiguous settlement never reruns the model or refunds usage.
    try{settlement=await onCompleted(scope)}catch(error){settlement={status:'PENDING',code:error?.code||'COLLAB_SETTLEMENT_UNKNOWN'}}
   }
   return {scope,result:answer.result,usedTokens:answer.usedTokens,...(settlement?{settlement}:{})};
  }catch(error){
   // Unknown provider usage stays in RUNNING until explicit reconciliation.
   // Releasing it here would silently refund an uncertain token reservation.
   controller.abort();throw error;
  }finally{clearInterval(timer);running.delete(key);}
 }
 // A completed task is the durable source of truth, not the transient
 // PENDING return value. Recover only its original fenced workspace, never
 // rerun a provider or release its token reservation.
 async function reconcileCompleted({after='',limit=16}={}){
  if(typeof onCompleted!=='function')throw fail('COLLAB_SETTLEMENT_PORT_REQUIRED');
  if(typeof after!=='string'||after.length>128||!Number.isSafeInteger(limit)||limit<1||limit>32)throw fail('COLLAB_INVALID_TASK');
  const state=await store.read();if(!state||state.deadline<=clock())throw fail('COLLAB_TASK_EXPIRED');
  const candidates=state.tasks.filter(t=>t.state==='SUCCEEDED'&&t.id>after&&state.workspaces?.some(w=>w.taskId===t.id&&w.fence===t.fence&&w.index?.operations?.length))
   .sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  const results=[];
  for(const task of candidates.slice(0,limit)){
   const latest=await store.read(),current=latest?.tasks.find(t=>t.id===task.id),agent=latest?.agents.find(a=>a.id===task.agentId);
   const workspace=latest?.workspaces?.find(w=>w.taskId===task.id&&w.fence===task.fence&&w.index?.operations?.length);
   if(!latest||latest.deadline<=clock()||current?.state!=='SUCCEEDED'||current.fence!==task.fence||!agent||agent.state==='TERMINATED'||!workspace||workspace.generation!==agent.generation){
    results.push({taskId:task.id,status:'BLOCKED',code:'COLLAB_SETTLEMENT_DENIED'});continue;
   }
   const scope={actorId:latest.actorId,treeId:latest.id,agentId:agent.id,taskId:task.id,fence:task.fence,attempt:task.attempt,generation:workspace.generation};
   try{results.push({taskId:task.id,...await onCompleted(scope)})}
   catch(error){results.push({taskId:task.id,status:'PENDING',code:error?.code||'COLLAB_SETTLEMENT_UNKNOWN'})}
  }
  return {results,next: candidates.length>limit?results.at(-1).taskId:null};
 }
 async function cancel({taskId,fence}){
  const controller=running.get(taskId+':'+fence);
  if(!controller)return false;controller.abort();return true;
 }
 return Object.freeze({init,enqueue,spawn,claim,runOne,cancel,reconcileCompleted,read:()=>store.read(),
  heartbeat:args=>change(tree.heartbeat,args),recover:args=>{
   if(args.verifiedUnusedBudget!==true||running.has(args.taskId+':'+args.fence))throw fail('COLLAB_RECONCILIATION_REQUIRED');
   return change((s,a)=>{if(s.tasks.find(t=>t.id===a.taskId)?.fence!==a.fence)throw fail('STALE_FENCING_TOKEN');return tree.takeOver(s,a)},args);
  },
  terminate:args=>change(tree.terminate,args)});
}
