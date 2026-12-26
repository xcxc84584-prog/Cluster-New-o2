import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {provisionDatabase} from '../scripts/database-plugin-migrate.mjs';
const id=()=>randomUUID();
for(const cluster of ['DB01','DB02'])test(cluster+' independent outbox consumers, late commit, lease, retention, cap and ACL',{skip:!process.env.O2_TEST_PG_URL},async()=>{
 const admin=new Client({connectionString:process.env.O2_TEST_PG_URL});await admin.connect();
 const suffix=id().replaceAll('-',''),database='dbp_source_'+suffix,role='dbp_source_role_'+suffix,instance=id(),tenant=id(),ownerId=id(),other=id(),conns=[];
 let db=false,rl=false;
 try{
  await admin.query('CREATE ROLE '+role+' LOGIN');rl=true;await admin.query('CREATE DATABASE '+database);db=true;
  const open=async()=>{const u=new URL(process.env.O2_TEST_PG_URL);u.pathname='/'+database;const c=new Client({connectionString:u.toString()});await c.connect();conns.push(c);return c;};
  const owner=await open(),ownerName=(await owner.query('SELECT current_user AS owner')).rows[0].owner;
  await provisionDatabase(owner,{cluster,node:cluster+'-01',instance,database,role,owner:ownerName,budget:30000});
  const late=await open(),runtime=await open();await runtime.query('SET ROLE '+role);
  const call=async(c,f,args)=> (await c.query('SELECT cluster_db_plugin.'+f+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') AS result',args)).rows[0].result;
  const insert=async(c,event=id())=>{
   const op=id(),entry=id();
   if(cluster==='DB01'){
    await c.query("INSERT INTO cluster_db_plugin.operation_ledger(tenant_id,operation_id,payload_hash,receipt) VALUES($1,$2,$3,'{}')",[tenant,op,'a'.repeat(64)]);
    await c.query("INSERT INTO cluster_db_plugin.outbox(event_id,tenant_id,operation_id,namespace,partition_key,resource_id,resource_version,authority_epoch,event_type,payload) VALUES($1,$2::uuid,$3,'database.resource',$2::uuid::text,$4,1,1,'create','{}')",[event,tenant,op,entry]);
   }else{
    await c.query("INSERT INTO cluster_db_plugin.state_operation_ledger VALUES($1,$2,$3,'{}')",[tenant,op,'a'.repeat(64)]);
    await c.query("INSERT INTO cluster_db_plugin.state_outbox(tenant_id,operation_id,event_id,kind,state_id,version,authority_epoch,action,created_at) VALUES($1,$2,$3,'task',$4,1,1,'create',clock_timestamp())",[tenant,op,event,entry]);
   }
   return event;
  };
  const first=await insert(owner);
  await assert.rejects(call(runtime,'sync_claim',[instance,'index',ownerId,10,500]),/SYNC_CONSUMER_UNREGISTERED/);
  assert.equal(await call(owner,'sync_cleanup',[instance,100]),0);
  await assert.rejects(call(runtime,'sync_register_consumer',[instance,'index',0]),{code:'42501'});
  assert.equal(await call(owner,'sync_register_consumer',[instance,'index',0]),true);
  await late.query('BEGIN');const earlier=await insert(late);const later=await insert(owner);
  const claim=()=>call(runtime,'sync_claim',[instance,'index',ownerId,100,1000]);
  const firstBatch=await claim();
  assert.deepEqual(new Set(firstBatch.items.map(x=>x.eventId)),new Set([first,later]));
  assert.equal(firstBatch.items[0].source,cluster);assert.equal(firstBatch.items[0].sourceInstance,instance);
  if(cluster==='DB02')assert.deepEqual(firstBatch.items[0].payload,{stateKind:'task'});
  const finish=(e,result='ack',who=ownerId)=>call(runtime,'sync_finish',[instance,'index',who,e.eventId,e.token,result,0,null]);
  assert.equal(await finish(firstBatch.items[0],'ack',other),false);
  for(const e of firstBatch.items){assert.equal(await finish(e),true);assert.equal(await finish(e),true);}
  await late.query('COMMIT');
  const delayed=await claim();assert.equal(delayed.items.length,1);assert.equal(delayed.items[0].eventId,earlier);
  assert.equal(await finish(delayed.items[0],'poison'),true);
  assert.equal((await call(runtime,'sync_status',[instance,'index'])).poison,1);
  assert.equal(await call(owner,'sync_cleanup',[instance,100]),0);
  assert.equal(await call(owner,'sync_register_consumer',[instance,'backup',0]),true);
  const backups=await call(runtime,'sync_claim',[instance,'backup',ownerId,100,1000]);assert.equal(backups.items.length,3);
  for(const e of backups.items)assert.equal(await call(runtime,'sync_finish',[instance,'backup',ownerId,e.eventId,e.token,'ack',0,null]),true);
  assert.equal(await call(owner,'sync_cleanup',[instance,100]),2);
  assert.equal(await call(owner,'sync_replay',[instance,'index',earlier]),true);
  const replay=(await claim()).items[0];assert.equal(replay.eventId,earlier);assert.notEqual(replay.token,delayed.items[0].token);
  assert.equal(await finish(delayed.items[0]),false);assert.equal(await finish(replay),true);
  assert.equal(await call(owner,'sync_cleanup',[instance,100]),1);
  await call(owner,'sync_configure_capacity',[instance,1]);await insert(owner);
  await owner.query('BEGIN');await assert.rejects(insert(owner),/SYNC_OUTBOX_CAPACITY/);await owner.query('ROLLBACK');
  await assert.rejects(call(runtime,'sync_claim',[id(),'index',ownerId,10,500]),/SYNC_SOURCE_MISMATCH/);
  await assert.rejects(runtime.query('SELECT * FROM cluster_db_plugin.sync_deliveries'),{code:'42501'});
 }finally{
  for(const c of conns.reverse())await c.end();
  if(db)await admin.query('DROP DATABASE '+database+' WITH (FORCE)');
  if(rl)await admin.query('DROP ROLE '+role);
  await admin.end();
 }
});
