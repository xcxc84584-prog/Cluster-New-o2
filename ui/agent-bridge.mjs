// Browser owns its local handles. A remote task is claimed once, never replayed.
export function createAgentBridge(account,core,onEvent=()=>{}){
 const key='cluster-o2:oauth-channel:'+JSON.stringify([account.kind||'google',account.id]);
 let channel=localStorage.getItem(key),timer=null,disposed=false,active=false,busy=false,generation=0,idle=0,failures=0;
 if(!channel){channel=crypto.randomUUID();localStorage.setItem(key,channel);}
 async function request(op,extra={}){
  const r=await fetch('/api/v1/agent',{method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(10000),body:JSON.stringify({op,channel,...extra})});
  const x=await r.json();if(!r.ok||x.status!=='OK')throw Object.assign(Error(x.error?.code||'AGENT_UNAVAILABLE'),{code:x.error?.code||'AGENT_UNAVAILABLE'});return x.output;
 }
 const audit=(type,message)=>{try{onEvent(type,message)}catch{}};
 function schedule(immediate=false){
  clearTimeout(timer);if(disposed)return;
  const delay=failures?Math.min(30000,1000*2**Math.min(failures,5)):Math.min(10000,1000+idle*1000);
  timer=setTimeout(tick,immediate?0:delay+Math.random()*250);
 }
 function wake(){idle=0;failures=0;if(!busy)schedule(true);}
 function visibility(){if(!document.hidden)wake();}
 addEventListener('online',wake);addEventListener('focus',wake);document.addEventListener('visibilitychange',visibility);

 async function tick(){
  if(busy||disposed)return;busy=true;const epoch=generation;
  try{
   // Claim doubles as the authenticated heartbeat; no separate status poll.
   const task=await request('claim');if(epoch!==generation||disposed)return;
   if(!active)audit('WPS_AGENT_CONNECTED','Browser claim channel connected.');
   active=true;failures=0;
   if(!task){idle++;return;}idle=0;
   audit('WPS_TASK_CLAIMED',task.id);

   const verifyRemote=async()=>{if(disposed||epoch!==generation||!active)throw Object.assign(Error('AGENT_SESSION_CLOSED'),{code:'AGENT_SESSION_CLOSED'});await request('validate',{id:task.id});};
   const remoteTiming={queued_at:task.created_at,claimed_at:task.claimed_at,queue_ms:task.created_at&&task.claimed_at?Math.max(0,new Date(task.claimed_at)-new Date(task.created_at)):null,remote_expires_at:task.expires_at,browser_connection:'CLAIM_OBSERVED'};
   const remoteBudgetMs=Math.max(0,Math.min(Date.parse(task.expires_at),Date.parse(task.session_expires_at))-Date.parse(task.server_now));
   const execution=await core.execute(task.command,{agentSession:task.session,remoteTask:task.id,verifyRemote,remoteTiming,remoteBudgetMs,onPhase:phase=>request('phase',{id:task.id,phase})});
   const result={...execution,timing:{...remoteTiming,...execution.timing}};
   if(epoch===generation&&!disposed){const max=(task.json_mib||8)*1024*1024;const bounded=new TextEncoder().encode(JSON.stringify(result)).length>max-1024?{status:'ERROR',error:'RESULT_LIMIT_EXCEEDED',execution_status:result.status}:result;// Retry result delivery only, never execution. A closed task may already have committed.
    for(let attempt=0;attempt<3;attempt++){
     if(disposed||epoch!==generation)break;
     try{await request('complete',{id:task.id,result:bounded});audit('WPS_TASK_COMPLETED',task.id);break;}
     catch(e){if(['TASK_CLOSED','AGENT_SESSION_CLOSED','AUTH_REQUIRED'].includes(e.code)||attempt===2)throw e;await new Promise(r=>setTimeout(r,500*(attempt+1)));}
    }}
  }catch(e){if(active||failures===0)audit('WPS_AGENT_DISCONNECTED',e.code||'NETWORK_ERROR');active=false;failures++;}
  finally{busy=false;schedule();}
 }
 async function status(){const row=await request('status');if(row&&!active&&!busy)wake();return row;}
 async function revoke(){generation++;active=false;clearTimeout(timer);try{await request('revoke');}finally{schedule();}}
 schedule(true);
 return {revoke,status,settings:()=>request("settings"),setSettings:settings=>request("settings.update",{settings}),dispose(){disposed=true;generation++;clearTimeout(timer);removeEventListener('online',wake);removeEventListener('focus',wake);document.removeEventListener('visibilitychange',visibility);}};
}
