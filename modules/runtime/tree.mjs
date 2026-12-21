// Pure, deterministic state transitions. The trusted scheduler owns the state,
// time and identifiers. Persist using compare-and-swap before granting work.
// No tool, model, mount or network authority is created by this module.
import {validateFactors} from '../collab/factor.mjs';
const fail=code=>{throw Object.assign(Error(code),{code})};
const token=v=>Number.isSafeInteger(v)&&v>=0;
const id=v=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(v);
const terminal=new Set(['SUCCEEDED','FAILED','CANCELLED']);
const agent=(s,k)=>s.agents.find(a=>a.id===k)||fail('COLLAB_AGENT_NOT_FOUND');
const task=(s,k)=>s.tasks.find(a=>a.id===k)||fail('COLLAB_TASK_NOT_FOUND');
const active=a=>a.state!=='TERMINATED';
const unique=(values,value)=>{if(!id(value)||values.some(a=>a.id===value))fail('COLLAB_ID_CONFLICT')};
const checked=(s,expected)=>{if(s.revision!==expected)fail('COLLAB_STATE_CONFLICT');return structuredClone(s)};
function finish(s,event){
 s.revision++;return {state:s,event:{...event,treeId:s.id,revision:s.revision}};
}
export function newTree({treeId,rootId,actorId,values,tokenBudget,capabilities,deadline,now}){
 const limits=validateFactors(values);
 if(!id(treeId)||!id(rootId)||typeof actorId!=='string'||!actorId||
 !token(tokenBudget)||tokenBudget>limits.treeTokenBudget||!Number.isFinite(now)||!Number.isFinite(deadline)||deadline<=now||
 !Array.isArray(capabilities)||capabilities.some(c=>!id(c)))fail('COLLAB_TREE_INVALID');
 return {schema:1,id:treeId,actorId,revision:0,deadline,limits,tokenBudget,
 agents:[{id:rootId,parent:null,depth:0,capabilities:[...new Set(capabilities)],budget:tokenBudget,used:0,state:'READY',generation:1}],tasks:[]};
}
export function delegate(state,{expected,parentId,childId,capabilities,budget,now}){
 const s=checked(state,expected),p=agent(s,parentId);unique(s.agents,childId);
 if(!active(p)||now>=s.deadline||p.depth>=s.limits.maxAgentDepth||s.agents.length>=s.limits.maxAgentsPerTree||
 s.agents.filter(a=>a.parent===p.id).length>=s.limits.maxChildAgents)fail('COLLAB_AGENT_LIMIT');
 if(!Array.isArray(capabilities)||capabilities.some(c=>!p.capabilities.includes(c)))fail('COLLAB_DELEGATION_DENIED');
 // A parent's reservation is conserved even after a child terminates; no
 // budget is reissued without a durable, separately audited reconciliation.
 const reserved=s.agents.filter(a=>a.parent===p.id).reduce((n,a)=>n+a.budget,0);
 if(!token(budget)||budget+p.used+reserved>p.budget)fail('COLLAB_BUDGET_EXCEEDED');
 s.agents.push({id:childId,parent:p.id,depth:p.depth+1,capabilities:[...new Set(capabilities)],budget,used:0,state:'READY',generation:1});
 return finish(s,{type:'AGENT_CREATED',agentId:childId,parentId});
}
export function createTask(state,{expected,agentId,taskId,depends=[],priority=0,now}){
 const s=checked(state,expected),a=agent(s,agentId);unique(s.tasks,taskId);
 if(!active(a)||now>=s.deadline||!Number.isSafeInteger(priority)||!Array.isArray(depends)||new Set(depends).size!==depends.length)fail('COLLAB_TASK_INVALID');
 for(const ref of depends)task(s,ref);
 s.tasks.push({id:taskId,agentId,depends:[...depends],priority,state:'QUEUED',attempt:0,fence:0,expiresAt:0,createdAt:now});
 return finish(s,{type:'TASK_CREATED',taskId,agentId});
}
export function addDependency(state,{expected,taskId,dependencyId}){
 const s=checked(state,expected),t=task(s,taskId);task(s,dependencyId);
 if(t.state!=='QUEUED')fail('COLLAB_TASK_STATE');
 const seen=new Set(),visit=k=>{if(k===taskId)fail('COLLAB_DAG_CYCLE');if(seen.has(k))return;seen.add(k);for(const d of task(s,k).depends)visit(d)};
 visit(dependencyId);if(!t.depends.includes(dependencyId))t.depends.push(dependencyId);
 return finish(s,{type:'TASK_DEPENDENCY_ADDED',taskId,dependencyId});
}
export function claimReady(state,{expected,now}){
 const s=checked(state,expected);
 if(now>=s.deadline)fail('COLLAB_TASK_EXPIRED');
 const running=s.tasks.filter(t=>t.state==='RUNNING');
 if(running.length>=s.limits.maxConcurrentAgents)fail('COLLAB_SLOT_LIMIT');
 const t=s.tasks.filter(t=>['QUEUED','WAITING'].includes(t.state)&&active(agent(s,t.agentId))&&
  !running.some(r=>r.agentId===t.agentId)&&t.depends.every(d=>t.terminalChildDependencies?.includes(d)?terminal.has(task(s,d).state):task(s,d).state==='SUCCEEDED'))
 .sort((a,b)=>b.priority-a.priority||a.createdAt-b.createdAt||a.id.localeCompare(b.id))[0];
 if(!t)fail('COLLAB_NO_READY_TASK');
 t.state='RUNNING';t.attempt++;t.fence++;t.expiresAt=Math.min(s.deadline,now+s.limits.leaseSeconds*1000);
 return finish(s,{type:'TASK_CLAIMED',taskId:t.id,agentId:t.agentId,fence:t.fence,attempt:t.attempt});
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
export function releaseAttempt(state,{expected,taskId,fence,now,outcome,usedTokens=0,waitFor=[],waitForTerminalChildren=false}){
 const s=checked(state,expected),t=current(s,taskId,fence,now),a=agent(s,t.agentId);
 if(!['WAITING','SUCCEEDED','FAILED'].includes(outcome)||!token(usedTokens))fail('COLLAB_TASK_STATE');
 const reserved=s.agents.filter(c=>c.parent===a.id).reduce((n,c)=>n+c.budget,0);
 if(a.used+reserved+usedTokens>a.budget)fail('COLLAB_BUDGET_EXCEEDED');
 if(outcome==='WAITING'){
  if(!Array.isArray(waitFor)||!waitFor.length||new Set(waitFor).size!==waitFor.length)fail('COLLAB_TASK_INVALID');
  const seen=new Set(),visit=k=>{if(k===taskId)fail('COLLAB_DAG_CYCLE');if(seen.has(k))return;seen.add(k);for(const d of task(s,k).depends)visit(d)};
  for(const d of waitFor)visit(d);
  if(waitForTerminalChildren){
   if(waitFor.some(d=>agent(s,task(s,d).agentId).parent!==a.id))fail('COLLAB_DELEGATION_DENIED');
   t.terminalChildDependencies=[...new Set([...(t.terminalChildDependencies??[]),...waitFor])];
  }
  if(waitFor.every(d=>waitForTerminalChildren?terminal.has(task(s,d).state):task(s,d).state==='SUCCEEDED'))fail('COLLAB_TASK_INVALID');
  t.depends=[...new Set([...t.depends,...waitFor])];
 }
 a.used+=usedTokens;t.state=outcome;t.expiresAt=0;
 return finish(s,{type:'TASK_'+outcome,taskId,fence,usedTokens});
}
export function takeOver(state,{expected,taskId,now,lifeCheckMissed,writerStopped}){
 const s=checked(state,expected),t=task(s,taskId);
 // Unknown writer state is never forcibly unlocked. Proven stopping must be
 // supplied by the trusted executor, not a model or unauthenticated request.
 if(t.state!=='RUNNING'||now<t.expiresAt||lifeCheckMissed!==true||writerStopped!==true)fail('COLLAB_TAKEOVER_UNSAFE');
 t.fence++;t.state='QUEUED';t.expiresAt=0;
 return finish(s,{type:'TASK_TAKEN_OVER',taskId,fence:t.fence});
}
export function terminate(state,{expected,agentId,writerStopped}){
 const s=checked(state,expected);agent(s,agentId);
 const ids=new Set([agentId]);
 for(let i=0;i<s.agents.length;i++)for(const a of s.agents)if(ids.has(a.parent))ids.add(a.id);
 if(s.tasks.some(t=>ids.has(t.agentId)&&t.state==='RUNNING')&&writerStopped!==true)fail('COLLAB_TERMINATION_UNSAFE');
 for(const a of s.agents)if(ids.has(a.id)&&active(a)){a.state='TERMINATED';a.generation++}
 for(const t of s.tasks)if(ids.has(t.agentId)&&!terminal.has(t.state)){t.state='CANCELLED';t.fence++;t.expiresAt=0}
 return finish(s,{type:'AGENT_TERMINATED',agentId,affected:[...ids]});
}
