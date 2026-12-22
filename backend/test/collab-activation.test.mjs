import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {withAuditFixtureLock} from './audit-fixture.mjs';
import {agentRoute} from '../src/agent.mjs';
import {collabRoute} from '../src/plugins/collab-api.mjs';
import {createReadOnlyRuntime} from '../src/collab-readonly.mjs';
import {createSessionRuntimeStore} from '../src/collab-runtime-store.mjs';
import {parse} from '../../modules/command-core/registry.mjs';
import {createCommandCore} from '../../modules/command-core/index.mjs';
const actor={id:crypto.randomUUID()},other={id:crypto.randomUUID()};
const env={O2_CHAT_WEB_KEY:'fixture-key',O2_CHAT_WEB_MODEL:'fixture-model'};
const memory=()=>{let state=null;return {read:async()=>structuredClone(state),async commit(expected,next){if((state?.revision??-1)!==expected)return 'STATE_CONFLICT';state=structuredClone(next);return 'COMMITTED'}}};
const url='https://cluster.test/api/v1/collab';
const req=(body,opts={})=>new Request(url,{method:'POST',headers:{Origin:opts.origin??'https://cluster.test',Cookie:opts.cookie??'__Host-cluster-o2='+ 'A'.repeat(43),'Content-Type':'application/json'},body:JSON.stringify({actorId:actor.id,...body})});
const sse=events=>new Response(events.map(x=>'data: '+JSON.stringify(x)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});
test('authenticated runtime activation uses actual chat provider protocol and quota admission with independent parallel agents',async()=>{
 const stores=new Map(),rounds=[],settled=[],requests=[];let active=0,max=0;
 const db={session:async()=>actor,collabReady:async()=>true,
  collabRuntime:({verifiedActorId,treeId})=>{const k=verifiedActorId+':'+treeId;if(!stores.has(k))stores.set(k,memory());return stores.get(k)},
  chatUsage:async()=>0,beginChatRound:async x=>{rounds.push(x);return {decision:'OK',snapshot:x.snapshot,remainingMs:90000}},
  finishChatRound:async x=>{settled.push(x);return true}};
 const fetcher=async(url,options)=>{
  if(url.endsWith('/input_tokens'))return Response.json({input_tokens:20});
  const inBody=JSON.parse(options.body);requests.push(inBody);assert.equal(inBody.tools,undefined);assert.equal(inBody.store,false);
  const root=requests.length===1;
  const result=root?{result:'root',delegations:Array.from({length:3},(_,i)=>({prompt:'child-'+i,budget:500}))}:{result:'child answer'};
  active++;max=Math.max(max,active);await new Promise(r=>setTimeout(r,20));active--;
  return sse([{type:'response.output_text.delta',delta:JSON.stringify(result)},{type:'response.completed',response:{status:'completed',model:'fixture-model',output:[],usage:{total_tokens:40,input_tokens:20,output_tokens:20}}}]);
 };
 const call=async body=>{const response=await collabRoute(req(body),env,db,{fetcher});return [response.status,await response.json()]};
 assert.equal((await call({op:'status'}))[1].runtimeEnabled,true);
 assert.equal((await collabRoute(req({op:'status'},{origin:'https://bad.test'}),env,db)).status,403);
 assert.equal((await call({op:'status',actorId:other.id}))[0],403);
 const [code,created]=await call({op:'create',prompt:'root task',budget:4000});assert.equal(code,201);const treeId=created.tree.id;
 const [runCode,run]=await call({op:'run',treeId});assert.equal(runCode,200);assert.equal(run.tree.agents.length,4);assert.equal(run.tree.tasks[0].result,'root');
 assert.ok(run.tree.agents.every(a=>a.capabilities.length===0));assert.equal(requests.length,1);
 const [,children]=await call({op:'run',treeId});assert.equal(max,3);assert.equal(children.tree.tasks.filter(t=>t.state==='SUCCEEDED').length,4);
 assert.equal(requests.length,4);assert.ok(requests.slice(1).every(x=>x.max_output_tokens<=480));assert.equal(new Set(rounds.map(x=>x.task)).size,4);
 assert.ok(requests.slice(1).every(x=>!JSON.stringify(x.input).includes('root task')));
 assert.equal(settled.length,4);assert.ok(settled.every(x=>x.actual===40));
 db.session=async()=>other;
 assert.equal((await call({op:'inspect',treeId,actorId:other.id}))[0],404);
 assert.equal((await collabRoute(req({op:'status',actorId:other.id}),{...env,O2_COLLAB_RUNTIME:'0'},db)).status,200);
 assert.equal((await (await collabRoute(req({op:'status',actorId:other.id}),{...env,O2_COLLAB_RUNTIME:'0'},db)).json()).runtimeEnabled,false);
});
test('durable stop fences an in-flight provider; unknown usage never creates children or refunds reserved tokens',async()=>{
 const store=memory(),treeId=crypto.randomUUID();let release,started;
 const ready=new Promise(r=>{started=r});
 const runtime=createReadOnlyRuntime({store,actorId:actor.id,treeId,model:async()=>{started();await new Promise(r=>release=r);return {result:'stale result',usedTokens:10,delegations:[{prompt:'never',budget:256}]}}});
 await runtime.create({prompt:'test',budget:1024});
 const run=runtime.runOne();await ready;await runtime.stop();release();
 await assert.rejects(run,{code:'STALE_FENCING_TOKEN'});
 const s=await runtime.read();assert.equal(s.agents.length,1);assert.equal(s.tasks[0].result,undefined);assert.equal(s.tasks[0].state,'CANCELLED');assert.equal(s.stopped,true);
});
test('budget reconciliation reserves no additional rights and rejects excessive or malformed child requests',async()=>{
 const store=memory(),runtime=createReadOnlyRuntime({store,actorId:actor.id,treeId:crypto.randomUUID(),model:async()=>({usedTokens:300,result:'x',delegations:[{prompt:'huge',budget:800},{prompt:'valid',budget:300,capabilities:['write']},{prompt:'',budget:256}]})});
 await runtime.create({prompt:'test',budget:1000});const next=await runtime.runOne();assert.equal(next.state.agents.length,2);assert.equal(next.state.agents[1].budget,300);assert.deepEqual(next.state.agents[1].capabilities,[]);assert.equal(next.state.tasks[0].rejectedDelegations,2);
});
test('runtime CLI requires explicit local owner or verified claimed MCP execution and command approval',async()=>{
 assert.equal(parse('wps collab runtime run --tree-id '+crypto.randomUUID()).action,'runtime.run');
 const data=new Map(),storage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
 let calls=0,approvals=0,decision='once';
 const core=createCommandCore({actorId:'test',storage,engine:{execute:async()=>assert.fail('no mounted engine')},audit:()=>{},approve:async d=>{assert.equal(d.onceOnly,true);approvals++;return decision},
  locks:{request:async(_name,_opts,fn)=>fn({})},collabApi:async()=>{calls++;return {runtimeEnabled:true}}});
 const command='wps collab runtime run --tree-id '+crypto.randomUUID();
 assert.equal((await core.execute(command,{agentSession:'remote'})).error,'COLLAB_RUNTIME_OWNER_ONLY');
 assert.equal((await core.execute(command)).error,'COLLAB_RUNTIME_OWNER_ONLY');
 assert.equal((await core.execute(command,{owner:true})).status,'SUCCESS');assert.equal(calls,1);assert.equal(approvals,1);
 decision='always';assert.equal((await core.execute(command,{owner:true})).status,'DENIED');assert.equal(calls,1);
 await core.setRule('wps collab runtime run','AUTO');
 assert.equal((await core.execute(command,{owner:true})).status,'SUCCESS');assert.equal(calls,2);assert.equal(approvals,2);
 assert.equal((await core.execute(command,{agentSession:'remote',owner:true})).error,'COLLAB_RUNTIME_OWNER_ONLY');
 await core.setRule('wps collab runtime','DENY',true);
 assert.equal((await core.execute(command,{owner:true})).error,'COMMAND_DENIED');assert.equal(calls,2);
});
test('PostgreSQL session-bound runtime rejects cross-account access, logout and direct worker table privileges',{skip:!process.env.O2_TEST_PG_URL},async()=>{
 const {Client}=await import('pg');
 // The existing Google test checks the *whole table* count in its database.
 // Use an isolated, uniquely named ephemeral database; never delete shared rows.
 const admin=new Client({connectionString:process.env.O2_TEST_PG_URL}),fixture='collab_ci_'+crypto.randomUUID().replaceAll('-','');
 await admin.connect();let a,b,created=false;
 try{
  await admin.query('CREATE DATABASE '+fixture);created=true;
  const connection=new URL(process.env.O2_TEST_PG_URL);connection.pathname='/'+fixture;
  a=new Client({connectionString:connection.href});b=new Client({connectionString:connection.href});
  await Promise.all([a.connect(),b.connect()]);
  const exec=async(c,sql,args=[])=>{const r=await c.query(sql,args);return r.rows};
  // Roles are cluster-global, but advisory locks belong to a database. Use
  // the shared admin connection for the same bootstrap lock as Google/authority,
  // even though the actual migration runs in this isolated test database.
  await withAuditFixtureLock(sql=>admin.query(sql),async()=>{
   const sql=await readFile(new URL('../../db/001_google.sql',import.meta.url),'utf8');
   try{await a.query(sql);await a.query(sql)}catch(error){await a.query('ROLLBACK');throw error}
  });
  for(const p of ['002_google_audit.sql','003_management.sql','004_visitor_device.sql','005_agent_session.sql','006_mcp_oauth.sql','016_collab_runtime.sql','018_collab_readonly_access.sql']){const sql=await readFile(new URL('../../db/'+p,import.meta.url),'utf8');await a.query(sql);await a.query(sql)}
  const id=crypto.randomUUID(),other=crypto.randomUUID(),treeId=crypto.randomUUID(),h='a'+crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','').slice(0,31),j='b'+h.slice(1);
  await a.query('INSERT INTO cluster_o2_google.accounts(id,google_sub,display_name) VALUES($1::uuid,$1::uuid::text,\'a\'),($2::uuid,$2::uuid::text,\'b\')',[id,other]);
  await a.query("INSERT INTO cluster_o2_google.sessions VALUES($1,$2,now()+interval '10 minutes'),($3,$4,now()+interval '10 minutes')",[h,id,j,other]);
  await b.query('SET ROLE cluster_o2_google_worker');
  const query=(sql,args)=>exec(b,sql,args);
  const store=createSessionRuntimeStore({query,sessionHash:h,verifiedActorId:id,treeId,encryptionKey:'c'.repeat(64)});
  const runtime=createReadOnlyRuntime({store,actorId:id,treeId,model:async()=>({usedTokens:2,result:'done'})});
  await runtime.create({prompt:'private',budget:1000});
  const raw=(await a.query('SELECT state FROM cluster_o2_collab_runtime.runtime_state WHERE actor_id=$1 AND tree_id=$2',[id,treeId])).rows[0].state;
  assert.equal(raw.tasks[0].prompt,undefined);assert.ok(raw.tasks[0].promptCipher);
  assert.equal(await createSessionRuntimeStore({query,sessionHash:j,verifiedActorId:other,treeId,encryptionKey:'c'.repeat(64)}).read(),null);
  await assert.rejects(b.query('SELECT state FROM cluster_o2_collab_runtime.runtime_state'),/permission denied/);
  await runtime.runOne();assert.equal((await store.read()).tasks[0].result,'done');
  const agentId=crypto.randomUUID(),clientId=crypto.randomUUID(),remoteTaskId=crypto.randomUUID();
  await a.query("INSERT INTO cluster_o2_agent.oauth_clients(id,name,redirect_uris) VALUES($1,'fixture',ARRAY['https://example.test'])",[clientId]);
  await a.query("INSERT INTO cluster_o2_agent.sessions(id,token_digest,owner_digest,actor_id,channel,expires_at,oauth_client) VALUES($1,$2,$3,$4,$5,now()+interval '5 minutes',$6)",[agentId,'fixture-token',h,id,crypto.randomUUID(),clientId]);
  await a.query("INSERT INTO cluster_o2_agent.tasks(id,session_id,request_cipher,state,expires_at) VALUES($1,$2,'fixture','CLAIMED',now()+interval '1 minute')",[remoteTaskId,agentId]);
  const remoteStore=createSessionRuntimeStore({query,sessionHash:h,verifiedActorId:id,treeId:remoteTaskId,encryptionKey:'c'.repeat(64),remoteSessionId:agentId,remoteTaskId});
  const remoteRuntime=createReadOnlyRuntime({store:remoteStore,actorId:id,treeId:remoteTaskId,model:async()=>({usedTokens:2,result:'done'})});
  await remoteRuntime.create({prompt:'remote private',budget:1000,remoteSessionId:agentId});
  const remoteTree=await remoteStore.read();assert.equal(remoteTree.remoteSessionId,agentId);
  await a.query("UPDATE cluster_o2_agent.tasks SET state='DONE' WHERE id=$1",[remoteTaskId]);
  await assert.rejects(remoteStore.read(),{code:'COLLAB_REMOTE_DENIED'});
  assert.equal(await remoteStore.commit(remoteTree.revision,{...remoteTree,revision:remoteTree.revision+1},{type:'TASK_CLAIMED'}),'COLLAB_REMOTE_DENIED');
  await a.query('DELETE FROM cluster_o2_google.sessions WHERE digest=$1',[h]);assert.equal(await store.read(),null);
 }finally{await Promise.allSettled([a?.end(),b?.end()]);try{if(created)await admin.query('DROP DATABASE '+fixture)}finally{await admin.end()}}
});

