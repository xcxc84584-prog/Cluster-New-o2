import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {provisionDatabase} from '../scripts/database-plugin-migrate.mjs';
import {createIndexPlane,neonIndexAdapter} from '../src/plugins/database/index-plane.mjs';

const fixtureUrl=host=>'postgresql://worker:fixture-only@'+host+'.neon.tech/fixture';
const env={O2_DATABASE_URL:fixtureUrl('ep-legacy'),DATABASE_URL_2:fixtureUrl('ep-one'),DATABASE_URL_3:fixtureUrl('ep-two'),
 DATABASE_URL_4:fixtureUrl('ep-three'),DATABASE_PLUGIN_ID_DB01:randomUUID(),DATABASE_PLUGIN_ID_DB02:randomUUID(),DATABASE_PLUGIN_ID_DB03:randomUUID()};
const instance=env.DATABASE_PLUGIN_ID_DB02;
test('index plane refuses invalid filters and DB00 alias without dispatch',async()=>{
 let calls=0;
 const adapter=()=>({page:async()=>{calls++;return {authoritative:false};}});
 const plane=createIndexPlane(env,{adapter});
 assert.throws(()=>plane.page({tenantId:randomUUID(),kind:'sql',limit:1}),{code:'INDEX_INPUT_INVALID'});
 assert.throws(()=>plane.page({tenantId:randomUUID(),kind:'state',limit:101}),{code:'INDEX_INPUT_INVALID'});
 assert.throws(()=>plane.page({tenantId:randomUUID(),kind:'state',cursor:{generation:'1',after:'unsafe'}}),{code:'INDEX_INPUT_INVALID'});
 await assert.rejects(createIndexPlane({...env,DATABASE_URL_3:env.O2_DATABASE_URL},{adapter}).page({tenantId:randomUUID(),kind:'state'}),{code:'DB_PLUGIN_INDEX_UNAVAILABLE'});
 const tenant=randomUUID();
 const authorized=createIndexPlane(env,{adapter,authorize:(_,ctx)=>ctx});
 await assert.rejects(authorized.page({tenantId:tenant,kind:'state'},{tenantId:randomUUID()}),{code:'INDEX_DENIED'});
 await assert.rejects(plane.page({tenantId:tenant,kind:'state'}),{code:'INDEX_DENIED'});
 assert.equal(calls,0);
});

