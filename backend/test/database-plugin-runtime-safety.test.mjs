import test from 'node:test';
import assert from 'node:assert/strict';
import {makeWorker} from '../src/index.mjs';
import {createDatabasePlugin} from '../src/plugins/database/index.mjs';
import {createJobScheduler} from '../src/plugins/database/scheduler.mjs';

const id=()=>crypto.randomUUID();
const url=host=>`postgresql://worker:fake-secret@${host}.neon.tech/fixture?sslmode=verify-full`;
const env=()=>({
  O2_ENABLED:'1',O2_ORIGIN:'https://worker.test',O2_FLOW_KEY:'a1'.repeat(32),
  O2_GOOGLE_CLIENT_ID:'fixture.apps.googleusercontent.com',O2_GOOGLE_CLIENT_SECRET:'fixture-only',
  O2_DATABASE_URL:url('ep-main'),DATABASE_URL_2:url('ep-data'),DATABASE_URL_3:url('ep-state'),DATABASE_URL_4:url('ep-backup'),
  DATABASE_PLUGIN_ID_DB01:'11111111-1111-4111-8111-111111111111',
  DATABASE_PLUGIN_ID_DB02:'22222222-2222-4222-8222-222222222222',
  DATABASE_PLUGIN_ID_DB03:'33333333-3333-4333-8333-333333333333',
  DATABASE_PLUGIN_DATA_ENABLED:'1',DATABASE_PLUGIN_SCHEDULER_ENABLED:'1',DATABASE_PLUGIN_OPERATION_BUDGET_MS:'5000'
});
const idleDB=()=>({agent:{sweep:async()=>{}},lps:{sweep:async()=>{}},sweepChatTasks:async()=>{}});

test('DB00 failure, missing auth config, and DB02 failures are independently handled',async t=>{
  const calls=[],oldError=Error('DB00 fixture failed');
  const worker=makeWorker(()=>({
    agent:{sweep:async()=>{calls.push('old');throw oldError;}},
    lps:{sweep:async()=>{calls.push('lps');}},
    sweepChatTasks:async()=>{calls.push('chat');}
  }),undefined,()=>({runScheduledTick:async()=>{calls.push('new');return {status:'ok'};}}));
  await assert.rejects(worker.scheduled({},env()),e=>e===oldError);
  assert.deepEqual(calls.sort(),['new','old']); // DB00 ordering and rejection preserved.
  calls.length=0;
  await worker.scheduled({}, {...env(),O2_FLOW_KEY:undefined});
  assert.deepEqual(calls,['new']);
  calls.length=0;
  await assert.rejects(worker.scheduled({}, {...env(),DATABASE_PLUGIN_ENABLED:'0'}), e=>e===oldError);
  assert.deepEqual(calls,['old']);

  const logs=[];
  t.mock.method(console,'error',line=>logs.push(JSON.parse(line)));
  const separate=makeWorker(()=>({agent:{sweep:async()=>{calls.push('old');}}}),undefined,()=>({
    runScheduledTick:async()=>{throw Error('postgresql://with:password@private.invalid/db');}
  }));
  calls.length=0;
  await separate.scheduled({},env());
  assert.deepEqual(calls,['old']);
  assert.deepEqual(logs,[{event:'DB_PLUGIN_SCHEDULED_TICK_FAILED',code:'DB_PLUGIN_SCHEDULED_FAILED'}]);
});

test('production cron uses actual database plugin factory and emits safe configuration diagnostics',async t=>{
  const logs=[];
  t.mock.method(console,'warn',line=>logs.push(JSON.parse(line)));
  const worker=makeWorker(idleDB);
  // Unconfigured DB02 means no provider call, no swallowed ReferenceError.
  await worker.scheduled({}, {...env(),DATABASE_URL_3:undefined});
  assert.equal(logs.length,1);
  assert.equal(logs[0].event,'DB_PLUGIN_SCHEDULED_TICK');
  assert.equal(logs[0].status,'not_ready');
});

test('plugin admission fails closed without DB02, and draining is bounded without lying about pending work',async()=>{
  let authorize=0,provider=0,release;
  const plugin=createDatabasePlugin({...env(),DATABASE_PLUGIN_SCHEDULER_ENABLED:undefined},{
    adapter:()=>({health:()=>new Promise(resolve=>{release=resolve;})})
  });
  plugin.start();
  const gateway=plugin.dataPlane({authorize:async()=>{authorize++;return {}},adapter:()=>{provider++;return {}}});
  assert.equal((await gateway.execute({},{})).error.code,'DB_PLUGIN_SCHEDULER_UNAVAILABLE');
  assert.equal(authorize,0);assert.equal(provider,0);
  const probe=plugin.execute('probe',{node:'DB01-01'},{authorized:true});
  // Ignore the abort in the fixture to model a provider that is still working.
  const outcome=await plugin.drain({budgetMs:15});
  assert.equal(outcome.status,'timed_out');assert.equal(outcome.pending,1);
  await assert.rejects(plugin.execute('overview',{}, {authorized:true}),{code:'DB_PLUGIN_NOT_READY'});
  release();
  await assert.rejects(probe,{code:'DB_PLUGIN_ABORTED'});
  assert.deepEqual(await plugin.dispose(),{status:'drained',pending:0});
});

