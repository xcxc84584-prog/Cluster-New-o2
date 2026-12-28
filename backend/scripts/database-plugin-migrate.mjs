import {Client} from 'pg';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {bootstrapRegistry,candidateConfiguration,candidateDefinition,endpointIdentity,expectedSchemaVersion} from '../src/plugins/database/registry.mjs';

const fail=code=>Object.assign(Error(code),{safeCode:code});
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLE=/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/;
const files=Object.freeze({
 DB01:['001-common.sql','002-authority.sql','003-data-plane.sql','004-sync-source.sql','005-candidate-data-identity.sql'],
 DB02:['001-common.sql','002-authority.sql','003-registry.sql','004-scheduler.sql','005-scheduler-safety.sql','006-state-authority.sql','007-sync.sql','008-node-registry.sql','009-node-lifecycle.sql','010-virtual-shards.sql','011-backup-schema-compat.sql','012-backup-overview-compat.sql','013-admin-parameters.sql','014-chat-ai-authority.sql','015-chat-ai-fence-and-terminal.sql','016-chat-dispatch-recovery.sql','017-three-pool-recovery.sql','018-admin-system.sql','019-db02-sharding-authority.sql','020-official-model-rates-seed.sql','021-shard-migration-guard.sql'],
 DB03:['001-common.sql','002-sync-journal.sql','003-candidate-journal-identity.sql','004-backup-store.sql','005-backup-overview.sql']
});
const runtimeRoutines=[
 'identity()',
 'acquire_lease(text,text,bigint,uuid,integer)',
 'renew_lease(text,text,bigint,uuid,bigint,integer)',
 'release_lease(text,text,bigint,uuid,bigint)',
 'registry_snapshot()'
];
const dataRoutines=[
 'resource_mutate(uuid,uuid,bigint,uuid,bigint,uuid,text,uuid,bigint,text,text)',
 'resource_read(uuid,uuid,bigint,uuid)',
 'resource_list(uuid,uuid,bigint,uuid,integer)',
 'resource_operation(uuid,uuid,uuid)'
];
const schedulerRoutines=[
 'acquire_permit(uuid,text,uuid,uuid,uuid,text,integer,integer,integer)',
 'acquire_permit_v5(uuid,text,uuid,uuid,uuid,text,integer,integer,integer)',
 'acquire_permit_v17(uuid,text,uuid,uuid,uuid,text,integer,integer,integer,boolean)',
 'execute_permit_v17(uuid,uuid,uuid,bigint,text,jsonb)',
 'transfer_three_pool(uuid,uuid,uuid,bigint,text)',
 'release_three_pool(uuid,uuid,uuid,bigint,text)',
 'sweep_three_pool(uuid)',
 'renew_permit(uuid,uuid,uuid,bigint,integer)',
 'release_permit(uuid,uuid,uuid,bigint,text)',
 'reconcile_permit(uuid,uuid,uuid,bigint,text)',
 'consume_retry_budget(uuid,text,integer)',
 'permit_pool_status(uuid,text)',
 'enqueue_job(uuid,text,uuid,text,jsonb,integer,integer,integer,integer)',
 'claim_job(uuid,text[],uuid,integer)',
 'checkpoint_job(uuid,uuid,uuid,bigint,bigint,jsonb,integer)',
 'complete_job(uuid,uuid,uuid,bigint,bigint,jsonb)',
 'fail_job(uuid,uuid,uuid,bigint,text,integer,boolean)',
 'cancel_job(uuid,uuid,text)',
 'job_status(uuid,uuid)'
];
const stateRoutines=[
 'state_read(uuid,uuid,bigint,text,uuid,uuid,uuid,bigint)',
 'state_mutate(uuid,uuid,bigint,uuid,bigint,uuid,text,uuid,text,bigint,uuid,uuid,text,timestamp with time zone,timestamp with time zone,uuid,uuid,bigint)',
 'state_operation(uuid,uuid,bigint,uuid,uuid,uuid,bigint)',
 'state_outbox_list(uuid,uuid,bigint,bigint,integer,uuid,uuid,bigint)'
];
const cacheRoutines=[
 'cache_claim_v6(uuid,uuid,text,bigint,integer)',
 'cache_publish_v6(uuid,uuid,text,bigint,uuid,jsonb,integer)',
 'cache_invalidate_v6(uuid,uuid,text,bigint)'
];
const indexRoutines=[
 'index_mapping(uuid,text,text)',
 'index_page(uuid,uuid,text,bigint,uuid,integer)',
 'index_apply(uuid,uuid,text,uuid,bigint,text,boolean)'
];
const syncSourceRoutines=[
 'sync_claim(uuid,text,uuid,integer,integer)',
 'sync_finish(uuid,text,uuid,uuid,uuid,text,integer,text)',
 'sync_status(uuid,text)'
];
const syncTargetRoutines=['sync_apply(uuid,jsonb)'];
const chatAiRoutines=[
 'chat_task_submit(uuid,uuid,uuid,text,text,text,jsonb,text,bigint)',
 'chat_task_claim(uuid,uuid,uuid,uuid,text,integer)',
 'chat_task_renew_lease(uuid,uuid,uuid,uuid,bigint,integer)',
 'chat_task_checkpoint(uuid,uuid,uuid,uuid,bigint,bigint,jsonb,text)',
 'chat_task_append_events(uuid,uuid,uuid,uuid,bigint,jsonb)',
 'chat_task_begin_round(uuid,uuid,uuid,uuid,bigint,integer,uuid,uuid,uuid,text,text,bigint,bigint,bigint,integer)',
 'chat_task_mark_submitted(uuid,uuid,uuid,uuid,bigint,integer,text)',
 'chat_task_finish_round(uuid,uuid,uuid,uuid,bigint,integer,text,jsonb,bigint,text)',
 'chat_task_finish_round_events(uuid,uuid,uuid,uuid,bigint,integer,text,jsonb,bigint,text,jsonb)',
 'chat_task_transition(uuid,uuid,uuid,uuid,bigint,text,text)',
 'chat_task_cancel(uuid,uuid,uuid)',
 'chat_task_read(uuid,uuid,uuid)',
 'chat_task_events(uuid,uuid,uuid,bigint,integer)',
 'chat_task_usage(uuid,uuid)',
 'chat_admin_system(uuid,text,jsonb)',
 'chat_task_sweep(uuid,bigint)',
 'chat_task_take_dispatches(uuid)',
 'chat_provider_metrics_record(uuid,text,boolean,integer,text)',
 'chat_provider_metrics_list(uuid)'
];
const db02ShardingRoutines=[
 'db02_shard_for_actor(uuid,integer)',
 'db02_topology_snapshot(uuid)',
 'db02_node_upsert(uuid,jsonb)',
 'db02_shard_set_local_authority(uuid,integer,bigint,boolean,boolean,text)',
 'db02_shard_export_snapshot(uuid,integer,uuid,integer)',
 'db02_shard_apply_snapshot(uuid,integer,bigint,jsonb)',
 'db02_shard_read_outbox(uuid,integer,bigint,integer)',
 'db02_shard_apply_outbox(uuid,integer,bigint,jsonb)',
 'db02_shard_verify_digest(uuid,integer)',
 'db02_shard_cleanup(uuid,integer,bigint)',
 'db02_migration_upsert(uuid,jsonb)',
 'db02_batch_job_record(uuid,jsonb)',
 'db02_batch_job_list(uuid,integer)',
 'chat_usage_bill_record(uuid,uuid,jsonb)',
 'chat_usage_bill_list(uuid,uuid,timestamp with time zone,timestamp with time zone,integer)'
];
const runtimeFor=cluster=>cluster==='DB03'?[...runtimeRoutines.slice(0,1),...syncTargetRoutines,'backup_overview(uuid)']:cluster==='DB01'?[...runtimeRoutines.slice(0,4),...dataRoutines,...syncSourceRoutines]:[...runtimeRoutines,...schedulerRoutines,...stateRoutines,...cacheRoutines,...indexRoutines,...syncSourceRoutines,...syncTargetRoutines,...chatAiRoutines,...db02ShardingRoutines,'resource_route(uuid,uuid)','admin_parameters_read(uuid)','admin_parameters_write(uuid,bigint,jsonb)'];
const quoted=identifier=>'"'+identifier.replaceAll('"','""')+'"';

