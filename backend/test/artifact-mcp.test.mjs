import test from 'node:test';
import assert from 'node:assert/strict';
import {agentRoute} from '../src/agent.mjs';
import {digest} from '../src/google-oauth.mjs';
import {memoryAgent} from '../../tests/fixtures/agent-memory.mjs';
import {issueArtifactGrant,verifyArtifactGrant} from '../src/artifact-grant.mjs';
const origin='https://cluster.test',env={O2_FLOW_KEY:'fixture-flow-secret-not-for-production-0'},cookie='a'.repeat(43);
const create='artifact md create --name Example.md', inspect='artifact md inspect --id art_'+'a'.repeat(32);
const packet=(path,body,headers={})=>new Request(origin+path,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
async function harness(){
 const actor={id:crypto.randomUUID(),kind:'google'},owner=await digest(cookie),device=crypto.randomUUID(),channel=crypto.randomUUID();
 const a=memoryAgent(new Map([[owner,actor]])),db={agent:a,session:async h=>h===owner?actor:null};
 const makeAgent=async(d=device,c=channel)=>{
  const id=crypto.randomUUID(),client=crypto.randomUUID(),bearer='o2o_'+await digest(id), authorization=crypto.randomUUID();
  await a.authorize(authorization,client,'https://fixture.test/cb','proof',owner,actor.id,c,d);
  assert.ok(await a.exchange(authorization,client,'https://fixture.test/cb','proof',id,await digest(bearer),'refresh'));
  return {id,bearer};
 };
 const agent=await makeAgent();
 const browser=(op,input={},headers={})=>agentRoute(packet('/api/v1/agent',{op,channel,device,...input},{Cookie:'__Host-cluster-o2='+cookie,Origin:origin,...headers}),env,db);
 const rpc=async(name,arguments_,bearer=agent.bearer)=>{
  const r=await agentRoute(packet('/mcp',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:arguments_}},{Authorization:'Bearer '+bearer}),env,db);
  return (await r.json());
 };
 const call=async(...args)=>JSON.parse((await rpc(...args)).result.content[0].text);
 const mint=async roomId=>(await (await browser('artifact.grant',{sessionId:agent.id,roomId})).json()).output;
 return {a,actor,owner,device,channel,...agent,makeAgent,browser,rpc,call,mint};
}
test('artifact grant requires same-origin signed-in browser and exact current paired device/channel/session',async()=>{
 const h=await harness(),roomId='room-abc',opts={sessionId:h.id,roomId};
 assert.equal((await h.browser('artifact.grant',opts,{Origin:'https://other.test'})).status,403);
 assert.equal((await h.browser('artifact.grant',opts,{Cookie:''})).status,401);
 for(const x of [{device:crypto.randomUUID()},{channel:crypto.randomUUID()},{sessionId:crypto.randomUUID()}]){
  const r=await h.browser('artifact.grant',{...opts,...x});assert.equal(r.status,403);
 }
 assert.equal((await h.browser('artifact.grant',{...opts,roomId:'../other'})).status,400);
 const g=await h.mint(roomId);
 assert.ok(g.grant&&g.grantId&&g.expiresAt>Date.now()&&g.expiresAt<=Date.now()+300000);
 const other=await h.makeAgent(h.device,crypto.randomUUID());
 for(const [grant,bearer] of [['',h.bearer],[g.grant.slice(0,-4)+'BBBB',h.bearer],[g.grant,other.bearer]]){
  const r=await h.call('artifact_cli',{grant,command:create},bearer);
  assert.equal(r.error.code,'ARTIFACT_GRANT_INVALID');
 }
 const soon=await issueArtifactGrant(env,{actorId:h.actor.id,sessionId:h.id,channel:h.channel,device:h.device,roomId,sessionExpiresAt:Date.now()+30000});
 assert.ok(soon.expiresAt<=Date.now()+30000);
 await assert.rejects(verifyArtifactGrant({...env,O2_FLOW_KEY:env.O2_FLOW_KEY+'different'},soon.grant,{id:h.id,actor_id:h.actor.id}));
 await assert.rejects(issueArtifactGrant(env,{actorId:h.actor.id,sessionId:h.id,channel:h.channel,device:h.device,roomId,sessionExpiresAt:Date.now()-1000}),/ARTIFACT_GRANT_UNAVAILABLE/);
});
test('typed queue is encrypted, scope-filtered, retry-safe, and results cannot be read with WPS or another room grant',async()=>{
 const h=await harness(),roomId='room-abc',g=await h.mint(roomId),other=await h.mint('room-other');
 const phrase='owner-authored Markdown, never stored in plaintext';
 const grant=g.grant,request_id=crypto.randomUUID(),command='artifact md append --id art_'+'a'.repeat(32)+' --content-ref content_inline';
 assert.equal((await h.call('artifact_cli',{grant,command:'powershell arbitrary-shell'})).error.code,'ARTIFACT_INVALID_COMMAND');
 assert.equal((await h.call('artifact_cli',{grant,command:inspect,content:phrase})).error.code,'ARTIFACT_UNEXPECTED_CONTENT');
 assert.equal((await h.call('artifact_cli',{grant,command,content:'é'.repeat(300000)})).error.code,'ARTIFACT_TOO_LARGE');
 const args={grant,request_id,command,content:phrase};
 const first=await h.call('artifact_cli',args);
 assert.equal(first.status,'QUEUED');assert.ok(Date.parse(first.expires_at)<=g.expiresAt);
 assert.equal((await h.call('artifact_cli',args)).task_id,first.task_id);
 assert.equal((await h.call('artifact_cli',{...args,content:'conflict'})).error.code,'ARTIFACT_REQUEST_CONFLICT');
 const id=first.task_id,row=await h.a.poll(h.id,id);
 assert.ok(row.request_cipher.startsWith('artifact-v1:'+g.grantId+':'));
 for(const data of [grant,phrase,roomId,command])assert.ok(!row.request_cipher.includes(data));
 for(const args of [{task_id:id},{cancel_task_id:id}]){
  assert.equal((await h.call('wps',args)).error,'TASK_NOT_FOUND');
  assert.equal((await h.call('artifact_cli',{grant:other.grant,...args})).error.code,'TASK_NOT_FOUND');
 }
 for(const grants of [[],[other.grantId]]){
  assert.equal((await (await h.browser('device.claim',{artifactGrantIds:grants})).json()).output,null);
 }
 assert.equal((await (await h.browser('device.claim',{device:crypto.randomUUID(),artifactGrantIds:[g.grantId]})).json()).output,null);
 const claim=(await (await h.browser('device.claim',{artifactGrantIds:[g.grantId]})).json()).output;
 assert.equal(claim.id,id);assert.equal(claim.session,h.id);assert.equal(claim.command,undefined);
 assert.deepEqual(claim.artifact,{command,content:phrase,roomId,grantId:g.grantId,expiresAt:g.expiresAt});
 assert.ok(!JSON.stringify(claim).includes(grant));
 const reply={status:'SUCCESS',command:'artifact md append',artifact_id:'art_'+'a'.repeat(32),version:0,error:null};
 for(const op of ['validate','phase','complete']){
  const r=await h.browser(op,{id,result:reply,phase:'RUNNING'});
  assert.equal(r.status,403);
 }
 const scoped={id,artifactGrantId:g.grantId,artifactRoomId:roomId};
 assert.equal((await h.browser('validate',{...scoped,artifactRoomId:'room-other'})).status,403);
 assert.equal((await h.browser('validate',{...scoped,device:crypto.randomUUID()})).status,403);
 assert.equal((await h.browser('validate',scoped)).status,200);
 assert.equal((await h.browser('phase',{...scoped,phase:'RUNNING'})).status,200);
 assert.equal((await h.call('artifact_cli',{grant,cancel_task_id:id})).error.code,'TASK_ALREADY_CLAIMED');
 assert.equal((await h.browser('complete',{...scoped,result:reply})).status,200);
 assert.equal((await h.call('wps',{task_id:id})).error,'TASK_NOT_FOUND');
 assert.equal((await h.call('artifact_cli',{grant:other.grant,task_id:id})).error.code,'TASK_NOT_FOUND');
 const done=await h.call('artifact_cli',{grant,task_id:id});
 assert.equal(done.status,'SUCCESS');assert.equal(done.artifact_id,reply.artifact_id);
 const encodedResult=(await h.a.poll(h.id,id)).result_cipher;
 assert.ok(!encodedResult.includes(reply.command));
 // The older WPS route used the plain 'result' AAD. Even if an older Worker
 // sees the stored row during rollback, it cannot decode an Artifact result.
 const e=new TextEncoder(),bytes=Uint8Array.from(atob(encodedResult),c=>c.charCodeAt(0));
 const key=await crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',e.encode('cluster-o2-agent-v4:'+env.O2_FLOW_KEY)),{name:'AES-GCM'},false,['decrypt']);
 await assert.rejects(crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData:e.encode(h.id+':'+id+':result')},key,bytes.slice(12)),{name:'OperationError'});
 assert.equal((await h.call('artifact_cli',args)).task_id,id);
 const cancelled=(await h.call('artifact_cli',{grant,command:create})).task_id;
 assert.equal((await h.call('artifact_cli',{grant,cancel_task_id:cancelled})).status,'CANCELLED');
 assert.equal((await h.call('artifact_cli',{grant,cancel_task_id:cancelled})).status,'CANCELLED');
 assert.equal((await h.call('wps',{task_id:cancelled})).error,'TASK_NOT_FOUND');
 const wps=(await h.call('wps',{command:'wps direct system status'})).task_id;
 assert.equal((await h.call('artifact_cli',{grant,task_id:wps})).error.code,'TASK_NOT_FOUND');
 assert.equal((await h.call('artifact_cli',{grant,cancel_task_id:wps})).error.code,'TASK_NOT_FOUND');
 assert.equal((await (await h.browser('device.claim')).json()).output.command,'wps direct system status');
});
