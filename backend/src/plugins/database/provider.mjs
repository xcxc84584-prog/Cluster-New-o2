import {neon} from '@neondatabase/serverless';

// Query-only adapter ports use this factory. Keep Neon transactions on their
// original client so admission, fencing, and rollback semantics are unchanged.
export function observedNeon(evidence,node,createClient=neon){
 return connectionString=>{
  const client=createClient(connectionString);
  return {query:(sql,params,options)=>evidence.observe(node,sql,params,()=>client.query(sql,params,options))};
 };
}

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
    async storage(signal){
      const rows=await createClient(connectionString).query(
        'SELECT pg_database_size(current_database())::text AS storage_bytes',[],{fetchOptions:{signal}});
      const value=rows?.[0]?.storage_bytes;
      return typeof value==='string'&&/^\d{1,19}$/.test(value)?value:null;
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
  acquirePermit:'SELECT cluster_db_plugin.acquire_permit_v17($1::uuid,$2::text,$3::uuid,$4::uuid,$5::uuid,$6::text,$7::integer,$8::integer,$9::integer,$10::boolean) AS value',
  executeFenced:'SELECT cluster_db_plugin.execute_permit_v17($1::uuid,$2::uuid,$3::uuid,$4::bigint,$5::text,$6::jsonb) AS value',
  transferPermit:'SELECT cluster_db_plugin.transfer_three_pool($1::uuid,$2::uuid,$3::uuid,$4::bigint,$5::text) AS value',
  sweepPermits:'SELECT cluster_db_plugin.sweep_three_pool($1::uuid) AS value',
  renewPermit:'SELECT cluster_db_plugin.renew_permit($1::uuid,$2::uuid,$3::uuid,$4::bigint,$5::integer) AS value',
  releasePermit:'SELECT cluster_db_plugin.release_three_pool($1::uuid,$2::uuid,$3::uuid,$4::bigint,$5::text) AS value',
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
    async executeFenced(params,signal,timeoutMs){
      if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>300000)throw Error('PERMIT_INPUT_INVALID');
      const client=createClient(connectionString);
      // One Neon HTTP transaction, two statements on the same backend. A
      // client abort is not proof of server termination; the PostgreSQL timeout
      // independently bounds lock waits and statement execution.
      if(typeof client.transaction!=='function'){
        // Only dependency-injected SQL fixtures may omit the Neon transaction API.
        if(createClient===neon)throw Error('DB_PLUGIN_INVALID_PROVIDER_RESULT');
        return run('executeFenced',params,signal);
      }
      const result=await client.transaction(tx=>[
        tx.query("SELECT set_config('statement_timeout',$1,true)",[String(timeoutMs)]),
        tx.query(SCHEDULER_SQL.executeFenced,params)
      ],{fetchOptions:{signal},isolationLevel:'ReadCommitted'});
      const rows=result?.[1];
      if(rows?.length!==1||!Object.hasOwn(rows[0],'value'))throw Error('DB_PLUGIN_INVALID_PROVIDER_RESULT');
      return rows[0].value;
    },
    transferPermit:(params,signal)=>run('transferPermit',params,signal),
    sweepPermits:(params,signal)=>run('sweepPermits',params,signal),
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

