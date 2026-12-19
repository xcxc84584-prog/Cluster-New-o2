// Browser owns its local handles. A remote task is claimed once, never replayed.
export function createAgentBridge(account,core){
 const key='cluster-o2:oauth-channel:'+JSON.stringify([account.kind||'google',account.id]);
 let channel=localStorage.getItem(key),timer=null,disposed=false,active=false,busy=false,generation=0; 
 if(!channel){channel=crypto.randomUUID();localStorage.setItem(key,channel);}
 async function request(op,extra={}){
  const r=await fetch('/api/v1/agent',{method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(10000),body:JSON.stringify({op,channel,...extra})});
  const x=await r.json();if(!r.ok||x.status!=='OK')throw Object.assign(Error(x.error?.code||'AGENT_UNAVAILABLE'),{code:x.error?.code||'AGENT_UNAVAILABLE'});return x.output;
 }
 function schedule(){clearTimeout(timer);if(!disposed)timer=setTimeout(tick,active?1000:2500);}
 async function tick(){
  if(busy||disposed)return;busy=true;const epoch=generation;
  try{
   if(!active){const row=await request('status');if(epoch!==generation||disposed)return;active=!!row;if(!active)return;}
   const task=await request('claim');if(!task||epoch!==generation||disposed)return;
   const verifyRemote=async()=>{if(disposed||epoch!==generation||!active)throw Object.assign(Error('AGENT_SESSION_CLOSED'),{code:'AGENT_SESSION_CLOSED'});await request('validate',{id:task.id});};
   const remoteTiming={queued_at:task.created_at,claimed_at:task.claimed_at,queue_ms:task.created_at&&task.claimed_at?Math.max(0,new Date(task.claimed_at)-new Date(task.created_at)):null,remote_expires_at:task.expires_at,browser_connection:'CLAIM_OBSERVED'};
   const remoteBudgetMs=Math.max(0,Math.min(Date.parse(task.expires_at),Date.parse(task.session_expires_at))-Date.parse(task.server_now));
   const execution=await core.execute(task.command,{agentSession:task.session,remoteTask:task.id,verifyRemote,remoteTiming,remoteBudgetMs,onPhase:phase=>request('phase',{id:task.id,phase})});
   const result={...execution,timing:{...remoteTiming,...execution.timing}};
   if(epoch===generation&&!disposed){const max=(task.json_mib||8)*1024*1024;const bounded=new TextEncoder().encode(JSON.stringify(result)).length>max-1024?{status:'ERROR',error:'RESULT_LIMIT_EXCEEDED',execution_status:result.status}:result;// Retry result delivery only, never execution. A closed task may already have committed.
    for(let attempt=0;attempt<3;attempt++){
     if(disposed||epoch!==generation)break;
     try{await request('complete',{id:task.id,result:bounded});break;}
     catch(e){if(['TASK_CLOSED','AGENT_SESSION_CLOSED','AUTH_REQUIRED'].includes(e.code)||attempt===2)throw e;await new Promise(r=>setTimeout(r,500*(attempt+1)));}
    }}
  }catch(e){active=false;}
  finally{busy=false;schedule();}
 }
 async function status(){const epoch=generation,row=await request('status');if(epoch!==generation||disposed)return row;active=!!row;if(!busy)schedule();return row;}
 async function revoke(){generation++;active=false;clearTimeout(timer);try{await request('revoke');}finally{schedule();}}
 schedule();
 return {revoke,status,settings:()=>request("settings"),setSettings:settings=>request("settings.update",{settings}),dispose(){disposed=true;generation++;clearTimeout(timer);}};
}
