// Browser owns its local handles. A remote task is claimed once, never replayed.
export function createAgentBridge(account,core){
 const key='cluster-o2:agent-channel:'+JSON.stringify([account.kind||'google',account.id]);
 let channel=sessionStorage.getItem(key),timer=null,disposed=false,active=false,busy=false,generation=0; 
 if(!channel){channel=crypto.randomUUID();}
 async function request(op,extra={}){
  const r=await fetch('/api/v1/agent',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op,channel,...extra})});
  const x=await r.json();if(!r.ok||x.status!=='OK')throw Object.assign(Error(x.error?.code||'AGENT_UNAVAILABLE'),{code:x.error?.code||'AGENT_UNAVAILABLE'});return x.output;
 }
 function schedule(){clearTimeout(timer);if(active&&!disposed)timer=setTimeout(tick,1000);}
 async function tick(){
  if(busy||!active||disposed)return;busy=true;const epoch=generation;
  try{
   const task=await request('claim');if(!task||epoch!==generation||disposed)return;
   const verifyRemote=async()=>{if(disposed||epoch!==generation||!active)throw Object.assign(Error('AGENT_SESSION_CLOSED'),{code:'AGENT_SESSION_CLOSED'});await request('validate',{id:task.id});};
   const result=await core.execute(task.command,{agentSession:task.session,remoteTask:task.id,verifyRemote});
   if(epoch===generation&&!disposed)await request('complete',{id:task.id,result});
  }catch(e){if(e.code==='AGENT_SESSION_CLOSED'||e.code==='AUTH_REQUIRED'){active=false;sessionStorage.removeItem(key);}}
  finally{busy=false;schedule();}
 }
 async function status(){const epoch=generation,row=await request('status');if(epoch!==generation||disposed)return row;active=!!row;if(active){sessionStorage.setItem(key,channel);if(!busy)schedule();}else sessionStorage.removeItem(key);return row;}
 async function issue(){generation++;active=false;clearTimeout(timer);const row=await request('issue');sessionStorage.setItem(key,channel);active=true;schedule();return row;}
 async function revoke(){generation++;active=false;clearTimeout(timer);await request('revoke');sessionStorage.removeItem(key);}
 if(sessionStorage.getItem(key))status().catch(()=>{});
 return {issue,revoke,status,dispose(){disposed=true;generation++;clearTimeout(timer);}};
}