const CHAT_AI_SQL=Object.freeze({
  submitTask:'SELECT cluster_db_plugin.chat_task_submit($1::uuid,$2::uuid,$3::uuid,$4::text,$5::text,$6::text,$7::jsonb,$8::text,$9::bigint) AS value',
  claimTask:'SELECT cluster_db_plugin.chat_task_claim($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::text,$6::integer) AS value',
  renewLease:'SELECT cluster_db_plugin.chat_task_renew_lease($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::bigint,$6::integer) AS value',
  checkpointTask:'SELECT cluster_db_plugin.chat_task_checkpoint($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::bigint,$6::bigint,$7::jsonb,$8::text) AS value',
  appendEvents:'SELECT cluster_db_plugin.chat_task_append_events($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::bigint,$6::jsonb) AS value',
  beginRound:'SELECT cluster_db_plugin.chat_task_begin_round($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::bigint,$6::integer,$7::uuid,$8::uuid,$9::uuid,$10::text,$11::text,$12::bigint,$13::bigint,$14::bigint,$15::integer) AS value',
  markSubmitted:'SELECT cluster_db_plugin.chat_task_mark_submitted($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::bigint,$6::integer,$7::text) AS value',
  finishRound:'SELECT cluster_db_plugin.chat_task_finish_round($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::bigint,$6::integer,$7::text,$8::jsonb,$9::bigint,$10::text) AS value',
  finishRoundEvents:'SELECT cluster_db_plugin.chat_task_finish_round_events($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::bigint,$6::integer,$7::text,$8::jsonb,$9::bigint,$10::text,$11::jsonb) AS value',
  transitionTask:'SELECT cluster_db_plugin.chat_task_transition($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::bigint,$6::text,$7::text) AS value',
  cancelTask:'SELECT cluster_db_plugin.chat_task_cancel($1::uuid,$2::uuid,$3::uuid) AS value',
  readTask:'SELECT cluster_db_plugin.chat_task_read($1::uuid,$2::uuid,$3::uuid) AS value',
  readEvents:'SELECT cluster_db_plugin.chat_task_events($1::uuid,$2::uuid,$3::uuid,$4::bigint,$5::integer) AS value',
  adminSystem:'SELECT cluster_db_plugin.chat_admin_system($1::uuid,$2::text,$3::jsonb) AS value',
  readUsage:'SELECT cluster_db_plugin.chat_task_usage($1::uuid,$2::uuid) AS value',
  takeDispatches:'SELECT cluster_db_plugin.chat_task_take_dispatches($1::uuid) AS value',
  sweep:'SELECT cluster_db_plugin.chat_task_sweep($1::uuid,$2::bigint) AS value',
  recordProviderMetric:'SELECT cluster_db_plugin.chat_provider_metrics_record($1::uuid,$2::text,$3::boolean,$4::integer,$5::text) AS value',
  listProviderMetrics:'SELECT cluster_db_plugin.chat_provider_metrics_list($1::uuid) AS value'
});

// Narrow parameterized SQL adapter for DB02 v14 Chat/AI tasks, events, quota, and provider metrics.
export function neonChatAiAdapter(connectionString, createClient = neon) {
  const run=async(key,params,signal)=>{
    const rows=await createClient(connectionString).query(CHAT_AI_SQL[key],params,{fetchOptions:{signal}});
    if(rows?.length!==1||!Object.hasOwn(rows[0],'value'))throw Error('DB_PLUGIN_INVALID_PROVIDER_RESULT');
    return rows[0].value;
  };
  return Object.freeze({
    capabilities:Object.freeze({health:true,transaction:true,write:true,serverCancel:false,cancelSemantics:'client-abort-only'}),
    submitTask:(params,signal)=>run('submitTask',params,signal),
    claimTask:(params,signal)=>run('claimTask',params,signal),
    renewLease:(params,signal)=>run('renewLease',params,signal),
    checkpointTask:(params,signal)=>run('checkpointTask',params,signal),
    appendEvents:(params,signal)=>run('appendEvents',params,signal),
    beginRound:(params,signal)=>run('beginRound',params,signal),
    markSubmitted:(params,signal)=>run('markSubmitted',params,signal),
    finishRound:(params,signal)=>run('finishRound',params,signal),
    finishRoundEvents:(params,signal)=>run('finishRoundEvents',params,signal),
    transitionTask:(params,signal)=>run('transitionTask',params,signal),
    cancelTask:(params,signal)=>run('cancelTask',params,signal),
    readTask:(params,signal)=>run('readTask',params,signal),
    readEvents:(params,signal)=>run('readEvents',params,signal),
    adminSystem:(params,signal)=>run('adminSystem',params,signal),
    readUsage:(params,signal)=>run('readUsage',params,signal),
    takeDispatches:(params,signal)=>run('takeDispatches',params,signal),
    sweep:(params,signal)=>run('sweep',params,signal),
    recordProviderMetric:(params,signal)=>run('recordProviderMetric',params,signal),
    listProviderMetrics:(params,signal)=>run('listProviderMetrics',params,signal)
  });
}

