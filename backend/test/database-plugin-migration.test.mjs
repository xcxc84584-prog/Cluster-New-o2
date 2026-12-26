import test from 'node:test';
import assert from 'node:assert/strict';
import {Client} from 'pg';
import {migrationPlan,provisionDatabase} from '../scripts/database-plugin-migrate.mjs';
import {applyCandidateLifecycle} from '../scripts/database-plugin-node-lifecycle.mjs';

const id='11111111-1111-4111-8111-111111111111',worker='22222222-2222-4222-8222-222222222222',other='33333333-3333-4333-8333-333333333333';
const url=(endpoint,role='worker')=>'postgresql://'+role+':fixture@'+endpoint+'.neon.tech/test?sslmode=verify-full';
const environment=()=>({O2_DATABASE_URL:url('ep-main'),DATABASE_URL_2:url('ep-data-pooler'),DATABASE_URL_3:url('ep-state'),
 DATABASE_URL_4:url('ep-backup'),DATABASE_PLUGIN_TARGET:'DB01',DATABASE_PLUGIN_ID_DB01:id,
 DATABASE_PLUGIN_CONFIRM:'DB01:'+id,DATABASE_PLUGIN_EXPECTED_DATABASE:'test',DATABASE_PLUGIN_MIGRATION_URL:url('ep-data','owner'),
 DATABASE_PLUGIN_MIGRATION_BUDGET_MS:'30000'});

test('migration plan is explicit, separate runtime role and direct TLS owner connection; never DB00 or another cluster',()=>{
 const e=environment(),plan=migrationPlan(e);
 assert.equal(plan.cluster,'DB01');assert.equal(plan.owner,'owner');assert.equal(plan.role,'worker');assert.equal(plan.instance,id);
 for(const change of [
  {DATABASE_PLUGIN_TARGET:'DB00'},{O2_DATABASE_URL:url('ep-data')},{DATABASE_URL_3:url('ep-data')},
  {DATABASE_PLUGIN_CONFIRM:''},{DATABASE_PLUGIN_ID_DB02:id},{DATABASE_PLUGIN_EXPECTED_DATABASE:'wrong'},
  {DATABASE_PLUGIN_MIGRATION_URL:url('ep-state','owner')},{DATABASE_PLUGIN_MIGRATION_URL:url('ep-data','worker')},
  {DATABASE_PLUGIN_MIGRATION_URL:url('ep-data-pooler','owner')},{DATABASE_PLUGIN_MIGRATION_URL:url('ep-data','owner')+'&options=-c%20search_path%3Dpublic'},
  {DATABASE_PLUGIN_MIGRATION_URL:url('ep-data','owner').replace('verify-full','require')},{DATABASE_PLUGIN_MIGRATION_BUDGET_MS:'0'}
 ])assert.throws(()=>migrationPlan({...e,...change}),error=>!!error.safeCode&&!error.message.includes('fixture'));
 const candidate={...e,DATABASE_PLUGIN_TARGET_NODE:'DB01-02',DATABASE_URL_2_NODE_02:url('ep-candidate'),
  DATABASE_PLUGIN_ID_DB01_NODE_02:other,DATABASE_PLUGIN_CONFIRM:'DB01-02:'+other,DATABASE_PLUGIN_MIGRATION_URL:url('ep-candidate','owner')};
 assert.equal(migrationPlan(candidate).node,'DB01-02');
 assert.throws(()=>migrationPlan({...candidate,DATABASE_URL_2_NODE_02:e.DATABASE_URL_2}),{safeCode:'TARGET_NOT_ISOLATED'});
 assert.throws(()=>migrationPlan({...candidate,DATABASE_PLUGIN_ID_DB01_NODE_02:id}),{safeCode:'TARGET_NOT_ISOLATED'});
});

