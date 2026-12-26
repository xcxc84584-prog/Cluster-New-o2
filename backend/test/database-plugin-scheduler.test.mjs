import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {Client} from 'pg';
import {makeWorker} from '../src/index.mjs';
import {provisionDatabase} from '../scripts/database-plugin-migrate.mjs';
import {neonSchedulerAdapter} from '../src/plugins/database/provider.mjs';
import {deriveExecutionPolicy,classifyExecutionError,createAdaptiveController} from '../src/plugins/database/adaptive.mjs';
import {createFairQueue,createAdaptiveBatcher,createPermitCoordinator,createJobScheduler} from '../src/plugins/database/scheduler.mjs';
import {createDatabaseDataPlane,neonResourceAdapter} from '../src/plugins/database/data-plane.mjs';
import {createDatabasePlugin} from '../src/plugins/database/index.mjs';

const id=()=>crypto.randomUUID();
const url=(host,db='fixture')=>`postgresql://worker:not-real-secret@${host}.neon.tech/${db}?sslmode=verify-full`;
const db01Id='11111111-1111-4111-8111-111111111111';
const db02Id='22222222-2222-4222-8222-222222222222';
const db03Id='33333333-3333-4333-8333-333333333333';
const tenantA='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const tenantB='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ownerA='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ownerB='dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const baseEnv=()=>({
  O2_ENABLED:'1',
  O2_ORIGIN:'https://worker.test',
  O2_FLOW_KEY:'a1'.repeat(32),
  O2_GOOGLE_CLIENT_ID:'fixture.apps.googleusercontent.com',
  O2_GOOGLE_CLIENT_SECRET:'fixture-only',
  O2_DATABASE_URL:url('ep-main'),
  DATABASE_URL_2:url('ep-data'),
  DATABASE_URL_3:url('ep-state'),
  DATABASE_URL_4:url('ep-backup'),
  DATABASE_PLUGIN_ID_DB01:db01Id,
  DATABASE_PLUGIN_ID_DB02:db02Id,
  DATABASE_PLUGIN_ID_DB03:db03Id,
  DATABASE_PLUGIN_DATA_ENABLED:'1',
  DATABASE_PLUGIN_SCHEDULER_ENABLED:'1',
  DATABASE_PLUGIN_OPERATION_BUDGET_MS:'5000'
});

const readReq=(resourceId,extra={})=>({
  version:1,requestId:id(),traceId:id(),operation:'resource.read',
  deadlineAt:Date.now()+4000,input:{resourceId},...extra
});
const createReq=(resourceId,operationId=id(),title='item',extra={})=>({
  version:1,requestId:id(),traceId:id(),operation:'resource.create',operationId,
  deadlineAt:Date.now()+4000,input:{resourceId,kind:'note',title},...extra
});
const authCtx=(overrides={})=>({
  tenantId:tenantA,epoch:'1',leaseOwner:ownerA,leaseToken:'1',
  deadlineAt:Date.now()+4000,...overrides
});

test('adaptive controller separates Policy, Learned Profile, and Runtime with cold/stale fallback and AIMD damping',()=>{
  let t=1000;
  const policy=deriveExecutionPolicy({
    DATABASE_PLUGIN_OPERATION_BUDGET_MS:'4000',
    DATABASE_PLUGIN_MAX_CONCURRENCY:'8',
    DATABASE_PLUGIN_MIN_CONCURRENCY:'1',
    DATABASE_PLUGIN_MIN_SAMPLES:'4',
    DATABASE_PLUGIN_PROFILE_TTL_MS:'5000',
    DATABASE_PLUGIN_AIMD_COOLDOWN_MS:'100',
    DATABASE_PLUGIN_CIRCUIT_FAILURES:'2',
    DATABASE_PLUGIN_CIRCUIT_COOLDOWN_MS:'500'
  });
  const ctrl=createAdaptiveController({policy,now:()=>t,random:()=>0.5});

  // Cold start falls back to hard ceiling, never fake learned target.
  assert.equal(ctrl.profile().confidence,0);
  assert.equal(ctrl.profile().learnedExecutionBudgetMs,4000);
  assert.equal(ctrl.runtime().passiveHealth,'unknown');

  const d=ctrl.computeDeadlines({requestDeadlineAt:t+3000,authDeadlineAt:t+1500,startedAt:t});
  assert.equal(d.ok,true);
  assert.equal(d.effectiveDeadline,t+1500);
  assert.ok(d.queueBudgetMs+d.executionBudgetMs+d.cleanupReserveMs<=1500);

  // Healthy samples build confidence and allow AIMD additive increase after cooldown.
  const initialConc=ctrl.profile().targetConcurrency;
  for(let i=0;i<4;i++){
    t+=40;
    ctrl.recordOutcome({ok:true,durationMs:20+i*2,utilized:true,sqlRoundTrips:1});
  }
  assert.equal(ctrl.profile().confidence,1);
  assert.ok(ctrl.profile().learnedExecutionBudgetMs<4000);
  assert.equal(ctrl.profile().targetConcurrency,initialConc+1);

  // Overload decreases concurrency multiplicatively and respects cooldown damping.
  t+=150;
  ctrl.recordOutcome({ok:false,errorCode:'POOL_EXHAUSTED',durationMs:15,mode:'read',dispatched:false});
  const afterDrop=ctrl.profile().targetConcurrency;
  assert.ok(afterDrop<initialConc+1);
  t+=10; // inside cooldown: must not oscillate down again immediately.
  ctrl.recordOutcome({ok:false,errorCode:'POOL_EXHAUSTED',durationMs:15,mode:'read',dispatched:false});
  assert.equal(ctrl.profile().targetConcurrency,afterDrop);

  // Stale profile expires back to conservative fallback.
  t+=10000;
  assert.equal(ctrl.profile().stale,true);
  assert.equal(ctrl.profile().confidence,0);
  assert.equal(ctrl.profile().learnedExecutionBudgetMs,4000);
  assert.equal(ctrl.profile().targetBatchSize,1);

  // Circuit breaker: closed -> open -> half-open -> closed.
  ctrl.recordOutcome({ok:false,errorCode:'DB_PLUGIN_UNAVAILABLE',mode:'read',dispatched:false});
  ctrl.recordOutcome({ok:false,errorCode:'DB_PLUGIN_UNAVAILABLE',mode:'read',dispatched:false});
  assert.equal(ctrl.runtime().circuitState,'open');
  assert.equal(ctrl.canAdmit().allowed,false);
  t+=600;
  assert.equal(ctrl.canAdmit().halfOpenProbe,true);
  assert.equal(ctrl.canAdmit().allowed,false); // only 1 half-open probe allowed
  ctrl.recordOutcome({ok:true,durationMs:12});
  assert.equal(ctrl.runtime().circuitState,'closed');

  assert.equal(classifyExecutionError('FENCE_REJECTED',{dispatched:true,mode:'mutation'}).retryable,false);
  assert.equal(classifyExecutionError('DB_PLUGIN_UNAVAILABLE',{dispatched:true,mode:'mutation'}).kind,'unknown');
  assert.equal(classifyExecutionError('DB_PLUGIN_UNAVAILABLE',{dispatched:true,mode:'mutation'}).retryable,false);
  assert.equal(classifyExecutionError('DB_PLUGIN_UNAVAILABLE',{dispatched:false,mode:'mutation'}).retryable,true);
});

