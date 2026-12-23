import {AGENT_CLAIM_POLICY as policy} from '../modules/core/ai-main-core.mjs';
// Hint coordination is short-lived, origin/account scoped and never a
// permission. A tab only holds a Web Lock during its bounded claim request.
export function claimDelayMs({idle=0,failures=0,online=true}={}){
 if(!online)return policy.offlineMs;
 if(failures>0)return Math.min(policy.failureMaxMs,policy.baseMs*2**Math.min(failures,5));
 return Math.min(policy.idleMaxMs,policy.baseMs+Math.max(0,idle)*policy.idleStepMs);
}
const SKIP=Symbol('claim-deferred');
export function createClaimCoordinator(key,{locks=globalThis.navigator?.locks,storage=globalThis.localStorage,clock=Date.now}={}){
 const hintKey=key+':claim-hint';
 const get=()=>{try{return JSON.parse(storage.getItem(hintKey)||'null')}catch{return null}};
 const put=value=>{try{storage.setItem(hintKey,JSON.stringify(value))}catch{}};
 function remaining(){
  if(!locks?.request)return 0;
  const hint=get(),now=clock();
  const max=hint?.failures>0?policy.failureMaxMs:policy.idleMaxMs;
  if(!hint||!Number.isFinite(hint.until)||hint.until<now||hint.until>now+max)return 0;
  return hint.until-now;
 }
 return Object.freeze({remaining,clear:()=>put(null),async claim(request){
  if(!locks?.request)return request(); // no cross-tab inhibition without atomic arbitration
  return locks.request(key+':claim-lock',{ifAvailable:true,mode:'exclusive'},async lock=>{
   if(!lock||remaining()>0)return SKIP;
   const prior=get(),idle=Math.min(policy.idleMaxMs/policy.idleStepMs,Math.max(0,Number.isSafeInteger(prior?.idle)?prior.idle:0));
   const failures=Math.min(5,Math.max(0,Number.isSafeInteger(prior?.failures)?prior.failures:0));
   try{
    const task=await request();
    if(task)put(null);
    else put({idle:idle+1,failures:0,until:clock()+claimDelayMs({idle:idle+1})});
    return task;
   }catch(e){
    put({idle:0,failures:failures+1,until:clock()+claimDelayMs({failures:failures+1})});throw e;
   }
  });
 }});
}
// Browser owns its local handles. Each authenticated agent session may execute
// one claimed task independently. The server enforces the same per-session limit.
export function createAgentBridge(account,core,onEvent=()=>{}){
 const key='cluster-o2:oauth-channel:'+JSON.stringify([account.kind||'google',account.id]);
 let channel=localStorage.getItem(key),timer=null,disposed=false,active=false,claiming=false,generation=0,idle=0,failures=0;
 const activeTasks=new Map();
 const concurrencyLimit=policy.concurrency,coordinator=createClaimCoordinator(key);
 if(!channel){channel=crypto.randomUUID();localStorage.setItem(key,channel);}
 function channels(){
  const values=[channel,...Object.keys(localStorage).filter(k=>k.startsWith(key+':client:')).map(k=>localStorage.getItem(k))];
  return [...new Set(values.filter(v=>typeof v==='string'&&/^[0-9a-f-]{36}$/i.test(v)))].slice(0,17);
 }
 async function request(op,extra={}){
  const r=await fetch('/api/v1/agent',{method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(10000),body:JSON.stringify({op,channel,device:channel,...extra})});
  const x=await r.json();if(!r.ok||x.status!=='OK')throw Object.assign(Error(x.error?.code||'AGENT_UNAVAILABLE'),{code:x.error?.code||'AGENT_UNAVAILABLE'});return x.output;
 }
 const audit=(type,message)=>{try{onEvent(type,message)}catch{}};
 function schedule(immediate=false){
  clearTimeout(timer);if(disposed)return;
  const online=globalThis.navigator?.onLine!==false;
  const delay=Math.max(immediate&&online?0:claimDelayMs({idle,failures,online}),coordinator.remaining());
  timer=setTimeout(tick,delay+(delay?Math.random()*policy.jitterMs:0));
 }
 function wake(){
  idle=0;failures=0;
  for(const state of activeTasks.values())void state.probe?.();
  if(!claiming&&activeTasks.size<concurrencyLimit)schedule(true);
 }
 function visibility(){if(!document.hidden)wake();}
 function storage(e){if(e.key===key||e.key?.startsWith(key+':client:')){coordinator.clear();wake();}}
 function online(){coordinator.clear();wake();}
 addEventListener('pageshow',wake);document.addEventListener('resume',wake);addEventListener('storage',storage);addEventListener('online',online);addEventListener('focus',wake);document.addEventListener('visibilitychange',visibility);

 async function runClaimed(task,selected,epoch,state){
  if(epoch!==generation||disposed)return;
  audit('WPS_TASK_CLAIMED',task.id);
  const expires=Date.now()+Math.max(0,Math.min(Date.parse(task.expires_at),Date.parse(task.session_expires_at))-Date.parse(task.server_now));
  const permanent=e=>['TASK_CLOSED','TASK_EXPIRED','AGENT_SESSION_CLOSED','AUTH_REQUIRED','ACCESS_DENIED'].includes(e.code);
  const guard=()=>{if(disposed||epoch!==generation)throw Object.assign(Error('AGENT_SESSION_CLOSED'),{code:'AGENT_SESSION_CLOSED'});if(Date.now()>=expires)throw Object.assign(Error('TASK_EXPIRED'),{code:'TASK_EXPIRED'});};
  async function retry(op,extra){
   for(let attempt=0;;attempt++){
    guard();try{const answer=await request(op,extra);guard();return answer;}
    catch(e){if(permanent(e)||attempt>=2)throw e;await new Promise(r=>setTimeout(r,500*2**attempt));}
   }
  }
  let validation=null,terminalError=null;
  const verifyRemote=async()=>{guard();if(terminalError)throw terminalError;
   if(!validation)validation=retry('validate',{id:task.id,channel:selected}).catch(e=>{if(permanent(e))terminalError=e;throw e;}).finally(()=>{validation=null;});
   return validation;
  };
  state.probe=async()=>{try{await verifyRemote();}catch(e){if(permanent(e))terminalError=e;}};
  const heartbeat=setInterval(()=>void state.probe?.(),policy.heartbeatMs);
  try{
   const remoteTiming={queued_at:task.created_at,claimed_at:task.claimed_at,queue_ms:task.created_at&&task.claimed_at?Math.max(0,new Date(task.claimed_at)-new Date(task.created_at)):null,remote_expires_at:task.expires_at,browser_connection:'CLAIM_OBSERVED'};
   const remoteBudgetMs=Math.max(0,Math.min(Date.parse(task.expires_at),Date.parse(task.session_expires_at))-Date.parse(task.server_now));
   const execution=await core.execute(task.command,{agentSession:task.session,remoteTask:task.id,verifyRemote,remoteTiming,remoteBudgetMs,onPhase:phase=>retry('phase',{id:task.id,phase,channel:selected})});
   const result={...execution,timing:{...remoteTiming,...execution.timing}};
   if(epoch===generation&&!disposed){
    const max=(task.json_mib||8)*1024*1024;
    const bounded=new TextEncoder().encode(JSON.stringify(result)).length>max-1024?{status:'ERROR',error:'RESULT_LIMIT_EXCEEDED',execution_status:result.status}:result;
    for(let attempt=0;attempt<3;attempt++){
     if(disposed||epoch!==generation)break;
     try{await request('complete',{id:task.id,result:bounded,channel:selected});audit('WPS_TASK_COMPLETED',task.id);break;}
     catch(e){if(['TASK_CLOSED','AGENT_SESSION_CLOSED','AUTH_REQUIRED'].includes(e.code)||attempt===2)throw e;await new Promise(r=>setTimeout(r,500*(attempt+1)));}
    }
   }
  }finally{clearInterval(heartbeat);state.probe=null;}
 }
 async function tick(){
  if(claiming||disposed||globalThis.navigator?.onLine===false||activeTasks.size>=concurrencyLimit){schedule();return;}
  claiming=true;const epoch=generation;let claimed=false;
  try{
   const task=await coordinator.claim(()=>request('device.claim',{channels:channels()}));
   if(task===SKIP)return;
   const selected=task?.channel;
   if(epoch!==generation||disposed)return;
   if(task){
    claimed=true;
    if(activeTasks.has(task.session)){
     // The database claim guard should make this impossible. Report the invariant
     // failure and close the duplicate task instead of running two writers.
     audit('WPS_AGENT_DISCONNECTED','AGENT_SESSION_ALREADY_ACTIVE');
     try{await request('complete',{id:task.id,channel:selected,result:{status:'ERROR',error:'AGENT_SESSION_ALREADY_ACTIVE'}});}catch{}
    }else{
     const state={id:task.id,probe:null};activeTasks.set(task.session,state);
     void runClaimed(task,selected,epoch,state).catch(e=>{
      if(!disposed){if(active||failures===0)audit('WPS_AGENT_DISCONNECTED',e.code||'NETWORK_ERROR');active=false;failures++;}
     }).finally(()=>{
      if(activeTasks.get(task.session)===state)activeTasks.delete(task.session);
      if(!disposed)schedule(true);
     });
    }
   }else{active=true;failures=0;idle++;}
  }catch(e){if(active||failures===0)audit('WPS_AGENT_DISCONNECTED',e.code||'NETWORK_ERROR');active=false;failures++;}
  finally{claiming=false;if(!disposed)schedule(claimed&&activeTasks.size<concurrencyLimit);}
 }
 async function list(){return request('device.list',{channels:channels()});}
 async function status(){return (await list())[0]||null;}
 async function manage(op,id){
  const row=op==='agent.revoke'?(await list()).find(r=>r.id===id):null;
  const result=await request(op,{channels:channels(),...(id?{id}:{})});
  for(const k of Object.keys(localStorage))if(k.startsWith(key+':client:')&&(op!=='agent.revoke'||localStorage.getItem(k)===row?.channel))localStorage.removeItem(k);
  coordinator.clear();wake();return result;
 }
 schedule(true);
 return {list,status,revoke:()=>manage('device.revoke'),revokeOne:id=>manage('agent.revoke',id),resetAccount:()=>manage('account.reset'),settings:()=>request("settings"),setSettings:settings=>request("settings.update",{settings}),dispose(){disposed=true;generation++;clearTimeout(timer);for(const state of activeTasks.values())state.probe=null;activeTasks.clear();removeEventListener('pageshow',wake);document.removeEventListener('resume',wake);removeEventListener('storage',storage);removeEventListener('online',online);removeEventListener('focus',wake);document.removeEventListener('visibilitychange',visibility);}};
}
