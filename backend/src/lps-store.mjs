// Neon/PostgreSQL store for LPS pairings, bound devices, and multi-session tasks (PR-08..10, PRD-32..39).
// No device-level mutex: concurrent tasks execute up to device.max_sessions.
// Runtime registration starts in PENDING_BIND; only confirmDeviceBind transitions to bound/ONLINE.
const DEVICE_COLS=`id AS device_id,actor_id,pairing_id,bind_expires_at,bound_at,name,protocol_version,local_port,max_sessions,active_sessions,capabilities,status,started_at,expires_at,last_seen_at,revoked_at`;
const DEVICE_STATUS_CASE=`CASE
 WHEN revoked_at IS NOT NULL THEN 'UNBOUND'
 WHEN status='STOPPED' THEN 'STOPPED'
 WHEN status='PENDING_BIND' AND COALESCE(bind_expires_at,expires_at)<=now() THEN 'EXPIRED'
 WHEN status='PENDING_BIND' THEN 'PENDING_BIND'
 WHEN expires_at<=now() THEN 'EXPIRED'
 WHEN last_seen_at>now()-interval '45 seconds' THEN 'ONLINE'
 ELSE 'OFFLINE' END`;

export function lpsStore(query){
 const pairings='cluster_o2_lps.pairings';
 const devices='cluster_o2_lps.devices';
 const tasks='cluster_o2_lps.tasks';
 const authorities='cluster_o2_lps.command_authorities';
 const approvals='cluster_o2_lps.command_approvals';
 const full='cluster_o2_lps.full_authorities';
 const first=async(sql,params)=>(await query(sql,params))[0]||null;
 return {
  getFullAuthority(actorId){
   return first(`SELECT f.generation,ARRAY(SELECT d.id FROM ${devices} d WHERE d.actor_id=f.actor_id AND d.id=ANY(f.device_ids) AND d.bound_at IS NOT NULL AND d.revoked_at IS NULL ORDER BY d.id) AS device_ids FROM ${full} f WHERE f.actor_id=$1`,[actorId]);
  },
  setFullAuthority({actorId,generation,expectedGeneration,deviceIds}){
   return first(`INSERT INTO ${full} AS f(actor_id,generation,device_ids)
     SELECT $1,$2,$3::uuid[] WHERE (SELECT count(*) FROM ${devices} d WHERE d.actor_id=$1 AND d.id=ANY($3::uuid[]) AND d.bound_at IS NOT NULL AND d.revoked_at IS NULL)=cardinality($3::uuid[])
     AND ($4::uuid IS NULL OR EXISTS(SELECT 1 FROM ${full} x WHERE x.actor_id=$1))
     ON CONFLICT(actor_id) DO UPDATE SET generation=excluded.generation,device_ids=excluded.device_ids,updated_at=now()
     WHERE f.generation=$4::uuid RETURNING generation,device_ids`,[actorId,generation,deviceIds,expectedGeneration]);
  },
  getCommandAuthority(actorId,deviceId,commandId){
   return first(`SELECT generation,revision,permission,definition_cipher FROM ${authorities} WHERE actor_id=$1 AND device_id=$2 AND command_id=$3`,[actorId,deviceId,commandId]);
  },
  listCommandAuthorities(actorId,{commandId=null,limit=256,includeDefinition=false}={}){
   // Account-scoped discovery; never discover authorities belonging to another actor
   // or a revoked/unpaired execution device. DENY tombstones remain visible.
   return query(`SELECT a.device_id,a.command_id,a.generation,a.revision,a.permission${includeDefinition?',a.definition_cipher':''}
     FROM ${authorities} a JOIN ${devices} d ON d.id=a.device_id AND d.actor_id=a.actor_id
     WHERE a.actor_id=$1 AND d.bound_at IS NOT NULL AND d.revoked_at IS NULL
       AND ($2::text IS NULL OR a.command_id=$2)
     ORDER BY a.command_id,a.device_id LIMIT $3`,[actorId,commandId,limit]);
  },
  saveCommandAuthority({actorId,deviceId,commandId,generation,expectedGeneration,revision,permission,cipher,maxCommands}){
   // Owner-only CAS: a stale dialog cannot overwrite a newer grant/revocation.
   return first(`INSERT INTO ${authorities} AS a(actor_id,device_id,command_id,generation,revision,permission,definition_cipher)
     SELECT $1,$2,$3,$4,$5,$6,$7 FROM ${devices} d
     WHERE d.actor_id=$1 AND d.id=$2 AND d.bound_at IS NOT NULL AND d.revoked_at IS NULL
       AND ($8::uuid IS NULL OR EXISTS(SELECT 1 FROM ${authorities} x WHERE x.actor_id=$1 AND x.device_id=$2 AND x.command_id=$3))
       AND (EXISTS(SELECT 1 FROM ${authorities} x WHERE x.actor_id=$1 AND x.device_id=$2 AND x.command_id=$3)
         OR (SELECT count(*) FROM ${authorities} x WHERE x.actor_id=$1 AND x.device_id=$2)<$9)
     ON CONFLICT(actor_id,device_id,command_id) DO UPDATE SET generation=EXCLUDED.generation,revision=EXCLUDED.revision,
       permission=EXCLUDED.permission,definition_cipher=EXCLUDED.definition_cipher,updated_at=now()
     WHERE a.generation=$8::uuid
     RETURNING generation,revision,permission`,[actorId,deviceId,commandId,generation,revision,permission,cipher,expectedGeneration,maxCommands]);
  },
  revokeCommandAuthorities(actorId,commandIds){
   return query(`UPDATE ${authorities} SET permission='DENY',generation=gen_random_uuid(),updated_at=now()
     WHERE actor_id=$1 AND command_id=ANY($2::text[]) AND permission<>'DENY' RETURNING command_id,device_id`,[actorId,commandIds]);
  },
  getCommandApproval(actorId,deviceId,operationId){
   return first(`SELECT command_id,generation,plan_hash,expires_at FROM ${approvals}
     WHERE actor_id=$1 AND device_id=$2 AND operation_id=$3 AND expires_at>now()`,[actorId,deviceId,operationId]);
  },
  approveCommandOperation({actorId,deviceId,operationId,commandId,generation,planHash,timeoutSec}){
   return first(`INSERT INTO ${approvals}(actor_id,device_id,operation_id,command_id,generation,plan_hash,expires_at)
     SELECT $1,$2,$3,$4,$5,$6,LEAST(d.expires_at,now()+make_interval(secs=>$7::int))
     FROM ${authorities} a JOIN ${devices} d ON d.id=a.device_id AND d.actor_id=a.actor_id
     WHERE a.actor_id=$1 AND a.device_id=$2 AND a.command_id=$4 AND a.generation=$5 AND a.permission='QUERY'
       AND d.revoked_at IS NULL AND d.bound_at IS NOT NULL AND d.expires_at>now()
     ON CONFLICT(actor_id,device_id,operation_id) DO NOTHING RETURNING operation_id`,[actorId,deviceId,operationId,commandId,generation,planHash,timeoutSec]);
  },
  issuePairing({id,actorId,tokenDigest,name,localPort,durationMinutes,expiresAt}){
   return first(
    `INSERT INTO ${pairings}(id,actor_id,token_digest,name,local_port,duration_minutes,expires_at)
     VALUES($1,$2,$3,$4,$5,$6,$7)
     RETURNING id,name,local_port,duration_minutes,created_at,expires_at`,
    [id,actorId,tokenDigest,name,localPort,durationMinutes,expiresAt]
   );
  },
  consumePairing({tokenDigest,pairingId=null,actorId=null}){
   // Atomic single-use claim; rejects replay, expiration, revocation, mismatching pairingId, or wrong actor.
   return first(
    `UPDATE ${pairings}
     SET used_at=now()
     WHERE token_digest=$1
       AND ($2::uuid IS NULL OR actor_id=$2)
       AND ($3::uuid IS NULL OR id=$3)
       AND used_at IS NULL
       AND revoked_at IS NULL
       AND expires_at>now()
     RETURNING id,actor_id,name,local_port,duration_minutes,expires_at`,
    [tokenDigest,actorId,pairingId]
   );
  },
  findPairingById({id,actorId}){
   return first(`SELECT id,actor_id,name,local_port,duration_minutes,token_digest,expires_at,used_at,revoked_at FROM ${pairings} WHERE id=$1 AND actor_id=$2`,[id,actorId]);
  },
  createDevice({id,actorId,pairingId=null,bindTokenDigest=null,bindExpiresAt=null,name,authDigest,protocolVersion,localPort,maxSessions,capabilities,startedAt,expiresAt}){
   return first(
    `INSERT INTO ${devices}(id,actor_id,pairing_id,bind_token_digest,bind_expires_at,bound_at,name,auth_digest,protocol_version,local_port,max_sessions,active_sessions,capabilities,status,started_at,expires_at,last_seen_at)
     VALUES($1,$2,$3,$4,$5,NULL,$6,$7,$8,$9,$10,0,$11::jsonb,'PENDING_BIND',$12,$13,now())
     RETURNING ${DEVICE_COLS}`,
    [id,actorId,pairingId,bindTokenDigest,bindExpiresAt||expiresAt,name,authDigest,protocolVersion,localPort,maxSessions,JSON.stringify(capabilities),startedAt,expiresAt]
   );
  },
  async confirmDeviceBind({actorId,pairingId=null,bindTokenDigest,localPort,name=null}){
   let row=null;
   if(pairingId){
    row=await first(
     `SELECT ${DEVICE_COLS},bind_expires_at<=now() AS bind_expired,expires_at<=now() AS rt_expired
      FROM ${devices} WHERE actor_id=$1 AND pairing_id=$2 AND bind_token_digest=$3`,
     [actorId,pairingId,bindTokenDigest]
    );
   }
   if(!row){
    row=await first(
     `SELECT ${DEVICE_COLS},bind_expires_at<=now() AS bind_expired,expires_at<=now() AS rt_expired
      FROM ${devices} WHERE actor_id=$1 AND bind_token_digest=$2`,
     [actorId,bindTokenDigest]
    );
   }
   if(!row)return {ok:false,error:'LPS_PAIRING_INVALID'};
   if(row.revoked_at||row.status==='UNBOUND')return {ok:false,error:'LPS_DEVICE_REVOKED'};
   if(row.bound_at)return {ok:false,error:'LPS_PAIRING_ALREADY_USED'};
   if(row.bind_expired||row.rt_expired||row.status==='EXPIRED')return {ok:false,error:'LPS_PAIRING_EXPIRED'};
   if(row.local_port!==localPort)return {ok:false,error:'LPS_PORT_MISMATCH'};
   const updated=await first(
    `UPDATE ${devices}
     SET bound_at=now(),
         name=COALESCE($3,name),
         status=CASE WHEN last_seen_at>now()-interval '45 seconds' THEN 'ONLINE' ELSE 'OFFLINE' END
     WHERE id=$1 AND actor_id=$2 AND status='PENDING_BIND' AND bound_at IS NULL AND revoked_at IS NULL
       AND COALESCE(bind_expires_at,expires_at)>now() AND expires_at>now() AND local_port=$4
     RETURNING id AS device_id,actor_id,pairing_id,bind_expires_at,bound_at,name,protocol_version,local_port,max_sessions,active_sessions,capabilities,
       ${DEVICE_STATUS_CASE} AS status,started_at,expires_at,last_seen_at,revoked_at`,
    [row.device_id,actorId,name,localPort]
   );
   if(!updated)return {ok:false,error:'LPS_PAIRING_ALREADY_USED'};
   return {ok:true,device:updated};
  },
  findDeviceByToken(authDigest){
   return first(
    `SELECT id AS device_id,actor_id,pairing_id,bind_expires_at,bound_at,name,protocol_version,local_port,max_sessions,active_sessions,capabilities,
      ${DEVICE_STATUS_CASE} AS status,started_at,expires_at,last_seen_at,revoked_at
     FROM ${devices} WHERE auth_digest=$1`,
    [authDigest]
   );
  },
  findDevice(actorId,deviceId){
   return first(
    `SELECT id AS device_id,actor_id,pairing_id,bind_expires_at,bound_at,name,protocol_version,local_port,max_sessions,active_sessions,capabilities,
      ${DEVICE_STATUS_CASE} AS status,started_at,expires_at,last_seen_at,revoked_at
     FROM ${devices} WHERE id=$1 AND actor_id=$2`,
    [deviceId,actorId]
   );
  },
  listDevices(actorId){
   return query(
    `SELECT id AS device_id,actor_id,pairing_id,bind_expires_at,bound_at,name,protocol_version,local_port,max_sessions,active_sessions,capabilities,
      ${DEVICE_STATUS_CASE} AS status,started_at,expires_at,last_seen_at,revoked_at
     FROM ${devices} WHERE actor_id=$1 ORDER BY (revoked_at IS NOT NULL),(status='PENDING_BIND') DESC,last_seen_at DESC,id`,
    [actorId]
   );
  },
  async heartbeat({deviceId,activeSessions,activeTaskIds=[],includeTask=false}){
   const ids=Array.isArray(activeTaskIds)?activeTaskIds.slice(0,32):[];
   const wantTask=Boolean(includeTask);
   const row=await first(
    `WITH updated AS (
      UPDATE ${devices}
      SET last_seen_at=now(),
          active_sessions=LEAST(max_sessions,GREATEST(0,$2)),
          status=CASE WHEN revoked_at IS NOT NULL THEN 'UNBOUND'
                      WHEN status='STOPPED' THEN 'STOPPED'
                      WHEN status='PENDING_BIND' AND COALESCE(bind_expires_at,expires_at)<=now() THEN 'EXPIRED'
                      WHEN status='PENDING_BIND' THEN 'PENDING_BIND'
                      WHEN expires_at<=now() THEN 'EXPIRED'
                      ELSE 'ONLINE' END
      WHERE id=$1
      RETURNING id AS device_id,status,bound_at,expires_at,bind_expires_at,revoked_at IS NOT NULL AS revoked
     ), cancelled AS (
      SELECT COALESCE(array_agg(t.id),'{}'::uuid[]) AS ids
      FROM ${tasks} t
      WHERE t.device_id=$1
        AND cardinality($3::uuid[])>0
        AND t.id=ANY($3::uuid[])
        AND t.state IN ('CANCELLED','EXPIRED','UNKNOWN_OUTCOME')
     ), claimed_id AS (
      SELECT t.id
      FROM ${tasks} t
      JOIN updated u ON u.device_id=t.device_id
      WHERE $4::boolean
        AND u.status='ONLINE' AND u.bound_at IS NOT NULL AND NOT u.revoked
        AND t.state='QUEUED' AND t.expires_at>now()
      ORDER BY t.created_at LIMIT 1 FOR UPDATE OF t SKIP LOCKED
     ), claimed AS (
      UPDATE ${tasks} t
      SET state='CLAIMED'
      FROM claimed_id c
      WHERE t.id=c.id
      RETURNING t.id AS task_id,t.actor_id,t.device_id,t.operation_id,t.command_id,t.command_revision,
                t.request_cipher,t.non_idempotent,t.trace_id,t.agent_id,t.execution_kind,t.created_at,t.expires_at
     )
     SELECT u.device_id,u.status,u.bound_at,u.expires_at,u.bind_expires_at,u.revoked,
            c.ids AS cancelled_task_ids,
            (SELECT to_jsonb(cl) FROM claimed cl) AS task
     FROM updated u CROSS JOIN cancelled c`,
    [deviceId,activeSessions,ids,wantTask]
   );
   if(!row)return null;
   const out={
    device_id:row.device_id,
    status:row.status,
    bound_at:row.bound_at,
    expires_at:row.expires_at,
    bind_expires_at:row.bind_expires_at,
    revoked:row.revoked,
    bound:Boolean(row.bound_at)&&!row.revoked,
    cancelled_task_ids:Array.isArray(row.cancelled_task_ids)?row.cancelled_task_ids:[],
   };
   if(wantTask)out.task=row.task||null;
   return out;
  },
  async stopDevice(actorId,deviceId){
   const d=await first(
    `UPDATE ${devices} SET status='STOPPED',active_sessions=0
     WHERE id=$1 AND actor_id=$2 AND revoked_at IS NULL AND bound_at IS NOT NULL
     RETURNING ${DEVICE_COLS}`,
    [deviceId,actorId]
   );
   if(d){
    await query(
     `UPDATE ${tasks} SET state='CANCELLED',error_code='LPS_DEVICE_STOPPED',finished_at=now()
      WHERE device_id=$1 AND state IN ('QUEUED','CLAIMED','RUNNING','STREAMING')`,
     [deviceId]
    );
   }
   return d;
  },
  reconnectDevice(actorId,deviceId,startedAt,expiresAt){
   return first(
    `UPDATE ${devices}
     SET started_at=$3,
         expires_at=$4,
         status=CASE WHEN last_seen_at>now()-interval '45 seconds' THEN 'ONLINE' ELSE 'OFFLINE' END
     WHERE id=$1 AND actor_id=$2 AND revoked_at IS NULL AND bound_at IS NOT NULL
     RETURNING id AS device_id,actor_id,pairing_id,bind_expires_at,bound_at,name,protocol_version,local_port,max_sessions,active_sessions,capabilities,
       ${DEVICE_STATUS_CASE} AS status,started_at,expires_at,last_seen_at,revoked_at`,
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
  enqueueTask({id,actorId,deviceId,operationId,commandId,commandRevision=1,requestCipher,nonIdempotent,expiresAt,traceId=null,agentId=null,executionKind='executable'}){
   return first(
    `INSERT INTO ${tasks}(id,actor_id,device_id,operation_id,command_id,command_revision,request_cipher,state,non_idempotent,expires_at,trace_id,agent_id,execution_kind)
     SELECT $1,$2,d.id,$4,$5,$6,$7,'QUEUED',$8,$9,$10,$11,$12
     FROM ${devices} d
     WHERE d.id=$3 AND d.actor_id=$2 AND d.revoked_at IS NULL AND d.bound_at IS NOT NULL
       AND d.status='ONLINE' AND d.expires_at>now() AND d.last_seen_at>now()-interval '45 seconds'
       AND (SELECT count(*) FROM ${tasks} t WHERE t.device_id=d.id AND t.state IN ('QUEUED','CLAIMED','RUNNING','STREAMING') AND t.expires_at>now()) < d.max_sessions
     RETURNING id AS task_id,device_id,operation_id,command_id,command_revision,state,non_idempotent,trace_id,agent_id,execution_kind,created_at,expires_at`,
    [id,actorId,deviceId,operationId,commandId,commandRevision,requestCipher,Boolean(nonIdempotent),expiresAt,traceId,agentId,executionKind]
   );
  },
  async enqueueTaskChecked({id,actorId,deviceId,operationId,commandId,commandRevision=1,requestCipher,nonIdempotent,timeoutSec=300,traceId=null,agentId=null,executionKind='executable'}){
   const receiptFields='id AS task_id,device_id,operation_id,command_id,command_revision,state,non_idempotent,trace_id,agent_id,execution_kind,created_at,expires_at';
   const row=await first(
    `WITH existing AS (
      SELECT ${receiptFields},request_cipher AS replay_cipher
      FROM ${tasks}
      WHERE actor_id=$2 AND device_id=$3 AND operation_id=$4
      ORDER BY created_at DESC LIMIT 1
     ), dev AS (
      SELECT id,max_sessions,status,revoked_at,bound_at,expires_at,last_seen_at
      FROM ${devices}
      WHERE id=$3 AND actor_id=$2
     ), active_cnt AS (
      SELECT count(*)::int AS n FROM ${tasks}
      WHERE device_id=$3 AND state IN ('QUEUED','CLAIMED','RUNNING','STREAMING') AND expires_at>now()
     ), eligible AS (
      SELECT d.id,d.expires_at FROM dev d CROSS JOIN active_cnt c
      WHERE NOT EXISTS(SELECT 1 FROM existing)
        AND d.revoked_at IS NULL AND d.bound_at IS NOT NULL
        AND d.status='ONLINE' AND d.expires_at>now() AND d.last_seen_at>now()-interval '45 seconds'
        AND c.n < d.max_sessions
     ), ins AS (
      INSERT INTO ${tasks}(id,actor_id,device_id,operation_id,command_id,command_revision,request_cipher,state,non_idempotent,expires_at,trace_id,agent_id,execution_kind)
      SELECT $1,$2,d.id,$4,$5,$6,$7,'QUEUED',$8,LEAST(d.expires_at,now()+make_interval(secs=>$9::int)),$10,$11,$12
      FROM eligible d
      ON CONFLICT(id) DO NOTHING
      RETURNING ${receiptFields}
     )
     SELECT COALESCE(
      (SELECT jsonb_build_object('outcome','REPLAYED','task',to_jsonb(e)) FROM existing e),
      (SELECT jsonb_build_object('outcome','ENQUEUED','task',to_jsonb(i)) FROM ins i),
      (SELECT jsonb_build_object('outcome','RACE') FROM eligible),
      (SELECT jsonb_build_object('outcome',CASE
        WHEN d.revoked_at IS NOT NULL OR d.status='UNBOUND' THEN 'LPS_DEVICE_REVOKED'
        WHEN d.status='PENDING_BIND' OR d.bound_at IS NULL THEN 'LPS_DEVICE_NOT_BOUND'
        WHEN d.status='EXPIRED' OR d.expires_at<=now() THEN 'LPS_DEVICE_EXPIRED'
        WHEN d.status<>'ONLINE' OR d.last_seen_at<=now()-interval '45 seconds' THEN 'LPS_DEVICE_OFFLINE'
        ELSE 'LPS_DEVICE_CAPACITY_EXCEEDED' END) FROM dev d),
      jsonb_build_object('outcome','LPS_DEVICE_NOT_FOUND')
     ) AS result`,
    [id,actorId,deviceId,operationId,commandId,commandRevision,requestCipher,Boolean(nonIdempotent),timeoutSec,traceId,agentId,executionKind]
   );
   const res=row?.result;
   if(!res)return {task:null,replayed:false,error:'LPS_UNAVAILABLE'};
   if(res.outcome==='ENQUEUED')return {task:res.task,replayed:false,error:null};
   // The insert can wait on a competing transaction invisible to the
   // original statement's snapshot. Re-read the winner in a new statement.
   if(res.outcome==='RACE'){
    const winner=await first(
     `SELECT ${receiptFields},request_cipher AS replay_cipher FROM ${tasks}
      WHERE id=$1 AND actor_id=$2 AND device_id=$3 AND operation_id=$4`,
     [id,actorId,deviceId,operationId]
    );
    return winner?{task:winner,replayed:true,error:null}:{task:null,replayed:false,error:'LPS_ADMISSION_UNCERTAIN'};
   }
   if(res.outcome==='REPLAYED')return {task:res.task,replayed:true,error:null};
   return {task:null,replayed:false,error:res.outcome};
  },
  pollTaskForDevice(deviceId){
   return first(
    `UPDATE ${tasks} SET state='CLAIMED'
     WHERE id=(
       SELECT t.id FROM ${tasks} t
       JOIN ${devices} d ON d.id=t.device_id
       WHERE t.device_id=$1 AND t.state='QUEUED' AND t.expires_at>now()
         AND d.bound_at IS NOT NULL AND d.revoked_at IS NULL AND d.status='ONLINE' AND d.expires_at>now()
       ORDER BY t.created_at LIMIT 1 FOR UPDATE OF t SKIP LOCKED
     )
     RETURNING id AS task_id,actor_id,device_id,operation_id,command_id,command_revision,request_cipher,non_idempotent,trace_id,agent_id,execution_kind,created_at,expires_at`,
    [deviceId]
   );
  },
  getTask(actorId,taskId){
   return first(
    `SELECT id AS task_id,actor_id,device_id,operation_id,command_id,command_revision,result_cipher,state,non_idempotent,session_id,signature_id,signature_digest,terminal_event_id,trace_id,agent_id,execution_kind,exit_code,error_code,started_at,duration_ms,output_summary,created_at,expires_at,finished_at
     FROM ${tasks} WHERE id=$1 AND actor_id=$2`,
    [taskId,actorId]
   );
  },
  getTaskForDevice(deviceId,taskId){
   return first(
    `SELECT id AS task_id,actor_id,device_id,operation_id,command_id,command_revision,result_cipher,state,non_idempotent,session_id,signature_id,signature_digest,terminal_event_id,trace_id,agent_id,execution_kind,exit_code,error_code,started_at,duration_ms,output_summary,created_at,expires_at,finished_at
     FROM ${tasks} WHERE id=$1 AND device_id=$2`,
    [taskId,deviceId]
   );
  },
  getTaskByOperation(actorId,deviceId,operationId){
   return first(
    `SELECT id AS task_id,actor_id,device_id,operation_id,command_id,command_revision,result_cipher,state,non_idempotent,session_id,signature_id,signature_digest,terminal_event_id,trace_id,agent_id,execution_kind,exit_code,error_code,started_at,duration_ms,output_summary,created_at,expires_at,finished_at
     FROM ${tasks} WHERE actor_id=$1 AND ($2::uuid IS NULL OR device_id=$2) AND operation_id=$3
     ORDER BY created_at DESC LIMIT 1`,
    [actorId,deviceId||null,operationId]
   );
  },
  listTasks(actorId,limit=100){
   return query(
    `SELECT id AS task_id,device_id,operation_id,command_id,command_revision,state,non_idempotent,session_id,signature_id,signature_digest,trace_id,agent_id,execution_kind,exit_code,error_code,started_at,duration_ms,output_summary,created_at,expires_at,finished_at
     FROM ${tasks} WHERE actor_id=$1 ORDER BY created_at DESC LIMIT $2`,
    [actorId,Math.min(200,Math.max(1,limit))]
   );
  },
  updateTaskEvent({deviceId,taskId,state,sessionId=null,signatureId=null,signatureDigest=null,terminalEventId=null,startedAt=null,durationMs=null,outputSummary=null,exitCode=null,errorCode=null,resultCipher=null}){
   const terminal=['COMPLETED','FAILED','CANCELLED','EXPIRED','UNKNOWN_OUTCOME'].includes(state);
   return first(
    `UPDATE ${tasks}
     SET state=$3,
         session_id=COALESCE($4,session_id),
         signature_id=COALESCE($5,signature_id),
         signature_digest=COALESCE($6,signature_digest),
         terminal_event_id=COALESCE($7,terminal_event_id),
         started_at=COALESCE($8::timestamptz,started_at),
         duration_ms=COALESCE($9::int,duration_ms),
         output_summary=COALESCE($10::jsonb,output_summary),
         exit_code=COALESCE($11,exit_code),
         error_code=COALESCE($12,error_code),
         result_cipher=COALESCE($13,result_cipher),
         finished_at=CASE WHEN $14 THEN now() ELSE finished_at END
     WHERE id=$1 AND device_id=$2 AND state IN ('QUEUED','CLAIMED','RUNNING','STREAMING')
     RETURNING id AS task_id,device_id,operation_id,command_id,command_revision,state,session_id,signature_id,signature_digest,terminal_event_id,trace_id,agent_id,execution_kind,exit_code,error_code,started_at,duration_ms,output_summary,created_at,finished_at`,
    [taskId,deviceId,state,sessionId,signatureId,signatureDigest,terminalEventId,startedAt,durationMs,outputSummary?JSON.stringify(outputSummary):null,exitCode,errorCode,resultCipher,terminal]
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
   await query(`DELETE FROM ${approvals} WHERE ctid IN (SELECT ctid FROM ${approvals} WHERE expires_at<now()-interval '1 day' LIMIT 1000)`,[]);
   await query(`UPDATE ${pairings} SET revoked_at=now() WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at<=now()`,[]);
   await query(`UPDATE ${devices} SET status='EXPIRED',active_sessions=0 WHERE revoked_at IS NULL AND status='PENDING_BIND' AND COALESCE(bind_expires_at,expires_at)<=now()`,[]);
   await query(`UPDATE ${devices} SET status='EXPIRED',active_sessions=0 WHERE revoked_at IS NULL AND status IN ('ONLINE','OFFLINE') AND expires_at<=now()`,[]);
   await query(`UPDATE ${tasks} SET state=CASE WHEN non_idempotent AND state IN ('CLAIMED','RUNNING','STREAMING') THEN 'UNKNOWN_OUTCOME' ELSE 'EXPIRED' END,error_code='LPS_DEVICE_EXPIRED',finished_at=now() WHERE state IN ('QUEUED','CLAIMED','RUNNING','STREAMING') AND expires_at<=now()`,[]);
  },
 };
}