test('fair queue enforces bounded overflow, priority order, tenant fairness, abort eviction, and drain',async()=>{
  const t=Date.now();
  const q=createFairQueue({maxDepth:3,now:()=>t});
  const order=[];
  const pMaint=q.enqueue({priority:'maintenance',tenantId:tenantA,deadlineAt:t+5000}).then(()=>order.push('maint'));
  const pNorm=q.enqueue({priority:'normal',tenantId:tenantA,deadlineAt:t+5000}).then(()=>order.push('norm'));
  const pInter=q.enqueue({priority:'interactive',tenantId:tenantB,deadlineAt:t+5000}).then(()=>order.push('inter'));

  await assert.rejects(
    ()=>q.enqueue({priority:'normal',tenantId:tenantB,deadlineAt:t+5000}),
    e=>e.code==='DB_PLUGIN_OVERLOADED'&&e.retryAfterMs>=1
  );
  assert.equal(q.releaseNext(),true);
  assert.equal(q.releaseNext(),true);
  assert.equal(q.releaseNext(),true);
  await Promise.all([pMaint,pNorm,pInter]);
  assert.deepEqual(order,['inter','norm','maint']);

  // Abort removes waiter immediately.
  const ac=new AbortController();
  const pAbort=q.enqueue({priority:'normal',tenantId:tenantA,deadlineAt:t+5000,signal:ac.signal});
  ac.abort();
  await assert.rejects(()=>pAbort,{code:'DB_PLUGIN_DEADLINE'});
  assert.equal(q.depth(),0);

  // Drain rejects remaining waiters with DB_PLUGIN_NOT_READY.
  const pDrain=q.enqueue({priority:'normal',tenantId:tenantA,deadlineAt:t+5000});
  q.drain();
  await assert.rejects(()=>pDrain,{code:'DB_PLUGIN_NOT_READY'});
});

test('adaptive batcher passes through at low load and coalesces under load with isolated per-item results',async()=>{
  let t=1000;
  const policy=deriveExecutionPolicy({DATABASE_PLUGIN_MIN_SAMPLES:'2',DATABASE_PLUGIN_AIMD_COOLDOWN_MS:'0',DATABASE_PLUGIN_MAX_BATCH_SIZE:'4'});
  const ctrl=createAdaptiveController({policy,now:()=>t});
  const batcher=createAdaptiveBatcher({controller:ctrl,maxBatchSize:4,now:()=>t});
  const batchSizes=[];
  const runBatch=async items=>{
    batchSizes.push(items.length);
    return items.map(it=>it.fail?{status:'failed',code:'RESOURCE_INPUT_INVALID'}:{status:'ok',output:it.v});
  };
  // Low load: targetBatchSize === 1 -> direct passthrough.
  const r0=await batcher.submit({key:'k1',item:{v:0},deadlineAt:t+1000,executeBatch:runBatch});
  assert.deepEqual(r0,{status:'ok',output:0});
  assert.deepEqual(batchSizes,[1]);

  // Simulate queued healthy load so targetBatchSize rises above 1.
  ctrl.setQueueDepth(3);
  for(let i=0;i<6;i++){t+=10;ctrl.recordOutcome({ok:true,durationMs:10});}
  assert.ok(ctrl.profile().targetBatchSize>=2);
  const [a,b]=await Promise.all([
    batcher.submit({key:'k1',item:{v:1},deadlineAt:t+1000,executeBatch:runBatch}),
    batcher.submit({key:'k1',item:{v:2,fail:true},deadlineAt:t+1000,executeBatch:runBatch})
  ]);
  assert.deepEqual(a,{status:'ok',output:1});
  assert.deepEqual(b,{status:'failed',code:'RESOURCE_INPUT_INVALID'});
  assert.equal(batchSizes[1],2);
});