test('real PostgreSQL: typed DB02 mappings and dual generation rebuild under interleaved events', {skip:!process.env.O2_TEST_PG_URL},async()=>{
 const origin=process.env.O2_TEST_PG_URL,admin=new Client({connectionString:origin});await admin.connect();
 const suffix=randomUUID().replaceAll('-',''),role='dbp_idx_'+suffix,database='dbp_idx_'+suffix,conns=[];
 const tenant=randomUUID(),other=randomUUID(),a='10000000-0000-4000-8000-000000000000',b='20000000-0000-4000-8000-000000000000',c='30000000-0000-4000-8000-000000000000',d='40000000-0000-4000-8000-000000000000';
 const open=async()=>{const u=new URL(origin);u.pathname='/'+database;const client=new Client({connectionString:u.toString()});await client.connect();conns.push(client);return client;};
 try{
  await admin.query('CREATE ROLE '+role+' LOGIN');await admin.query('CREATE DATABASE '+database);
  const db=await open(),worker=await open(),worker2=await open(),owner=(await db.query('SELECT current_user AS name')).rows[0].name;
  await provisionDatabase(db,{cluster:'DB02',node:'DB02-01',instance,database,owner,role,budget:30000});
  await db.query("SELECT cluster_db_plugin.register_node(0,'DB01',$1)",[env.DATABASE_PLUGIN_ID_DB01]);
  await db.query("INSERT INTO cluster_db_plugin.namespace_index(namespace,cluster_id) VALUES('database.resource','DB01')");
  await db.query("INSERT INTO cluster_db_plugin.shard_index(namespace,shard_key) VALUES('database.resource','root')");
  await db.query("INSERT INTO cluster_db_plugin.index_generation(tenant_id,kind) VALUES($1,'resource'),($1,'state'),($2,'resource')",[tenant,other]);
  for(const w of [worker,worker2])await w.query('SET ROLE '+role);
  const plane=w=>createIndexPlane(env,{authorize:(_,ctx)=>ctx,adapter:()=>neonIndexAdapter('fixture',()=>({query:async(sql,args)=>(await w.query(sql,args)).rows}))});
  const x=plane(worker),y=plane(worker2);
  assert.deepEqual(await x.mapping({namespace:'database.resource',shard:'root'},{tenantId:tenant,mapping:true}),{authoritative:false,namespace:'database.resource',shard:'root',node:'DB01-01',version:'1'});
  assert.equal(await x.mapping({namespace:'database.resource',shard:'missing'},{tenantId:tenant,mapping:true}),null);
  await assert.rejects(worker.query("INSERT INTO cluster_db_plugin.shard_index(namespace,shard_key) VALUES('database.resource','evil')"),{code:'42501'});
  await assert.rejects(worker.query('SELECT * FROM cluster_db_plugin.index_entries'),{code:'42501'});
  await assert.rejects(worker.query("SELECT cluster_db_plugin.index_begin_rebuild($1,$2,'resource',1)",[instance,tenant]),{code:'42501'});
  const put=(p,id,sourceVersion,status,deleted=false,t=tenant,k='resource')=>p.apply({tenantId:t,kind:k,id,sourceVersion,status,deleted},{tenantId:t});
  const page=(p=x,cursor=null,t=tenant,k='resource',limit=1)=>p.page({tenantId:t,kind:k,cursor,limit},{tenantId:t});
  await put(x,a,'1','initial');await put(x,b,'1','initial');
  await put(x,a,'1','other',false,other);await put(x,a,'1','state',false,tenant,'state');
  const before=await page();assert.equal(before.items[0].id,a);assert.equal(before.next,a);
  assert.equal((await page(x,{generation:before.generation,after:before.next})).items[0].id,b);
  await db.query("SELECT cluster_db_plugin.index_begin_rebuild($1,$2,'resource',1)",[instance,tenant]);
  await assert.rejects(db.query("SELECT cluster_db_plugin.index_begin_rebuild($1,$2,'resource',1)",[instance,tenant]),{message:'INDEX_GENERATION_CONFLICT'});
  const stage=(id,v,s,deleted=false)=>db.query("SELECT cluster_db_plugin.index_stage($1,$2,'resource',2,$3,$4,$5,$6)",[instance,tenant,id,v,s,deleted]);
  await stage(a,'1','initial');
  await put(y,a,'2','updated');await put(y,b,'2','deleted',true);
  await put(y,c,'1','new'); // new event beyond source scan
  await stage(a,'1','initial');await stage(b,'1','initial'); // old scan must not overwrite
  await put(x,a,'1','initial'); // stale event cannot overwrite either generation
  await assert.rejects(put(y,a,'2','different'),{code:'INDEX_SOURCE_CONFLICT'});
  await stage(d,'1','backfill'); // only visible after flip
  assert.equal((await page(x,null,tenant,'resource',10)).items.some(i=>i.id===d),false);
  await assert.rejects(db.query("SELECT cluster_db_plugin.index_activate($1,$2,'resource',2,2)",[instance,tenant]),{message:'INDEX_GENERATION_CONFLICT'});
  await db.query("SELECT cluster_db_plugin.index_activate($1,$2,'resource',1,2)",[instance,tenant]);
  await assert.rejects(page(y,{generation:before.generation,after:before.next}),{code:'INDEX_GENERATION_CONFLICT'});
  assert.deepEqual((await page(y,null,tenant,'resource',10)).items,[{id:a,sourceVersion:'2',status:'updated'},{id:c,sourceVersion:'1',status:'new'},{id:d,sourceVersion:'1',status:'backfill'}]);
  assert.equal((await page(y,null,other)).items[0].status,'other');
  assert.equal((await page(y,null,tenant,'state')).items[0].status,'state');
  await put(x,b,'1','initial'); // tombstone survives flip and rejects late replay
  assert.equal((await page(x,null,tenant,'resource',10)).items.some(i=>i.id===b),false);
  await assert.rejects(stage(a,'3','late'),{message:'INDEX_GENERATION_CONFLICT'});
  const removed=(await db.query("SELECT cluster_db_plugin.index_prune($1,$2,'resource',1) AS n",[instance,tenant])).rows[0].n;
  assert.equal(removed,1);assert.equal((await page(x,null,tenant,'resource',10)).items.length,3);
 }finally{
  for(const connection of conns)await connection.end().catch(()=>{});
  await admin.query('DROP DATABASE IF EXISTS '+database).catch(()=>{});await admin.query('DROP ROLE IF EXISTS '+role).catch(()=>{});await admin.end();
 }
});
