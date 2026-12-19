// Browser owns its local handles. A remote task is claimed once, never replayed.
export function createAgentBridge(account,core,onEvent=()=>{},{artifactBindingContext,executeArtifactRemote}={}){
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
 const bindings=new Map();
 let issuing=false;
 const artifactError=code=>Object.assign(Error(code),{code});
 const timestamp=value=>typeof value==='number'?value:Date.parse(value);
 function pruneBindings(){
  const context=artifactBindingContext?.();
  for(const [id,b] of bindings)if(!context||b.lease!==context.lease||b.room!==context.roomId||b.expires<=Date.now())bindings.delete(id);
 }
 function listArtifactBindings(){
  pruneBindings();return [...bindings.values()].map(({binding_id,room,title,session_id,channel,expires_at})=>({binding_id,room,title,session_id,channel,expires_at}));
 }
 async function issueArtifactBinding({sessionId,channel:selected,roomId}={}){
  pruneBindings();
  const current=artifactBindingContext?.();
  if(disposed||!current||roomId!==current.roomId)throw artifactError('ARTIFACT_OPEN_CHAT_FIRST');
  if(issuing)throw artifactError('ARTIFACT_DEVICE_BUSY');
  if(bindings.size>=4)throw artifactError('ARTIFACT_BINDING_LIMIT');
  issuing=true;
  try{
   const row=(await list()).find(r=>r.id===sessionId&&r.channel===selected);
   if(!row||!channels().includes(selected))throw artifactError('AGENT_SESSION_CLOSED');
   const issued=await request('artifact.grant',{channel:selected,sessionId,roomId});
   const binding_id=issued.grantId,expires=timestamp(issued.expiresAt);
   const fresh=artifactBindingContext?.();
   if(disposed||!fresh||fresh.lease!==current.lease||fresh.roomId!==roomId)throw artifactError('ARTIFACT_ROOM_UNAVAILABLE');
   if(typeof issued.grant!=='string'||typeof binding_id!=='string'||!Number.isFinite(expires)||expires<=Date.now())
    throw artifactError('ARTIFACT_GRANT_UNAVAILABLE');
   const expires_at=new Date(expires).toISOString();
   bindings.set(binding_id,{binding_id,room:roomId,title:current.title,lease:current.lease,session_id:sessionId,channel:selected,expires,expires_at});
   audit('ARTIFACT_MCP_GRANT_ISSUED','A room-scoped Artifact grant was issued.');
   wake();
   return {grant:issued.grant,binding_id,room:roomId,title:current.title,expires_at};
  }finally{issuing=false;pruneBindings();}
 }
 function revokeArtifactBinding(bindingId){
  if(bindings.delete(bindingId))audit('ARTIFACT_MCP_GRANT_REVOKED','A browser Artifact grant was revoked.');
  pruneBindings();
 }
 const claim=()=>request('device.claim',{channels:channels(),artifactGrantIds:[...bindings.keys()]});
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
  if(busy||disposed)return;pruneBindings();if(issuing){schedule();return;}busy=true;const epoch=generation;
  try{
   // Claim doubles as the authenticated heartbeat; no separate status poll.
   const task=await claim(),selected=task?.channel;
   if(epoch!==generation||disposed)return;
   if(task&&!active)audit('WPS_AGENT_CONNECTED','Browser claim channel connected.');
   active=true;failures=0;
   if(!task){idle++;return;}idle=0;
   const remote=task.artifact,artifactFields=remote?{artifactGrantId:remote.grantId,artifactRoomId:remote.roomId}:{};
   audit(remote?'ARTIFACT_MCP_CLAIMED':'WPS_TASK_CLAIMED',task.id);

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
    if(!validation)validation=retry('validate',{id:task.id,channel:selected,...artifactFields}).catch(e=>{if(permanent(e))terminalError=e;throw e;}).finally(()=>{validation=null;});
    return validation;
   };
   // During an approval dialog keep the authenticated task heartbeat alive;
   // a suspended browser may miss it, so wake always revalidates on resume.
   probe=async()=>{try{await verifyRemote();}catch(e){if(permanent(e))terminalError=e;}};
   heartbeat=setInterval(()=>void probe?.(),15000);
   const remoteTiming={queued_at:task.created_at,claimed_at:task.claimed_at,queue_ms:task.created_at&&task.claimed_at?Math.max(0,new Date(task.claimed_at)-new Date(task.created_at)):null,remote_expires_at:task.expires_at,browser_connection:'CLAIM_OBSERVED'};
   const remoteBudgetMs=Math.max(0,Math.min(Date.parse(task.expires_at),Date.parse(task.session_expires_at))-Date.parse(task.server_now));
   const onPhase=phase=>retry('phase',{id:task.id,phase,channel:selected,...artifactFields});
   let execution,checkDelivery;
   if(remote){
    const checkBinding=()=>{
     guard();pruneBindings();
     const b=bindings.get(remote.grantId);
     if(!b||b.channel!==selected||b.session_id!==task.session||b.room!==remote.roomId||
      !Number.isFinite(timestamp(remote.expiresAt))||Date.now()>=timestamp(remote.expiresAt))
      throw artifactError('ARTIFACT_GRANT_INACTIVE');
    };
    checkDelivery=checkBinding;
    const verify=async()=>{checkBinding();await verifyRemote();checkBinding();};
    try{
     checkBinding();if(typeof executeArtifactRemote!=='function')throw artifactError('ARTIFACT_UNAVAILABLE');
     execution=await executeArtifactRemote({command:remote.command,content:remote.content,roomId:remote.roomId,
      agentSession:task.session,taskId:task.id,checkBinding,verifyRemote:verify,onPhase});
    }catch(e){
     execution={status:'ERROR',command:null,artifact_id:null,version:null,size:null,sha256:null,error:{code:e.code||'ARTIFACT_UNAVAILABLE'}};
    }
   }else execution=await core.execute(task.command,{agentSession:task.session,remoteTask:task.id,verifyRemote,remoteTiming,remoteBudgetMs,onPhase});

   const result={...execution,timing:{...remoteTiming,...execution.timing}};
   if(epoch===generation&&!disposed){const max=(task.json_mib||8)*1024*1024;
    // Retry result delivery only, never execution. Revoke/room change must
    // suppress result content as well as future file operations.
    for(let attempt=0;attempt<3;attempt++){
     if(disposed||epoch!==generation)break;
     let bounded=new TextEncoder().encode(JSON.stringify(result)).length>max-1024?{status:'ERROR',error:'RESULT_LIMIT_EXCEEDED',execution_status:result.status}:result;
     if(checkDelivery)try{checkDelivery();}catch{
      bounded={status:result.status==='SUCCESS'?'UNKNOWN_OUTCOME':'ERROR',error:{code:'ARTIFACT_GRANT_INACTIVE'}};
     }
     try{await request('complete',{id:task.id,result:bounded,channel:selected,...artifactFields});audit(remote?'ARTIFACT_MCP_COMPLETED':'WPS_TASK_COMPLETED',task.id);break;}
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
  for(const [key,b] of bindings)if(op!=='agent.revoke'||b.session_id===id)bindings.delete(key);
  pruneBindings();wake();return result;
 }
 schedule(true);
 return {list,status,issueArtifactBinding,revokeArtifactBinding,listArtifactBindings,revoke:()=>manage('device.revoke'),revokeOne:id=>manage('agent.revoke',id),resetAccount:()=>manage('account.reset'),settings:()=>request("settings"),setSettings:settings=>request("settings.update",{settings}),dispose(){disposed=true;generation++;bindings.clear();clearTimeout(timer);clearInterval(heartbeat);probe=null;removeEventListener('pageshow',wake);document.removeEventListener('resume',wake);removeEventListener('storage',storage);removeEventListener('online',wake);removeEventListener('focus',wake);document.removeEventListener('visibilitychange',visibility);}};
}
