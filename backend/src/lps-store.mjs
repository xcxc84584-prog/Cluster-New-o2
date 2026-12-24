// Neon/PostgreSQL store for LPS pairings, bound devices, and multi-session tasks (PR-08, PR-09, PR-10).
// No device-level mutex: concurrent tasks execute up to device.max_sessions.
export function lpsStore(query){
 const pairings='cluster_o2_lps.pairings';
 const devices='cluster_o2_lps.devices';
 const tasks='cluster_o2_lps.tasks';
 const first=async(sql,params)=>(await query(sql,params))[0]||null;
 return {
  issuePairing({id,actorId,tokenDigest,name,localPort,durationMinutes,expiresAt}){
   return first(
    `INSERT INTO ${pairings}(id,actor_id,token_digest,name,local_port,duration_minutes,expires_at)
     VALUES($1,$2,$3,$4,$5,$6,$7)
     RETURNING id,name,local_port,duration_minutes,created_at,expires_at`,
    [id,actorId,tokenDigest,name,localPort,durationMinutes,expiresAt]
   );
  },
  consumePairing({tokenDigest,actorId=null}){
   // Atomic single-use claim; rejects replay, expiration, revocation, or wrong actor.
   return first(
    `UPDATE ${pairings}
     SET used_at=now()
     WHERE token_digest=$1
       AND ($2::uuid IS NULL OR actor_id=$2)
       AND used_at IS NULL
       AND revoked_at IS NULL
       AND expires_at>now()
     RETURNING id,actor_id,name,local_port,duration_minutes,expires_at`,
    [tokenDigest,actorId]
   );
  },
  findPairingById({id,actorId}){
   return first(`SELECT id,actor_id,name,local_port,duration_minutes,token_digest,expires_at,used_at,revoked_at FROM ${pairings} WHERE id=$1 AND actor_id=$2`,[id,actorId]);
  },
  createDevice({id,actorId,name,authDigest,protocolVersion,localPort,maxSessions,capabilities,startedAt,expiresAt}){
   return first(
    `INSERT INTO ${devices}(id,actor_id,name,auth_digest,protocol_version,local_port,max_sessions,active_sessions,capabilities,status,started_at,expires_at,last_seen_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,0,$8::jsonb,'ONLINE',$9,$10,now())
     RETURNING id AS device_id,actor_id,name,protocol_version,local_port,max_sessions,active_sessions,capabilities,status,started_at,expires_at,last_seen_at,revoked_at`,
    [id,actorId,name,authDigest,protocolVersion,localPort,maxSessions,JSON.stringify(capabilities),startedAt,expiresAt]
   );
  },
  findDeviceByToken(authDigest){
   return first(
    `SELECT id AS device_id,actor_id,name,protocol_version,local_port,max_sessions,active_sessions,capabilities,status,started_at,expires_at,last_seen_at,revoked_at
     FROM ${devices} WHERE auth_digest=$1`,
    [authDigest]
   );
  },
  findDevice(actorId,deviceId){
   return first(
    `SELECT id AS device_id,actor_id,name,protocol_version,local_port,max_sessions,active_sessions,capabilities,status,started_at,expires_at,last_seen_at,revoked_at
     FROM ${devices} WHERE id=$1 AND actor_id=$2`,
    [deviceId,actorId]
   );
  },
  listDevices(actorId){
   return query(
    `SELECT id AS device_id,actor_id,name,protocol_version,local_port,max_sessions,active_sessions,capabilities,
      CASE WHEN revoked_at IS NOT NULL THEN 'UNBOUND'
           WHEN status='STOPPED' THEN 'STOPPED'
           WHEN expires_at<=now() THEN 'EXPIRED'
           WHEN last_seen_at>now()-interval '45 seconds' THEN 'ONLINE'
           ELSE 'OFFLINE' END AS status,
      started_at,expires_at,last_seen_at,revoked_at
     FROM ${devices} WHERE actor_id=$1 ORDER BY (revoked_at IS NOT NULL),last_seen_at DESC,id`,
    [actorId]
   );
  },
  heartbeat({deviceId,activeSessions}){
   return first(
    `UPDATE ${devices}
     SET last_seen_at=now(),
         active_sessions=LEAST(max_sessions,GREATEST(0,$2)),
         status=CASE WHEN revoked_at IS NOT NULL THEN 'UNBOUND'
                     WHEN status='STOPPED' THEN 'STOPPED'
                     WHEN expires_at<=now() THEN 'EXPIRED'
                     ELSE 'ONLINE' END
     WHERE id=$1
     RETURNING id AS device_id,status,expires_at,revoked_at IS NOT NULL AS revoked`,
    [deviceId,activeSessions]
   );
  },
  stopDevice(actorId,deviceId){
   return first(
    `UPDATE ${devices} SET status='STOPPED',active_sessions=0
     WHERE id=$1 AND actor_id=$2 AND revoked_at IS NULL
     RETURNING id AS device_id,actor_id,name,protocol_version,local_port,max_sessions,active_sessions,capabilities,status,started_at,expires_at,last_seen_at,revoked_at`,
    [deviceId,actorId]
   );
  },
  reconnectDevice(actorId,deviceId,startedAt,expiresAt){
   return first(
    `UPDATE ${devices} SET status='ONLINE',started_at=$3,expires_at=$4,last_seen_at=now()
     WHERE id=$1 AND actor_id=$2 AND revoked_at IS NULL
     RETURNING id AS device_id,actor_id,name,protocol_version,local_port,max_sessions,active_sessions,capabilities,status,started_at,expires_at,last_seen_at,revoked_at`,
    [deviceId,actorId,startedAt,expiresAt]
   );
  },
  async unbindDevice(actorId,deviceId){
   const d=await first(
    `UPDATE ${devices} SET status='UNBOUND',revoked_at=now(),active_sessions=0
     WHERE id=$1 AND actor_id=$2 AND revoked_at IS NULL
     RETURNING id AS device_id,status,revoked_at`,
    [deviceId,actorId]
   );
   if(d)await query(`UPDATE ${tasks} SET state='CANCELLED',error_code='LPS_DEVICE_REVOKED',finished_at=now() WHERE device_id=$1 AND state IN ('QUEUED','CLAIMED','RUNNING','STREAMING')`,[deviceId]);
   return d;
  },
  enqueueTask({id,actorId,deviceId,operationId,commandId,requestCipher,nonIdempotent,expiresAt}){
   return first(
    `INSERT INTO ${tasks}(id,actor_id,device_id,operation_id,command_id,request_cipher,state,non_idempotent,expires_at)
     SELECT $1,$2,d.id,$4,$5,$6,'QUEUED',$7,$8
     FROM ${devices} d
     WHERE d.id=$3 AND d.actor_id=$2 AND d.revoked_at IS NULL AND d.status<>'STOPPED' AND d.expires_at>now()
       AND (SELECT count(*) FROM ${tasks} t WHERE t.device_id=d.id AND t.state IN ('QUEUED','CLAIMED','RUNNING','STREAMING') AND t.expires_at>now()) < d.max_sessions
     RETURNING id AS task_id,device_id,operation_id,command_id,state,non_idempotent,created_at,expires_at`,
    [id,actorId,deviceId,operationId,commandId,requestCipher,Boolean(nonIdempotent),expiresAt]
   );
  },
  pollTaskForDevice(deviceId){
   return first(
    `UPDATE ${tasks} SET state='CLAIMED'
     WHERE id=(
       SELECT id FROM ${tasks}
       WHERE device_id=$1 AND state='QUEUED' AND expires_at>now()
       ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED
     )
     RETURNING id AS task_id,actor_id,device_id,operation_id,command_id,request_cipher,non_idempotent,created_at,expires_at`,
    [deviceId]
   );
  },
  getTask(actorId,taskId){
   return first(
    `SELECT id AS task_id,device_id,operation_id,command_id,result_cipher,state,non_idempotent,session_id,signature_id,exit_code,error_code,created_at,expires_at,finished_at
     FROM ${tasks} WHERE id=$1 AND actor_id=$2`,
    [taskId,actorId]
   );
  },
  listTasks(actorId,limit=100){
   return query(
    `SELECT id AS task_id,device_id,operation_id,command_id,state,non_idempotent,session_id,signature_id,exit_code,error_code,created_at,expires_at,finished_at
     FROM ${tasks} WHERE actor_id=$1 ORDER BY created_at DESC LIMIT $2`,
    [actorId,Math.min(200,Math.max(1,limit))]
   );
  },
  updateTaskEvent({deviceId,taskId,state,sessionId=null,signatureId=null,exitCode=null,errorCode=null,resultCipher=null}){
   const terminal=['COMPLETED','FAILED','CANCELLED','EXPIRED','UNKNOWN_OUTCOME'].includes(state);
   return first(
    `UPDATE ${tasks}
     SET state=$3,
         session_id=COALESCE($4,session_id),
         signature_id=COALESCE($5,signature_id),
         exit_code=COALESCE($6,exit_code),
         error_code=COALESCE($7,error_code),
         result_cipher=COALESCE($8,result_cipher),
         finished_at=CASE WHEN $9 THEN now() ELSE finished_at END
     WHERE id=$1 AND device_id=$2 AND state IN ('QUEUED','CLAIMED','RUNNING','STREAMING')
     RETURNING id AS task_id,state,session_id,signature_id,exit_code,error_code,finished_at`,
    [taskId,deviceId,state,sessionId,signatureId,exitCode,errorCode,resultCipher,terminal]
   );
  },
  cancelTask(actorId,taskId){
   return first(
    `UPDATE ${tasks} SET state='CANCELLED',error_code='CANCELLED',finished_at=now()
     WHERE id=$1 AND actor_id=$2 AND state IN ('QUEUED','CLAIMED','RUNNING','STREAMING')
     RETURNING id AS task_id,state,finished_at`,
    [taskId,actorId]
   );
  },
  async sweep(){
   const avail=await first(`SELECT (to_regclass('cluster_o2_lps.pairings') IS NOT NULL AND to_regclass('cluster_o2_lps.devices') IS NOT NULL AND to_regclass('cluster_o2_lps.tasks') IS NOT NULL) AS available`,[]);
   if(!avail?.available)return;
   await query(`UPDATE ${pairings} SET revoked_at=now() WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at<=now()`,[]);
   await query(`UPDATE ${devices} SET status='EXPIRED',active_sessions=0 WHERE revoked_at IS NULL AND status IN ('ONLINE','OFFLINE') AND expires_at<=now()`,[]);
   await query(`UPDATE ${tasks} SET state=CASE WHEN non_idempotent AND state IN ('CLAIMED','RUNNING','STREAMING') THEN 'UNKNOWN_OUTCOME' ELSE 'EXPIRED' END,error_code='LPS_DEVICE_EXPIRED',finished_at=now() WHERE state IN ('QUEUED','CLAIMED','RUNNING','STREAMING') AND expires_at<=now()`,[]);
  },
 };
}
