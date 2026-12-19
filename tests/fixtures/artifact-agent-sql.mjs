// DB fixture shared by CI's PostgreSQL and ad-hoc local PG runs.
import assert from 'node:assert/strict';
import {systemEnvelope} from '../../backend/src/log-contract.mjs';
import {agentStore} from '../../backend/src/agent-store.mjs';
export async function checkArtifactQueueSql(query){
 const actor=crypto.randomUUID(),session=crypto.randomUUID(),device=crypto.randomUUID(),
  channel=crypto.randomUUID(),client=crypto.randomUUID(),grant=crypto.randomUUID(),id=crypto.randomUUID();
 const owner=actor.replaceAll('-','').repeat(2);
 await query("INSERT INTO cluster_o2_visitor.slots(generation,digest,expires_at) VALUES($1,$2,now()+interval '1 hour')",[actor,owner]);
 await query("INSERT INTO cluster_o2_agent.oauth_clients(id,name,redirect_uris) VALUES($1,'Fixture',ARRAY['https://fixture.test/'])",[client]);
 await query(`INSERT INTO cluster_o2_agent.sessions(id,token_digest,owner_digest,actor_id,channel,expires_at,oauth_client,device_id)
 VALUES($1,$2,$3,$4,$5,now()+interval '1 hour',$6,$7)`,[session,'token-'+session,owner,actor,channel,client,device]);
 await query('SET ROLE cluster_o2_google_worker',[]);
 try {
  const a=agentStore(query), cap=Date.now()+60000, cipher='artifact-v1:'+grant+':ZW5jcnlwdGVk';
  assert.equal((await a.artifactBrowser(actor,channel,device,session)).id,session);
  assert.equal(await a.artifactBrowser(actor,channel,crypto.randomUUID(),session),null);
  const row=await a.enqueue(session,id,cipher,cap);
  assert.ok(Math.abs(new Date(row.expires_at).getTime()-cap)<=1);
  assert.equal(await a.claim(session),null);
  assert.equal(await a.claimDevice(owner,actor,device,[]),null);
  assert.equal(await a.claimDevice(owner,actor,device,[],[crypto.randomUUID()]),null);
  assert.equal(await a.claimDevice(owner,actor,crypto.randomUUID(),[],[grant]),null);
  assert.equal((await a.poll(session,id)).state,'QUEUED');
  const claim=await a.claimDevice(owner,actor,device,[],[grant]);
  assert.equal(claim.id,id);assert.equal(claim.request_cipher,cipher);assert.equal(claim.channel,channel);
  assert.equal((await a.validate(session,id)).id,id);
  assert.equal((await a.complete(session,id,'fixture-result')).id,id);
  const done=await a.poll(session,id);
  assert.equal(done.request_cipher,cipher);assert.equal(done.result_cipher,'fixture-result');
  assert.equal(await a.enqueue(session,id,cipher,cap),null);
  const expired=crypto.randomUUID();
  assert.equal((await a.enqueue(session,expired,cipher,Date.now()-1000)).id,expired);
  assert.equal((await a.poll(session,expired)).result_cipher,'terminal:EXPIRED');
  const wps=crypto.randomUUID();
  assert.equal((await a.enqueue(session,wps,'legacy-encrypted-wps')).id,wps);
  assert.equal((await a.claim(session)).id,wps);
  // Artifact events satisfy the production append-only event contract.
  const event=systemEnvelope(actor,'ARTIFACT_TASK_COMPLETED','SUCCESS',{task:id});
  assert.equal(event.trace_id,id);
  await query('INSERT INTO cluster_o2_log.events(event_id,occurred_at,envelope) VALUES($1,$2,$3)',
   [event.event_id,event.timestamp_utc,JSON.stringify(event)]);
 }finally{
  await query('RESET ROLE',[]);
  await query('DELETE FROM cluster_o2_agent.sessions WHERE id=$1',[session]);
  await query('DELETE FROM cluster_o2_agent.oauth_clients WHERE id=$1',[client]);
  await query('DELETE FROM cluster_o2_visitor.slots WHERE generation=$1',[actor]);
 }
}
