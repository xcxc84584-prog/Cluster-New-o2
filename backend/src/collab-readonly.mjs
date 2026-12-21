// Authenticated text-only collaboration. Reuse the tested tree transitions;
// input, result, generation and metering commit in one CAS. No file/tool access.
import * as tree from '../../modules/runtime/tree.mjs';
import {DEFAULT_PROFILE,PROFILE_LEVELS} from '../../modules/core/ai-main-core.mjs';
import {resolveProfileFactors,validateFactors} from '../../modules/collab/factor.mjs';
export const READ_ONLY_RUNTIME_ENABLED=true;
export const READ_ONLY_CEILINGS=Object.freeze({maxAgentsPerTree:16,maxConcurrentAgents:4,treeTokenBudget:100000});
const fail=code=>Object.assign(Error(code),{code});
const bytes=s=>new TextEncoder().encode(s).length;
const promptValid=s=>typeof s==='string'&&!!s.trim()&&bytes(s)<=8192;
const resultValid=s=>typeof s==='string'&&bytes(s)<=16384;
const terminal=new Set(['SUCCEEDED','FAILED','CANCELLED']);
export function createReadOnlyRuntime({store,model,actorId,treeId,clock=Date.now}){
 if(!store?.read||!store?.commit||typeof model!=='function')throw fail('COLLAB_RUNTIME_PORT_REQUIRED');
 async function change(fn){
  for(let i=0;i<16;i++){
   const state=await store.read();if(!state)throw fail('COLLAB_TREE_NOT_FOUND');
   if(state.mode!=='READ_ONLY'||state.actorId!==actorId||state.id!==treeId)throw fail('COLLAB_AUTHORITY_REQUIRED');
   const now=clock(),next=fn(state,now);
   const status=await store.commit(state.revision,next.state,next.event);
   if(status==='COMMITTED')return next;
   if(status!=='STATE_CONFLICT')throw fail(status);
  }
  throw fail('COLLAB_STATE_CONFLICT');
 }
 async function create({prompt,budget,profileLevel=DEFAULT_PROFILE,factorCeilings,remoteSessionId}){
  if(!PROFILE_LEVELS.includes(profileLevel))throw fail('COLLAB_INVALID_TASK');
  let limits;
  try{
   const requested=factorCeilings===undefined?{}:validateFactors(factorCeilings);
   const ceilings={...requested};
   for(const [key,value] of Object.entries(READ_ONLY_CEILINGS))ceilings[key]=Math.min(ceilings[key]??value,value);
   limits=resolveProfileFactors(profileLevel,ceilings);
  }catch{throw fail('COLLAB_INVALID_TASK')}
  if(!promptValid(prompt)||!Number.isSafeInteger(budget)||budget<256||budget>limits.treeTokenBudget)throw fail('COLLAB_INVALID_TASK');
  const now=clock(),rootId=crypto.randomUUID(),taskId=crypto.randomUUID();
  const s=tree.newTree({treeId,rootId,actorId,values:limits,tokenBudget:budget,capabilities:[],deadline:now+14*60*1000,now});
  const next=tree.createTask(s,{expected:0,agentId:rootId,taskId,now}).state;
  next.mode='READ_ONLY';next.profileLevel=profileLevel;if(remoteSessionId!==undefined)next.remoteSessionId=remoteSessionId;next.revision=0;next.createdAt=now;next.tasks[0].prompt=prompt;
  const status=await store.commit(-1,next,{type:'TREE_CREATED'});
  if(status!=='COMMITTED')throw fail(status);
  return next;
 }
 async function runOne({signal}={}){
  signal?.throwIfAborted();
  const {state,event}=await change((s,now)=>tree.claimReady(s,{expected:s.revision,now}));
  const task=state.tasks.find(t=>t.id===event.taskId),agent=state.agents.find(a=>a.id===task.agentId);
  const budget=agent.budget-agent.used-state.agents.filter(a=>a.parent===agent.id).reduce((n,a)=>n+a.budget,0);
  const controller=new AbortController(),modelSignal=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
  let pending=false;
  const renew=async()=>{if(pending||modelSignal.aborted)return;pending=true;try{await change((s,now)=>tree.heartbeat(s,{expected:s.revision,taskId:task.id,fence:task.fence,now}))}catch{controller.abort()}finally{pending=false}};
  const timer=setInterval(()=>void renew(),state.limits.heartbeatSeconds*1000);
  try{
   const response=await model({prompt:task.prompt,budget,scope:{treeId,taskId:task.id,agentId:agent.id,fence:task.fence,profileLevel:state.profileLevel??DEFAULT_PROFILE},signal:modelSignal,
    maxChildren:agent.depth<state.limits.maxAgentDepth?state.limits.maxChildAgents:0});
   modelSignal.throwIfAborted();
   if(!Number.isSafeInteger(response?.usedTokens)||response.usedTokens<0||response.usedTokens>budget)throw fail('COLLAB_USAGE_UNKNOWN');
   const result=resultValid(response.result)?response.result:'[Result omitted: invalid or exceeds storage limit]';
   const proposed=Array.isArray(response.delegations)?response.delegations.slice(0,state.limits.maxChildAgents):[];
   const ids=proposed.map(()=>[crypto.randomUUID(),crypto.randomUUID()]);
   return await change((s,now)=>{
    if(modelSignal.aborted)throw fail('STALE_FENCING_TOKEN');
    const current=s.agents.find(a=>a.id===agent.id);
    let next=tree.releaseAttempt(s,{expected:s.revision,taskId:task.id,fence:task.fence,now,outcome:response.failed?'FAILED':'SUCCEEDED',usedTokens:response.usedTokens});
    const completed=next.state.tasks.find(t=>t.id===task.id);completed.result=result;completed.usedTokens=response.usedTokens;
    let remaining=current.budget-current.used-response.usedTokens-next.state.agents.filter(a=>a.parent===current.id).reduce((n,a)=>n+a.budget,0);
    let rejected=0;
    for(const [i,child] of proposed.entries()){
     if(response.failed||current.depth>=s.limits.maxAgentDepth||next.state.agents.length>=s.limits.maxAgentsPerTree||next.state.tasks.length>=16||!promptValid(child?.prompt)||!Number.isSafeInteger(child.budget)||child.budget<256||child.budget>remaining){rejected++;continue}
     const [childId,childTaskId]=ids[i];
     next=tree.delegate(next.state,{expected:next.state.revision,parentId:current.id,childId,capabilities:[],budget:child.budget,now});
     next=tree.createTask(next.state,{expected:next.state.revision,agentId:childId,taskId:childTaskId,now});
     next.state.tasks.find(t=>t.id===childTaskId).prompt=child.prompt;remaining-=child.budget;
    }
    next.state.tasks.find(t=>t.id===task.id).rejectedDelegations=rejected;
    next.state.revision=s.revision+1;
    return {state:next.state,event:{type:response.failed?'TASK_FAILED':'TASK_SUCCEEDED'}};
   });
  }finally{clearInterval(timer);controller.abort()}
 }
 // Optional bounded drain: each wave is separately fenced and quota-admitted.
 // Never retry unknown provider outcomes or spin on another runner's leases.
 async function runBatch({signal,drain=false}={}){
  const outcomes=[];
  for(let wave=0;wave<(drain?3:1);wave++){
   signal?.throwIfAborted();
   const state=await store.read();
   if(!state)throw fail('COLLAB_TREE_NOT_FOUND');
   if(state.actorId!==actorId||state.id!==treeId||state.mode!=='READ_ONLY')throw fail('COLLAB_AUTHORITY_REQUIRED');
   if(state.stopped||clock()>=state.deadline)break;
   const parallel=Math.min(READ_ONLY_CEILINGS.maxConcurrentAgents,state.limits.maxConcurrentAgents);
   const batch=await Promise.allSettled(Array.from({length:parallel},()=>runOne({signal})));
   outcomes.push(...batch);
   if(!batch.some(x=>x.status==='fulfilled')||batch.some(x=>x.status==='rejected'&&!['COLLAB_NO_READY_TASK','COLLAB_SLOT_LIMIT'].includes(x.reason?.code)))break;
   const next=await store.read();
   if(!next?.tasks.some(t=>t.state==='QUEUED'||t.state==='WAITING'))break;
  }
  return outcomes;
 }
 async function stop(){
  return change((s,now)=>{
   if(s.tasks.every(t=>terminal.has(t.state)))throw fail('COLLAB_TREE_FINISHED');
   // Text-only execution has no writer. Invalidate all generations, but never
   // recycle reservations; the existing Chat quota ledger accounts for usage.
   const next=tree.terminate(s,{expected:s.revision,agentId:s.agents[0].id,writerStopped:true,now});
   next.state.stopped=true;return next;
  });
 }
 return Object.freeze({create,runOne,runBatch,stop,read:()=>store.read()});
}