export function migrationPlan(env) {
  const cluster=env.DATABASE_PLUGIN_TARGET, node=env.DATABASE_PLUGIN_TARGET_NODE;
  const candidate=node!==undefined&&node!==cluster+'-01';
  const entry=candidate?candidateDefinition(node):bootstrapRegistry(env).find(x=>x.id===cluster);
  const configured=candidate&&entry?candidateConfiguration(env,entry):null;
  const id=candidate?configured?.id:env['DATABASE_PLUGIN_ID_'+cluster],migrationUrl=env.DATABASE_PLUGIN_MIGRATION_URL;
  if(!entry||entry.id!==cluster||(candidate?!configured:entry.configuration!=='configured')||!endpointIdentity(env.O2_DATABASE_URL))throw fail('TARGET_NOT_ISOLATED');
  if(typeof id!=='string'||!UUID.test(id)||env.DATABASE_PLUGIN_CONFIRM!==(candidate?entry.nodeId:cluster)+':'+id)throw fail('TARGET_CONFIRMATION_REQUIRED');
  const identities=['DB01','DB02','DB03'].map(c=>env['DATABASE_PLUGIN_ID_'+c]).filter(Boolean);
  if(identities.some(v=>!UUID.test(v))||new Set(identities.map(v=>v.toLowerCase())).size!==identities.length)throw fail('IDENTITY_CONFLICT');
  const endpoint=endpointIdentity(migrationUrl);
  if(!endpoint||endpoint!==endpointIdentity(env[entry.binding])||endpoint===endpointIdentity(env.O2_DATABASE_URL))throw fail('TARGET_NOT_ISOLATED');
  const runtime=new URL(env[entry.binding]), migration=new URL(migrationUrl);
  // The provisioning connection must be a direct connection (not a transaction pooler)
  // and strictly verified TLS. Do not permit libpq options that can override startup policy.
  if(migration.hostname.includes('-pooler.')||migration.searchParams.get('sslmode')!=='verify-full'||
     [...migration.searchParams.keys()].some(k=>!['sslmode','channel_binding'].includes(k))||
     migration.searchParams.getAll('sslmode').length!==1)throw fail('MIGRATION_TRANSPORT_INVALID');
  const role=decodeURIComponent(runtime.username),owner=decodeURIComponent(migration.username),database=decodeURIComponent(migration.pathname.slice(1));
  if(!ROLE.test(role)||!ROLE.test(owner)||role===owner||env.DATABASE_PLUGIN_EXPECTED_DATABASE!==database)throw fail('TARGET_ROLE_OR_DATABASE_INVALID');
  const budget=Number(env.DATABASE_PLUGIN_MIGRATION_BUDGET_MS);
  // Explicit operator resource ceiling. The actual per-statement budget is the
  // remaining deadline, not a fixed operation timeout.
  if(!Number.isSafeInteger(budget)||budget<=0||budget>2147483647)throw fail('MIGRATION_BUDGET_REQUIRED');
  const shardRuntime=cluster==='DB02'&&env.DATABASE_PLUGIN_SHARD_RUNTIME==='1';
  return {cluster,node:entry.nodeId,instance:id.toLowerCase(),database,role,owner,budget,migrationUrl,...(shardRuntime?{shardRuntime:true}:{})};
}