test('DB02 unavailable fails closed without DB00 fallback; mutations never retry; pre-dispatch read retries consume budget',async()=>{
  const env=baseEnv();
  let db01Calls=0;
  const badPermit=createPermitCoordinator(env,{
    adapter:()=>({acquirePermit:async()=>{throw Error('postgresql://worker:super-secret@ep-state');}})
  });
  const gw=createDatabaseDataPlane(env,{
    authorize:async c=>c,
    permitCoordinator:badPermit,
    adapter:()=>({read:async()=>{db01Calls++;return null;}})
  });
  const denied=await gw.execute(readReq(id()),authCtx());
  assert.equal(denied.status,'failed');
  assert.equal(denied.error.code,'DB_PLUGIN_SCHEDULER_UNAVAILABLE');
  assert.equal(db01Calls,0);
  assert.equal(JSON.stringify(denied).includes('super-secret'),false);

  // Pre-dispatch / read-only retry consumes shared retry budget and succeeds on 2nd attempt.
  let readAttempts=0,retryConsumed=0,released=0;
  const mockPermit=createPermitCoordinator(env,{
    adapter:()=>({
      acquirePermit:async()=>({granted:true,permitId:id(),token:'1',leaseUntil:new Date(Date.now()+5000).toISOString()}),
      releasePermit:async()=>{released++;return {status:'RELEASED'};},
      consumeRetryBudget:async()=>{retryConsumed++;return {allowed:true,remaining:4,retryAfterMs:0};}
    })
  });
  const gwRetry=createDatabaseDataPlane(env,{
    authorize:async c=>c,
    permitCoordinator:mockPermit,
    retry:true,
    adapter:()=>({
      read:async()=>{readAttempts++;if(readAttempts===1)throw Object.assign(Error('transient before HTTP submit'),{dispatchState:'NOT_SUBMITTED'});return null;},
      mutate:async()=>{readAttempts++;throw Error('lost ack');}
    })
  });
  const readOk=await gwRetry.execute(readReq(id()),authCtx());
  assert.equal(readOk.status,'ok');
  assert.equal(readAttempts,2);
  assert.equal(retryConsumed,1);
  assert.equal(released,1);

  // Dispatched mutation failure is UNKNOWN, never retried, and quarantined!
  readAttempts=0;
  let lastReleaseOutcome=null;
  const qPermit=createPermitCoordinator(env,{
    adapter:()=>({
      acquirePermit:async()=>({granted:true,permitId:id(),token:'2'}),
      releasePermit:async args=>{lastReleaseOutcome=args[4];return {status:args[4]==='unknown'?'QUARANTINED':'RELEASED'};},
      consumeRetryBudget:async()=>{throw Error('must never retry mutation');}
    })
  });
  const gwMut=createDatabaseDataPlane(env,{
    authorize:async c=>c,
    permitCoordinator:qPermit,
    retry:true,
    adapter:()=>({mutate:async()=>{readAttempts++;throw Error('connection dropped');}})
  });
  const unk=await gwMut.execute(createReq(id()),authCtx());
  assert.equal(unk.status,'unknown');
  assert.equal(readAttempts,1);
  assert.equal(lastReleaseOutcome,'unknown');
  assert.equal(unk.meta.quarantined,true);

  // Auth expiry before dispatch cancels permit cleanly without hitting DB01.
  let cancelOutcome=null,sqlHit=0;
  const expPermit=createPermitCoordinator(env,{
    adapter:()=>({
      acquirePermit:async()=>{throw Error('should not even acquire after expiry');},
      releasePermit:async args=>{cancelOutcome=args[4];return {status:'RELEASED'};}
    })
  });
  const gwExp=createDatabaseDataPlane(env,{
    authorize:async c=>({...c,deadlineAt:Date.now()-5}),
    permitCoordinator:expPermit,
    adapter:()=>({read:async()=>{sqlHit++;return null;}})
  });
  assert.equal((await gwExp.execute(readReq(id()),authCtx())).error.code,'DB_PLUGIN_DEADLINE');
  assert.equal(sqlHit,0);
  assert.equal(cancelOutcome,null);
});

test('Worker scheduled() invokes database plugin tick ONLY when DATABASE_PLUGIN_SCHEDULER_ENABLED=1',async()=>{
  let ticks=0;
  const fakeDb={agent:{sweep:async()=>{}},lps:{sweep:async()=>{}},sweepChatTasks:async()=>{}};
  const worker=makeWorker(()=>fakeDb,undefined,()=>({runScheduledTick:async()=>{ticks++;}}));
  const offEnv=baseEnv();delete offEnv.DATABASE_PLUGIN_SCHEDULER_ENABLED;
  await worker.scheduled({},offEnv);
  assert.equal(ticks,0);
  await worker.scheduled({},baseEnv());
  assert.equal(ticks,1);
});

