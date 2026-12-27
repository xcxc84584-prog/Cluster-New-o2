import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {createDatabaseStatePlane,neonStateAdapter} from '../src/plugins/database/state-plane.mjs';
import {createPermitCoordinator} from '../src/plugins/database/scheduler.mjs';
import {neonSchedulerAdapter} from '../src/plugins/database/provider.mjs';
import {provisionDatabase} from '../scripts/database-plugin-migrate.mjs';

const id=randomUUID,instance=id(),tenant=id(),other=id(),owner=id();
const url=host=>'postgresql://fixture:fixture@'+host+'.neon.tech/db?sslmode=verify-full';
const env={O2_DATABASE_URL:url('ep-main'),DATABASE_URL_2:url('ep-data'),DATABASE_URL_3:url('ep-state'),DATABASE_URL_4:url('ep-backup'),
 DATABASE_PLUGIN_ID_DB01:id(),DATABASE_PLUGIN_ID_DB02:instance,DATABASE_PLUGIN_ID_DB03:id(),DATABASE_PLUGIN_STATE_ENABLED:'1',
 DATABASE_PLUGIN_SCHEDULER_ENABLED:'1',DATABASE_PLUGIN_OPERATION_BUDGET_MS:'4000'};
const request=(op,input,operationId)=>({version:1,requestId:id(),operation:'state.'+op,input,deadlineAt:Date.now()+3500,...(operationId?{operationId}:{})});
const auth=(over={})=>({tenantId:tenant,epoch:'1',leaseOwner:owner,leaseToken:'1',deadlineAt:Date.now()+3500,securityDeadlineAt:Date.now()+60000,...over});

test('state gateway is deny by default, strict typed input and bounded security deadline',async()=>{
 let acquired=0;
 const permit={ready:true,poolId:'db02.state',ownerId:id(),acquirePermit:async()=>{acquired++;return {granted:false};}};
 const adapter=()=>{throw Error('must not dispatch');};
 const create=request('create',{kind:'credential',stateId:id(),subjectId:id(),credentialRef:id(),expiresAt:Date.now()+10000,securityDeadline:Date.now()+30000},id());
 assert.equal(createDatabaseStatePlane({...env,DATABASE_PLUGIN_STATE_ENABLED:'0'},{authorize:()=>auth(),adapter,permitCoordinator:permit}).ready,false);
 const gateway=createDatabaseStatePlane(env,{authorize:()=>auth({securityDeadlineAt:Date.now()+1000}),adapter,permitCoordinator:permit});
 assert.equal((await gateway.execute(create,{})).code,'STATE_DENIED');
 assert.equal((await gateway.execute({...create,input:{...create.input,apiKey:'secret'}},{})).code,'STATE_INPUT_INVALID');
 assert.equal(acquired,0);
});