// A transaction-backed target must persist a receipt at the stable effect key.
// This in-memory fixture verifies the handler/authority interface, not external SQL.
function fixture(initialType='sync.test'){
  const jobId=id(),calls=[],effects=new Set();
  let state={jobId,jobType:initialType,attempts:0,status:'PENDING',checkpointVersion:'0'};
  let completionAckLost=false;
  const claimJob=async args=>{
    calls.push(['claim',args[1]]);
    if(state.status!=='PENDING'||!args[1].includes(state.jobType))return null;
    const now=Date.now();
    state={...state,attempts:state.attempts+1,leaseOwner:args[2],leaseToken:String(state.attempts+1),status:'RUNNING',
      updatedAt:new Date(now).toISOString(),leaseUntil:new Date(now+args[3]).toISOString()};
    return {...state};
  };
  const checkpointJob=async args=>{
    assert.equal(args[4],state.checkpointVersion);
    state={...state,checkpointVersion:String(BigInt(state.checkpointVersion)+1n),checkpoint:JSON.parse(args[5])};
    calls.push(['checkpoint',args[4]]);return {...state};
  };
  const completeJob=async args=>{
    assert.equal(args[4],state.checkpointVersion);
    calls.push(['complete',args[4]]);state={...state,status:'COMPLETED'};
    if(completionAckLost)throw Error('lost completion ACK');
    return {...state};
  };
  const failJob=async()=>{calls.push(['fail']);state={...state,status:'PENDING'};return {...state};};
  return {jobId,calls,effects,adapter:()=>({claimJob,checkpointJob,completeJob,failJob}),
    state:()=>({...state}),loseCompletionAck:()=>{completionAckLost=true}};
}

test('no/unsupported handler registry sends no claim; mixed request claims only supported types; unknown remains untouched',async()=>{
  const f=fixture('future.sync');
  assert.equal((await createJobScheduler(env(),{adapter:f.adapter}).runTick()).status,'no_handlers');
  const scheduler=createJobScheduler(env(),{adapter:f.adapter,handlers:{'sync.test':async()=>{throw Error('unexpected');},'future.sync':null}});
  assert.equal(await scheduler.claim({jobTypes:['future.sync']}),null);
  assert.equal((await scheduler.runTick({jobTypes:['future.sync']})).status,'unsupported_handlers');
  assert.equal(f.calls.length,0);
  const result=await scheduler.runTick({jobTypes:['future.sync','sync.test']});
  assert.equal(result.status,'ok');assert.equal(result.unsupportedTypeCount,1);
  assert.deepEqual(f.calls,[['claim',['sync.test']]]);
  assert.equal(f.state().attempts,0);
});

test('unexpected authority job type fails closed without failJob, handler or retry',async()=>{
  let failed=0,executed=0;
  const scheduler=createJobScheduler(env(),{handlers:{'sync.test':async()=>{executed++;}},adapter:()=>({
    claimJob:async()=>({jobType:'future.sync'}),failJob:async()=>{failed++}
  })});
  await assert.rejects(scheduler.runTick(),{code:'JOB_CLAIM_TYPE_MISMATCH'});
  assert.equal(failed,0);assert.equal(executed,0);
});

test('durable replay exposes stable effect key, uses current CAS after checkpoint, and verifies actual completion',async()=>{
  const f=fixture();
  let firstKey,secondKey;
  const first=createJobScheduler(env(),{adapter:f.adapter,handlers:{'sync.test':async(_job,{effectKey})=>{
    firstKey=effectKey('remote');f.effects.add(firstKey); // committed target receipt
    throw Object.assign(Error('explicit retryable safe replay'),{retryable:true,code:'RETRYABLE'});
  }}});
  const firstRun=await first.runTick({maxSteps:1});
  assert.equal(firstRun.retried,1);
  const next=createJobScheduler(env(),{adapter:f.adapter,handlers:{'sync.test':async(_job,{effectKey,checkpoint})=>{
    secondKey=effectKey('remote');
    // A target-side unique receipt prevents duplicate external effect.
    if(!f.effects.has(secondKey))f.effects.add(secondKey);
    await checkpoint({step:1});assert.notEqual(effectKey('remote'),firstKey);
    await checkpoint({step:2}); // default version follows acknowledged first CAS
  }}});
  const result=await next.runTick({maxSteps:1});
  assert.equal(firstKey,secondKey);assert.equal(f.effects.size,1);
  assert.equal(result.completed,1);assert.equal(result.unknown,0);
  assert.equal(f.state().checkpointVersion,'2');
  assert.deepEqual(f.calls.filter(c=>c[0]==='checkpoint'||c[0]==='complete'),[['checkpoint','0'],['checkpoint','1'],['complete','2']]);
});

