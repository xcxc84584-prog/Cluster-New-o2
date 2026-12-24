// Pure, deterministic state transitions. The trusted scheduler owns the state,
// time and identifiers. Persist using compare-and-swap before granting work.
// No tool, model, mount or network authority is created by this module.
//
// Quota semantics (PRD 06-08):
// - maxSubagents limits LIVE (non-TERMINATED) Subagents per tree (Main excluded).
// - totalSpawnedSubagents tracks cumulative created Subagents monotonically.
// - Neither recursion depth nor direct child count restricts agent creation.
import {validateFactors} from '../collab/factor.mjs';
import {COLLAB_LIFECYCLE_POLICY,IMAGINE_WEB_POLICY} from '../core/ai-main-core.mjs';
import {resolveProfile} from '../core/ai-profile.mjs';
const fail=code=>{throw Object.assign(Error(code),{code})};
const token=v=>Number.isSafeInteger(v)&&v>=0;
const id=v=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(v);
const terminal=new Set(['SUCCEEDED','FAILED','CANCELLED']);
const agent=(s,k)=>s.agents.find(a=>a.id===k)||fail('COLLAB_AGENT_NOT_FOUND');
const task=(s,k)=>s.tasks.find(a=>a.id===k)||fail('COLLAB_TASK_NOT_FOUND');
const active=a=>a.state!=='TERMINATED';
const unique=(values,value)=>{if(!id(value)||values.some(a=>a.id===value))fail('COLLAB_ID_CONFLICT')};
const checked=(s,expected)=>{if(s.revision!==expected)fail('COLLAB_STATE_CONFLICT');return structuredClone(s)};
const MAX_APPLIED_OPS=512;

function finish(s,event){
 s.revision++;return {state:s,event:{...event,treeId:s.id,revision:s.revision}};
}

function recordOp(s,operationId,kind,digestKey,subjectId){
 if(!operationId)return;
 s.appliedOperations=s.appliedOperations||{};
 s.appliedOperations[operationId]={kind,digest:digestKey,subjectId};
 const keys=Object.keys(s.appliedOperations);
 if(keys.length>MAX_APPLIED_OPS){
  for(const k of keys.slice(0,keys.length-MAX_APPLIED_OPS))delete s.appliedOperations[k];
 }
}

function checkOpReplay(s,operationId,kind,digestKey){
 if(!operationId)return null;
 const prior=s.appliedOperations?.[operationId];
 if(!prior)return null;
 if(prior.kind!==kind||prior.digest!==digestKey)fail('IDEMPOTENCY_CONFLICT');
 return prior;
}

export function countLiveSubagents(state){
 let n=0;
 for(const a of state?.agents||[])if(a.parent!==null&&a.state!=='TERMINATED')n++;
 return n;
}

export function maxSubagentsOf(state){
 const lim=state?.limits;
 if(!lim)return null;
 if(Object.hasOwn(lim,'maxSubagents'))return lim.maxSubagents===null?null:lim.maxSubagents;
 return Number.isSafeInteger(lim.maxAgentsPerTree)?Math.max(0,lim.maxAgentsPerTree-1):null;
}

// Single-clone batch mutation helper so multi-step commits avoid 2N+1 clones (PRD 24).
export function mutateBatch(state,expected,fn){
 const s=checked(state,expected);
 const result=fn(s);
 if(!result?.event)return {state:s,event:null};
 return finish(s,result.event);
}

