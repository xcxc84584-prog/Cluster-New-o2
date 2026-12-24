// In-memory LPS persistence fixture matching backend/src/lps-store.mjs contracts.
// Used by Node tests and Playwright HTTPS fixtures; PostgreSQL SQL is tested separately.
export function memoryLps(){
 const pairings=new Map();
 const devices=new Map();
 const tasks=new Map();
 const activeStates=new Set(['QUEUED','CLAIMED','RUNNING','STREAMING']);
 const nowIso=()=>new Date().toISOString();

 function deviceView(d){
  if(!d)return null;
  const expired=Date.parse(d.expires_at)<=Date.now();
  const status=d.revoked_at?'UNBOUND':d.status==='STOPPED'?'STOPPED':expired?'EXPIRED':(Date.now()-Date.parse(d.last_seen_at)<=45000?'ONLINE':'OFFLINE');
  return {
   device_id:d.id,
   actor_id:d.actor_id,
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
  async issuePairing({id,actorId,tokenDigest,name,localPort,durationMinutes,expiresAt}){
   const row={id,actor_id:actorId,token_digest:tokenDigest,name,local_port:localPort,duration_minutes:durationMinutes,created_at:nowIso(),expires_at:expiresAt,used_at:null,revoked_at:null};
   pairings.set(id,row);
   return {id,name,local_port:localPort,duration_minutes:durationMinutes,created_at:row.created_at,expires_at:expiresAt};
  },
  async consumePairing({tokenDigest,actorId=null}){
   const row=[...pairings.values()].find(p=>p.token_digest===tokenDigest&&(actorId===null||p.actor_id===actorId)&&!p.used_at&&!p.revoked_at&&Date.parse(p.expires_at)>Date.now());
   if(!row)return null;
   row.used_at=nowIso();
   return {id:row.id,actor_id:row.actor_id,name:row.name,local_port:row.local_port,duration_minutes:row.duration_minutes,expires_at:row.expires_at};
  },
  async findPairingById({id,actorId}){
   const row=pairings.get(id);
   return row&&row.actor_id===actorId?{...row}:null;
  },
  async createDevice({id,actorId,name,authDigest,protocolVersion,localPort,maxSessions,capabilities,startedAt,expiresAt}){
   const row={id,actor_id:actorId,name,auth_digest:authDigest,protocol_version:protocolVersion,local_port:localPort,max_sessions:maxSessions,active_sessions:0,capabilities:[...capabilities],status:'ONLINE',started_at:startedAt,expires_at:expiresAt,last_seen_at:nowIso(),revoked_at:null};
   devices.set(id,row);
   return deviceView(row);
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
  async heartbeat({deviceId,activeSessions}){
   const d=devices.get(deviceId);
   if(!d)return null;
   d.last_seen_at=nowIso();
   d.active_sessions=Math.min(d.max_sessions,Math.max(0,activeSessions));
   if(!d.revoked_at&&d.status!=='STOPPED'){
    d.status=Date.parse(d.expires_at)<=Date.now()?'EXPIRED':'ONLINE';
   }
   return {device_id:d.id,status:d.revoked_at?'UNBOUND':d.status,expires_at:d.expires_at,revoked:Boolean(d.revoked_at)};
  },
  async stopDevice(actorId,deviceId){
   const d=devices.get(deviceId);
   if(!d||d.actor_id!==actorId||d.revoked_at)return null;
   d.status='STOPPED';d.active_sessions=0;
   return deviceView(d);
  },
  async reconnectDevice(actorId,deviceId,startedAt,expiresAt){
   const d=devices.get(deviceId);
   if(!d||d.actor_id!==actorId||d.revoked_at)return null;
   d.status='ONLINE';d.started_at=startedAt;d.expires_at=expiresAt;d.last_seen_at=nowIso();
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
  async enqueueTask({id,actorId,deviceId,operationId,commandId,requestCipher,nonIdempotent,expiresAt}){
   const d=devices.get(deviceId);
   if(!d||d.actor_id!==actorId||d.revoked_at||d.status==='STOPPED'||Date.parse(d.expires_at)<=Date.now())return null;
   const active=[...tasks.values()].filter(t=>t.device_id===deviceId&&activeStates.has(t.state)&&Date.parse(t.expires_at)>Date.now()).length;
   if(active>=d.max_sessions)return null;
   const row={id,actor_id:actorId,device_id:deviceId,operation_id:operationId,command_id:commandId,request_cipher:requestCipher,result_cipher:null,state:'QUEUED',non_idempotent:Boolean(nonIdempotent),session_id:null,signature_id:null,exit_code:null,error_code:null,created_at:nowIso(),expires_at:expiresAt,finished_at:null};
   tasks.set(id,row);
   d.active_sessions=active+1;
   return {task_id:row.id,device_id:deviceId,operation_id:operationId,command_id:commandId,state:row.state,non_idempotent:row.non_idempotent,created_at:row.created_at,expires_at:expiresAt};
  },
  async pollTaskForDevice(deviceId){
   const row=[...tasks.values()].find(t=>t.device_id===deviceId&&t.state==='QUEUED'&&Date.parse(t.expires_at)>Date.now());
   if(!row)return null;
   row.state='CLAIMED';
   return {task_id:row.id,actor_id:row.actor_id,device_id:row.device_id,operation_id:row.operation_id,command_id:row.command_id,request_cipher:row.request_cipher,non_idempotent:row.non_idempotent,created_at:row.created_at,expires_at:row.expires_at};
  },
  async getTask(actorId,taskId){
   const t=tasks.get(taskId);
   if(!t||t.actor_id!==actorId)return null;
   return {task_id:t.id,device_id:t.device_id,operation_id:t.operation_id,command_id:t.command_id,result_cipher:t.result_cipher,state:t.state,non_idempotent:t.non_idempotent,session_id:t.session_id,signature_id:t.signature_id,exit_code:t.exit_code,error_code:t.error_code,created_at:t.created_at,expires_at:t.expires_at,finished_at:t.finished_at};
  },
  async listTasks(actorId,limit=100){
   return [...tasks.values()].filter(t=>t.actor_id===actorId).slice(-limit).reverse().map(t=>({task_id:t.id,device_id:t.device_id,operation_id:t.operation_id,command_id:t.command_id,state:t.state,non_idempotent:t.non_idempotent,session_id:t.session_id,signature_id:t.signature_id,exit_code:t.exit_code,error_code:t.error_code,created_at:t.created_at,expires_at:t.expires_at,finished_at:t.finished_at}));
  },
  async updateTaskEvent({deviceId,taskId,state,sessionId=null,signatureId=null,exitCode=null,errorCode=null,resultCipher=null}){
   const t=tasks.get(taskId);
   if(!t||t.device_id!==deviceId||!activeStates.has(t.state))return null;
   t.state=state;
   if(sessionId)t.session_id=sessionId;
   if(signatureId)t.signature_id=signatureId;
   if(exitCode!==null)t.exit_code=exitCode;
   if(errorCode)t.error_code=errorCode;
   if(resultCipher)t.result_cipher=resultCipher;
   if(!activeStates.has(state)){
    t.finished_at=nowIso();
    const d=devices.get(deviceId);
    if(d)d.active_sessions=Math.max(0,[...tasks.values()].filter(x=>x.device_id===deviceId&&activeStates.has(x.state)).length);
   }
   return {task_id:t.id,state:t.state,session_id:t.session_id,signature_id:t.signature_id,exit_code:t.exit_code,error_code:t.error_code,finished_at:t.finished_at};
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
   for(const d of devices.values())if(!d.revoked_at&&['ONLINE','OFFLINE'].includes(d.status)&&Date.parse(d.expires_at)<=now){d.status='EXPIRED';d.active_sessions=0;}
   for(const t of tasks.values())if(activeStates.has(t.state)&&Date.parse(t.expires_at)<=now){t.state=t.non_idempotent&&t.state!=='QUEUED'?'UNKNOWN_OUTCOME':'EXPIRED';t.error_code='LPS_DEVICE_EXPIRED';t.finished_at=nowIso();}
  },
 };
}