test('completion lost ACK and aborted handler do not fail or blindly retry the already claimed job',async()=>{
  const f=fixture();
  f.loseCompletionAck();
  const scheduler=createJobScheduler(env(),{adapter:f.adapter,handlers:{'sync.test':async()=>{}}});
  const result=await scheduler.runTick();
  assert.equal(result.status,'unknown');assert.equal(result.unknown,1);
  assert.equal(result.completed,0);assert.equal(result.retried,0);assert.equal(result.failed,0);
  assert.equal(f.state().status,'COMPLETED');
  assert.equal(f.calls.some(c=>c[0]==='fail'),false);

  const g=fixture();
  let release;
  const running=createJobScheduler(env(),{adapter:g.adapter,handlers:{'sync.test':async()=>new Promise(resolve=>{release=resolve;})}});
  // Keep the event loop alive: AbortSignal's timer is intentionally unref'd by Node.
  const timer=setTimeout(()=>{},200);
  try{
    const aborted=await running.runTick({budgetMs:150,leaseTtlMs:30});
    assert.equal(aborted.status,'unknown');assert.equal(aborted.unknown,1);assert.equal(aborted.retried,0);
    assert.equal(g.calls.some(c=>c[0]==='fail'),false);
  }finally{clearTimeout(timer);release?.();}
});

test('DB02 cron sweeps once with freshly registered retention value even when DB00 or job scheduler fails',async t=>{
 const calls=[],logs=[];
 t.mock.method(console,'error',v=>logs.push(JSON.parse(v)));
 t.mock.method(console,'warn',v=>logs.push(JSON.parse(v)));
 let readFails=false,desired=3456789;
 const state={revision:'1',values:{}};
 const memory={
  async read(){if(readFails)throw Error('private canary');return {
   revision:state.revision, values:{'chat.ai.bg_task_retention_ms':{moduleId:'chat-ai',type:'duration',value:desired,modifiedAt:1}}
  };},
  async write(){throw Error('unexpected write');}
 };
 const plugin=()=>({
  runScheduledTick:async()=>{calls.push('scheduler');throw Error('private failure');},
  adminParameterStore:()=>memory,
  chatAiStore:()=>({sweep:async({retentionMs})=>{calls.push(retentionMs);return {purged:0,quarantined:0};}})
 });
 const worker=makeWorker(()=>({agent:{sweep:async()=>{calls.push('old');throw Error('old failure');}}}),undefined,plugin);
 const e={...env(),CHAT_DB02_ENABLED:'1',DATABASE_PLUGIN_STATE_ENABLED:'1'};
 await assert.rejects(worker.scheduled({},e),/old failure/);
 assert.deepEqual(calls,['old','scheduler',desired]);
 calls.length=0;desired=9876543;
 await worker.scheduled({}, {...e,O2_FLOW_KEY:undefined,DATABASE_PLUGIN_SCHEDULER_ENABLED:'0'});
 assert.deepEqual(calls,[desired]); // auth not a background DB02 prerequisite; scheduler-disabled fallback retains.
 calls.length=0;readFails=true;
 await assert.rejects(worker.scheduled({},e),/old failure/);
 assert.deepEqual(calls,['old','scheduler',2592000000]);
 assert(logs.some(l=>l.event==='CHAT_DB02_SWEEP_RETENTION'&&l.retention==='maximum-safe'));
 assert(!JSON.stringify(logs).includes('private'));
});

test('minute cron only polls detached admissions when DB02 chat is enabled',async()=>{
 const calls=[];
 const plugin=()=>({chatAiStore:()=>({takeDispatches:async()=>{calls.push('queue');return [];}})});
 const worker=makeWorker(()=>{throw Error('unexpected DB00 sweep');},undefined,plugin);
 const event={cron:'* * * * *'};
 await worker.scheduled(event,env());
 assert.deepEqual(calls,[]);
 await worker.scheduled(event,{...env(),CHAT_DB02_ENABLED:'1'});
 assert.deepEqual(calls,['queue']);
});
