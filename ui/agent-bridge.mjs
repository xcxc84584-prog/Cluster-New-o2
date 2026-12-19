// Browser owns its local handles. A remote task is claimed once, never replayed.
export function createAgentBridge(account,core,onEvent=()=>{}){
 const key='cluster-o2:oauth-channel:'+JSON.stringify([account.kind||'google',account.id]);
 let channel=localStorage.getItem(key),timer=null,heartbeat=null,probe=null,disposed=false,active=false,busy=false,generation=0,idle=0,failures=0;
 if(!channel){channel=crypto.randomUUID();localStorage.setItem(key,channel);}
 // V8's base channel remains valid; V9 consent registers a separate channel per
 // OAuth client in the same browser profile. No cross-device or account lookup.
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
  const delay=failures?Math.min(30000,1000*2**Math.min(failures,5)):Math.min(10000,1000+idle*1000);
  timer=setTimeout(tick,immediate?0:delay+Math.random()*250);
 }
 function wake(){idle=0;failures=0;if(busy)void probe?.();else schedule(true);}
 function visibility(){if(!document.hidden)wake();}
 function storage(e){if(e.key===key||e.key?.startsWith(key+':client:'))wake();}
 addEventListener('pageshow',wake);document.addEventListener('resume',wake);addEventListener('storage',storage);addEventListener('online',wake);addEventListener('focus',wake);document.addEventListener('visibilitychange',visibility);

 async function tick(){
  if(busy||disposed)return;busy=true;const epoch=generation;
  try{
   // Claim doubles as the authenticated heartbeat; no separate status poll.
   const task=await request('device.claim',{channels:channels()}),selected=task?.channel;
   if(epoch!==generation||disposed)return;
   if(task&&!active)audit('WPS_AGENT_CONNECTED','Browser claim channel connected.');
   active=true;failures=0;
   if(!task){idle++;return;}idle=0;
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
   // During an approval dialog keep the authenticated task heartbeat alive;
   // a suspended browser may miss it, so wake always revalidates on resume.
   probe=async()=>{try{await verifyRemote();}catch(e){if(permanent(e))terminalError=e;}};
   heartbeat=setInterval(()=>void probe?.(),15000);
   const remoteTiming={queued_at:task.created_at,claimed_at:task.claimed_at,queue_ms:task.created_at&&task.claimed_at?Math.max(0,new Date(task.claimed_at)-new Date(task.created_at)):null,remote_expires_at:task.expires_at,browser_connection:'CLAIM_OBSERVED'};
   const remoteBudgetMs=Math.max(0,Math.min(Date.parse(task.expires_at),Date.parse(task.session_expires_at))-Date.parse(task.server_now));
   const execution=await core.execute(task.command,{agentSession:task.session,remoteTask:task.id,verifyRemote,remoteTiming,remoteBudgetMs,onPhase:phase=>retry('phase',{id:task.id,phase,channel:selected})});
   const result={...execution,timing:{...remoteTiming,...execution.timing}};
   if(epoch===generation&&!disposed){const max=(task.json_mib||8)*1024*1024;const bounded=new TextEncoder().encode(JSON.stringify(result)).length>max-1024?{status:'ERROR',error:'RESULT_LIMIT_EXCEEDED',execution_status:result.status}:result;// Retry result delivery only, never execution. A closed task may already have committed.
    for(let attempt=0;attempt<3;attempt++){
     if(disposed||epoch!==generation)break;
     try{await request('complete',{id:task.id,result:bounded,channel:selected});audit('WPS_TASK_COMPLETED',task.id);break;}
     catch(e){if(['TASK_CLOSED','AGENT_SESSION_CLOSED','AUTH_REQUIRED'].includes(e.code)||attempt===2)throw e;await new Promise(r=>setTimeout(r,500*(attempt+1)));}
    }}
  }catch(e){if(active||failures===0)audit('WPS_AGENT_DISCONNECTED',e.code||'NETWORK_ERROR');active=false;failures++;}
  finally{clearInterval(heartbeat);heartbeat=null;probe=null;busy=false;schedule();}
 }
 async function list(){return request('device.list',{channels:channels()});}
 async function status(){return (await list())[0]||null;}
 async function manage(op,id){
  const row=op==='agent.revoke'?(await list()).find(r=>r.id===id):null;
  const result=await request(op,{channels:channels(),...(id?{id}:{})});
  // No generation change: a claimed task is never aborted by management.
  // The server atomically rejects revocation while a selected task is claimed.
  for(const k of Object.keys(localStorage))if(k.startsWith(key+':client:')&&(op!=='agent.revoke'||localStorage.getItem(k)===row?.channel))localStorage.removeItem(k);
  wake();return result;
 }
 schedule(true);
 return {list,status,revoke:()=>manage('device.revoke'),revokeOne:id=>manage('agent.revoke',id),resetAccount:()=>manage('account.reset'),settings:()=>request("settings"),setSettings:settings=>request("settings.update",{settings}),dispose(){disposed=true;generation++;clearTimeout(timer);clearInterval(heartbeat);probe=null;removeEventListener('pageshow',wake);document.removeEventListener('resume',wake);removeEventListener('storage',storage);removeEventListener('online',wake);removeEventListener('focus',wake);document.removeEventListener('visibilitychange',visibility);}};
}