// A fresh bounded window follows verified progress. It is never a maximum
// total tree lifetime. Time, event and task are supplied only by authority.
const progressiveEvents=new Set(['TASK_CLAIMED','COLLAB_MODEL_SUBMITTED','COLLAB_MODEL_SETTLED','COLLAB_IMAGE_SUBMITTED','COLLAB_IMAGE_SETTLED','TASK_SUCCEEDED','TASK_WAITING']);
export function collabWorkWindowMs(profileLevel,limits){
 const policy=COLLAB_LIFECYCLE_POLICY;
 return Math.min(policy.maxWindowMs,Math.max(policy.minIdleWindowMs,resolveProfile(profileLevel).limits.modelMs,IMAGINE_WEB_POLICY.imagineTimeoutMs)+(limits.leaseSeconds*1000*policy.leaseSafetyMultiplier));
}
export function advanceWorkHorizonInPlace(s,event,now){
 if(s.mode!=='AUTONOMOUS'||s.renewableTime!==true||!progressiveEvents.has(event?.type))return event;
 if(s.stopped||!Number.isFinite(now)||now>=s.deadline)fail('COLLAB_TASK_EXPIRED');
 const previous=s.deadline;
 const deadline=Math.max(previous,now+collabWorkWindowMs(s.profileLevel,s.limits));
 s.deadline=deadline;
 s.timeProgress={seq:(s.timeProgress?.seq??0)+1,at:now,event:event.type,taskId:event.taskId};
 return {...event,oldDeadline:previous,newDeadline:deadline,progressSequence:s.timeProgress.seq};
}
export function newTree({treeId,rootId,actorId,values,tokenBudget,capabilities,deadline,now,traceId=null}){
 const limits=validateFactors(values);
 if(!id(treeId)||!id(rootId)||typeof actorId!=='string'||!actorId||
 !token(tokenBudget)||tokenBudget>limits.treeTokenBudget||!Number.isFinite(now)||!Number.isFinite(deadline)||deadline<=now||
 !Array.isArray(capabilities)||capabilities.some(c=>!id(c)))fail('COLLAB_TREE_INVALID');
 return {
  schema:1,
  id:treeId,
  traceId:traceId||treeId,
  actorId,
  revision:0,
  deadline,
  limits,
  tokenBudget,
  totalSpawnedSubagents:0,
  appliedOperations:{},
  agents:[{id:rootId,parent:null,depth:0,capabilities:[...new Set(capabilities)],budget:tokenBudget,used:0,state:'READY',generation:1,createdAt:now}],
  tasks:[],
 };
}

function delegateInPlace(s,{parentId,childId,capabilities,budget,now,operationId=null,autoTerminate=false}){
 const digestKey=operationId?JSON.stringify([parentId,capabilities,budget,Boolean(autoTerminate)]):null;
 const replay=checkOpReplay(s,operationId,'AGENT_CREATED',digestKey);
 if(replay)return {event:null,replayed:true,agentId:replay.subjectId};
 const p=agent(s,parentId);unique(s.agents,childId);
 const cap=maxSubagentsOf(s);
 const live=countLiveSubagents(s);
 if(s.tasks.some(t=>t.agentId===parentId&&t.pendingModel))fail('COLLAB_MODEL_IN_FLIGHT');
 if(!active(p)||now>=s.deadline||(cap!==null&&live>=cap))fail('COLLAB_AGENT_LIMIT');
 if(!Array.isArray(capabilities)||capabilities.some(c=>!p.capabilities.includes(c)))fail('COLLAB_DELEGATION_DENIED');
 // A parent's reservation is conserved even after a child terminates; no
 // budget is reissued without a durable, separately audited reconciliation.
 let reserved=0;
 for(const a of s.agents)if(a.parent===p.id)reserved+=a.budget;
 if(!token(budget)||budget+p.used+reserved>p.budget)fail('COLLAB_BUDGET_EXCEEDED');
 s.agents.push({
  id:childId,
  parent:p.id,
  depth:p.depth+1,
  capabilities:[...new Set(capabilities)],
  budget,
  used:0,
  state:'READY',
  generation:1,
  createdAt:now,
  ...(autoTerminate?{autoTerminate:true}:{}),
 });
 s.totalSpawnedSubagents=(s.totalSpawnedSubagents||0)+1;
 recordOp(s,operationId,'AGENT_CREATED',digestKey,childId);
 return {event:{type:'AGENT_CREATED',agentId:childId,parentId},replayed:false,agentId:childId};
}

