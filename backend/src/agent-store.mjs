import {systemEnvelope} from './log-contract.mjs';
const sessions='cluster_o2_agent.sessions', tasks='cluster_o2_agent.tasks';
// Reuse V7 schema: terminal markers cannot be confused with base64 ciphertext.
const expireSet="state='DONE',result_cipher=CASE WHEN state='QUEUED' THEN 'terminal:EXPIRED' ELSE 'terminal:UNKNOWN_OUTCOME' END";

// Artifact payload and result are encrypted. Only the opaque room-grant UUID
// is exposed as an index-free queue discriminator within the paired session.
const artifactType="request_cipher LIKE 'artifact-v1:%'";
const claimScope=(index)=>`(NOT t.${artifactType} OR split_part(t.request_cipher,':',2)=ANY($${index}::text[]))`;
const active='s.expires_at>now() AND cluster_o2_agent.owner_active(s.owner_digest,s.actor_id)';
export function agentStore(query,recordSystemEvents){
 const logExpired=async rows=>{
  const events=[];
  for(const row of rows){const event=row.artifact?'ARTIFACT_TASK_EXPIRED':'WPS_TASK_EXPIRED';console.info(JSON.stringify({event,task_id:row.id,outcome:row.result_cipher,at:new Date().toISOString()}));if(row.actor_id)events.push(systemEnvelope(row.actor_id,event,'ERROR',{task:row.id,error:row.result_cipher==='terminal:EXPIRED'?'TASK_EXPIRED':'UNKNOWN_OUTCOME',source:'backend/src/agent-store.mjs'}));}
  if(events.length&&recordSystemEvents)try{await recordSystemEvents(events);}catch{console.error(JSON.stringify({event:'SYSTEM_AUDIT_WRITE_FAILED',operation:'WPS_TASK_EXPIRED',count:events.length}));}
  return rows;
 };
 const expiredFields='id,result_cipher,('+artifactType+') AS artifact,(SELECT actor_id FROM '+sessions+' WHERE id='+tasks+'.session_id) AS actor_id';
 const first=async(sql,args)=>(await query(sql,args))[0]||null;
 const cfg='cluster_o2_agent.settings',clients='cluster_o2_agent.oauth_clients',codes='cluster_o2_agent.oauth_codes';
 return {
  async settings(actor){return await first(`SELECT session_minutes,task_seconds,json_mib FROM ${cfg} WHERE actor_id=$1`,[actor])||{session_minutes:60,task_seconds:360,json_mib:8};},
  setSettings(actor,x){return first(`INSERT INTO ${cfg}(actor_id,session_minutes,task_seconds,json_mib) VALUES($1,$2,$3,$4) ON CONFLICT(actor_id) DO UPDATE SET session_minutes=excluded.session_minutes,task_seconds=excluded.task_seconds,json_mib=excluded.json_mib RETURNING session_minutes,task_seconds,json_mib`,[actor,x.session_minutes,x.task_seconds,x.json_mib]);},
  register(id,name,uris){return query(`INSERT INTO ${clients}(id,name,redirect_uris) VALUES($1,$2,$3)`,[id,name,uris]);},
  registerMetadata(id,name,uris){return query(`INSERT INTO ${clients}(id,name,redirect_uris) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET name=excluded.name,redirect_uris=excluded.redirect_uris`,[id,name,uris]);},
  client(id){return first(`SELECT name,redirect_uris FROM ${clients} WHERE id=$1`,[id]);},
  async authorize(hash,client,uri,challenge,owner,actor,channel,device=null){
   await query(`DELETE FROM ${codes} WHERE expires_at<=now()`,[]);
   return query('SELECT cluster_o2_agent.issue_device_code($1,$2,$3,$4,$5,$6,$7,$8)',[hash,client,uri,challenge,owner,actor,channel,device]);
  },
  exchange(hash,client,uri,challenge,id,access,refresh){return first('SELECT * FROM cluster_o2_agent.exchange_device_code($1,$2,$3,$4,$5,$6,$7)',[hash,client,uri,challenge,id,access,refresh]);},
  refresh(hash,client,access,refresh){return first(`UPDATE ${sessions} s SET token_digest=$3,refresh_digest=$4,expires_at=now()+make_interval(mins=>COALESCE((SELECT session_minutes FROM ${cfg} p WHERE p.actor_id=s.actor_id),60)) WHERE s.refresh_digest=$1 AND s.oauth_client=$2 AND s.refresh_expires_at>now() AND cluster_o2_agent.owner_active(s.owner_digest,s.actor_id) RETURNING floor(extract(epoch FROM expires_at-now()))::int AS seconds`,[hash,client,access,refresh]);},
  agent(hash){return first(`SELECT s.id,s.actor_id,s.expires_at,(s.last_seen_at>now()-interval '45 seconds') IS TRUE AS online,COALESCE((SELECT json_mib FROM ${cfg} p WHERE p.actor_id=s.actor_id),8) AS json_mib FROM ${sessions} s WHERE token_digest=$1 AND s.oauth_client IS NOT NULL AND ${active}`,[hash]);},
  browser(owner,actor,channel,device=null){return first(`SELECT s.id,s.expires_at,(s.last_seen_at>now()-interval '45 seconds') IS TRUE AS online,COALESCE((SELECT json_mib FROM ${cfg} p WHERE p.actor_id=s.actor_id),8) AS json_mib FROM ${sessions} s WHERE (owner_digest=$1 OR (device_id=$4::uuid AND device_id IS NOT NULL)) AND actor_id=$2 AND channel=$3 AND ${active} AND s.oauth_client IS NOT NULL`,[owner,actor,channel,device]);},
  artifactBrowser(actor,channel,device,id){return first(`SELECT s.id,s.expires_at FROM ${sessions} s WHERE s.actor_id=$1 AND s.channel=$2 AND s.device_id=$3 AND s.id=$4 AND ${active} AND s.oauth_client IS NOT NULL`,[actor,channel,device,id]);},
  async listDevice(owner,actor,device,known){
   // Adopt only V9 channels actually possessed by the authenticated browser.
   if(known.length)await query(`UPDATE ${sessions} SET device_id=$3 WHERE owner_digest=$1 AND actor_id=$2 AND device_id IS NULL AND channel=ANY($4::uuid[])`,[owner,actor,device,known]);
   return query(`SELECT s.id,s.channel,c.name,s.expires_at,s.last_seen_at,(${active} AND s.last_seen_at>now()-interval '45 seconds') IS TRUE AS online
   FROM ${sessions} s JOIN ${clients} c ON c.id=s.oauth_client WHERE s.actor_id=$1 AND s.device_id=$2 AND s.refresh_expires_at>now() ORDER BY c.name,s.id`,[actor,device]);
  },
  async revokeDevice(owner,actor,device,known,target=null,reset=false){return (await first('SELECT cluster_o2_agent.revoke_device($1,$2,$3,$4::uuid[],$5,$6) AS outcome',[owner,actor,device,known,target,reset])).outcome;},
  async revoke(owner,actor,channel){const s=await first(`SELECT id,device_id FROM ${sessions} WHERE owner_digest=$1 AND actor_id=$2 AND channel=$3`,[owner,actor,channel]);return s?this.revokeDevice(owner,actor,s.device_id,[channel],s.id):this.revokeDevice(owner,actor,null,[channel]);},
  async expire(session,id=null){
   return logExpired(await query(`UPDATE ${tasks} SET ${expireSet} WHERE session_id=$1 AND ($2::uuid IS NULL OR id=$2) AND expires_at<=now() AND state IN ('QUEUED','CLAIMED') RETURNING ${expiredFields}`,[session,id]));
  },
  async sweep(){
   const expired=await query(`UPDATE ${tasks} SET ${expireSet} WHERE id IN (SELECT id FROM ${tasks} WHERE state IN ('QUEUED','CLAIMED') AND expires_at<=now() LIMIT 500 FOR UPDATE SKIP LOCKED) RETURNING ${expiredFields}`,[]);
   await query(`DELETE FROM ${tasks} WHERE id IN (SELECT id FROM ${tasks} WHERE state='DONE' AND expires_at<=now()-interval '24 hours' LIMIT 500 FOR UPDATE SKIP LOCKED)`,[]);
   return logExpired(expired);
  },
  async enqueue(session,id,cipher,expiresAt=null){
   await this.expire(session);
   return first(`INSERT INTO ${tasks}(id,session_id,request_cipher,state,expires_at) SELECT $2,s.id,$3,'QUEUED',least(now()+make_interval(secs=>COALESCE((SELECT task_seconds FROM ${cfg} p WHERE p.actor_id=s.actor_id),360)),coalesce(to_timestamp($4::double precision/1000),'infinity'::timestamptz)) FROM ${sessions} s WHERE s.id=$1 AND ${active} ON CONFLICT DO NOTHING RETURNING id,state,created_at,expires_at,now() AS server_now`,[session,id,cipher,expiresAt]);
  },
  async poll(session,id){
   const read=()=>first(`SELECT t.state,t.request_cipher,t.result_cipher,t.created_at,t.expires_at,t.expires_at<=now() AS expired,now() AS server_now FROM ${tasks} t JOIN ${sessions} s ON s.id=t.session_id WHERE t.session_id=$1 AND t.id=$2 AND ${active}`,[session,id]);
   const row=await read();
   if(row?.expired&&row.state!=='DONE'){await this.expire(session,id);return read();}
   return row;
  },
  busy(session){return first(`SELECT id,state,created_at,expires_at,now() AS server_now FROM ${tasks} WHERE session_id=$1 AND state IN ('QUEUED','CLAIMED') AND expires_at>now()`,[session]);},
  cancel(session,id){return first(`UPDATE ${tasks} t SET state='DONE',result_cipher='terminal:CANCELLED' FROM ${sessions} s WHERE t.session_id=$1 AND t.id=$2 AND t.state='QUEUED' AND t.expires_at>now() AND s.id=t.session_id AND ${active} RETURNING t.id,t.state,t.result_cipher,t.created_at,t.expires_at,now() AS server_now`,[session,id]);},
  async claimDevice(owner,actor,device,known,grantIds=[]){
   return first(`WITH locked AS MATERIALIZED (
    SELECT s.id,s.channel,s.expires_at FROM ${sessions} s WHERE s.actor_id=$2 AND (s.device_id=$3 OR (s.device_id IS NULL AND s.owner_digest=$1 AND s.channel=ANY($4::uuid[]))) AND ${active} ORDER BY s.id FOR UPDATE
   ), heartbeat AS (
    UPDATE ${sessions} SET device_id=coalesce(device_id,$3),last_seen_at=now() WHERE id IN (SELECT id FROM locked) AND (device_id IS NULL OR last_seen_at IS NULL OR last_seen_at<now()-interval '15 seconds')
   ), claimed AS (
    UPDATE ${tasks} SET state='CLAIMED' WHERE id=(SELECT t.id FROM ${tasks} t JOIN locked s ON s.id=t.session_id WHERE t.state='QUEUED' AND t.expires_at>now() AND ${claimScope(5)} ORDER BY t.created_at LIMIT 1 FOR UPDATE OF t SKIP LOCKED)
    RETURNING id,session_id,request_cipher,created_at,expires_at
   ) SELECT c.*,s.channel,s.expires_at AS session_expires_at,coalesce((SELECT json_mib FROM ${cfg} WHERE actor_id=$2),8) AS json_mib,now() AS claimed_at,now() AS server_now FROM claimed c JOIN locked s ON s.id=c.session_id`,[owner,actor,device,known,grantIds]);
  },
  claim(session,grantIds=[]){return first(`WITH locked AS (SELECT s.id FROM ${sessions} s WHERE s.id=$1 AND ${active} FOR UPDATE), heartbeat AS (
   UPDATE ${sessions} SET last_seen_at=now() WHERE id IN (SELECT id FROM locked) AND (last_seen_at IS NULL OR last_seen_at<now()-interval '15 seconds')
   ) UPDATE ${tasks} SET state='CLAIMED' WHERE id=(SELECT t.id FROM ${tasks} t JOIN locked s ON s.id=t.session_id WHERE t.state='QUEUED' AND t.expires_at>now() AND ${claimScope(2)} ORDER BY t.created_at LIMIT 1 FOR UPDATE OF t SKIP LOCKED) RETURNING id,request_cipher,created_at,expires_at,now() AS claimed_at,now() AS server_now`,[session,grantIds]);},
  validate(session,id){return first(`WITH valid AS MATERIALIZED (SELECT t.id FROM ${tasks} t JOIN ${sessions} s ON s.id=t.session_id WHERE t.session_id=$1 AND t.id=$2 AND t.state='CLAIMED' AND t.expires_at>now() AND ${active}), heartbeat AS (UPDATE ${sessions} SET last_seen_at=now() WHERE id=$1 AND EXISTS (SELECT 1 FROM valid) AND (last_seen_at IS NULL OR last_seen_at<now()-interval '15 seconds')) SELECT id FROM valid`,[session,id]);},
  phase(session,id,phase){return first(`UPDATE ${tasks} t SET result_cipher=$3 FROM ${sessions} s WHERE t.session_id=$1 AND t.id=$2 AND t.state='CLAIMED' AND t.expires_at>now() AND s.id=t.session_id AND ${active} RETURNING t.id`,[session,id,'phase:'+phase]);},
  complete(session,id,cipher){return first(`UPDATE ${tasks} t SET state='DONE',result_cipher=$3 FROM ${sessions} s WHERE t.session_id=$1 AND t.id=$2 AND t.state='CLAIMED' AND t.expires_at>now() AND s.id=t.session_id AND ${active} RETURNING t.id`,[session,id,cipher]);}
 };
}