test('plugin exposes module=execution metrics without exposing secrets',async()=>{
  const env=baseEnv();
  const plugin=createDatabasePlugin(env,{
    adapter:()=>({health:async()=>{}}),
    schedulerAdapter:()=>({
      acquirePermit:async()=>({granted:true,permitId:id(),token:'1'}),
      releasePermit:async()=>({status:'RELEASED'})
    })
  });
  plugin.start();
  const gw=plugin.dataPlane({authorize:async c=>c,adapter:()=>({read:async()=>null})});
  const res=await gw.execute(readReq(id()),authCtx());
  assert.equal(res.status,'ok');
  const m=await plugin.execute('metrics',{module:'execution',metric:'latency',cluster:'DB01',node:'DB01-01',from:0,to:Date.now()+1000},{authorized:true});
  assert.equal(m.scope,'isolate');
  assert.equal(m.module,'execution');
  assert.equal(m.points.length,1);
  assert.equal(JSON.stringify(m).includes('not-real-secret'),false);
  await assert.rejects(()=>plugin.execute('metrics',{module:'execution',metric:'bad',cluster:'DB01',node:'DB01-01',from:0,to:Date.now()+1000},{authorized:true}),{code:'DB_PLUGIN_INVALID'});
  await plugin.dispose();
});

