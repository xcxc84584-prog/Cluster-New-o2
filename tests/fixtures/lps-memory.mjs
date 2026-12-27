// In-memory LPS persistence fixture matching backend/src/lps-store.mjs contracts 1:1.
// Used by Node tests, Windows E2E harness, and Playwright HTTPS fixtures.
export function memoryLps(){
 const pairings=new Map();
 const devices=new Map();
 const tasks=new Map();
 const auth=new Map(), approvals=new Map(), full=new Map();
 const authKey=(a,d,c)=>JSON.stringify([a,d,c]);
 const activeStates=new Set(['QUEUED','CLAIMED','RUNNING','STREAMING']);
 const cancelledStates=new Set(['CANCELLED','EXPIRED','UNKNOWN_OUTCOME']);
 const nowIso=()=>new Date().toISOString();

 function deviceView(d){
  if(!d)return null;
  const now=Date.now();
  const bindExp=Date.parse(d.bind_expires_at||d.expires_at);
  const rtExp=Date.parse(d.expires_at);
  const status=d.revoked_at?'UNBOUND'
   :d.status==='STOPPED'?'STOPPED'
   :d.status==='PENDING_BIND'&&bindExp<=now?'EXPIRED'
   :d.status==='PENDING_BIND'?'PENDING_BIND'
   :rtExp<=now?'EXPIRED'
   :(now-Date.parse(d.last_seen_at)<=45000?'ONLINE':'OFFLINE');
  return {
   device_id:d.id,
   actor_id:d.actor_id,
   pairing_id:d.pairing_id||null,
   bind_expires_at:d.bind_expires_at||null,
   bound_at:d.bound_at||null,
   name:d.name,
   protocol_version:d.protocol_version,
   local_port:d.local_port,
   max_sessions:d.max_sessions,
   active_sessions:d.active_sessions,
   capabilities:[...d.capabilities],
   status,
   started_at:d.started_at,
   expires_at:d.expires_at,
   last_seen_at:d.last_seen_at,
   revoked_at:d.revoked_at,
  };
 }

 return {
  async getFullAuthority(actorId){
   const row=full.get(actorId);if(!row)return null;
   return {...row,device_ids:row.device_ids.filter(id=>{const d=devices.get(id);return d?.actor_id===actorId&&d.bound_at&&!d.revoked_at;})};
  },
  async setFullAuthority({actorId,generation,expectedGeneration,deviceIds}){
   if((full.get(actorId)?.generation??null)!==expectedGeneration||deviceIds.some(id=>{const d=devices.get(id);return !d||d.actor_id!==actorId||!d.bound_at||d.revoked_at;}))return null;
   const row={generation,device_ids:[...deviceIds]};full.set(actorId,row);return row;
  },
  async getCommandAuthority(actorId,deviceId,commandId){return auth.get(authKey(actorId,deviceId,commandId))||null;},
  async listCommandAuthorities(actorId,{commandId=null,limit=256,includeDefinition=false}={}){
   const rows=[];
   for(const [key,row] of auth){
    const [a,device_id,command_id]=JSON.parse(key),d=devices.get(device_id);
    if(a!==actorId||!d||d.actor_id!==actorId||!d.bound_at||d.revoked_at||commandId!==null&&command_id!==commandId)continue;
    const {definition_cipher,...meta}=row;
    rows.push({device_id,command_id,...meta,...(includeDefinition?{definition_cipher}:{})});
   }
   return rows.sort((a,b)=>a.command_id.localeCompare(b.command_id)||a.device_id.localeCompare(b.device_id)).slice(0,limit);
  },
  async saveCommandAuthority({actorId,deviceId,commandId,generation,expectedGeneration,revision,permission,cipher,maxCommands}){
   const d=devices.get(deviceId),key=authKey(actorId,deviceId,commandId),previous=auth.get(key);
   if(!d||d.actor_id!==actorId||!d.bound_at||d.revoked_at||((previous?.generation??null)!==expectedGeneration))return null;
   if(!previous&&[...auth.keys()].filter(k=>{const [a,v]=JSON.parse(k);return a===actorId&&v===deviceId;}).length>=maxCommands)return null;
   const row={generation,revision,permission,definition_cipher:cipher};auth.set(key,row);
   return {generation,revision,permission};
  },
  async revokeCommandAuthorities(actorId,ids){
   const rows=[];
   for(const [k,row] of auth){const [a,device_id,command_id]=JSON.parse(k);if(a===actorId&&ids.includes(command_id)&&row.permission!=='DENY'){auth.set(k,{...row,permission:'DENY',generation:crypto.randomUUID()});rows.push({command_id,device_id});}}
   return rows;
  },
  async getCommandApproval(actorId,deviceId,operationId){
   const r=approvals.get(authKey(actorId,deviceId,operationId));return r&&Date.parse(r.expires_at)>Date.now()?r:null;
  },
  async approveCommandOperation({actorId,deviceId,operationId,commandId,generation,planHash,timeoutSec}){
   const d=devices.get(deviceId),a=auth.get(authKey(actorId,deviceId,commandId)),k=authKey(actorId,deviceId,operationId);
   if(approvals.has(k)||!d||!d.bound_at||d.revoked_at||Date.parse(d.expires_at)<=Date.now()||!a||a.generation!==generation||a.permission!=='QUERY')return null;
   approvals.set(k,{command_id:commandId,generation,plan_hash:planHash,expires_at:new Date(Math.min(Date.parse(d.expires_at),Date.now()+timeoutSec*1000)).toISOString()});
   return {operation_id:operationId};
  },
  async issuePairing({id,actorId,tokenDigest,name,localPort,durationMinutes,expiresAt}){
   const row={id,actor_id:actorId,token_digest:tokenDigest,name,local_port:localPort,duration_minutes:durationMinutes,created_at:nowIso(),expires_at:expiresAt,used_at:null,revoked_at:null};
   pairings.set(id,row);
   return {id,name,local_port:localPort,duration_minutes:durationMinutes,created_at:row.created_at,expires_at:expiresAt};
  },
  async consumePairing({tokenDigest,pairingId=null,actorId=null}){
   const row=[...pairings.values()].find(p=>p.token_digest===tokenDigest&&(actorId===null||p.actor_id===actorId)&&(pairingId===null||p.id===pairingId)&&!p.used_at&&!p.revoked_at&&Date.parse(p.expires_at)>Date.now());
   if(!row)return null;
   row.used_at=nowIso();
   return {id:row.id,actor_id:row.actor_id,name:row.name,local_port:row.local_port,duration_minutes:row.duration_minutes,expires_at:row.expires_at};
  },
  async findPairingById({id,actorId}){
   const row=pairings.get(id);
   return row&&row.actor_id===actorId?{...row}:null;
  },
  async createDevice({id,actorId,pairingId=null,bindTokenDigest=null,bindExpiresAt=null,name,authDigest,protocolVersion,localPort,maxSessions,capabilities,startedAt,expiresAt}){
   const row={id,actor_id:actorId,pairing_id:pairingId,bind_token_digest:bindTokenDigest,bind_expires_at:bindExpiresAt||expiresAt,bound_at:null,name,auth_digest:authDigest,protocol_version:protocolVersion,local_port:localPort,max_sessions:maxSessions,active_sessions:0,capabilities:[...capabilities],status:'PENDING_BIND',started_at:startedAt,expires_at:expiresAt,last_seen_at:nowIso(),revoked_at:null};
   devices.set(id,row);
   return deviceView(row);
  },
  async confirmDeviceBind({actorId,pairingId=null,bindTokenDigest,localPort,name=null}){
   let d=null;
   if(pairingId){
    d=[...devices.values()].find(x=>x.actor_id===actorId&&x.pairing_id===pairingId&&x.bind_token_digest===bindTokenDigest)||null;
   }
   if(!d){
    d=[...devices.values()].find(x=>x.actor_id===actorId&&x.bind_token_digest===bindTokenDigest)||null;
   }
   if(!d)return {ok:false,error:'LPS_PAIRING_INVALID'};
   if(d.revoked_at||d.status==='UNBOUND')return {ok:false,error:'LPS_DEVICE_REVOKED'};
   if(d.bound_at)return {ok:false,error:'LPS_PAIRING_ALREADY_USED'};
   const now=Date.now();
   if(Date.parse(d.bind_expires_at||d.expires_at)<=now||Date.parse(d.expires_at)<=now||d.status==='EXPIRED')return {ok:false,error:'LPS_PAIRING_EXPIRED'};
   if(d.local_port!==localPort)return {ok:false,error:'LPS_PORT_MISMATCH'};
   d.bound_at=nowIso();
   if(name)d.name=name;
   d.status=(now-Date.parse(d.last_seen_at)<=45000)?'ONLINE':'OFFLINE';
   return {ok:true,device:deviceView(d)};
  },
  async findDeviceByToken(authDigest){
   const d=[...devices.values()].find(x=>x.auth_digest===authDigest);
   return d?deviceView(d):null;
  },
  async findDevice(actorId,deviceId){
   const d=devices.get(deviceId);
   return d&&d.actor_id===actorId?deviceView(d):null;
  },
  async listDevices(actorId){
   return [...devices.values()].filter(d=>d.actor_id===actorId).map(deviceView);
  },
  async heartbeat({deviceId,activeSessions,activeTaskIds=[],includeTask=false}){
   const d=devices.get(deviceId);
   if(!d)return null;
   const now=Date.now();
   d.last_seen_at=nowIso();
   d.active_sessions=Math.min(d.max_sessions,Math.max(0,activeSessions));
   if(!d.revoked_at&&d.status!=='STOPPED'){
    if(d.status==='PENDING_BIND'){
     if(Date.parse(d.bind_expires_at||d.expires_at)<=now)d.status='EXPIRED';
    }else{
     d.status=Date.parse(d.expires_at)<=now?'EXPIRED':'ONLINE';
    }
   }
   const cancelled_task_ids=Array.isArray(activeTaskIds)
    ?activeTaskIds.slice(0,32).filter(tid=>{
     const t=tasks.get(tid);
     return t&&t.device_id===deviceId&&cancelledStates.has(t.state);
    })
    :[];
   const out={
    device_id:d.id,
    status:d.revoked_at?'UNBOUND':d.status,
    bound:Boolean(d.bound_at)&&!d.revoked_at,
    expires_at:d.expires_at,
    bind_expires_at:d.bind_expires_at||null,
    revoked:Boolean(d.revoked_at),
    cancelled_task_ids,
   };
   if(includeTask){
    if(out.status==='ONLINE'&&out.bound&&!out.revoked){
     const row=[...tasks.values()].find(t=>t.device_id===deviceId&&t.state==='QUEUED'&&Date.parse(t.expires_at)>now);
     if(row){
      row.state='CLAIMED';
      out.task={task_id:row.id,actor_id:row.actor_id,device_id:row.device_id,operation_id:row.operation_id,command_id:row.command_id,command_revision:row.command_revision,request_cipher:row.request_cipher,non_idempotent:row.non_idempotent,trace_id:row.trace_id,agent_id:row.agent_id,execution_kind:row.execution_kind,created_at:row.created_at,expires_at:row.expires_at};
     }else{
      out.task=null;
     }
    }else{
     out.task=null;
    }
   }
   return out;
  },
  async stopDevice(actorId,deviceId){
   const d=devices.get(deviceId);
   if(!d||d.actor_id!==actorId||d.revoked_at||!d.bound_at)return null;
   d.status='STOPPED';d.active_sessions=0;
   for(const t of tasks.values()){
    if(t.device_id===deviceId&&activeStates.has(t.state)){t.state='CANCELLED';t.error_code='LPS_DEVICE_STOPPED';t.finished_at=nowIso();}
   }
   return deviceView(d);
  },
  reconnectDevice(actorId,deviceId,startedAt,expiresAt){
   const d=devices.get(deviceId);
   if(!d||d.actor_id!==actorId||d.revoked_at||!d.bound_at)return null;
   d.started_at=startedAt;d.expires_at=expiresAt;
   d.status=(Date.now()-Date.parse(d.last_seen_at)<=45000)?'ONLINE':'OFFLINE';
   return deviceView(d);
  },
  async unbindDevice(actorId,deviceId){
   const d=devices.get(deviceId);
   if(!d||d.actor_id!==actorId||d.revoked_at)return null;
   d.status='UNBOUND';d.revoked_at=nowIso();d.active_sessions=0;
   for(const t of tasks.values()){
    if(t.device_id===deviceId&&activeStates.has(t.state)){t.state='CANCELLED';t.error_code='LPS_DEVICE_REVOKED';t.finished_at=nowIso();}
   }
   return {device_id:d.id,status:'UNBOUND',revoked_at:d.revoked_at};
  },
  async enqueueTask({id,actorId,deviceId,operationId,commandId,commandRevision=1,requestCipher,nonIdempotent,expiresAt,traceId=null,agentId=null,executionKind='executable'}){
   const d=devices.get(deviceId);
   const view=deviceView(d);
   if(!d||d.actor_id!==actorId||!d.bound_at||view.status!=='ONLINE')return null;
   const active=[...tasks.values()].filter(t=>t.device_id===deviceId&&activeStates.has(t.state)&&Date.parse(t.expires_at)>Date.now()).length;
   if(active>=d.max_sessions)return null;
   const row={id,actor_id:actorId,device_id:deviceId,operation_id:operationId,command_id:commandId,command_revision:commandRevision,request_cipher:requestCipher,result_cipher:null,state:'QUEUED',non_idempotent:Boolean(nonIdempotent),session_id:null,signature_id:null,signature_digest:null,terminal_event_id:null,trace_id:traceId,agent_id:agentId,execution_kind:executionKind,exit_code:null,error_code:null,started_at:null,duration_ms:null,output_summary:null,created_at:nowIso(),expires_at:expiresAt,finished_at:null};
   tasks.set(id,row);
   d.active_sessions=active+1;
   return {task_id:row.id,device_id:deviceId,operation_id:operationId,command_id:commandId,command_revision:commandRevision,state:row.state,non_idempotent:row.non_idempotent,trace_id:row.trace_id,agent_id:row.agent_id,execution_kind:row.execution_kind,created_at:row.created_at,expires_at:expiresAt};
  },
  async enqueueTaskChecked({id,actorId,deviceId,operationId,commandId,commandRevision=1,requestCipher,nonIdempotent,timeoutSec=300,traceId=null,agentId=null,executionKind='executable'}){
   const existing=[...tasks.values()].reverse().find(t=>t.actor_id===actorId&&t.device_id===deviceId&&t.operation_id===operationId);
   if(existing){
    return {
     task:{task_id:existing.id,device_id:existing.device_id,operation_id:existing.operation_id,command_id:existing.command_id,command_revision:existing.command_revision,state:existing.state,non_idempotent:existing.non_idempotent,trace_id:existing.trace_id,agent_id:existing.agent_id,execution_kind:existing.execution_kind,created_at:existing.created_at,expires_at:existing.expires_at,replayed:true,replay_cipher:existing.request_cipher},
     replayed:true,
     error:null,
    };
   }
   const d=devices.get(deviceId);
   if(!d||d.actor_id!==actorId)return {task:null,replayed:false,error:'LPS_DEVICE_NOT_FOUND'};
   const view=deviceView(d);
   if(d.revoked_at||view.status==='UNBOUND')return {task:null,replayed:false,error:'LPS_DEVICE_REVOKED'};
   if(view.status==='PENDING_BIND'||!d.bound_at)return {task:null,replayed:false,error:'LPS_DEVICE_NOT_BOUND'};
   if(view.status==='EXPIRED'||Date.parse(d.expires_at)<=Date.now())return {task:null,replayed:false,error:'LPS_DEVICE_EXPIRED'};
   if(view.status!=='ONLINE')return {task:null,replayed:false,error:'LPS_DEVICE_OFFLINE'};
   const active=[...tasks.values()].filter(t=>t.device_id===deviceId&&activeStates.has(t.state)&&Date.parse(t.expires_at)>Date.now()).length;
   if(active>=d.max_sessions)return {task:null,replayed:false,error:'LPS_DEVICE_CAPACITY_EXCEEDED'};
   const expiresAt=new Date(Math.min(Date.parse(d.expires_at),Date.now()+timeoutSec*1000)).toISOString();
   const row={id,actor_id:actorId,device_id:deviceId,operation_id:operationId,command_id:commandId,command_revision:commandRevision,request_cipher:requestCipher,result_cipher:null,state:'QUEUED',non_idempotent:Boolean(nonIdempotent),session_id:null,signature_id:null,signature_digest:null,terminal_event_id:null,trace_id:traceId,agent_id:agentId,execution_kind:executionKind,exit_code:null,error_code:null,started_at:null,duration_ms:null,output_summary:null,created_at:nowIso(),expires_at:expiresAt,finished_at:null};
   tasks.set(id,row);
   d.active_sessions=active+1;
   return {
    task:{task_id:row.id,device_id:deviceId,operation_id:operationId,command_id:commandId,command_revision:commandRevision,state:row.state,non_idempotent:row.non_idempotent,trace_id:row.trace_id,agent_id:row.agent_id,execution_kind:row.execution_kind,created_at:row.created_at,expires_at:expiresAt,replayed:false},
    replayed:false,
    error:null,
   };
  },
  async pollTaskForDevice(deviceId){
   const d=devices.get(deviceId);
   if(!d||!d.bound_at||deviceView(d).status!=='ONLINE')return null;
   const row=[...tasks.values()].find(t=>t.device_id===deviceId&&t.state==='QUEUED'&&Date.parse(t.expires_at)>Date.now());
   if(!row)return null;
   row.state='CLAIMED';
   return {task_id:row.id,actor_id:row.actor_id,device_id:row.device_id,operation_id:row.operation_id,command_id:row.command_id,command_revision:row.command_revision,request_cipher:row.request_cipher,non_idempotent:row.non_idempotent,trace_id:row.trace_id,agent_id:row.agent_id,execution_kind:row.execution_kind,created_at:row.created_at,expires_at:row.expires_at};
  },
  async getTask(actorId,taskId){
   const t=tasks.get(taskId);
   if(!t||t.actor_id!==actorId)return null;
   return {task_id:t.id,actor_id:t.actor_id,device_id:t.device_id,operation_id:t.operation_id,command_id:t.command_id,command_revision:t.command_revision,result_cipher:t.result_cipher,state:t.state,non_idempotent:t.non_idempotent,session_id:t.session_id,signature_id:t.signature_id,signature_digest:t.signature_digest,terminal_event_id:t.terminal_event_id,trace_id:t.trace_id,agent_id:t.agent_id,execution_kind:t.execution_kind,exit_code:t.exit_code,error_code:t.error_code,started_at:t.started_at,duration_ms:t.duration_ms,output_summary:t.output_summary,created_at:t.created_at,expires_at:t.expires_at,finished_at:t.finished_at};
  },
  async getTaskForDevice(deviceId,taskId){
   const t=tasks.get(taskId);
   if(!t||t.device_id!==deviceId)return null;
   return {task_id:t.id,actor_id:t.actor_id,device_id:t.device_id,operation_id:t.operation_id,command_id:t.command_id,command_revision:t.command_revision,result_cipher:t.result_cipher,state:t.state,non_idempotent:t.non_idempotent,session_id:t.session_id,signature_id:t.signature_id,signature_digest:t.signature_digest,terminal_event_id:t.terminal_event_id,trace_id:t.trace_id,agent_id:t.agent_id,execution_kind:t.execution_kind,exit_code:t.exit_code,error_code:t.error_code,started_at:t.started_at,duration_ms:t.duration_ms,output_summary:t.output_summary,created_at:t.created_at,expires_at:t.expires_at,finished_at:t.finished_at};
  },
  async getTaskByOperation(actorId,deviceId,operationId){
   const t=[...tasks.values()].reverse().find(x=>x.actor_id===actorId&&(!deviceId||x.device_id===deviceId)&&x.operation_id===operationId);
   if(!t)return null;
   return {task_id:t.id,actor_id:t.actor_id,device_id:t.device_id,operation_id:t.operation_id,command_id:t.command_id,command_revision:t.command_revision,result_cipher:t.result_cipher,state:t.state,non_idempotent:t.non_idempotent,session_id:t.session_id,signature_id:t.signature_id,signature_digest:t.signature_digest,terminal_event_id:t.terminal_event_id,trace_id:t.trace_id,agent_id:t.agent_id,execution_kind:t.execution_kind,exit_code:t.exit_code,error_code:t.error_code,started_at:t.started_at,duration_ms:t.duration_ms,output_summary:t.output_summary,created_at:t.created_at,expires_at:t.expires_at,finished_at:t.finished_at};
  },
  async listTasks(actorId,limit=100){
   return [...tasks.values()].filter(t=>t.actor_id===actorId).slice(-limit).reverse().map(t=>({task_id:t.id,device_id:t.device_id,operation_id:t.operation_id,command_id:t.command_id,command_revision:t.command_revision,state:t.state,non_idempotent:t.non_idempotent,session_id:t.session_id,signature_id:t.signature_id,signature_digest:t.signature_digest,trace_id:t.trace_id,agent_id:t.agent_id,execution_kind:t.execution_kind,exit_code:t.exit_code,error_code:t.error_code,started_at:t.started_at,duration_ms:t.duration_ms,output_summary:t.output_summary,created_at:t.created_at,expires_at:t.expires_at,finished_at:t.finished_at}));
  },
  async updateTaskEvent({deviceId,taskId,state,sessionId=null,signatureId=null,signatureDigest=null,terminalEventId=null,startedAt=null,durationMs=null,outputSummary=null,exitCode=null,errorCode=null,resultCipher=null}){
   const t=tasks.get(taskId);
   if(!t||t.device_id!==deviceId||!activeStates.has(t.state))return null;
   t.state=state;
   if(sessionId)t.session_id=sessionId;
   if(signatureId)t.signature_id=signatureId;
   if(signatureDigest)t.signature_digest=signatureDigest;
   if(terminalEventId)t.terminal_event_id=terminalEventId;
   if(startedAt&&!t.started_at)t.started_at=startedAt;
   if(Number.isFinite(durationMs))t.duration_ms=durationMs;
   if(outputSummary)t.output_summary=outputSummary;
   if(exitCode!==null)t.exit_code=exitCode;
   if(errorCode)t.error_code=errorCode;
   if(resultCipher)t.result_cipher=resultCipher;
   if(!activeStates.has(state)){
    t.finished_at=nowIso();
    const d=devices.get(deviceId);
    if(d)d.active_sessions=Math.max(0,[...tasks.values()].filter(x=>x.device_id===deviceId&&activeStates.has(x.state)).length);
   }
   return {task_id:t.id,device_id:t.device_id,operation_id:t.operation_id,command_id:t.command_id,command_revision:t.command_revision,state:t.state,session_id:t.session_id,signature_id:t.signature_id,signature_digest:t.signature_digest,terminal_event_id:t.terminal_event_id,trace_id:t.trace_id,agent_id:t.agent_id,execution_kind:t.execution_kind,exit_code:t.exit_code,error_code:t.error_code,started_at:t.started_at,duration_ms:t.duration_ms,output_summary:t.output_summary,created_at:t.created_at,finished_at:t.finished_at};
  },
  async cancelTask(actorId,taskId){
   const t=tasks.get(taskId);
   if(!t||t.actor_id!==actorId||!activeStates.has(t.state))return null;
   t.state='CANCELLED';t.error_code='CANCELLED';t.finished_at=nowIso();
   const d=devices.get(t.device_id);
   if(d)d.active_sessions=Math.max(0,[...tasks.values()].filter(x=>x.device_id===t.device_id&&activeStates.has(x.state)).length);
   return {task_id:t.id,state:t.state,finished_at:t.finished_at};
  },
  async sweep(){
   const now=Date.now();
   for(const p of pairings.values())if(!p.used_at&&!p.revoked_at&&Date.parse(p.expires_at)<=now)p.revoked_at=nowIso();
   for(const d of devices.values()){
    if(!d.revoked_at&&d.status==='PENDING_BIND'&&Date.parse(d.bind_expires_at||d.expires_at)<=now){d.status='EXPIRED';d.active_sessions=0;}
    else if(!d.revoked_at&&['ONLINE','OFFLINE'].includes(d.status)&&Date.parse(d.expires_at)<=now){d.status='EXPIRED';d.active_sessions=0;}
   }
   for(const t of tasks.values())if(activeStates.has(t.state)&&Date.parse(t.expires_at)<=now){t.state=t.non_idempotent&&t.state!=='QUEUED'?'UNKNOWN_OUTCOME':'EXPIRED';t.error_code='LPS_DEVICE_EXPIRED';t.finished_at=nowIso();}
  },
  // Test helper: age bind/runtime/heartbeat timestamps cleanly for expiry fault injection.
  _forceTimestamps(deviceId,{lastSeenAt,bindExpiresAt,expiresAt}={}){
   const d=devices.get(deviceId);if(!d)return;
   if(lastSeenAt!==undefined)d.last_seen_at=lastSeenAt;
   if(bindExpiresAt!==undefined)d.bind_expires_at=bindExpiresAt;
   if(expiresAt!==undefined)d.expires_at=expiresAt;
  },
 };
}