export function delegate(state,{expected,...args}){
 const s=checked(state,expected);
 const r=delegateInPlace(s,args);
 if(!r.event)return {state:s,event:null,replayed:true,agentId:r.agentId};
 return {...finish(s,r.event),replayed:false,agentId:r.agentId};
}

function createTaskInPlace(s,{agentId,taskId,depends=[],priority=0,now,prompt,context,resources,params,parentTaskId=null,operationId=null}){
 const digestKey=operationId?JSON.stringify([agentId,depends,priority,prompt??null,parentTaskId??null]):null;
 const replay=checkOpReplay(s,operationId,'TASK_CREATED',digestKey);
 if(replay)return {event:null,replayed:true,taskId:replay.subjectId};
 const a=agent(s,agentId);unique(s.tasks,taskId);
 if(!active(a)||now>=s.deadline||!Number.isSafeInteger(priority)||!Array.isArray(depends)||new Set(depends).size!==depends.length)fail('COLLAB_TASK_INVALID');
 const taskIds=new Set(s.tasks.map(t=>t.id));
 for(const ref of depends)if(!taskIds.has(ref))fail('COLLAB_TASK_NOT_FOUND');
 const entry={id:taskId,agentId,depends:[...depends],priority,state:'QUEUED',attempt:0,fence:0,expiresAt:0,createdAt:now};
 if(prompt!==undefined)entry.prompt=prompt;
 if(context!==undefined)entry.context=context;
 if(resources!==undefined)entry.resources=resources;
 if(params!==undefined)entry.params=params;
 if(parentTaskId!==null&&parentTaskId!==undefined)entry.parentTaskId=parentTaskId;
 s.tasks.push(entry);
 recordOp(s,operationId,'TASK_CREATED',digestKey,taskId);
 return {event:{type:'TASK_CREATED',taskId,agentId},replayed:false,taskId};
}

export function createTask(state,{expected,...args}){
 const s=checked(state,expected);
 const r=createTaskInPlace(s,args);
 if(!r.event)return {state:s,event:null,replayed:true,taskId:r.taskId};
 return {...finish(s,r.event),replayed:false,taskId:r.taskId};
}

export function addDependency(state,{expected,taskId,dependencyId}){
 const s=checked(state,expected),taskMap=new Map(s.tasks.map(x=>[x.id,x]));
 const t=taskMap.get(taskId)||fail('COLLAB_TASK_NOT_FOUND');
 if(!taskMap.has(dependencyId))fail('COLLAB_TASK_NOT_FOUND');
 if(t.state!=='QUEUED')fail('COLLAB_TASK_STATE');
 const seen=new Set(),visit=k=>{if(k===taskId)fail('COLLAB_DAG_CYCLE');if(seen.has(k))return;seen.add(k);for(const d of (taskMap.get(k)||fail('COLLAB_TASK_NOT_FOUND')).depends)visit(d)};
 visit(dependencyId);if(!t.depends.includes(dependencyId))t.depends.push(dependencyId);
 return finish(s,{type:'TASK_DEPENDENCY_ADDED',taskId,dependencyId});
}