test('real PostgreSQL 16: DB02 v4->v10 upgrade, concurrent permits, terminal evidence, retry budget, jobs CAS, and DB01+DB02 lost-ACK reconcile',
  {skip:!process.env.O2_TEST_PG_URL},async()=>{
  const origin=process.env.O2_TEST_PG_URL;
  const admin=new Client({connectionString:origin});await admin.connect();
  const suffix=id().replaceAll('-','');
  const role='dbp_s04_'+suffix;
  const db01Name='dbp_s04_db01_'+suffix,db02Name='dbp_s04_db02_'+suffix,db03Name='dbp_s04_db03_'+suffix;
  const created=[];
  const conns=[];
  const track=c=>{conns.push(c);return c;};
  try{
    await admin.query(`CREATE ROLE ${role} LOGIN`);
    for(const name of [db01Name,db02Name,db03Name]){
      await admin.query(`CREATE DATABASE ${name}`);created.push(name);
    }
    const open=async name=>{
      const u=new URL(origin);u.pathname='/'+name;
      const c=track(new Client({connectionString:u.toString()}));
      await c.connect();return c;
    };
    const db01Owner=await open(db01Name);
    const db02Owner=await open(db02Name);
    const db03Owner=await open(db03Name);
    const ownerName=(await db02Owner.query('SELECT current_user AS u')).rows[0].u;

    // 1. Simulate existing DB02 v4, then append v5 through v7 + idempotent re-run.
    for(const [i,file] of ['001-common.sql','002-authority.sql','003-registry.sql','004-scheduler.sql'].entries()){
      const sql=await readFile(new URL('../../database-plugin/migrations/'+file,import.meta.url),'utf8');
      await db02Owner.query(sql);
      if(i===0)await db02Owner.query("INSERT INTO cluster_db_plugin.node_identity(cluster_id,node_id,instance_id) VALUES('DB02','DB02-01',$1)",[db02Id]);
      const hash=crypto.createHash('sha256').update(sql).digest('hex');
      await db02Owner.query('INSERT INTO cluster_db_plugin.migrations(version,checksum) VALUES($1,$2)',[i+1,hash]);
    }
    await db02Owner.query("SELECT cluster_db_plugin.register_node(0,'DB02',$1)",[db02Id]);
    // Demonstrate the v4 defect using its original function before upgrade:
    // the expired timer grants a second permit for the same operation despite
    // uncertainty. The appended migration cannot discard either live risk.
    await db02Owner.query("SELECT cluster_db_plugin.register_permit_pool('db01.legacy','DB01',2,1,5000,10,1,2,600000)");
    const legacyOp=id();
    const legacyAcquire=async owner=>(await db02Owner.query(
      "SELECT cluster_db_plugin.acquire_permit($1,'db01.legacy',$2,$3,$4,'resource.create',1,15,NULL) AS v",[db02Id,owner,tenantA,legacyOp]
    )).rows[0].v;
    await assert.rejects(db02Owner.query("SELECT cluster_db_plugin.acquire_permit_v5($1,'db01.legacy',$2,$3,$4,'resource.create',1,15,NULL)",[db02Id,ownerA,tenantA,legacyOp]),{code:'42883'});
    const old1=await legacyAcquire(ownerA);assert.equal(old1.granted,true);
    await new Promise(r=>setTimeout(r,40));
    const old2=await legacyAcquire(ownerB);assert.equal(old2.granted,true);
    const legacyIds=[old1.permitId,old2.permitId];
    // A v4 "failed" terminal outcome could mean client transport abort.
    await db02Owner.query("SELECT cluster_db_plugin.register_permit_pool('db01.legacy_failed','DB01',2,1,5000,10,1,2,600000)");
    const oldFailed=(await db02Owner.query(
      "SELECT cluster_db_plugin.acquire_permit($1,'db01.legacy_failed',$2,$3,NULL,'resource.read',1,1000,NULL) AS v",[db02Id,ownerA,tenantA]
    )).rows[0].v;
    await db02Owner.query("SELECT cluster_db_plugin.release_permit($1,$2,$3,$4,'failed')",[db02Id,oldFailed.permitId,ownerA,oldFailed.token]);
    const db02Plan={cluster:'DB02',node:'DB02-01',instance:db02Id,database:db02Name,owner:ownerName,role,budget:30000};
    assert.equal((await provisionDatabase(db02Owner,db02Plan)).version,10);
    assert.equal((await provisionDatabase(db02Owner,db02Plan)).version,10);

    const oldGrants=(await db02Owner.query("SELECT status FROM cluster_db_plugin.permit_grants WHERE permit_id=ANY($1::uuid[])",[legacyIds])).rows;
    assert.equal(oldGrants.filter(g=>g.status==='QUARANTINED').length,2);
    assert.equal((await db02Owner.query("SELECT status FROM cluster_db_plugin.permit_grants WHERE permit_id=$1",[oldFailed.permitId])).rows[0].status,'QUARANTINED');
    const oldStatus=(await db02Owner.query("SELECT cluster_db_plugin.permit_pool_status($1,'db01.legacy') AS v",[db02Id])).rows[0].v;
    assert.equal(oldStatus.quarantinedUnits,2);assert.equal(oldStatus.reconciliationRequired,true);
    assert.equal((await db02Owner.query("SELECT cluster_db_plugin.acquire_permit_v5($1,'db01.legacy',$2,$3,NULL,'resource.operation',1,1000,1) AS v",[db02Id,ownerA,tenantA])).rows[0].v.granted,false);
    // Even the reserve is blocked by legacy over-allocation; the hard cap
    // is not elevated during upgrade. Operator must reconcile both risks.

    // DB01 upgrades to v4 and DB03 to v2 (strict schema isolation).
    const db01Plan={cluster:'DB01',node:'DB01-01',instance:db01Id,database:db01Name,owner:ownerName,role,budget:30000};
    const db03Plan={cluster:'DB03',node:'DB03-01',instance:db03Id,database:db03Name,owner:ownerName,role,budget:30000};
    assert.equal((await provisionDatabase(db01Owner,db01Plan)).version,5);
    assert.equal((await provisionDatabase(db03Owner,db03Plan)).version,3);
    assert.equal((await db01Owner.query("SELECT to_regclass('cluster_db_plugin.permit_pools') AS t")).rows[0].t,null);
    assert.equal((await db03Owner.query("SELECT to_regclass('cluster_db_plugin.scheduler_jobs') AS t")).rows[0].t,null);

    // Register permit pool & tenant policy as owner.
    await db02Owner.query("SELECT cluster_db_plugin.register_permit_pool('db01.data','DB01',3,2,5000,300,2,2,600000)");
    await db02Owner.query("SELECT cluster_db_plugin.set_tenant_operation_policy($1,'resource.read','normal',2,1,true)",[tenantB]);
    await db01Owner.query("SELECT cluster_db_plugin.register_partition('database.resource',$1,60000)",[tenantA]);

    const w1=await open(db02Name);const w2=await open(db02Name);const d1=await open(db01Name);
    for(const c of [w1,w2,d1])await c.query('SET ROLE '+role);

    // Restricted role ACL checks.
    await assert.rejects(w1.query('SELECT * FROM cluster_db_plugin.permit_pools'),{code:'42501'});
    await assert.rejects(w1.query('SELECT * FROM cluster_db_plugin.permit_grants'),{code:'42501'});
    await assert.rejects(w1.query('SELECT * FROM cluster_db_plugin.scheduler_jobs'),{code:'42501'});
    await assert.rejects(w1.query("SELECT cluster_db_plugin.register_permit_pool('x','DB01',1,1,1000,100,1,0,1000)"),{code:'42501'});
    await assert.rejects(w1.query("SELECT cluster_db_plugin.assert_scheduler_target($1)",[db02Id]),{code:'42501'});
    await assert.rejects(w1.query("SELECT cluster_db_plugin.permit_pool_status($1,'db01.data')",[id()]),/SCHEDULER_TARGET_MISMATCH/);
    await assert.rejects(w1.query("SELECT cluster_db_plugin.claim_job($1,NULL,$2,1000)",[db02Id,ownerA]),/JOB_TYPES_REQUIRED/);
    await assert.rejects(w1.query("SELECT cluster_db_plugin.claim_job($1,ARRAY[]::text[],$2,1000)",[db02Id,ownerA]),/JOB_TYPES_REQUIRED/);

    // 2. Hard cap=3, 2 ordinary slots plus 1 reserved reconciliation slot.
    const acq=async(client,owner,opId=null)=>({
      ...(await client.query(
        "SELECT cluster_db_plugin.acquire_permit_v5($1,'db01.data',$2,$3,$4,'resource.create',1,5000,NULL) AS v",
        [db02Id,owner,tenantA,opId]
      )).rows[0].v,
      client,owner
    });
    // Old v4 Worker binary must fail closed after migration.
    await assert.rejects(w1.query("SELECT cluster_db_plugin.acquire_permit($1,'db01.data',$2,$3,$4,'resource.create',1,5000,NULL)",[db02Id,ownerA,tenantA,id()]),/SCHEDULER_UPGRADE_REQUIRED/);
    const race=await Promise.all([acq(w1,ownerA,id()),acq(w2,ownerB,id()),acq(w1,ownerA,id())]);
    assert.equal(race.filter(r=>r.granted).length,2);
    const rejected=race.find(r=>!r.granted);
    assert.equal(rejected.reason,'POOL_EXHAUSTED');
    assert.ok(rejected.retryAfterMs>=1);
    const g1=race.filter(r=>r.granted)[0],g2=race.filter(r=>r.granted)[1];

    // Duplicate live operation_id rejected.
    const dupOp=id();
    await g1.client.query("SELECT cluster_db_plugin.release_permit($1,$2,$3,$4,'ok')",[db02Id,g1.permitId,g1.owner,g1.token]);
    const gDup=await acq(w1,ownerA,dupOp);
    assert.equal(gDup.granted,true);
    await assert.rejects(acq(w2,ownerB,dupOp),/OPERATION_IN_FLIGHT_OR_QUARANTINED/);

    // Tenant batch policy enforced.
    await assert.rejects(w2.query(
      "SELECT cluster_db_plugin.acquire_permit_v5($1,'db01.data',$2,$3,NULL,'resource.read',2,5000,NULL)",
      [db02Id,ownerB,tenantB]
    ),/TENANT_BATCH_LIMIT/);

    // Unknown release holds capacity in QUARANTINED until reconcile_permit.
    await w1.query("SELECT cluster_db_plugin.release_permit($1,$2,$3,$4,'unknown')",[db02Id,gDup.permitId,ownerA,gDup.token]);
    const stQ=(await w1.query("SELECT cluster_db_plugin.permit_pool_status($1,'db01.data') AS v",[db02Id])).rows[0].v;
    assert.equal(stQ.quarantinedUnits,1);
    assert.equal(stQ.activeUnits,1);
    assert.equal((await acq(w2,ownerB,id())).granted,false);
    await assert.rejects(w1.query("SELECT cluster_db_plugin.reconcile_permit($1,$2,$3,$4,'confirmed_aborted')",[db02Id,gDup.permitId,ownerA,gDup.token]),/PERMIT_TERMINATION_EVIDENCE_REQUIRED/);
    const proofSql="SELECT cluster_db_plugin.confirm_permit_termination($1,$2,$3,$4,$5,$6,$7) AS v";
    // Restricted runtime cannot attest termination, even with correct grant and hash.
    const testProof=crypto.createHash('sha256').update('controlled-fixture:no SQL submitted:'+gDup.permitId).digest('hex');
    const proofArgs=[db02Id,gDup.permitId,ownerA,gDup.token,'server_cancel_confirmed',testProof,'confirmed_aborted'];
    await assert.rejects(w1.query(proofSql,proofArgs),{code:'42501'});
    await assert.rejects(w1.query('SELECT * FROM cluster_db_plugin.permit_terminal_evidence'),{code:'42501'});
    await assert.rejects(db02Owner.query(proofSql,[...proofArgs.slice(0,4),'receipt_absent',testProof,'confirmed_aborted']),/PERMIT_TERMINATION_EVIDENCE_INVALID/);
    await assert.rejects(db02Owner.query(proofSql,[db02Id,gDup.permitId,ownerB,gDup.token,...proofArgs.slice(4)]),/PERMIT_REJECTED/);
    assert.equal((await db02Owner.query(proofSql,proofArgs)).rows[0].v.status,'RELEASED');
    assert.equal((await db02Owner.query(proofSql,proofArgs)).rows[0].v.duplicate,true);
    await assert.rejects(db02Owner.query(proofSql,[...proofArgs.slice(0,5),'a'.repeat(64),'confirmed_aborted']),/PERMIT_TERMINATION_EVIDENCE_CONFLICT/);
    assert.equal((await w1.query("SELECT cluster_db_plugin.reconcile_permit($1,$2,$3,$4,'confirmed_aborted') AS v",[db02Id,gDup.permitId,ownerA,gDup.token])).rows[0].v.status,'RELEASED');
    await g2.client.query("SELECT cluster_db_plugin.release_permit($1,$2,$3,$4,'ok')",[db02Id,g2.permitId,g2.owner,g2.token]);

    // Simulate a lost acknowledgement/client-side timeout with actual remote SQL
    // continuing under an independent connection. Hold the grant's entire
    // ordinary budget after lease AND alert-threshold expiry.
    const shortG=(await w1.query(
      "SELECT cluster_db_plugin.acquire_permit_v5($1,'db01.data',$2,$3,NULL,'resource.read',2,50,NULL) AS v",
      [db02Id,ownerA,tenantA]
    )).rows[0].v;
    assert.equal(shortG.granted,true);
    const pid=(await d1.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await db01Owner.query('SELECT pg_advisory_lock(987654321)');
    let remoteSettled=false;
    const remote=d1.query('SELECT pg_advisory_lock(987654321)').then(r=>{remoteSettled=true;return r;});
    await Promise.race([remote,new Promise(r=>setTimeout(r,80))]); // client stops waiting, SQL still running
    assert.equal(remoteSettled,false);
    const blockedAfterExpiry=await acq(w2,ownerB,id());
    assert.equal(blockedAfterExpiry.granted,false);
    await new Promise(r=>setTimeout(r,320));
    const afterAlert=await acq(w2,ownerB,id());
    assert.equal(afterAlert.granted,false);
    const pending=(await db01Owner.query('SELECT state FROM pg_stat_activity WHERE pid=$1',[pid])).rows[0].state;
    assert.equal(pending,'active');
    const overdue=(await w2.query("SELECT cluster_db_plugin.permit_pool_status($1,'db01.data') AS v",[db02Id])).rows[0].v;
    assert.equal(overdue.quarantinedUnits,2);
    assert.equal(overdue.overdueQuarantinedUnits,2);
    assert.equal(overdue.reconciliationRequired,true);
    // Bare "failed" or reconcile claims cannot recover the original grant.
    assert.equal((await w1.query("SELECT cluster_db_plugin.release_permit($1,$2,$3,$4,'failed') AS v",[db02Id,shortG.permitId,ownerA,shortG.token])).rows[0].v.status,'QUARANTINED');
    await assert.rejects(w1.query("SELECT cluster_db_plugin.reconcile_permit($1,$2,$3,$4,'failed')",[db02Id,shortG.permitId,ownerA,shortG.token]),/PERMIT_TERMINATION_EVIDENCE_REQUIRED/);
    await assert.rejects(w1.query("SELECT cluster_db_plugin.renew_permit($1,$2,$3,$4,1000)",[db02Id,shortG.permitId,ownerA,shortG.token]),/PERMIT_REJECTED/);
    // Reconciliation is a distinct single-unit slot *within* hard cap=3.
    const lookup=async(owner)=> (await w2.query("SELECT cluster_db_plugin.acquire_permit_v5($1,'db01.data',$2,$3,NULL,'resource.operation',1,5000,1) AS v",[db02Id,owner,tenantA])).rows[0].v;
    const rslot=await lookup(ownerB);
    assert.equal(rslot.granted,true);assert.equal(rslot.permitClass,'reconciliation');
    assert.equal(rslot.inUse,3);
    assert.equal((await lookup(ownerA)).granted,false);
    const missing=await db01Owner.query("SELECT cluster_db_plugin.resource_operation($1,$2,$3) AS v",[db01Id,tenantA,id()]);
    assert.equal(missing.rows[0].v,null); // completed lookup, not proof original mutation/read ended
    await w2.query("SELECT cluster_db_plugin.release_permit($1,$2,$3,$4,'ok')",[db02Id,rslot.permitId,ownerB,rslot.token]);
    assert.equal((await acq(w2,ownerB,id())).granted,false);
    await db01Owner.query('SELECT pg_advisory_unlock(987654321)');
    await remote;
    await d1.query('SELECT pg_advisory_unlock(987654321)');
    assert.equal(remoteSettled,true);
    const terminalProof=crypto.createHash('sha256').update('fixture completed server response:'+shortG.permitId+':'+pid).digest('hex');
    await db02Owner.query(proofSql,[db02Id,shortG.permitId,ownerA,shortG.token,'server_terminal_response',terminalProof,'ok']);
    const freeAfterEvidence=await acq(w2,ownerB,id());
    assert.equal(freeAfterEvidence.granted,true);
    await w2.query("SELECT cluster_db_plugin.release_permit($1,$2,$3,$4,'ok')",[db02Id,freeAfterEvidence.permitId,ownerB,freeAfterEvidence.token]);

    // 3. Cross-connection shared retry budget (limit=2).
    const rBud=await Promise.all([
      w1.query("SELECT cluster_db_plugin.consume_retry_budget($1,'db01.data',1) AS v",[db02Id]),
      w2.query("SELECT cluster_db_plugin.consume_retry_budget($1,'db01.data',1) AS v",[db02Id]),
      w1.query("SELECT cluster_db_plugin.consume_retry_budget($1,'db01.data',1) AS v",[db02Id])
    ]);
    assert.equal(rBud.filter(x=>x.rows[0].v.allowed).length,2);
    assert.equal(rBud.filter(x=>!x.rows[0].v.allowed).length,1);

    // 4. Durable jobs: idempotency, 2-connection SKIP LOCKED claim, checkpoint CAS, stale fence, expiry recovery, DEAD_LETTER, cancel.
    const env=baseEnv();
    const wrapSched=client=>neonSchedulerAdapter('pg',()=>({query:async(sql,args)=>(await client.query(sql,args)).rows}));
    const sched1=createJobScheduler(env,{adapter:()=>wrapSched(w1),ownerId:ownerA,handlers:{'sync.test':async()=>{}}});
    const sched2=createJobScheduler(env,{adapter:()=>wrapSched(w2),ownerId:ownerB,handlers:{'sync.test':async()=>{}}});
    const job=await sched1.enqueue({jobType:'sync.test',tenantId:tenantA,idempotencyKey:'k1',payload:{n:1},maxAttempts:2,maxLeaseMs:500});
    const dup=await sched2.enqueue({jobType:'sync.test',tenantId:tenantA,idempotencyKey:'k1',payload:{n:1},maxAttempts:2,maxLeaseMs:500});
    assert.equal(dup.duplicate,true);assert.equal(dup.jobId,job.jobId);
    await assert.rejects(()=>sched1.enqueue({jobType:'sync.test',tenantId:tenantA,idempotencyKey:'k1',payload:{n:2}}),{code:'JOB_PAYLOAD_CONFLICT'});

    // Rolling deployments: an unknown job type is durable but invisible to an
    // older worker. Empty handler registries must not consume its retry budget.
    const future=await sched1.enqueue({jobType:'future.sync',tenantId:tenantA,idempotencyKey:'k-future',payload:{n:1}});
    const empty=createJobScheduler(env,{adapter:()=>wrapSched(w1),ownerId:ownerA});
    assert.equal((await empty.runTick()).status,'no_handlers');
    assert.equal(await empty.claim({jobTypes:['future.sync'],ttlMs:200}),null);
    assert.equal((await sched2.runTick({jobTypes:['future.sync']})).status,'unsupported_handlers');
    assert.equal((await sched1.status({jobId:future.jobId})).status,'PENDING');
    assert.equal((await sched1.status({jobId:future.jobId})).attempts,0);

    const claims=await Promise.all([sched1.claim({jobTypes:['sync.test','future.sync'],ttlMs:200}),sched2.claim({jobTypes:['sync.test'],ttlMs:200})]);
    assert.equal(claims.filter(Boolean).length,1);
    const won=claims.find(Boolean),winner=won.leaseOwner===ownerA?sched1:sched2,loser=winner===sched1?sched2:sched1;
    const cp=await winner.checkpoint({jobId:won.jobId,token:won.leaseToken,expectedVersion:0,data:{step:1}});
    assert.equal(cp.checkpointVersion,'1');
    await assert.rejects(()=>winner.checkpoint({jobId:won.jobId,token:won.leaseToken,expectedVersion:0,data:{step:2}}),{code:'JOB_CHECKPOINT_CONFLICT'});

    // Wait for lease expiry, reclaim on loser, stale winner fenced!
    await new Promise(r=>setTimeout(r,240));
    const reclaimed=await loser.claim({jobTypes:['sync.test'],ttlMs:250});
    assert.equal(reclaimed.jobId,won.jobId);assert.equal(reclaimed.attempts,2);
    await assert.rejects(()=>winner.complete({jobId:won.jobId,token:won.leaseToken,expectedVersion:1}),{code:'JOB_LEASE_REJECTED'});
    // Second expiry pushes attempts>=maxAttempts -> DEAD_LETTER.
    await new Promise(r=>setTimeout(r,300));
    assert.equal(await winner.claim({jobTypes:['sync.test'],ttlMs:250}),null);
    assert.equal((await winner.status({jobId:won.jobId})).status,'DEAD_LETTER');
    const untouched=await winner.status({jobId:future.jobId});
    assert.equal(untouched.status,'PENDING');assert.equal(untouched.attempts,0);

    const cJob=await sched1.enqueue({jobType:'sync.test',idempotencyKey:'k-cancel',payload:{x:true}});
    assert.equal((await sched1.cancel({jobId:cJob.jobId,reason:'USER_ABORT'})).status,'CANCELLED');

    // 5. End-to-end DB01 + DB02 lost-ACK -> unknown -> QUARANTINED -> resource.operation -> reconcilePermit.
    const lease=(await d1.query("SELECT * FROM cluster_db_plugin.acquire_lease('database.resource',$1,1,$2,30000)",[tenantA,ownerA])).rows[0];
    const permitCoord=createPermitCoordinator(env,{adapter:()=>wrapSched(w1),ownerId:ownerA});
    const lostOp=id(),lostRes=id();
    const gwLost=createDatabaseDataPlane(env,{
      authorize:async c=>c,
      permitCoordinator:permitCoord,
      adapter:()=>neonResourceAdapter('pg',()=>({query:async(sql,args)=>{
        const r=await d1.query(sql,args);
        if(sql.includes('resource_mutate'))throw Error('lost ack after commit');
        return r.rows;
      }}))
    });
    const lostOut=await gwLost.execute(createReq(lostRes,lostOp,'e2e lost'),authCtx({leaseToken:String(lease.token)}));
    assert.equal(lostOut.status,'unknown');
    assert.equal(lostOut.meta.quarantined,true);
    assert.equal((await permitCoord.poolStatus()).quarantinedUnits,1);
    const recovered=await gwLost.execute({version:1,requestId:id(),operation:'resource.operation',operationId:lostOp,deadlineAt:Date.now()+4000,input:{}},authCtx({epoch:undefined,leaseOwner:undefined,leaseToken:undefined}));
    assert.equal(recovered.status,'committed');
    assert.equal(recovered.output.resource.resourceId,lostRes);
    const gRow=(await db02Owner.query("SELECT permit_id,token FROM cluster_db_plugin.permit_grants WHERE operation_id=$1",[lostOp])).rows[0];
    // Receipt lookup finds committed result; capacity remains isolated until the
    // authenticated owner verifies the terminal evidence for this exact grant.
    assert.equal((await permitCoord.poolStatus()).quarantinedUnits,1);
    await assert.rejects(permitCoord.reconcilePermit({permitId:gRow.permit_id,token:String(gRow.token),reconciledOutcome:'committed'}),{code:'PERMIT_TERMINATION_EVIDENCE_REQUIRED'});
    const receiptHash=crypto.createHash('sha256').update(JSON.stringify(recovered.output)).digest('hex');
    await db02Owner.query(proofSql,[db02Id,gRow.permit_id,ownerA,String(gRow.token),'authoritative_operation_terminal',receiptHash,'committed']);
    await permitCoord.reconcilePermit({permitId:gRow.permit_id,token:String(gRow.token),reconciledOutcome:'committed'});
    assert.equal((await permitCoord.poolStatus()).quarantinedUnits,0);
  }finally{
    for(const c of conns)await c.end().catch(()=>{});
    for(const name of created)await admin.query(`DROP DATABASE IF EXISTS ${name}`).catch(()=>{});
    await admin.query(`DROP ROLE IF EXISTS ${role}`).catch(()=>{});
    await admin.end();
  }
});
