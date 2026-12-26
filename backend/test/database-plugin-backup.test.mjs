import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import test from 'node:test';
import {Client} from 'pg';
import {backupPlan,runDatabaseBackup,verifyDatabaseBackup} from '../scripts/database-plugin-backup.mjs';
import {provisionDatabase} from '../scripts/database-plugin-migrate.mjs';

const rpc=['backup_next(uuid,text,uuid,integer,text)','backup_begin(uuid,uuid,text,uuid,integer,text,text)',
 'backup_put(uuid,uuid,integer,bytea)','backup_info(uuid,uuid)','backup_chunk(uuid,uuid,integer)','backup_capture(uuid,uuid,integer,bytea)','backup_complete(uuid,uuid)'];
const endpoint=(cluster,role='worker')=>`postgresql://${role}:fixture@${cluster.toLowerCase()}.neon.tech/fixture?sslmode=verify-full`;

test('backup planning requires independent, confirmed, dedicated endpoints and an explicit key',()=>{
 const sourceId=randomUUID(),targetId=randomUUID();
 const config={DATABASE_PLUGIN_BACKUP_ENABLED:'1',DATABASE_PLUGIN_BACKUP_SOURCE:'DB01',O2_DATABASE_URL:endpoint('DB00'),
  DATABASE_URL_2:endpoint('DB01'),DATABASE_URL_3:endpoint('DB02'),DATABASE_URL_4:endpoint('DB03'),
  DATABASE_PLUGIN_ID_DB01:sourceId,DATABASE_PLUGIN_ID_DB03:targetId,DATABASE_PLUGIN_BACKUP_READER_URL:endpoint('DB01','reader'),
  DATABASE_PLUGIN_BACKUP_WRITER_URL:endpoint('DB03','backup'),DATABASE_PLUGIN_BACKUP_ID:randomUUID(),DATABASE_PLUGIN_BACKUP_KIND:'full',
  DATABASE_PLUGIN_BACKUP_KEY_ID:'test-v1',DATABASE_PLUGIN_BACKUP_KEY:'ab'.repeat(32),DATABASE_PLUGIN_BACKUP_BUDGET_MS:'30000',
  DATABASE_PLUGIN_BACKUP_CONFIRM:`DB01:${sourceId}:DB03:${targetId}`};
 assert.equal(backupPlan(config).sourceId,sourceId);
 assert.throws(()=>backupPlan({...config,DATABASE_PLUGIN_BACKUP_READER_URL:endpoint('DB00','reader')}),{safeCode:'BACKUP_ENDPOINT_MISMATCH'});
 assert.throws(()=>backupPlan({...config,DATABASE_PLUGIN_BACKUP_WRITER_URL:config.DATABASE_URL_4}),{safeCode:'BACKUP_ROLE_OR_TRANSPORT_INVALID'});
 assert.throws(()=>backupPlan({...config,DATABASE_PLUGIN_BACKUP_KEY_ID:undefined}),{safeCode:'BACKUP_INPUT_INVALID'});
 assert.throws(()=>backupPlan({...config,DATABASE_PLUGIN_BACKUP_ENABLED:'0'}),{safeCode:'BACKUP_NOT_CONFIGURED'});
});