test('local runtime cancel aborts the provider request without claiming durable tree stop',async()=>{
 const storage={getItem:()=>null,setItem:()=>{}};
 let started,notify;started=new Promise(r=>notify=r);
 const core=createCommandCore({actorId:'test',storage,engine:{execute:async()=>{}},audit:()=>{},approve:async()=> 'once',
  locks:{request:async(_name,_opts,fn)=>fn({})},collabApi:async(_op,_args,{signal})=>new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>reject(signal.reason),{once:true});notify()})});
 const run=core.execute('wps collab runtime run --tree-id '+crypto.randomUUID(),{owner:true});
 await started;assert.equal(core.cancel(),true);assert.equal((await run).status,'CANCELLED');
});


test('claimed MCP collaboration is bound to original command, actor and OAuth session',async()=>{
 const sessionId=crypto.randomUUID(),otherSession=crypto.randomUUID(),claims=new Map(),stores=new Map();
 let currentSession=sessionId,live=true;
 const runtimeEnv={...env,O2_FLOW_KEY:'fixture-flow'};
 const db={session:async()=>actor,collabReady:async()=>true,collabRuntime:({treeId})=>{
   if(!stores.has(treeId))stores.set(treeId,memory());return stores.get(treeId);
  },agent:{
   agent:async()=>({id:currentSession,actor_id:actor.id,json_mib:8}),
   enqueue:async(session,id,request_cipher)=>{claims.set(id,{session,request_cipher});return {id,state:'QUEUED'}},
   claimedCollab:async(a,s,id)=>live&&a===actor.id&&claims.get(id)?.session===s?{request_cipher:claims.get(id).request_cipher,expires_at:new Date(Date.now()+60000).toISOString(),session_expires_at:new Date(Date.now()+60000).toISOString(),server_now:new Date().toISOString()}:null
  }};
 async function submit(command){
  const response=await agentRoute(new Request('https://cluster.test/mcp',{method:'POST',headers:{Authorization:'Bearer o2o_'+'a'.repeat(64),'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'wps',arguments:{command}}})}),runtimeEnv,db);
  const result=JSON.parse((await response.json()).result.content[0].text);
  assert.equal(result.status,'QUEUED');return {sessionId:currentSession,taskId:result.task_id};
 }
 const remote=await submit('wps collab runtime create --prompt hello --budget 1000 --profile L1');
 const call=body=>collabRoute(req(body),runtimeEnv,db);
 assert.equal((await call({op:'create',prompt:'spoof',budget:1000,profileLevel:'L1',remote})).status,403);
 const created=await call({op:'create',prompt:'hello',budget:1000,profileLevel:'L1',remote});
 assert.equal(created.status,201);const tree=(await created.json()).tree;assert.equal(tree.id,remote.taskId);
 assert.equal(tree.remoteSessionId,sessionId);
 const replay=await call({op:'create',prompt:'hello',budget:1000,profileLevel:'L1',remote});
 assert.equal(replay.status,200);
 assert.equal((await call({op:'inspect',treeId:tree.id,remote})).status,403);
 currentSession=otherSession;
 const foreign=await submit('wps collab runtime inspect --tree-id '+tree.id);
 assert.equal((await call({op:'inspect',treeId:tree.id,remote:foreign})).status,403);
 currentSession=sessionId;
 const inspect=await submit('wps collab runtime inspect --tree-id '+tree.id);
 assert.equal((await call({op:'inspect',treeId:tree.id,remote:inspect})).status,200);
 live=false;assert.equal((await call({op:'inspect',treeId:tree.id,remote:inspect})).status,403);
});

test('actual provider adapter resumes a waiting parent with child results and a second metered round',async()=>{
 const store=memory(),rounds=[],settled=[],requests=[];
 const db={session:async()=>actor,collabReady:async()=>true,collabRuntime:()=>store,
  chatUsage:async()=>0,beginChatRound:async x=>{rounds.push(x);return {decision:'OK',snapshot:x.snapshot,remainingMs:90000}},
  finishChatRound:async x=>{settled.push(x);return true}};
 const fetcher=async(url,options)=>{
  if(url.endsWith('/input_tokens'))return Response.json({input_tokens:20});
  const body=JSON.parse(options.body);requests.push(body);assert.equal(body.tools,undefined);
  const input=JSON.stringify(body.input);
  let result;
  if(input.includes('Previous turn and child results')){assert.match(input,/child evidence/);result={result:'combined final'};}
  else if(input.includes('root plan'))result={result:'partial',waitForChildren:true,delegations:[{prompt:'child task',budget:500}]};
  else result={result:'child evidence'};
  return sse([{type:'response.output_text.delta',delta:JSON.stringify(result)},{type:'response.completed',response:{status:'completed',model:'fixture-model',output:[],usage:{total_tokens:40,input_tokens:20,output_tokens:20}}}]);
 };
 const call=async body=>{const response=await collabRoute(req(body),env,db,{fetcher});assert.ok(response.ok);return response.json()};
 const {tree}=await call({op:'create',prompt:'root plan',budget:4000});
 const result=await call({op:'run',treeId:tree.id,drain:true});
 assert.equal(result.tree.tasks[0].state,'SUCCEEDED');assert.equal(result.tree.tasks[0].result,'combined final');
 assert.equal(result.tree.tasks[0].usedTokens,80);assert.equal(requests.length,3);
 assert.equal(new Set(rounds.map(x=>x.task)).size,3);assert.ok(rounds.every(x=>x.round===1));assert.equal(settled.length,3);
});
