const sessions='cluster_o2_agent.sessions', tasks='cluster_o2_agent.tasks';
const active='s.expires_at>now() AND cluster_o2_agent.owner_active(s.owner_digest,s.actor_id)';
export function agentStore(query){
 const first=async(sql,args)=>(await query(sql,args))[0]||null;
 const cfg='cluster_o2_agent.settings',clients='cluster_o2_agent.oauth_clients',codes='cluster_o2_agent.oauth_codes';
 return {
  async settings(actor){return await first(`SELECT session_minutes,task_seconds,json_mib FROM ${cfg} WHERE actor_id=$1`,[actor])||{session_minutes:60,task_seconds:360,json_mib:8};},
  setSettings(actor,x){return first(`INSERT INTO ${cfg}(actor_id,session_minutes,task_seconds,json_mib) VALUES($1,$2,$3,$4) ON CONFLICT(actor_id) DO UPDATE SET session_minutes=excluded.session_minutes,task_seconds=excluded.task_seconds,json_mib=excluded.json_mib RETURNING session_minutes,task_seconds,json_mib`,[actor,x.session_minutes,x.task_seconds,x.json_mib]);},
  register(id,name,uris){return query(`INSERT INTO ${clients}(id,name,redirect_uris) VALUES($1,$2,$3)`,[id,name,uris]);},
  client(id){return first(`SELECT name,redirect_uris FROM ${clients} WHERE id=$1`,[id]);},
  async authorize(hash,client,uri,challenge,owner,actor,channel){
   await query(`DELETE FROM ${codes} WHERE expires_at<=now()`,[]);
   return query(`INSERT INTO ${codes}(digest,client_id,redirect_uri,challenge,owner_digest,actor_id,channel,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,now()+interval '2 minutes')`,[hash,client,uri,challenge,owner,actor,channel]);
  },
  exchange(hash,client,uri,challenge,id,access,refresh){return first(`WITH c AS (DELETE FROM ${codes} WHERE digest=$1 AND client_id=$2 AND redirect_uri=$3 AND challenge=$4 AND expires_at>now() AND cluster_o2_agent.owner_active(owner_digest,actor_id) RETURNING *), grant_row AS (
   INSERT INTO ${sessions}(id,token_digest,owner_digest,actor_id,channel,expires_at,oauth_client,refresh_digest,refresh_expires_at)
   SELECT $5,$6,c.owner_digest,c.actor_id,c.channel,now()+make_interval(mins=>COALESCE(p.session_minutes,60)),c.client_id,$7,now()+interval '30 days' FROM c LEFT JOIN ${cfg} p USING(actor_id)
   ON CONFLICT(owner_digest,channel) DO NOTHING
   RETURNING id,expires_at)
   SELECT floor(extract(epoch FROM expires_at-now()))::int AS seconds FROM grant_row`,[hash,client,uri,challenge,id,access,refresh]);},
  refresh(hash,client,access,refresh){return first(`UPDATE ${sessions} s SET token_digest=$3,refresh_digest=$4,expires_at=now()+make_interval(mins=>COALESCE((SELECT session_minutes FROM ${cfg} p WHERE p.actor_id=s.actor_id),60)) WHERE s.refresh_digest=$1 AND s.oauth_client=$2 AND s.refresh_expires_at>now() AND cluster_o2_agent.owner_active(s.owner_digest,s.actor_id) RETURNING floor(extract(epoch FROM expires_at-now()))::int AS seconds`,[hash,client,access,refresh]);},
  agent(hash){return first(`SELECT s.id,s.expires_at,COALESCE((SELECT json_mib FROM ${cfg} p WHERE p.actor_id=s.actor_id),8) AS json_mib FROM ${sessions} s WHERE token_digest=$1 AND s.oauth_client IS NOT NULL AND ${active}`,[hash]);},
  browser(owner,actor,channel){return first(`SELECT s.id,s.expires_at,COALESCE((SELECT json_mib FROM ${cfg} p WHERE p.actor_id=s.actor_id),8) AS json_mib FROM ${sessions} s WHERE owner_digest=$1 AND actor_id=$2 AND channel=$3 AND ${active} AND s.oauth_client IS NOT NULL`,[owner,actor,channel]);},
  revoke(owner,actor,channel){return query(`WITH pending AS (DELETE FROM ${codes} WHERE owner_digest=$1 AND actor_id=$2 AND channel=$3) DELETE FROM ${sessions} WHERE owner_digest=$1 AND actor_id=$2 AND channel=$3`,[owner,actor,channel]);},
  async enqueue(session,id,cipher){
   await query(`DELETE FROM ${tasks} WHERE session_id=$1 AND expires_at<=now()-interval '10 minutes'`,[session]);
   await query(`UPDATE ${tasks} SET state='DONE' WHERE session_id=$1 AND expires_at<=now() AND state<>'DONE'`,[session]);
   return first(`INSERT INTO ${tasks}(id,session_id,request_cipher,state,expires_at) SELECT $2,s.id,$3,'QUEUED',now()+make_interval(secs=>COALESCE((SELECT task_seconds FROM ${cfg} p WHERE p.actor_id=s.actor_id),360)) FROM ${sessions} s WHERE s.id=$1 AND ${active} ON CONFLICT DO NOTHING RETURNING id,state,created_at,expires_at`,[session,id,cipher]);
  },
  poll(session,id){return first(`SELECT t.state,t.result_cipher,t.created_at,t.expires_at,t.expires_at<=now() AS expired FROM ${tasks} t JOIN ${sessions} s ON s.id=t.session_id WHERE t.session_id=$1 AND t.id=$2 AND ${active}`,[session,id]);},
  claim(session){return first(`UPDATE ${tasks} SET state='CLAIMED' WHERE id=(SELECT t.id FROM ${tasks} t JOIN ${sessions} s ON s.id=t.session_id WHERE t.session_id=$1 AND t.state='QUEUED' AND t.expires_at>now() AND ${active} ORDER BY t.created_at LIMIT 1 FOR UPDATE OF t SKIP LOCKED) RETURNING id,request_cipher,created_at,expires_at,now() AS claimed_at`,[session]);},
  validate(session,id){return first(`SELECT t.id FROM ${tasks} t JOIN ${sessions} s ON s.id=t.session_id WHERE t.session_id=$1 AND t.id=$2 AND t.state='CLAIMED' AND t.expires_at>now() AND ${active}`,[session,id]);},
  phase(session,id,phase){return first(`UPDATE ${tasks} t SET result_cipher=$3 FROM ${sessions} s WHERE t.session_id=$1 AND t.id=$2 AND t.state='CLAIMED' AND t.expires_at>now() AND s.id=t.session_id AND ${active} RETURNING t.id`,[session,id,'phase:'+phase]);},
  complete(session,id,cipher){return first(`UPDATE ${tasks} t SET state='DONE',result_cipher=$3 FROM ${sessions} s WHERE t.session_id=$1 AND t.id=$2 AND t.state='CLAIMED' AND t.expires_at>now() AND s.id=t.session_id AND ${active} RETURNING t.id`,[session,id,cipher]);}
 };
}