async function migrationFiles(cluster) {
  const version=expectedSchemaVersion[cluster];
  if(!version||files[cluster]?.length!==version)throw fail('TARGET_NOT_ISOLATED');
  return Promise.all(files[cluster].map(async(file,i)=>{
    const sql=await readFile(new URL('../../database-plugin/migrations/'+file,import.meta.url),'utf8');
    return {version:i+1,sql,checksum:createHash('sha256').update(sql).digest('hex')};
  }));
}

// Exported for disposable PostgreSQL fixtures. The production CLI always calls
// migrationPlan first and opens only the validated explicit provisioning URL.
export async function provisionDatabase(client,plan,{now=Date.now,shardRuntime=false}={}) {
  const started=now(), migrations=await migrationFiles(plan.cluster);
  const candidate=candidateDefinition(plan.node);
  if(candidate&&candidate.id!==plan.cluster)throw fail('TARGET_IDENTITY_MISMATCH');
  const allowShardRuntime=plan.cluster==='DB02'&&(shardRuntime===true||plan.shardRuntime===true);
  const runtimeGrants=candidate&&!allowShardRuntime?['identity()']:runtimeFor(plan.cluster);
  const deadline=started+plan.budget;
  const remaining=()=>{const ms=Math.floor(deadline-now());if(ms<=0)throw fail('MIGRATION_DEADLINE');return ms;};
  const query=async(sql,args)=>{
    const ms=remaining();
    await client.query("SELECT set_config('statement_timeout',$1,true),set_config('lock_timeout',$1,true)",[String(ms)]);
    const result=await client.query(sql,args);
    remaining();return result.rows;
  };
  await client.query('BEGIN');
  try{
    await query("SELECT pg_advisory_xact_lock(hashtextextended('cluster-db-plugin:provision',0))");
    const [identity]=await query(`
      SELECT current_database() AS database,current_user AS owner,
       EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='cluster_db_plugin') AS installed,
       EXISTS(SELECT 1 FROM pg_namespace WHERE nspname IN ('cluster_o2','cluster_o2_google') OR left(nspname,11)='cluster_o2_') AS legacy,
       EXISTS(SELECT 1 FROM pg_namespace WHERE nspname NOT IN ('public','information_schema','cluster_db_plugin') AND left(nspname,3)<>'pg_') AS foreign_schema,
       EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f','S')) AS public_relations`);
    if(identity.database!==plan.database||identity.owner!==plan.owner||identity.legacy||identity.foreign_schema||identity.public_relations)throw fail('TARGET_NOT_EMPTY_OR_LEGACY');
    const [role]=await query(`
      SELECT r.rolname, r.rolcanlogin AND NOT(r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls)
       AND NOT EXISTS(SELECT 1 FROM pg_roles p WHERE (p.rolsuper OR p.rolcreaterole OR p.rolcreatedb OR p.rolbypassrls
         OR p.rolname IN ('pg_read_all_data','pg_write_all_data') OR p.rolname=current_user)
         AND pg_has_role(r.oid,p.oid,'MEMBER'))
       AND NOT has_database_privilege(r.oid,current_database(),'CREATE') AS restricted
      FROM pg_roles r WHERE r.rolname=$1`,[plan.role]);
    if(!role?.restricted)throw fail('RUNTIME_ROLE_NOT_RESTRICTED');
    if(identity.installed){
      const [existing]=await query('SELECT * FROM cluster_db_plugin.identity()');
      if(existing?.cluster_id!==plan.cluster||existing?.node_id!==plan.node||existing?.instance_id!==plan.instance)throw fail('TARGET_IDENTITY_MISMATCH');
    }else{
      await query(migrations[0].sql);
      if(!candidate)await query('INSERT INTO cluster_db_plugin.node_identity(cluster_id,node_id,instance_id) VALUES($1,$2,$3)',[plan.cluster,plan.node,plan.instance]);
      await query('INSERT INTO cluster_db_plugin.migrations(version,checksum) VALUES($1,$2)',[migrations[0].version,migrations[0].checksum]);
    }
    const ledger=await query('SELECT version,checksum FROM cluster_db_plugin.migrations ORDER BY version');
    if(!ledger.length||ledger.some((row,i)=>row.version!==i+1||migrations[i]?.checksum!==row.checksum))throw fail('MIGRATION_LEDGER_MISMATCH');
    for(const migration of migrations.slice(ledger.length)){
      await query(migration.sql);
      await query('INSERT INTO cluster_db_plugin.migrations(version,checksum) VALUES($1,$2)',[migration.version,migration.checksum]);
    }
    if(!identity.installed&&candidate){
      await query('INSERT INTO cluster_db_plugin.node_identity(cluster_id,node_id,instance_id) VALUES($1,$2,$3)',[plan.cluster,plan.node,plan.instance]);
    }
    // Explicit functions only; owner-only registration, fencing and assert_fence
    // are deliberately not granted to the runtime identity.
    await query('GRANT USAGE ON SCHEMA cluster_db_plugin TO '+quoted(plan.role));
    for(const signature of runtimeGrants)await query('GRANT EXECUTE ON FUNCTION cluster_db_plugin.'+signature+' TO '+quoted(plan.role));
    const [grants]=await query(`
      SELECT NOT has_schema_privilege($1,'cluster_db_plugin','CREATE')
       AND NOT EXISTS(SELECT 1 FROM pg_namespace n CROSS JOIN LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a
         WHERE n.nspname='cluster_db_plugin' AND a.grantee=0)
       AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
         CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
         WHERE n.nspname='cluster_db_plugin' AND a.grantee=0)
       AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='cluster_db_plugin'
         AND (has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         OR has_any_column_privilege($1,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS private_tables,
       NOT EXISTS(SELECT 1 FROM pg_proc f JOIN pg_namespace n ON n.oid=f.pronamespace WHERE n.nspname='cluster_db_plugin'
         AND has_function_privilege($1,f.oid,'EXECUTE')
         AND NOT ((f.proname||'('||replace(oidvectortypes(f.proargtypes),' ','')||')')=ANY($2::text[])))
       AND NOT EXISTS(SELECT 1 FROM pg_proc f JOIN pg_namespace n ON n.oid=f.pronamespace
         CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
         WHERE n.nspname='cluster_db_plugin' AND a.grantee=0) AS private_routines`,[plan.role,runtimeGrants.map(signature=>signature.replaceAll(" ",""))]);
    if(!grants.private_tables||!grants.private_routines)throw fail('RUNTIME_PRIVILEGE_CONFLICT');
    // Budget exhaustion/connection loss after COMMIT is an unknown outcome.
    // Re-run the exact same target/identity and verify the ledger, never
    // provision another node or silently fall back.
    remaining();
    await client.query('COMMIT');
    return {cluster:plan.cluster,node:plan.node,version:migrations.length,status:'committed'};
  }catch(error){
    try{await client.query('ROLLBACK')}catch{}
    throw error;
  }
}

async function main(){
  const plan=migrationPlan(process.env);
  const started=Date.now();
  const client=new Client({connectionString:plan.migrationUrl,connectionTimeoutMillis:plan.budget,
    query_timeout:plan.budget,statement_timeout:plan.budget});
  try{
    await client.connect();
    const budget=plan.budget-(Date.now()-started);
    if(budget<=0)throw fail('MIGRATION_DEADLINE');
    console.log(JSON.stringify(await provisionDatabase(client,{...plan,budget})));
  }finally{await client.end();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  main().catch(error=>{console.error(JSON.stringify({status:'not_verified',error:error.safeCode||'MIGRATION_FAILED_OR_OUTCOME_UNKNOWN'}));process.exitCode=1;});
}
