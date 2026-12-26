import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {provisionDatabase} from '../scripts/database-plugin-migrate.mjs';

test('real PostgreSQL: atomic sync target projection, dedup and isolated DB03 append journal', {skip:!process.env.O2_TEST_PG_URL},async()=>{
 const uri=process.env.O2_TEST_PG_URL,admin=new Client({connectionString:uri});await admin.connect();
 const suffix=randomUUID().replaceAll('-',''),role='dbp_synct_'+suffix,dbs=['dbp_synct_02_'+suffix,'dbp_synct_03_'+suffix];
 const conns=[],created=[],db01=randomUUID(),db02=randomUUID(),db03=randomUUID(),tenant=randomUUID(),other=randomUUID(),unknown=randomUUID(),entry=randomUUID();
 const open=async database=>{const u=new URL(uri);u.pathname='/'+database;const c=new Client({connectionString:u.toString()});await c.connect();conns.push(c);return c;};
 const resource=(version,action,t=tenant,id=entry)=>({source:'DB01',sourceInstance:db01,eventId:randomUUID(),tenantId:t,operationId:randomUUID(),kind:'resource',entryId:id,version:String(version),epoch:'1',action,payload:{resourceId:id,version:String(version),deleted:action==='delete',...(action==='delete'?{}:{kind:'note',title:'Fixture'})}});
 const state=(stateKind,id=entry)=>({source:'DB02',sourceInstance:db02,eventId:randomUUID(),tenantId:tenant,operationId:randomUUID(),kind:'state',entryId:id,version:'1',epoch:'1',action:'create',payload:{stateKind}});
 const call=async(c,instance,event)=>(await c.query('SELECT cluster_db_plugin.sync_apply($1,$2) AS value',[instance,event])).rows[0].value;
 try{
  await admin.query('CREATE ROLE '+role+' LOGIN');
  for(const name of dbs){await admin.query('CREATE DATABASE '+name);created.push(name);}
  const idx=await open(dbs[0]),backup=await open(dbs[1]),owner=(await idx.query('SELECT current_user AS name')).rows[0].name;
  await provisionDatabase(idx,{cluster:'DB02',node:'DB02-01',instance:db02,database:dbs[0],owner,role,budget:30000});
  await provisionDatabase(backup,{cluster:'DB03',node:'DB03-01',instance:db03,database:dbs[1],owner,role,budget:30000});
  for(const c of [idx,backup]){
   await c.query("INSERT INTO cluster_db_plugin.sync_sources VALUES('DB01',$1),('DB02',$2)",[db01,db02]);
   await c.query("INSERT INTO cluster_db_plugin.sync_tenants VALUES($1,'DB01'),($1,'DB02'),($2,'DB01')",[tenant,other]);
  }
  await idx.query("INSERT INTO cluster_db_plugin.index_generation(tenant_id,kind) VALUES($1,'resource'),($1,'state')",[tenant]);
  const w=await open(dbs[0]),w2=await open(dbs[0]),j=await open(dbs[1]),j2=await open(dbs[1]);
  for(const c of [w,w2,j,j2])await c.query('SET ROLE '+role);
  // A genuine concurrent duplicate races the same event ID across workers:
  // unique constraints serialize, so only one ledger row and one projection.
  const create=resource(1,'create');
  for(const [a,b,id] of [[w,w2,db02],[j,j2,db03]]){
   const both=await Promise.all([call(a,id,create),call(b,id,create)]);
   assert.deepEqual(both.map(r=>r.status).sort(),['applied','duplicate']);
   assert.ok(both.every(r=>r.eventId===create.eventId));
   await assert.rejects(call(a,id,{...create,payload:{...create.payload,title:'Conflicting'}}),{message:'SYNC_EVENT_CONFLICT'});
   await assert.rejects(call(a,id,{...create,eventId:randomUUID()}),{message:'SYNC_EVENT_CONFLICT'});
   await assert.rejects(call(a,id,{...create,eventId:randomUUID(),operationId:randomUUID()}),{message:'SYNC_EVENT_CONFLICT'});
   await assert.rejects(call(a,id,{...create,eventId:randomUUID(),operationId:randomUUID(),sourceInstance:randomUUID()}),{message:'SYNC_SOURCE_DENIED'});
   await assert.rejects(call(a,id,resource(1,'create',unknown)),{message:'SYNC_SOURCE_DENIED'});
   await assert.rejects(call(a,id,{...create,leaseToken:'secret'}),{message:'SYNC_EVENT_INVALID'});
   await assert.rejects(call(a,id,{...create,version:'9223372036854775808'}),{message:'SYNC_EVENT_INVALID'});
   await assert.rejects(call(a,id,{...state('credential'),payload:{stateKind:'credential',credentialRef:'must-not-transfer'}}),{message:'SYNC_EVENT_INVALID'});
   await assert.rejects(a.query('SELECT * FROM cluster_db_plugin.sync_target_ledger'),{code:'42501'});
   await assert.rejects(a.query('SELECT cluster_db_plugin.sync_record($1)',[create]),{code:'42501'});
  }
  await assert.rejects(call(w,db03,create),{message:'SCHEDULER_TARGET_MISMATCH'});
  await assert.rejects(call(j,db02,create),{message:'SYNC_TARGET_MISMATCH'});
  // Newer tombstone applied first; delayed version 2 does not revive resource.
  const del=resource(3,'delete'),update=resource(2,'update');
  for(const [a,id] of [[w,db02],[j,db03]]){assert.equal((await call(a,id,del)).status,'applied');assert.equal((await call(a,id,update)).status,'applied');}
  const projected=(await idx.query("SELECT source_version::text,deleted,status FROM cluster_db_plugin.index_entries WHERE tenant_id=$1 AND kind='resource' AND entry_id=$2",[tenant,entry])).rows;
  assert.deepEqual(projected,[{source_version:'3',deleted:true,status:'deleted'}]);
  // Typed state keys share the SAME state UUID without colliding.
  for(const evt of [state('session'),state('credential'),state('task')]){
   assert.equal((await call(w,db02,evt)).status,'applied');assert.equal((await call(j,db03,evt)).status,'applied');
  }
  assert.equal((await idx.query("SELECT count(*)::int AS n FROM cluster_db_plugin.index_entries WHERE tenant_id=$1 AND kind='state'",[tenant])).rows[0].n,3);
  // Failure to update actual projection must roll back receipt; remediation
  // then allows exactly one authoritative apply of the same event.
  const absent=resource(1,'create',other);
  await assert.rejects(call(w,db02,absent),{message:'INDEX_NOT_INITIALIZED'});
  assert.equal((await idx.query('SELECT count(*)::int AS n FROM cluster_db_plugin.sync_target_ledger WHERE event_id=$1',[absent.eventId])).rows[0].n,0);
  await idx.query("INSERT INTO cluster_db_plugin.index_generation(tenant_id,kind) VALUES($1,'resource')",[other]);
  assert.equal((await call(w,db02,absent)).status,'applied');assert.equal((await call(w,db02,absent)).status,'duplicate');
  assert.equal((await call(j,db03,absent)).status,'applied');
  assert.equal((await backup.query('SELECT count(*)::int AS n FROM cluster_db_plugin.sync_target_ledger')).rows[0].n,7);
  assert.equal((await backup.query("SELECT to_regclass('cluster_db_plugin.index_entries') AS n")).rows[0].n,null);
  assert.equal((await backup.query("SELECT to_regclass('cluster_db_plugin.authority_state') AS n")).rows[0].n,null);
  assert.equal((await backup.query("SELECT to_regclass('cluster_db_plugin.permit_grants') AS n")).rows[0].n,null);
  await assert.rejects(j.query('DELETE FROM cluster_db_plugin.sync_target_ledger'),{code:'42501'});
 }finally{
  for(const c of conns)await c.end().catch(()=>{});
  for(const name of created)await admin.query('DROP DATABASE IF EXISTS '+name).catch(()=>{});
  await admin.query('DROP ROLE IF EXISTS '+role).catch(()=>{});await admin.end();
 }
});
