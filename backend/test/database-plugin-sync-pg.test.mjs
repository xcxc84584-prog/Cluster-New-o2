import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID as id} from 'node:crypto';
import {Client} from 'pg';
import {createSyncEngine,neonSyncAdapter} from '../src/plugins/database/sync.mjs';
import {createDatabaseStatePlane,neonStateAdapter} from '../src/plugins/database/state-plane.mjs';
import {createPermitCoordinator} from '../src/plugins/database/scheduler.mjs';
import {neonSchedulerAdapter} from '../src/plugins/database/provider.mjs';
import {provisionDatabase} from '../scripts/database-plugin-migrate.mjs';

test('three PostgreSQL databases: commit, delayed outbox, separate consumers, lost target ACK, replay and safe retention',
 {skip:!process.env.O2_TEST_PG_URL},async()=>{
 const origin=process.env.O2_TEST_PG_URL,admin=new Client({connectionString:origin});await admin.connect();
 const suffix=id().replaceAll('-',''),role='dbp_sync_'+suffix,clusters=['DB01','DB02','DB03'];
 const ids=Object.fromEntries(clusters.map(c=>[c,id()]));
 const dbs=Object.fromEntries(clusters.map(c=>[c,'dbp_sync_'+c.toLowerCase()+'_'+suffix]));
 const owner={},worker={},all=[],made=[];let roleMade=false;
 const tenant=id(),leaseOwner=id(),resource=id(),state=id(),credentialRef=id();
 const url=c=>'postgresql://fixture:fixture@ep-'+c.toLowerCase()+'.neon.tech/db';
 const env={O2_DATABASE_URL:url('DB00'),DATABASE_URL_2:url('DB01'),DATABASE_URL_3:url('DB02'),DATABASE_URL_4:url('DB03'),
  DATABASE_PLUGIN_ID_DB01:ids.DB01,DATABASE_PLUGIN_ID_DB02:ids.DB02,DATABASE_PLUGIN_ID_DB03:ids.DB03,
  DATABASE_PLUGIN_STATE_ENABLED:'1',DATABASE_PLUGIN_SYNC_ENABLED:'1',DATABASE_PLUGIN_SCHEDULER_ENABLED:'1',DATABASE_PLUGIN_OPERATION_BUDGET_MS:'4000'};
 const value=async(c,sql,args=[]) => (await c.query(sql,args)).rows[0]?.v;
 try{
  await admin.query('CREATE ROLE '+role+' LOGIN');roleMade=true;
  for(const cluster of clusters){
   await admin.query('CREATE DATABASE '+dbs[cluster]);made.push(dbs[cluster]);
   const u=new URL(origin);u.pathname='/'+dbs[cluster];
   const open=async()=>{const c=new Client({connectionString:u.toString()});all.push(c);await c.connect();return c;};
   owner[cluster]=await open();worker[cluster]=await open();
   const ownerName=await value(owner[cluster],'SELECT current_user AS v');
   await provisionDatabase(owner[cluster],{cluster,node:cluster+'-01',instance:ids[cluster],database:dbs[cluster],role,owner:ownerName,budget:30000});
   await worker[cluster].query('SET ROLE '+role);
  }
  for(const [pool,cluster] of [['db01.data','DB01'],['db02.state','DB02'],['db03.sync','DB03']])
   await owner.DB02.query('SELECT cluster_db_plugin.register_permit_pool($1,$2,12,11,10000,100,1,3,600000)',[pool,cluster]);
  for(const [cluster,namespace] of [['DB01','database.resource'],['DB02','database.state']]){
   await owner[cluster].query('SELECT cluster_db_plugin.register_partition($1,$2,60000)',[namespace,tenant]);
   await owner[cluster].query('SELECT cluster_db_plugin.acquire_lease($1,$2,1,$3,60000)',[namespace,tenant,leaseOwner]);
   for(const consumer of ['index','backup'])await owner[cluster].query('SELECT cluster_db_plugin.sync_register_consumer($1,$2,0)',[ids[cluster],consumer]);
  }
  for(const target of ['DB02','DB03'])for(const source of ['DB01','DB02']){
   await owner[target].query('INSERT INTO cluster_db_plugin.sync_sources(source,source_instance) VALUES($1,$2)',[source,ids[source]]);
   await owner[target].query('INSERT INTO cluster_db_plugin.sync_tenants(tenant_id,source) VALUES($1,$2)',[tenant,source]);
  }
  await owner.DB02.query("INSERT INTO cluster_db_plugin.index_generation(tenant_id,kind) VALUES($1,'resource'),($1,'state')",[tenant]);
  const makeResource=async(c,r,op,action='create',version=null)=>value(c,
   'SELECT cluster_db_plugin.resource_mutate($1,$2,1,$3,1,$4,$5,$6,$7,$8,$9) AS v',
   [ids.DB01,tenant,leaseOwner,op,action,r,version,action==='delete'?null:'note',action==='delete'?null:'fixture title']);
  const created=await makeResource(worker.DB01,resource,id());assert.equal(created.resource.version,'1');
  const pgAdapter=c=>()=>({query:async(sql,args)=>(await c.query(sql,args)).rows});
  let backupDown=true,loseAck=true;
  const coordinatorFactory=(_,pool)=>createPermitCoordinator(env,{poolId:pool,adapter:()=>neonSchedulerAdapter('fixture',()=>({query:async(sql,args)=>{
   const r=await worker.DB02.query(sql,args);
   if(sql.includes('execute_permit_v17')&&args[4]==='sync.apply'&&JSON.parse(JSON.parse(args[5])[1]).source==='DB01'&&loseAck){
    loseAck=false;throw Error('lost target response after atomic commit and permit release');
   }
   return r.rows;
  }}))});
  const statePlane=createDatabaseStatePlane(env,{authorize:()=>({tenantId:tenant,epoch:'1',leaseOwner,leaseToken:'1',deadlineAt:Date.now()+3000,securityDeadlineAt:Date.now()+60000}),
   adapter:()=>neonStateAdapter('fixture',pgAdapter(worker.DB02)),permitCoordinator:coordinatorFactory('DB02','db02.state')});
  const stateCreated=await statePlane.execute({version:1,requestId:id(),operation:'state.create',operationId:id(),deadlineAt:Date.now()+3500,
   input:{kind:'credential',stateId:state,subjectId:id(),credentialRef,expiresAt:Date.now()+20000,securityDeadline:Date.now()+40000}},{});
  assert.equal(stateCreated.status,'committed',JSON.stringify(stateCreated));
  const adapter=connection=>{
   const c=clusters.find(k=>url(k)===connection);
   return neonSyncAdapter('fixture',()=>({query:async(sql,args)=>{
    if(c==='DB03'&&sql.includes('sync_apply')&&backupDown)throw Error('fixture DB03 unavailable');
    const r=await worker[c].query(sql,args);
    return r.rows;
   }}));
  };
  const engine=createSyncEngine(env,{adapter,coordinatorFactory});
  const first=await engine.runTick({budgetMs:3500});assert.equal(first.status,'degraded',JSON.stringify(first));
  assert.equal(loseAck,false,'inject lost ACK at the fenced server execution boundary');
  assert.equal(first.lanes.find(l=>l.source==='DB01'&&l.consumer==='index').acked,0);
  assert.equal(first.lanes.find(l=>l.source==='DB02'&&l.consumer==='index').acked,1);
  assert.equal(await value(owner.DB02,'SELECT count(*)::integer AS v FROM cluster_db_plugin.sync_target_ledger'),2);
  assert.equal(await value(owner.DB03,'SELECT count(*)::integer AS v FROM cluster_db_plugin.sync_target_ledger'),0);
  assert.equal(await value(owner.DB01,'SELECT cluster_db_plugin.sync_cleanup($1,10) AS v',[ids.DB01]),0);
  // Unknown target ACK retained; re-delivery after bounded backoff is an
  // independent transaction that must return duplicate instead of applying twice.
  backupDown=false;await new Promise(r=>setTimeout(r,1100));
  const second=await engine.runTick({budgetMs:3500});assert.equal(second.status,'ok',JSON.stringify(second));
  assert.equal(second.lanes.find(l=>l.source==='DB01'&&l.consumer==='index').duplicates,1);
  assert.equal(await value(owner.DB02,'SELECT count(*)::integer AS v FROM cluster_db_plugin.sync_target_ledger'),2);
  assert.equal(await value(owner.DB03,'SELECT count(*)::integer AS v FROM cluster_db_plugin.sync_target_ledger'),2);
  assert.equal(await value(owner.DB03,"SELECT count(*)::integer AS v FROM cluster_db_plugin.sync_target_ledger WHERE event::text LIKE '%'||$1||'%'",[credentialRef]),0);
  await assert.rejects(worker.DB03.query('SELECT * FROM cluster_db_plugin.sync_target_ledger'),{code:'42501'});
  await assert.rejects(worker.DB01.query('SELECT cluster_db_plugin.sync_cleanup($1,10)',[ids.DB01]),{code:'42501'});
  assert.equal(await value(owner.DB01,'SELECT cluster_db_plugin.sync_cleanup($1,10) AS v',[ids.DB01]),1);
  assert.equal(await value(owner.DB02,'SELECT cluster_db_plugin.sync_cleanup($1,10) AS v',[ids.DB02]),1);
  // The operation receipt is kept after outbox cleanup; retries don't create new events.
  assert.equal((await value(worker.DB01,'SELECT cluster_db_plugin.resource_operation($1,$2,$3) AS v',[ids.DB01,tenant,created.operationId])).eventId,created.eventId);
 }finally{
  for(const c of all.reverse())await c.end();
  for(const name of made.reverse())await admin.query('DROP DATABASE '+name+' WITH (FORCE)');
  if(roleMade)await admin.query('DROP ROLE '+role);await admin.end();
 }
});
