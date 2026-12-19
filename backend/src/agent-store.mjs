const sessions='cluster_o2_agent.sessions', tasks='cluster_o2_agent.tasks';
const active='s.expires_at>now() AND cluster_o2_agent.owner_active(s.owner_digest,s.actor_id)';
export function agentStore(query){
 const first=async(sql,args)=>(await query(sql,args))[0]||null;
 return {
  async issue(id,hash,owner,actor,channel){
   await query(`DELETE FROM ${sessions} s WHERE s.expires_at<=now() OR (s.owner_digest=$1 AND s.channel=$2)`,[owner,channel]);
   return first(`INSERT INTO ${sessions}(id,token_digest,owner_digest,actor_id,channel,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '1 hour') RETURNING id,expires_at`,[id,hash,owner,actor,channel]);
  },
  agent(hash){return first(`SELECT s.id,s.expires_at FROM ${sessions} s WHERE token_digest=$1 AND ${active}`,[hash]);},
  browser(owner,actor,channel){return first(`SELECT s.id,s.expires_at FROM ${sessions} s WHERE owner_digest=$1 AND actor_id=$2 AND channel=$3 AND ${active}`,[owner,actor,channel]);},
  revoke(owner,actor,channel){return query(`DELETE FROM ${sessions} WHERE owner_digest=$1 AND actor_id=$2 AND channel=$3`,[owner,actor,channel]);},
  async enqueue(session,id,cipher){
   await query(`DELETE FROM ${tasks} WHERE session_id=$1 AND expires_at<=now()-interval '10 minutes'`,[session]);
   await query(`UPDATE ${tasks} SET state='DONE' WHERE session_id=$1 AND expires_at<=now() AND state<>'DONE'`,[session]);
   return first(`INSERT INTO ${tasks}(id,session_id,request_cipher,state,expires_at) SELECT $2,s.id,$3,'QUEUED',now()+interval '6 minutes' FROM ${sessions} s WHERE s.id=$1 AND ${active} ON CONFLICT DO NOTHING RETURNING id,state`,[session,id,cipher]);
  },
  poll(session,id){return first(`SELECT t.state,t.result_cipher,t.expires_at<=now() AS expired FROM ${tasks} t JOIN ${sessions} s ON s.id=t.session_id WHERE t.session_id=$1 AND t.id=$2 AND ${active}`,[session,id]);},
  claim(session){return first(`UPDATE ${tasks} SET state='CLAIMED' WHERE id=(SELECT t.id FROM ${tasks} t JOIN ${sessions} s ON s.id=t.session_id WHERE t.session_id=$1 AND t.state='QUEUED' AND t.expires_at>now() AND ${active} ORDER BY t.created_at LIMIT 1 FOR UPDATE OF t SKIP LOCKED) RETURNING id,request_cipher`,[session]);},
  validate(session,id){return first(`SELECT t.id FROM ${tasks} t JOIN ${sessions} s ON s.id=t.session_id WHERE t.session_id=$1 AND t.id=$2 AND t.state='CLAIMED' AND t.expires_at>now() AND ${active}`,[session,id]);},
  complete(session,id,cipher){return first(`UPDATE ${tasks} t SET state='DONE',result_cipher=$3 FROM ${sessions} s WHERE t.session_id=$1 AND t.id=$2 AND t.state='CLAIMED' AND t.expires_at>now() AND s.id=t.session_id AND ${active} RETURNING t.id`,[session,id,cipher]);}
 };
}