test('PostgreSQL backup isolates snapshot, verifies encrypted full and delta chains, guards quota, ACL and retention',
 {skip:!process.env.O2_TEST_PG_URL},async()=>{
 const origin=process.env.O2_TEST_PG_URL,admin=new Client({connectionString:origin});await admin.connect();
 const suffix=randomUUID().replaceAll('-','').slice(0,20),worker='backup_runtime_'+suffix,operator='backup_operator_'+suffix;
 const dbs=[],clients=[];
 const open=async database=>{
  const url=new URL(origin);url.pathname='/'+database;
  const client=new Client({connectionString:url.toString()});await client.connect();clients.push(client);return client;
 };
 try{
  await admin.query('CREATE ROLE '+worker+' LOGIN');
  await admin.query('CREATE ROLE '+operator+' LOGIN');
  const nodes={};
  for(const cluster of ['DB01','DB02','DB03']){
   const database='backup_'+cluster.toLowerCase()+'_'+suffix;
   await admin.query('CREATE DATABASE '+database);dbs.push(database);
   const owner=await open(database),instance=randomUUID(),nodeId=cluster+'-01';
   const {rows:[identity]}=await owner.query('SELECT current_user AS username');
   await provisionDatabase(owner,{cluster,node:nodeId,database,instance,owner:identity.username,role:worker,budget:30000});
   await owner.query('GRANT USAGE ON SCHEMA cluster_db_plugin TO '+operator);
   await owner.query('GRANT EXECUTE ON FUNCTION cluster_db_plugin.identity() TO '+operator);
   const scoped=await open(database);
   await scoped.query('SET ROLE '+operator);
   nodes[cluster]={owner,scoped,instance,nodeId,database};
  }
  const first=nodes.DB01,second=nodes.DB02,storage=nodes.DB03;
  for(const [node,tables] of [[first,['resource_catalog','operation_ledger','outbox']],[second,['authority_state','state_operation_ledger','state_outbox']]]){
   await node.owner.query('GRANT SELECT ON '+tables.map(name=>'cluster_db_plugin.'+name).join(',')+' TO '+operator);
  }
  await storage.owner.query('GRANT EXECUTE ON FUNCTION '+rpc.map(name=>'cluster_db_plugin.'+name).join(',')+' TO '+operator);
  await storage.owner.query("INSERT INTO cluster_db_plugin.backup_policies(source,source_instance,max_bytes,max_chain,rpo_seconds,retention) VALUES ('DB01',$1,1000000,4,600,'0 seconds'),('DB02',$2,1000000,4,600,'0 seconds')",[first.instance,second.instance]);
  await assert.rejects(storage.scoped.query('SELECT * FROM cluster_db_plugin.backup_chunks'),{code:'42501'});
  await storage.owner.query('SET ROLE '+worker);
  try{await assert.rejects(storage.owner.query('SELECT cluster_db_plugin.backup_info($1,$2)',[storage.instance,randomUUID()]),{code:'42501'});}
  finally{await storage.owner.query('RESET ROLE');}
  const tenant=randomUUID(),a=randomUUID(),b=randomUUID(),state=randomUUID();
  const insert=(id,title)=>first.owner.query("INSERT INTO cluster_db_plugin.resource_catalog VALUES($1,$2,'note',$3,1,false)",[tenant,id,title]);
  await insert(a,'encrypted fixture title');
  await assert.rejects(first.scoped.query('DELETE FROM cluster_db_plugin.resource_catalog'),{code:'42501'});
  const key=randomBytes(32);
  const plan=(kind,node=first,cluster='DB01')=>({id:randomUUID(),entry:{id:cluster,nodeId:node.nodeId},sourceId:node.instance,targetId:storage.instance,
   kind,keyId:'test-v1',key,budget:30000,pageSize:1,chunkBytes:8192});
  const olderFull=plan('full');
  await runDatabaseBackup(first.scoped,storage.scoped,olderFull);
  const full=plan('full');
  let injected=false;
  const overlapping={query:async(sql,args)=>{
   if(!injected&&sql.includes('FROM cluster_db_plugin.resource_catalog')){injected=true;await insert(b,'late commit');}
   return first.scoped.query(sql,args);
  }};
  assert.equal((await runDatabaseBackup(overlapping,storage.scoped,full)).records,1);
  assert(injected);
  const {rows:[encrypted]}=await storage.owner.query('SELECT envelope FROM cluster_db_plugin.backup_chunks WHERE version=$1',[full.id]);
  assert(!encrypted.envelope.includes(Buffer.from('encrypted fixture title')));
  assert.equal((await verifyDatabaseBackup(storage.scoped,full)).records,1);
  await first.owner.query('DELETE FROM cluster_db_plugin.resource_catalog WHERE resource_id=$1',[a]);
  const incremental=plan('incremental');
  const inc=await runDatabaseBackup(first.scoped,storage.scoped,incremental);
  assert.equal(inc.parent,full.id);assert.equal(inc.records,2);
  assert.equal((await verifyDatabaseBackup(storage.scoped,incremental)).records,1);
  const differential=plan('differential');
  assert.equal((await runDatabaseBackup(first.scoped,storage.scoped,differential)).parent,full.id);
  assert.equal((await verifyDatabaseBackup(storage.scoped,differential)).records,1);
  assert.equal((await runDatabaseBackup(first.scoped,storage.scoped,plan('auto'))).status,'not_due');
  const interrupted=plan('incremental');
  let lostAck=false;
  const unstableStorage={query:async(sql,args)=>{
   const response=await storage.scoped.query(sql,args);
   if(sql==='COMMIT'&&!lostAck){lostAck=true;throw Error('fixture lost capture acknowledgement');}
   return response;
  }};
  await assert.rejects(runDatabaseBackup(first.scoped,unstableStorage,interrupted),/fixture lost capture acknowledgement/);
  await assert.rejects(verifyDatabaseBackup(storage.scoped,interrupted),{safeCode:'BACKUP_CHAIN_INVALID'});
  await assert.rejects(runDatabaseBackup(first.scoped,storage.scoped,plan('full')),{safeCode:'BACKUP_RESUME_REQUIRED'});
  assert.equal((await verifyDatabaseBackup(storage.scoped,{...interrupted,action:'resume'})).records,1);
  assert.equal((await verifyDatabaseBackup(storage.scoped,interrupted)).records,1);
  await assert.rejects(verifyDatabaseBackup(storage.scoped,{...differential,key:randomBytes(32)}),{safeCode:'BACKUP_INTEGRITY_FAILURE'});
  await assert.rejects(runDatabaseBackup(first.scoped,storage.scoped,{...plan('incremental'),keyId:'rotated'}),{safeCode:'BACKUP_FULL_REQUIRED'});
  await storage.owner.query("UPDATE cluster_db_plugin.backup_policies SET max_bytes=used_bytes WHERE source='DB01'");
  const rejected=plan('full');
  await assert.rejects(runDatabaseBackup(first.scoped,storage.scoped,rejected),{safeCode:'BACKUP_CAPACITY_EXCEEDED'});
  assert.equal((await storage.owner.query('SELECT count(*) FROM cluster_db_plugin.backup_versions WHERE id=$1',[rejected.id])).rows[0].count,'0');
  await second.owner.query("INSERT INTO cluster_db_plugin.authority_state VALUES($1,'task',$2,$2,NULL,'pending',1,clock_timestamp(),clock_timestamp()+interval '1 hour',clock_timestamp())",[tenant,state]);
  const db02Full=plan('full',second,'DB02');
  assert.equal((await runDatabaseBackup(second.scoped,storage.scoped,db02Full)).records,1);
  assert.equal((await verifyDatabaseBackup(storage.scoped,db02Full)).records,1);
  await storage.owner.query('SET ROLE '+worker);
  try{
   const {rows:[{value}]}=await storage.owner.query('SELECT cluster_db_plugin.backup_overview($1) AS value',[storage.instance]);
   assert.deepEqual(value.map(item=>[item.source,item.kind,item.pending]),[['DB01','incremental',false],['DB02','full',false]]);
   assert(!JSON.stringify(value).includes(first.instance));
   await assert.rejects(storage.owner.query('SELECT cluster_db_plugin.backup_overview($1)',[randomUUID()]),/BACKUP_TARGET_MISMATCH/);
   await assert.rejects(storage.owner.query('SELECT * FROM cluster_db_plugin.backup_chunks'),{code:'42501'});
  }finally{await storage.owner.query('RESET ROLE');}
  const {rows:[removed]}=await storage.owner.query("SELECT cluster_db_plugin.backup_prune($1,'DB01',10) AS result",[storage.instance]);
  assert.equal(removed.result,1);
  assert.equal((await verifyDatabaseBackup(storage.scoped,olderFull)).records,1);
  assert.equal((await verifyDatabaseBackup(storage.scoped,differential)).records,1);
  await storage.owner.query('UPDATE cluster_db_plugin.backup_chunks SET envelope=set_byte(envelope,28,get_byte(envelope,28)#1) WHERE version=$1 AND ordinal=0',[full.id]);
  await assert.rejects(verifyDatabaseBackup(storage.scoped,differential),{safeCode:'BACKUP_INTEGRITY_FAILURE'});
 }finally{
  await Promise.allSettled(clients.map(client=>client.end()));
  for(const db of dbs)await admin.query('DROP DATABASE '+db);
  await admin.query('DROP ROLE IF EXISTS '+worker+','+operator);
  await admin.end();
 }
});
