import {neon} from '@neondatabase/serverless';

export function neonAdminParameterAdapter(connectionString,createClient=neon){
 const sql={read:'SELECT cluster_db_plugin.admin_parameters_read($1::uuid) AS value',
  write:'SELECT cluster_db_plugin.admin_parameters_write($1::uuid,$2::bigint,$3::jsonb) AS value'};
 const invoke=async(method,args,signal)=>{
  const rows=await createClient(connectionString).query(sql[method],args,{fetchOptions:{signal}});
  if(rows?.length!==1)throw Error('PARAMETER_STORAGE');
  return rows[0].value;
 };
 return {read:(args,signal)=>invoke('read',args,signal),write:(args,signal)=>invoke('write',args,signal)};
}

// HTTP adapter: only a fixed read-only query is exposed in S0. Transaction,
// write and server-side cancellation capabilities are deliberately unavailable.
export function neonHealthAdapter(connectionString, createClient = neon) {
  return Object.freeze({
    capabilities:Object.freeze({health:true,transaction:false,write:false,serverCancel:false,cancelSemantics:'client-abort-only'}),
    async health(signal) {
      const client = createClient(connectionString);
      const rows = await client.query('SELECT 1 AS healthy', [], {fetchOptions:{signal}});
      if (rows?.[0]?.healthy !== 1) throw Error('PROBE_INVALID_RESULT');
    },
    async identity(signal) {
      const client=createClient(connectionString);
      const rows=await client.query('SELECT cluster_id,node_id,instance_id::text,schema_version FROM cluster_db_plugin.identity()',[],{fetchOptions:{signal}});
      return rows?.length===1?rows[0]:null;
    },
    async backupOverview(instance,signal){
      const rows=await createClient(connectionString).query('SELECT cluster_db_plugin.backup_overview($1::uuid) AS snapshot',[instance],{fetchOptions:{signal}});
      return rows?.length===1?rows[0].snapshot:null;
    },
    async registry(expected,signal){
      const client=createClient(connectionString);
      const rows=await client.query(
        'SELECT CASE WHEN cluster_id=$1 AND node_id=$2 AND instance_id=$3::uuid AND schema_version=ANY($4::integer[]) THEN cluster_db_plugin.registry_snapshot() ELSE NULL END AS snapshot FROM cluster_db_plugin.identity()',
        ['DB02','DB02-01',expected.instance,expected.versions],{fetchOptions:{signal}});
      return rows?.length===1?rows[0].snapshot:null;
    }
  });
}

const SCHEDULER_SQL=Object.freeze({
  acquirePermit:'SELECT cluster_db_plugin.acquire_permit_v5($1::uuid,$2::text,$3::uuid,$4::uuid,$5::uuid,$6::text,$7::integer,$8::integer,$9::integer) AS value',
  renewPermit:'SELECT cluster_db_plugin.renew_permit($1::uuid,$2::uuid,$3::uuid,$4::bigint,$5::integer) AS value',
  releasePermit:'SELECT cluster_db_plugin.release_permit($1::uuid,$2::uuid,$3::uuid,$4::bigint,$5::text) AS value',
  reconcilePermit:'SELECT cluster_db_plugin.reconcile_permit($1::uuid,$2::uuid,$3::uuid,$4::bigint,$5::text) AS value',
  consumeRetryBudget:'SELECT cluster_db_plugin.consume_retry_budget($1::uuid,$2::text,$3::integer) AS value',
  poolStatus:'SELECT cluster_db_plugin.permit_pool_status($1::uuid,$2::text) AS value',
  enqueueJob:'SELECT cluster_db_plugin.enqueue_job($1::uuid,$2::text,$3::uuid,$4::text,$5::jsonb,$6::integer,$7::integer,$8::integer,$9::integer) AS value',
  claimJob:'SELECT cluster_db_plugin.claim_job($1::uuid,$2::text[],$3::uuid,$4::integer) AS value',
  checkpointJob:'SELECT cluster_db_plugin.checkpoint_job($1::uuid,$2::uuid,$3::uuid,$4::bigint,$5::bigint,$6::jsonb,$7::integer) AS value',
  completeJob:'SELECT cluster_db_plugin.complete_job($1::uuid,$2::uuid,$3::uuid,$4::bigint,$5::bigint,$6::jsonb) AS value',
  failJob:'SELECT cluster_db_plugin.fail_job($1::uuid,$2::uuid,$3::uuid,$4::bigint,$5::text,$6::integer,$7::boolean) AS value',
  cancelJob:'SELECT cluster_db_plugin.cancel_job($1::uuid,$2::uuid,$3::text) AS value',
  jobStatus:'SELECT cluster_db_plugin.job_status($1::uuid,$2::uuid) AS value'
});

// Narrow parameterized SQL adapter for DB02 v5 scheduler, permits, retry budget, and durable jobs.
// No arbitrary SQL is exposed. HTTP transport supports client abort only, not server-side cancel.
export function neonSchedulerAdapter(connectionString, createClient = neon) {
  const run=async(key,params,signal)=>{
    const rows=await createClient(connectionString).query(SCHEDULER_SQL[key],params,{fetchOptions:{signal}});
    if(rows?.length!==1||!Object.hasOwn(rows[0],'value'))throw Error('DB_PLUGIN_INVALID_PROVIDER_RESULT');
    return rows[0].value;
  };
  return Object.freeze({
    capabilities:Object.freeze({health:true,transaction:true,write:true,serverCancel:false,cancelSemantics:'client-abort-only'}),
    acquirePermit:(params,signal)=>run('acquirePermit',params,signal),
    renewPermit:(params,signal)=>run('renewPermit',params,signal),
    releasePermit:(params,signal)=>run('releasePermit',params,signal),
    reconcilePermit:(params,signal)=>run('reconcilePermit',params,signal),
    consumeRetryBudget:(params,signal)=>run('consumeRetryBudget',params,signal),
    poolStatus:(params,signal)=>run('poolStatus',params,signal),
    enqueueJob:(params,signal)=>run('enqueueJob',params,signal),
    claimJob:(params,signal)=>run('claimJob',params,signal),
    checkpointJob:(params,signal)=>run('checkpointJob',params,signal),
    completeJob:(params,signal)=>run('completeJob',params,signal),
    failJob:(params,signal)=>run('failJob',params,signal),
    cancelJob:(params,signal)=>run('cancelJob',params,signal),
    jobStatus:(params,signal)=>run('jobStatus',params,signal)
  });
}
