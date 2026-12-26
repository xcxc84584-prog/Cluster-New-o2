import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {provisionDatabase} from '../scripts/database-plugin-migrate.mjs';
import {neonSchedulerAdapter} from '../src/plugins/database/provider.mjs';
import {neonResourceAdapter} from '../src/plugins/database/data-plane.mjs';
import {createJobScheduler} from '../src/plugins/database/scheduler.mjs';

const stableUuid=key=>{
  const h=createHash('sha256').update(key).digest('hex');
  return h.slice(0,8)+'-'+h.slice(8,12)+'-8'+h.slice(13,16)+'-8'+h.slice(17,20)+'-'+h.slice(20,32);
};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('real PostgreSQL: worker lease takeover and transactional DB01 effects across lost DB02 checkpoint acknowledgement', {skip:!process.env.O2_TEST_PG_URL},async()=>{
  const origin=process.env.O2_TEST_PG_URL,admin=new Client({connectionString:origin});await admin.connect();
  const suffix=randomUUID().replaceAll('-',''),role='dbp_replay_'+suffix;
  const dbs=['dbp_replay_01_'+suffix,'dbp_replay_02_'+suffix],created=[],conns=[];
  const db01Id=randomUUID(),db02Id=randomUUID(),db03Id=randomUUID(),tenant=randomUUID(),targetOwner=randomUUID();
  const owner1=randomUUID(),owner2=randomUUID();
  const fixtureUrl=host=>'postgresql://worker:fixture-only@'+host+'.neon.tech/fixture';
  const env={O2_DATABASE_URL:fixtureUrl('ep-orig'),DATABASE_URL_2:fixtureUrl('ep-one'),DATABASE_URL_3:fixtureUrl('ep-two'),
    DATABASE_URL_4:fixtureUrl('ep-three'),DATABASE_PLUGIN_ID_DB01:db01Id,DATABASE_PLUGIN_ID_DB02:db02Id,DATABASE_PLUGIN_ID_DB03:db03Id};
  const open=async name=>{
    const u=new URL(origin);u.pathname='/'+name;
    const c=new Client({connectionString:u.toString()});await c.connect();conns.push(c);return c;
  };
  try{
    await admin.query('CREATE ROLE '+role+' LOGIN');
    for(const name of dbs){await admin.query('CREATE DATABASE '+name);created.push(name);}
    const db01=await open(dbs[0]),db02=await open(dbs[1]),owner=(await db02.query('SELECT current_user AS name')).rows[0].name;
    await provisionDatabase(db01,{cluster:'DB01',node:'DB01-01',instance:db01Id,database:dbs[0],owner,role,budget:30000});
    await provisionDatabase(db02,{cluster:'DB02',node:'DB02-01',instance:db02Id,database:dbs[1],owner,role,budget:30000});
    await db01.query("SELECT cluster_db_plugin.register_partition('database.resource',$1,60000)",[tenant]);
    const target1=await open(dbs[0]),target2=await open(dbs[0]),control1=await open(dbs[1]),control2=await open(dbs[1]);
    for(const client of [target1,target2,control1,control2])await client.query('SET ROLE '+role);
    const lease=(await target1.query("SELECT * FROM cluster_db_plugin.acquire_lease('database.resource',$1,1,$2,30000)",[tenant,targetOwner])).rows[0];

    const wrap=c=>()=>({query:async(sql,args)=>(await c.query(sql,args)).rows});
    // Two separate workers' DB02 and DB01 connections, restricted runtime role.
    for(const loss of ['BEFORE_COMMIT','AFTER_COMMIT']){
      const type='sync.'+loss.toLowerCase().replaceAll('_','-'),resource=randomUUID(),receipts=[],keys=[];
      const registerHandler=(client)=>async(job,{effectKey,checkpoint,signal})=>{
        // A committed checkpoint must not rerun an earlier logical step. If its
        // ACK was lost before commit, derive the SAME target operation ID.
        if(job.checkpoint?.stage==='target-committed')return;
        const key=effectKey('create-resource');keys.push(key);
        const operationId=stableUuid(key);
        const io=neonResourceAdapter('fixture',wrap(client));
        const receipt=await io.mutate([db01Id,tenant,'1',targetOwner,String(lease.token),operationId,
          'create',resource,null,'note','job replay fixture'],signal);
        assert.equal(receipt.resource.resourceId,resource);
        receipts.push(receipt);
        await checkpoint({stage:'target-committed',operationId});
      };
      const adapter1=neonSchedulerAdapter('fixture',wrap(control1));
      const lossyAdapter=()=>({...adapter1,checkpointJob:async(args,signal)=>{
        if(loss==='AFTER_COMMIT')await adapter1.checkpointJob(args,signal);
        // HTTP/client loss cannot establish whether checkpoint committed.
        throw Error('fixture checkpoint ACK lost');
      }});
      const first=createJobScheduler(env,{ownerId:owner1,adapter:lossyAdapter,handlers:{[type]:registerHandler(target1)}});
      const next=createJobScheduler(env,{ownerId:owner2,adapter:()=>neonSchedulerAdapter('fixture',wrap(control2)),handlers:{[type]:registerHandler(target2)}});
      const job=await first.enqueue({jobType:type,tenantId:tenant,idempotencyKey:randomUUID(),payload:{resource},maxAttempts:3,maxLeaseMs:500});
      const a=await first.runTick({jobTypes:[type],maxSteps:1,budgetMs:2000,leaseTtlMs:500});
      assert.equal(a.status,'unknown');assert.equal(a.retried,0);assert.equal(a.unknown,1);
      const awaiting=await first.status({jobId:job.jobId});
      assert.equal(awaiting.status,'RUNNING');assert.equal(awaiting.attempts,1);
      assert.equal(awaiting.checkpointVersion,loss==='AFTER_COMMIT'?'1':'0');
      // Wait for actual PostgreSQL authority time, never advance an arbitrary
      // local clock or mutate the lease in the fixture to manufacture recovery.
      const start=Date.now();
      while(!(await db02.query('SELECT lease_until<=clock_timestamp() AS expired FROM cluster_db_plugin.scheduler_jobs WHERE job_id=$1',[job.jobId])).rows[0].expired){
        assert.ok(Date.now()-start<2500,'fixture lease expiry exceeded bound');
        await delay(25);
      }
      const b=await next.runTick({jobTypes:[type],maxSteps:1,budgetMs:2000,leaseTtlMs:1000});
      assert.equal(b.status,'ok');assert.equal(b.completed,1);assert.equal(b.unknown,0);
      const completed=await next.status({jobId:job.jobId});
      assert.equal(completed.status,'COMPLETED');assert.equal(completed.attempts,2);
      assert.equal(completed.checkpointVersion,'1');
      const recoveredFirst=createJobScheduler(env,{ownerId:owner1,adapter:()=>adapter1});
      await assert.rejects(()=>recoveredFirst.checkpoint({jobId:job.jobId,token:awaiting.leaseToken,expectedVersion:awaiting.checkpointVersion,data:{stale:true}}),{code:'JOB_LEASE_REJECTED'});

      if(loss==='BEFORE_COMMIT'){
        assert.equal(receipts.length,2);assert.equal(keys[0],keys[1]);assert.deepEqual(receipts[0],receipts[1]);
      }else assert.equal(receipts.length,1);
      const operationId=receipts[0].operationId;
      const result=await db01.query(
        "SELECT (SELECT count(*) FROM cluster_db_plugin.resource_catalog WHERE tenant_id=$1 AND resource_id=$2)::int AS resources, "+
        "(SELECT count(*) FROM cluster_db_plugin.operation_ledger WHERE tenant_id=$1 AND operation_id=$3)::int AS receipts, "+
        "(SELECT count(*) FROM cluster_db_plugin.outbox WHERE tenant_id=$1 AND operation_id=$3)::int AS events",
        [tenant,resource,operationId]);
      assert.deepEqual(result.rows[0],{resources:1,receipts:1,events:1});
    }
  }finally{
    for(const c of conns)await c.end().catch(()=>{});
    for(const name of created)await admin.query('DROP DATABASE IF EXISTS '+name).catch(()=>{});
    await admin.query('DROP ROLE IF EXISTS '+role).catch(()=>{});await admin.end();
  }
});