const DB02_SHARD_SQL=Object.freeze({
  topologySnapshot:'SELECT cluster_db_plugin.db02_topology_snapshot($1::uuid) AS value',
  nodeUpsert:'SELECT cluster_db_plugin.db02_node_upsert($1::uuid,$2::jsonb) AS value',
  setLocalAuthority:'SELECT cluster_db_plugin.db02_shard_set_local_authority($1::uuid,$2::integer,$3::bigint,$4::boolean,$5::boolean,$6::text) AS value',
  exportSnapshot:'SELECT cluster_db_plugin.db02_shard_export_snapshot($1::uuid,$2::integer,$3::uuid,$4::integer) AS value',
  applySnapshot:'SELECT cluster_db_plugin.db02_shard_apply_snapshot($1::uuid,$2::integer,$3::bigint,$4::jsonb) AS value',
  readOutbox:'SELECT cluster_db_plugin.db02_shard_read_outbox($1::uuid,$2::integer,$3::bigint,$4::integer) AS value',
  applyOutbox:'SELECT cluster_db_plugin.db02_shard_apply_outbox($1::uuid,$2::integer,$3::bigint,$4::jsonb) AS value',
  verifyDigest:'SELECT cluster_db_plugin.db02_shard_verify_digest($1::uuid,$2::integer) AS value',
  cleanupShard:'SELECT cluster_db_plugin.db02_shard_cleanup($1::uuid,$2::integer,$3::bigint) AS value',
  migrationUpsert:'SELECT cluster_db_plugin.db02_migration_upsert($1::uuid,$2::jsonb) AS value',
  batchJobRecord:'SELECT cluster_db_plugin.db02_batch_job_record($1::uuid,$2::jsonb) AS value',
  batchJobList:'SELECT cluster_db_plugin.db02_batch_job_list($1::uuid,$2::integer) AS value',
  recordBill:'SELECT cluster_db_plugin.chat_usage_bill_record($1::uuid,$2::uuid,$3::jsonb) AS value',
  listBills:'SELECT cluster_db_plugin.chat_usage_bill_list($1::uuid,$2::uuid,$3::timestamptz,$4::timestamptz,$5::integer) AS value',
});

// Narrow parameterized SQL adapter for DB02 v19 virtual shards, migration, batch jobs, and bills.
export function neonDb02ShardAdapter(connectionString, createClient = neon, { expectedEpoch = null } = {}) {
  const run=async(key,params,signal)=>{
    const client=createClient(connectionString);
    if(expectedEpoch&&typeof client.transaction==='function'){
      const res=await client.transaction(tx=>[
        tx.query("SELECT set_config('cluster_db02.expected_epoch',$1,true)",[String(expectedEpoch)]),
        tx.query(DB02_SHARD_SQL[key],params),
      ],{fetchOptions:{signal},isolationLevel:'ReadCommitted'});
      const rows=res?.[1];
      if(rows?.length!==1||!Object.hasOwn(rows[0],'value'))throw Error('DB_PLUGIN_INVALID_PROVIDER_RESULT');
      return rows[0].value;
    }
    const rows=await client.query(DB02_SHARD_SQL[key],params,{fetchOptions:{signal}});
    if(rows?.length!==1||!Object.hasOwn(rows[0],'value'))throw Error('DB_PLUGIN_INVALID_PROVIDER_RESULT');
    return rows[0].value;
  };
  return Object.freeze(Object.fromEntries(Object.keys(DB02_SHARD_SQL).map(k=>[k,(params,signal)=>run(k,params,signal)])));
}

export function neonFencedChatAiAdapter(connectionString, expectedEpoch, createClient = neon) {
  const run=async(key,params,signal)=>{
    const client=createClient(connectionString);
    if(expectedEpoch&&typeof client.transaction==='function'){
      const res=await client.transaction(tx=>[
        tx.query("SELECT set_config('cluster_db02.expected_epoch',$1,true)",[String(expectedEpoch)]),
        tx.query(CHAT_AI_SQL[key],params),
      ],{fetchOptions:{signal},isolationLevel:'ReadCommitted'});
      const rows=res?.[1];
      if(rows?.length!==1||!Object.hasOwn(rows[0],'value'))throw Error('DB_PLUGIN_INVALID_PROVIDER_RESULT');
      return rows[0].value;
    }
    const rows=await client.query(CHAT_AI_SQL[key],params,{fetchOptions:{signal}});
    if(rows?.length!==1||!Object.hasOwn(rows[0],'value'))throw Error('DB_PLUGIN_INVALID_PROVIDER_RESULT');
    return rows[0].value;
  };
  return Object.freeze(Object.fromEntries(Object.keys(CHAT_AI_SQL).map(k=>[k,(params,signal)=>run(k,params,signal)])));
}