async function exercise(client,plan){
 const q=async(sql,args)=> (await client.query(sql,args)).rows;
 const first=await provisionDatabase(client,plan);
 const second=await provisionDatabase(client,plan);
 assert.deepEqual(first,second);
 const identity=(await q('SELECT * FROM cluster_db_plugin.identity()'))[0];
 assert.equal(identity.cluster_id,plan.cluster);assert.equal(identity.instance_id,plan.instance);
 assert.equal(Number(identity.schema_version),first.version);
 await assert.rejects(provisionDatabase(client,{...plan,instance:other}),{safeCode:'TARGET_IDENTITY_MISMATCH'});
 if(plan.cluster==='DB03'){
   assert.equal((await q("SELECT to_regclass('cluster_db_plugin.partition_authority') AS t"))[0].t,null);
   assert.equal((await q("SELECT to_regclass('cluster_db_plugin.registry_nodes') AS t"))[0].t,null);
   return;
 }
 if(plan.cluster==='DB02'){
   assert.equal(Number((await q("SELECT cluster_db_plugin.register_node(0,'DB02',$1) AS v",[plan.instance]))[0].v),1);
   await assert.rejects(q("SELECT cluster_db_plugin.register_node(0,'DB01',$1)",[other]),/REGISTRY_VERSION_CONFLICT/);
   await assert.rejects(q("SELECT cluster_db_plugin.register_node(1,'DB02',$1)",[other]),/REGISTRY_IDENTITY_MISMATCH/);
   assert.equal(Number((await q("SELECT cluster_db_plugin.register_node(1,'DB01',$1) AS v",[other]))[0].v),2);
   const registry=(await q('SELECT cluster_db_plugin.registry_snapshot() AS v'))[0].v;
   assert.equal(registry.version,'2');assert.equal(registry.nodes.length,2);
   const readParameters=()=>q('SELECT cluster_db_plugin.admin_parameters_read($1) AS state',[plan.instance]).then(rows=>rows[0].state);
   const writeParameters=(revision,values)=>q('SELECT cluster_db_plugin.admin_parameters_write($1,$2,$3) AS revision',[plan.instance,revision,JSON.stringify(values)]).then(rows=>rows[0].revision);
   await q('SET ROLE "'+plan.role+'"');
   try{
     assert.deepEqual(await readParameters(),{revision:'0',values:{}});
     assert.equal(await writeParameters('0',{sample:{value:1}}),'1');
     assert.equal(await writeParameters('0',{sample:{value:2}}),null);
     assert.deepEqual(await readParameters(),{revision:'1',values:{sample:{value:1}}});
     await assert.rejects(q('SELECT * FROM cluster_db_plugin.admin_parameter_snapshot'),{code:'42501'});
   }finally{await q('RESET ROLE');}
   const candidate=crypto.randomUUID();
   const configure=(version,node,instance,lifecycle)=>q('SELECT cluster_db_plugin.configure_candidate($1,$2,$3,$4)::text AS v',[version,node,instance,lifecycle]);
   await assert.rejects(configure(2,'DB02-01',candidate,'REGISTERED'),/REGISTRY_INVALID_NODE/);
   await assert.rejects(configure(2,'DB01-02',plan.instance,'REGISTERED'),/REGISTRY_IDENTITY_CONFLICT/);
   await assert.rejects(configure(2,'DB01-02',candidate,'VALIDATING'),/REGISTRY_INVALID_TRANSITION/);
   assert.equal((await configure(2,'DB01-02',candidate,'REGISTERED'))[0].v,'3');
   await assert.rejects(configure(2,'DB01-03',crypto.randomUUID(),'REGISTERED'),/REGISTRY_VERSION_CONFLICT/);
   await assert.rejects(q("SELECT cluster_db_plugin.register_node(3,'DB03',$1)",[candidate]),/REGISTRY_IDENTITY_CONFLICT/);
   assert.equal((await configure(3,'DB01-02',candidate,'VALIDATING'))[0].v,'4');
   await assert.rejects(configure(4,'DB01-02',crypto.randomUUID(),'REGISTERED'),/REGISTRY_INVALID_TRANSITION/);
   await assert.rejects(configure(4,'DB01-02',candidate,'READY'),/REGISTRY_INVALID_NODE/);
   assert.equal((await configure(4,'DB01-02',candidate,'REGISTERED'))[0].v,'5');
   await q('SET ROLE "'+plan.role+'"');
   try {
     await assert.rejects(q('SELECT * FROM cluster_db_plugin.registry_candidates'),{code:'42501'});
     await assert.rejects(configure(5,'DB01-02',candidate,'REGISTERED'),{code:'42501'});
     const {nodes,candidates}=(await q('SELECT cluster_db_plugin.registry_snapshot() AS v'))[0].v;
     assert.deepEqual(nodes,registry.nodes);
     assert.deepEqual(candidates,[{cluster:'DB01',node:'DB01-02',binding:'DATABASE_URL_2_NODE_02',instance:candidate,version:'5',lifecycle:'REGISTERED'}]);
   } finally { await q('RESET ROLE'); }
   const transition=(revision,state,schema=null)=>q('SELECT cluster_db_plugin.transition_candidate($1,$2,$3,$4,$5)::text AS v',[revision,'DB01-02',candidate,state,schema]);
   assert.equal((await configure(5,'DB01-02',candidate,'VALIDATING'))[0].v,'6');
   await assert.rejects(transition(5,'READY',5),/REGISTRY_VERSION_CONFLICT/);
   await assert.rejects(transition(6,'READY',4),/REGISTRY_VALIDATION_REQUIRED/);
   assert.equal((await transition(6,'READY',5))[0].v,'7');
   await assert.rejects(configure(7,'DB01-02',candidate,'REGISTERED'),/REGISTRY_INVALID_TRANSITION/);
   await q("INSERT INTO cluster_db_plugin.sync_sources VALUES ('DB01',$1)",[candidate]);
   assert.equal((await transition(7,'DRAINING'))[0].v,'8');
   await assert.rejects(transition(8,'DISABLED'),/REGISTRY_NODE_OWNS_DATA/);
   await assert.rejects(transition(8,'READY'),/REGISTRY_VALIDATION_REQUIRED/);
   assert.equal((await transition(8,'READY',5))[0].v,'9');
   assert.equal((await transition(9,'DRAINING'))[0].v,'10');
   await q("DELETE FROM cluster_db_plugin.sync_sources WHERE source='DB01'");
   assert.equal((await transition(10,'DISABLED'))[0].v,'11');
   await assert.rejects(q("INSERT INTO cluster_db_plugin.sync_sources VALUES ('DB01',$1)",[candidate]),/REGISTRY_NODE_NOT_READY/);
   const audit=await q('SELECT previous_state,next_state FROM cluster_db_plugin.registry_lifecycle_events ORDER BY version');
   assert.deepEqual(audit.map(row=>row.next_state),['READY','DRAINING','READY','DRAINING','DISABLED']);
   const publish=(version,ends)=>q('SELECT cluster_db_plugin.publish_resource_routes($1,$2)::text AS v',[version,ends]);
   await assert.rejects(publish(0,[32768,32768,65536]),/ROUTE_MAP_INVALID/);
   assert.equal((await publish(0,[65536]))[0].v,'1');
   await assert.rejects(publish(0,[32768,65536]),/ROUTE_VERSION_CONFLICT/);
   await q('SET ROLE "'+plan.role+'"');
   const route=()=>q('SELECT cluster_db_plugin.resource_route($1,$2) AS v',[plan.instance,worker]).then(rows=>rows[0].v);
   let initial;
   try{
     initial=await route();assert.equal(initial.version,'1');assert.equal(initial.instance,other);
     assert.equal(initial.node,'DB01-01');
     await assert.rejects(publish(1,[32768,65536]),{code:'42501'});
   }finally{await q('RESET ROLE');}
   assert.equal((await publish(1,[32768,65536]))[0].v,'2');
   const updated=await route();
   assert.equal(updated.hash,initial.hash);assert.equal(updated.version,'2');
   assert.equal(updated.node,initial.node);assert.equal(updated.upper-updated.lower,32768);
 }
 await q("SELECT cluster_db_plugin.register_partition('fixture','a',60000)");
 await q('SET ROLE "'+plan.role+'"');
 try{
   await assert.rejects(q('SELECT * FROM cluster_db_plugin.partition_authority'),{code:'42501'});
   await assert.rejects(q("SELECT cluster_db_plugin.register_partition('fixture','b',60000)"),{code:'42501'});
   const lease=(await q("SELECT * FROM cluster_db_plugin.acquire_lease('fixture','a',1,$1,30000)",[worker]))[0];
   assert.equal(Number(lease.token),1);
   await assert.rejects(q("SELECT * FROM cluster_db_plugin.acquire_lease('fixture','a',1,$1,30000)",[other]),/LEASE_REJECTED/);
   await assert.rejects(q("SELECT cluster_db_plugin.renew_lease('fixture','a',1,$1,1,60001)",[worker]),/LEASE_REJECTED/);
   await assert.rejects(q("SELECT cluster_db_plugin.assert_fence('fixture','a',1,$1,1)",[worker]),{code:'42501'});
   assert.equal((await q("SELECT cluster_db_plugin.release_lease('fixture','a',1,$1,1) AS ok",[other]))[0].ok,false);
   assert.equal((await q("SELECT cluster_db_plugin.release_lease('fixture','a',1,$1,1) AS ok",[worker]))[0].ok,true);
   const next=(await q("SELECT * FROM cluster_db_plugin.acquire_lease('fixture','a',1,$1,30000)",[other]))[0];
   assert.equal(Number(next.token),2);
   await assert.rejects(q("SELECT cluster_db_plugin.renew_lease('fixture','a',1,$1,1,30000)",[worker]),/LEASE_REJECTED/);
 }finally{await q('RESET ROLE');}
 await assert.rejects(q("SELECT cluster_db_plugin.assert_fence('fixture','a',1,$1,1)",[worker]),/FENCE_REJECTED/);
 await q("SELECT cluster_db_plugin.assert_fence('fixture','a',1,$1,2)",[other]);
 assert.equal(Number((await q("SELECT cluster_db_plugin.fence_partition('fixture','a',1) AS v"))[0].v),2);
 await assert.rejects(q("SELECT cluster_db_plugin.assert_fence('fixture','a',1,$1,2)",[other]),/FENCE_REJECTED/);
 await assert.rejects(q("SELECT * FROM cluster_db_plugin.acquire_lease('fixture','a',2,$1,1000)",[worker]),/LEASE_REJECTED/);
}

