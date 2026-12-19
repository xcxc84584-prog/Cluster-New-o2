// Browser owns its local handles. A remote task is claimed once, never replayed.
export function createAgentBridge(account,core){
 const key='cluster-o2:oauth-channel:'+JSON.stringify([account.kind||'google',account.id]);
 let channel=localStorage.getItem(key),timer=null,disposed=false,active=false,busy=false,generation=0; 
 if(!channel){channel=crypto.randomUUID();localStorage.setItem(key,channel);}
 async function request(op,extra={}){
  const r=await fetch('/api/v1/agent',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op,channel,...extra})});
  const x=await r.json();if(!r.ok||x.status!=='OK')throw Object.assign(Error(x.error?.code||'AGENT_UNAVAILABLE'),{code:x.error?.code||'AGENT_UNAVAILABLE'});return x.output;
 }
 function schedule(){clearTimeout(timer);if(!disposed)timer=setTimeout(tick,active?1000:2500);}
 async function tick(){
  if(busy||disposed)return;busy=true;const epoch=generation;
  try{
   if(!active){const row=await request('status');if(epoch!==generation||disposed)return;active=!!row;if(!active)return;}
   const task=await request('claim');if(!task||epoch!==generation||disposed)return;
   const verifyRemote=async()=>{if(disposed||epoch!==generation||!active)throw Object.assign(Error('AGENT_SESSION_CLOSED'),{code:'AGENT_SESSION_CLOSED'});await request('validate',{id:task.id});};
   const result=await core.execute(task.command,{agentSession:task.session,remoteTask:task.id,verifyRemote});
   if(epoch===generation&&!disposed){const max=(task.json_mib||8)*1024*1024;const bounded=new TextEncoder().encode(JSON.stringify(result)).length>max-1024?{status:'ERROR',error:'RESULT_LIMIT_EXCEEDED',execution_status:result.status}:result;await request('complete',{id:task.id,result:bounded});}
  }catch(e){if(e.code==='AGENT_SESSION_CLOSED'||e.code==='AUTH_REQUIRED'){active=false;}}
  finally{busy=false;schedule();}
 }
 async function status(){const epoch=generation,row=await request('status');if(epoch!==generation||disposed)return row;active=!!row;if(!busy)schedule();return row;}
 async function revoke(){generation++;active=false;clearTimeout(timer);try{await request('revoke');}finally{schedule();}}
 schedule();
 return {revoke,status,settings:()=>request("settings"),setSettings:settings=>request("settings.update",{settings}),dispose(){disposed=true;generation++;clearTimeout(timer);}};
}