// O(T + D) ready-task claim using Map lookups instead of nested linear scans (PRD 24).
export function claimReady(state,{expected,now}){
 const s=checked(state,expected);
 if(now>=s.deadline)fail('COLLAB_TASK_EXPIRED');
 const agentMap=new Map(s.agents.map(a=>[a.id,a]));
 const taskMap=new Map(s.tasks.map(t=>[t.id,t]));
 const runningAgents=new Set();
 let runningCount=0;
 for(const t of s.tasks){
  if(t.state==='RUNNING'){runningCount++;runningAgents.add(t.agentId);}
 }
 if(runningCount>=s.limits.maxConcurrentAgents)fail('COLLAB_SLOT_LIMIT');
 let best=null;
 for(const t of s.tasks){
  if(t.state!=='QUEUED'&&t.state!=='WAITING')continue;
  const a=agentMap.get(t.agentId);
  if(!a||a.state==='TERMINATED'||runningAgents.has(t.agentId))continue;
  const termSet=t.terminalChildDependencies?.length?new Set(t.terminalChildDependencies):null;
  let ready=true;
  for(const d of t.depends){
   const dep=taskMap.get(d);
   if(!dep){fail('COLLAB_TASK_NOT_FOUND');}
   const ok=termSet?.has(d)?terminal.has(dep.state):dep.state==='SUCCEEDED';
   if(!ok){ready=false;break;}
  }
  if(!ready)continue;
  if(!best||t.priority>best.priority||(t.priority===best.priority&&(t.createdAt<best.createdAt||(t.createdAt===best.createdAt&&t.id.localeCompare(best.id)<0)))){
   best=t;
  }
 }
 if(!best)fail('COLLAB_NO_READY_TASK');
 best.state='RUNNING';best.attempt++;best.fence++;best.expiresAt=Math.min(s.deadline,now+s.limits.leaseSeconds*1000);
 return finish(s,{type:'TASK_CLAIMED',taskId:best.id,agentId:best.agentId,fence:best.fence,attempt:best.attempt});
}

function current(s,taskId,fence,now){
 const t=task(s,taskId);
 if(t.state!=='RUNNING'||fence!==t.fence||now>=t.expiresAt||!active(agent(s,t.agentId)))fail('STALE_FENCING_TOKEN');
 return t;
}

export function heartbeat(state,{expected,taskId,fence,now}){
 const s=checked(state,expected),t=current(s,taskId,fence,now);
 t.expiresAt=Math.min(s.deadline,now+s.limits.leaseSeconds*1000);
 return finish(s,{type:'TASK_LEASE_RENEWED',taskId,fence});
}

function releaseAttemptInPlace(s,{taskId,fence,now,outcome,usedTokens=0,waitFor=[],waitForTerminalChildren=false}){
 const t=current(s,taskId,fence,now),a=agent(s,t.agentId);
 if(!['WAITING','SUCCEEDED','FAILED'].includes(outcome)||!token(usedTokens))fail('COLLAB_TASK_STATE');
 let reserved=0;
 for(const c of s.agents)if(c.parent===a.id)reserved+=c.budget;
 if(a.used+reserved+usedTokens>a.budget)fail('COLLAB_BUDGET_EXCEEDED');
 if(outcome==='WAITING'){
  if(!Array.isArray(waitFor)||!waitFor.length||new Set(waitFor).size!==waitFor.length)fail('COLLAB_TASK_INVALID');
  const taskMap=new Map(s.tasks.map(x=>[x.id,x]));
  const agentMap=new Map(s.agents.map(x=>[x.id,x]));
  const seen=new Set(),visit=k=>{if(k===taskId)fail('COLLAB_DAG_CYCLE');if(seen.has(k))return;seen.add(k);for(const d of (taskMap.get(k)||fail('COLLAB_TASK_NOT_FOUND')).depends)visit(d)};
  for(const d of waitFor)visit(d);
  if(waitForTerminalChildren){
   if(waitFor.some(d=>agentMap.get(taskMap.get(d).agentId)?.parent!==a.id))fail('COLLAB_DELEGATION_DENIED');
   t.terminalChildDependencies=[...new Set([...(t.terminalChildDependencies??[]),...waitFor])];
  }
  const termSet=waitForTerminalChildren?new Set(waitFor):null;
  if(waitFor.every(d=>termSet?.has(d)?terminal.has(taskMap.get(d).state):taskMap.get(d).state==='SUCCEEDED'))fail('COLLAB_TASK_INVALID');
  t.depends=[...new Set([...t.depends,...waitFor])];
 }
 a.used+=usedTokens;t.state=outcome;t.expiresAt=0;
 // Release live subagent slot automatically when explicitly opted-in and idle.
 if(a.autoTerminate&&a.parent!==null&&(outcome==='SUCCEEDED'||outcome==='FAILED')){
  const hasOtherTasks=s.tasks.some(x=>x.agentId===a.id&&!terminal.has(x.state));
  const hasLiveChild=s.agents.some(x=>x.parent===a.id&&x.state!=='TERMINATED');
  if(!hasOtherTasks&&!hasLiveChild){
   a.state='TERMINATED';a.generation++;a.terminatedAt=now;
  }
 }
 return {type:'TASK_'+outcome,taskId,fence,usedTokens};
}