test('real PostgreSQL: typed state CAS, lease/fence and permit, authoritative renew/revoke/expiry, receipt and outbox', {skip:!process.env.O2_TEST_PG_URL}, async()=>{
 const origin=process.env.O2_TEST_PG_URL,suffix=id().replaceAll('-',''),role='dbp_state_'+suffix,name='dbp_state_db_'+suffix;
 const admin=new Client({connectionString:origin});await admin.connect();
 let db,worker;
 try{
  await admin.query('CREATE ROLE '+role+' LOGIN');await admin.query('CREATE DATABASE '+name);
  const u=new URL(origin);u.pathname='/'+name;
  db=new Client({connectionString:u.toString()});await db.connect();
  worker=new Client({connectionString:u.toString()});await worker.connect();
  const user=(await db.query('SELECT current_user AS u')).rows[0].u;
  await provisionDatabase(db,{cluster:'DB02',node:'DB02-01',instance,database:name,owner:user,role,budget:30000});
  await db.query("SELECT cluster_db_plugin.register_permit_pool('db02.state','DB02',7,6,10000,100,1,1,600000)");
  for(const t of [tenant,other]){
   await db.query("SELECT cluster_db_plugin.register_partition('database.state',$1,60000)",[t]);
   await db.query("SELECT * FROM cluster_db_plugin.acquire_lease('database.state',$1,1,$2,60000)",[t,owner]);
  }
  await worker.query('SET ROLE '+role);
  const pgClient=()=>({query:async(sql,args)=>(await worker.query(sql,args)).rows});
  const permit=createPermitCoordinator(env,{adapter:()=>neonSchedulerAdapter('fixture',pgClient),poolId:'db02.state',ownerId:owner});
  const gateway=createDatabaseStatePlane(env,{authorize:(_,ctx)=>auth({tenantId:ctx.tenantId||tenant}),adapter:()=>neonStateAdapter('fixture',pgClient),permitCoordinator:permit});
  assert.equal(gateway.ready,true);
  const expires=Date.now()+20000,security=Date.now()+40000,session=id(),operation=id();
  const create=request('create',{kind:'session',stateId:session,subjectId:id(),expiresAt:expires,securityDeadline:security},operation);
  const first=await gateway.execute(create,{});
  assert.equal(first.status,'committed',JSON.stringify(first));assert.equal(first.output.version,'1');
  assert.deepEqual((await gateway.execute({...create,requestId:id()},{})).output,first.output);
  assert.equal((await gateway.execute({...create,input:{...create.input,subjectId:id()}},{})).code,'STATE_OPERATION_CONFLICT');
  const read=request('read',{kind:'session',stateId:session});
  assert.equal((await gateway.execute(read,{})).output.usable,true);
  assert.equal((await gateway.execute(read,{tenantId:other})).output,null);
  assert.equal((await gateway.execute(request('renew',{kind:'session',stateId:session,expectedVersion:'1',expiresAt:security+1000},id()),{})).code,'STATE_SECURITY_DEADLINE');
  const renewed=await gateway.execute(request('renew',{kind:'session',stateId:session,expectedVersion:'1',expiresAt:expires+1000},id()),{});
  assert.equal(renewed.status,'committed',JSON.stringify(renewed));
  assert.equal(renewed.output.version,'2');
  assert.equal((await gateway.execute(request('revoke',{kind:'session',stateId:session,expectedVersion:'1'},id()),{})).code,'STATE_VERSION_CONFLICT');
  const rev=await gateway.execute(request('revoke',{kind:'session',stateId:session,expectedVersion:'2'},id()),{});
  assert.equal(rev.status,'committed',JSON.stringify(rev));
  assert.equal((await gateway.execute(read,{})).output.usable,false);
  assert.equal((await gateway.execute(request('renew',{kind:'session',stateId:session,expectedVersion:'3',expiresAt:expires+2000},id()),{})).code,'STATE_SECURITY_DEADLINE');
  const events=await gateway.execute(request('outbox',{after:'0',limit:2}),{});
  assert.equal(events.output.items.length,2);
  const next=await gateway.execute(request('outbox',{after:events.output.nextCursor,limit:2}),{});
  assert.equal(next.output.items.length,1);assert.equal(next.output.items[0].action,'revoke');
  assert.equal((await gateway.execute(request('lookup',{},operation),{})).status,'committed');
  assert.equal((await gateway.execute(request('lookup',{},operation),{tenantId:other})).status,'unknown');
  await assert.rejects(worker.query('SELECT * FROM cluster_db_plugin.authority_state'),{code:'42501'});
  await assert.rejects(worker.query("SELECT cluster_db_plugin.state_read($1,$2,1,'session',$3,$4,$5,1)",[instance,tenant,session,id(),owner]),/STATE_PERMIT_REJECTED/);
  const cred=id(),credExp=Date.now()+2000;
  const credential=await gateway.execute(request('create',{kind:'credential',stateId:cred,subjectId:id(),credentialRef:id(),expiresAt:credExp,securityDeadline:Date.now()+30000},id()),{});
  assert.equal(credential.status,'committed',JSON.stringify(credential));
  // Use the server clock, not JS simulated time or a cached decision.
  await db.query('SELECT pg_sleep(2.1)');
  assert.equal((await gateway.execute(request('read',{kind:'credential',stateId:cred}),{})).output.expired,true);
  assert.equal((await gateway.execute(request('renew',{kind:'credential',stateId:cred,expectedVersion:'1',expiresAt:Date.now()+5000},id()),{})).code,'STATE_SECURITY_DEADLINE');
  const task=id();
  assert.equal((await gateway.execute(request('create',{kind:'task',stateId:task,subjectId:id(),expiresAt:Date.now()+10000,securityDeadline:Date.now()+10000},id()),{})).status,'committed');
  assert.equal((await gateway.execute(request('transition',{kind:'task',stateId:task,expectedVersion:'1',status:'succeeded'},id()),{})).code,'STATE_TRANSITION_REJECTED');
  assert.equal((await gateway.execute(request('transition',{kind:'task',stateId:task,expectedVersion:'1',status:'running'},id()),{})).status,'committed');
  // Six ordinary slots, one reconciliation reserve. An actively held execution
  // fence still occupies physical capacity even after moving to pending release.
  const held=[];
  for(let n=0;n<6;n++){
   const g=await permit.acquirePermit({tenantId:tenant,operationId:n<3?id():null,operationName:n<3?'state.mutate':'state.read',realtime:n>=3,units:1,ttlMs:8000});
   assert.equal(g.granted,true);held.push(g);
  }
  await db.query('BEGIN');
  await db.query('SELECT pg_advisory_xact_lock(cluster_db_plugin.permit_fence_key($1))',[held[0].permitId]);
  assert.equal((await permit.releasePermit({permitId:held[0].permitId,token:held[0].token,outcome:'unknown'})).status,'QUARANTINED');
  assert.equal((await permit.acquirePermit({tenantId:tenant,operationName:'state.read',realtime:true,units:1,ttlMs:8000})).granted,false);
  const lookup=await permit.acquirePermit({tenantId:tenant,operationName:'state.lookup',units:1,ttlMs:8000});assert.equal(lookup.granted,true);
  assert.equal((await permit.acquirePermit({tenantId:tenant,operationName:'state.lookup',units:1,ttlMs:8000})).granted,false);
  await permit.releasePermit({permitId:lookup.permitId,token:lookup.token,outcome:'ok'});
  assert.equal((await gateway.execute(request('lookup',{},id()),{})).status,'unknown');
  assert.equal((await permit.acquirePermit({tenantId:tenant,operationName:'state.read',realtime:true,units:1,ttlMs:8000})).granted,false);
  assert.equal((await permit.poolStatus()).pendingReleaseUnits,1);
  await db.query('COMMIT');
  assert.equal((await permit.sweepPermits()).released,1);
  for(const g of held.slice(1))await permit.releasePermit({permitId:g.permitId,token:g.token,outcome:'ok'});
  await db.query("SELECT cluster_db_plugin.fence_partition('database.state',$1,1)",[tenant]);
  assert.equal((await gateway.execute(read,{})).code,'FENCE_REJECTED');
 }finally{
  await worker?.end();if(db)await db.query('ROLLBACK').catch(()=>{});await db?.end();await admin.query('DROP DATABASE IF EXISTS '+name);await admin.query('DROP ROLE IF EXISTS '+role);await admin.end();
 }
});