test('real PostgreSQL: role-specific migrations, identity, CAS, scoped privileges, transaction lock and legacy guard',
 {skip:!process.env.O2_TEST_PG_URL},async()=>{
 const origin=process.env.O2_TEST_PG_URL,admin=new Client({connectionString:origin});
 await admin.connect();
 const suffix=crypto.randomUUID().replaceAll('-',''),role='dbp_worker_'+suffix,created=[];
 try{
   await admin.query('CREATE ROLE '+role+' LOGIN');
   for(const cluster of ['DB01','DB02','DB03']){
     const database='dbp_'+cluster.toLowerCase()+'_'+suffix;await admin.query('CREATE DATABASE '+database);created.push(database);
     const connection=new URL(origin);connection.pathname='/'+database;
     const client=new Client({connectionString:connection.toString()});await client.connect();
     const {rows:[owner]}=await client.query('SELECT current_user AS owner');
     const plan={cluster,node:cluster+'-01',instance:crypto.randomUUID(),database,owner:owner.owner,role,budget:30000};
     try{
       if(cluster==='DB01'){
         await client.query('CREATE SCHEMA cluster_o2_log');
         await assert.rejects(provisionDatabase(client,plan),{safeCode:'TARGET_NOT_EMPTY_OR_LEGACY'});
         assert.equal((await client.query("SELECT to_regnamespace('cluster_db_plugin') AS n")).rows[0].n,null);
         await client.query('DROP SCHEMA cluster_o2_log');
       }
       await exercise(client,plan);
       if(cluster==='DB01'){
         const concurrent=new Client({connectionString:connection.toString()});await concurrent.connect();
         try{
           await client.query("SELECT cluster_db_plugin.register_partition('fixture','lock',60000)");
           const lease=(await client.query("SELECT * FROM cluster_db_plugin.acquire_lease('fixture','lock',1,$1,30000)",[worker])).rows[0];
           await client.query('BEGIN');
           await client.query("SELECT cluster_db_plugin.assert_fence('fixture','lock',1,$1,$2)",[worker,lease.token]);
           let fenced=false;
           const pending=concurrent.query("SELECT cluster_db_plugin.fence_partition('fixture','lock',1)").then(r=>{fenced=true;return r;});
           await new Promise(r=>setTimeout(r,50));assert.equal(fenced,false);
           await client.query('COMMIT');await pending;assert.equal(fenced,true);
           await assert.rejects(client.query("SELECT cluster_db_plugin.assert_fence('fixture','lock',1,$1,$2)",[worker,lease.token]),/FENCE_REJECTED/);
         }finally{await client.query('ROLLBACK').catch(()=>{});await concurrent.end();}
       }
     }finally{await client.end();}
     const candidateDb=database+'_candidate';
     await admin.query('CREATE DATABASE '+candidateDb);created.push(candidateDb);
     connection.pathname='/'+candidateDb;
     const candidate=new Client({connectionString:connection.toString()});await candidate.connect();
     try{
       const candidatePlan={...plan,database:candidateDb,node:cluster+'-02',instance:crypto.randomUUID()};
       await provisionDatabase(candidate,candidatePlan);
       await provisionDatabase(candidate,candidatePlan);
       await candidate.query('SET ROLE "'+role+'"');
       const identity=(await candidate.query('SELECT * FROM cluster_db_plugin.identity()')).rows[0];
       assert.equal(identity.node_id,candidatePlan.node);
       assert.equal(identity.instance_id,candidatePlan.instance);
       if(cluster==='DB01')await assert.rejects(candidate.query('SELECT cluster_db_plugin.resource_operation($1,$1,$1)',[identity.instance_id]),{code:'42501'});
       if(cluster==='DB02')await assert.rejects(candidate.query('SELECT cluster_db_plugin.registry_snapshot()'),{code:'42501'});
       if(cluster==='DB03')await assert.rejects(candidate.query('SELECT cluster_db_plugin.sync_apply($1,$2)',[identity.instance_id,{}]),{code:'42501'});
       if(cluster==='DB02'){
         const control=new Client({connectionString:new URL('/'+database,origin).toString()});
         await control.connect();
         try{
           await control.query("SELECT cluster_db_plugin.configure_candidate(11,'DB02-02',$1,'REGISTERED')",[identity.instance_id]);
           await control.query("SELECT cluster_db_plugin.configure_candidate(12,'DB02-02',$1,'VALIDATING')",[identity.instance_id]);
           const transition={control:plan,node:{id:cluster,nodeId:identity.node_id},target:{id:identity.instance_id},
            candidateDatabase:candidateDb,revision:'13',next:'READY'};
           await assert.rejects(applyCandidateLifecycle(control,candidate,{...transition,candidateDatabase:database}),{safeCode:'LIFECYCLE_CANDIDATE_NOT_VERIFIED'});
           assert.deepEqual(await applyCandidateLifecycle(control,candidate,transition),{node:'DB02-02',lifecycle:'READY',revision:'14'});
         }finally{await control.end();}
       }
     }finally{await candidate.end();}
   }
 }finally{
   for(const database of created)await admin.query('DROP DATABASE '+database);
   await admin.query('DROP ROLE IF EXISTS '+role);await admin.end();
 }
});

// Optional embedded engine for local SQL validation (not a committed dependency).
test('embedded PostgreSQL engine: three schema variants and sequential authority checks',
 {skip:!process.env.DATABASE_PLUGIN_TEST_PGLITE_MODULE},async()=>{
 const {PGlite}=await import(process.env.DATABASE_PLUGIN_TEST_PGLITE_MODULE);
 for(const cluster of ['DB01','DB02','DB03']){
   const db=new PGlite();
   const client={query:async(sql,args)=>{
     if(!args&&/(?:CREATE (?:SCHEMA|TABLE|OR REPLACE FUNCTION)|ALTER TABLE) cluster_db_plugin/.test(sql)){await db.exec(sql);return {rows:[]};}
     return db.query(sql,args);
   }};
   try{
     await db.exec('CREATE ROLE plugin_worker LOGIN');
     const {rows:[r]}=await db.query('SELECT current_database() AS database,current_user AS owner');
     await exercise(client,{...r,cluster,node:cluster+'-01',instance:crypto.randomUUID(),role:'plugin_worker',budget:30000});
   }finally{await db.close();}
 }
});