export function releaseAttempt(state,{expected,...args}){
 const s=checked(state,expected);
 const event=releaseAttemptInPlace(s,args);
 return finish(s,event);
}

export function cancelTask(state,{expected,taskId,now,reason='CANCELLED'}){
 const s=checked(state,expected),t=task(s,taskId);
 if(terminal.has(t.state))return {state:s,event:null,cancelled:[]};
 const cancelled=[taskId];
 t.state='CANCELLED';t.fence++;t.expiresAt=0;t.errorCode=reason;t.finishedAt=now;
 const bad=new Set([taskId]);
 let changed=true;
 while(changed){
  changed=false;
  for(const other of s.tasks){
   if((other.state==='QUEUED'||other.state==='WAITING')&&other.depends.some(d=>bad.has(d))){
    const ignoreTerm=other.terminalChildDependencies?.length?new Set(other.terminalChildDependencies):null;
    if(other.depends.every(d=>ignoreTerm?.has(d)))continue;
    bad.add(other.id);other.state='CANCELLED';other.fence++;other.expiresAt=0;other.errorCode='DEPENDENCY_CANCELLED';other.finishedAt=now;
    cancelled.push(other.id);changed=true;
   }
  }
 }
 return {...finish(s,{type:'TASK_CANCELLED',taskId,cancelled}),cancelled};
}

export function takeOver(state,{expected,taskId,now,lifeCheckMissed,writerStopped}){
 const s=checked(state,expected),t=task(s,taskId);
 // Unknown writer state is never forcibly unlocked. Proven stopping must be
 // supplied by the trusted executor, not a model or unauthenticated request.
 if(t.state!=='RUNNING'||now<t.expiresAt||lifeCheckMissed!==true||writerStopped!==true)fail('COLLAB_TAKEOVER_UNSAFE');
 t.fence++;t.state='QUEUED';t.expiresAt=0;
 return finish(s,{type:'TASK_TAKEN_OVER',taskId,fence:t.fence});
}

// O(N) descendant BFS using adjacency map instead of nested O(N^2) loop (PRD 24).
export function terminate(state,{expected,agentId,writerStopped,now=Date.now()}){
 const s=checked(state,expected);agent(s,agentId);
 const childrenByParent=new Map();
 for(const a of s.agents){
  if(a.parent===null)continue;
  let list=childrenByParent.get(a.parent);
  if(!list){list=[];childrenByParent.set(a.parent,list);}
  list.push(a.id);
 }
 const ids=new Set([agentId]);
 const queue=[agentId];
 while(queue.length){
  const cur=queue.shift();
  const kids=childrenByParent.get(cur);
  if(!kids)continue;
  for(const k of kids)if(!ids.has(k)){ids.add(k);queue.push(k);}
 }
 if(s.tasks.some(t=>ids.has(t.agentId)&&t.state==='RUNNING')&&writerStopped!==true)fail('COLLAB_TERMINATION_UNSAFE');
 for(const a of s.agents)if(ids.has(a.id)&&active(a)){a.state='TERMINATED';a.generation++;a.terminatedAt=now;}
 for(const t of s.tasks)if(ids.has(t.agentId)&&!terminal.has(t.state)){t.state='CANCELLED';t.fence++;t.expiresAt=0;t.finishedAt=now;}
 return finish(s,{type:'AGENT_TERMINATED',agentId,affected:[...ids]});
}

export {delegateInPlace,createTaskInPlace,releaseAttemptInPlace};
