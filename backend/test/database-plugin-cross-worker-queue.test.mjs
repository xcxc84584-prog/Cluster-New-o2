import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {Worker} from 'node:worker_threads';
import {createFairQueue,createPermitCoordinator} from '../src/plugins/database/scheduler.mjs';
import {neonSchedulerAdapter} from '../src/plugins/database/provider.mjs';
import {provisionDatabase} from '../scripts/database-plugin-migrate.mjs';

const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const id=()=>randomUUID();

test('cross-isolate retry pulses are bounded, abortable, and use authority rather than local counters',async()=>{
  const q1=createFairQueue({random:()=>0.2}),q2=createFairQueue({random:()=>0.8});
  let occupied=true, attempts=0, grants=0;
  const deadline=Date.now()+1500;
  const pending=(async()=>{
    while(Date.now()<deadline){
      attempts++;
      if(!occupied){occupied=true;grants++;return true;}
      await q2.enqueue({tenantId:'other',deadlineAt:deadline,retryAfterHintMs:100});
    }
    return false;
  })();
  // No local pulse is sent to queue 2 when a different isolate releases.
  await sleep(230);occupied=false;q1.releaseNext();
  assert.equal(await pending,true);
  assert.equal(grants,1);
  assert.ok(attempts>=2&&attempts<=6,attempts);
  const abort=new AbortController();
  const cancelled=q2.enqueue({deadlineAt:Date.now()+1000,signal:abort.signal,retryAfterHintMs:500});
  abort.abort();await assert.rejects(cancelled,{code:'DB_PLUGIN_DEADLINE'});
  assert.equal(q2.depth(),0);
  const queued=q2.enqueue({deadlineAt:Date.now()+1000,retryAfterHintMs:500});
  q2.drain();await assert.rejects(queued,{code:'DB_PLUGIN_NOT_READY'});q1.drain();
});

test('fallback wakes one eligible waiter per pulse with queue ordering and no request storm',async()=>{
  const start=Date.now(),order=[],times=[];
  // Identical enqueue timestamps make all three eligible at the same pulse.
  // Earlier eligible work may legitimately run before a later retry deadline.
  let enqueueing=true;
  const q=createFairQueue({maxDepth:3,random:()=>0.5,now:()=>enqueueing?start:Date.now()});
  const pending=['maintenance','interactive','normal'].map(priority=>
    q.enqueue({priority,deadlineAt:start+2000,retryAfterHintMs:100}).then(()=>{order.push(priority);times.push(Date.now());}));
  enqueueing=false;
  await Promise.all(pending);
  assert.deepEqual(order,['interactive','normal','maintenance']);
  // Allow reasonable scheduling jitter but no simultaneous timer burst.
  assert.ok(times[1]-times[0]>=70&&times[2]-times[1]>=70,times);
  assert.equal(q.depth(),0);q.drain();
});

test('independent PostgreSQL connections: remote release wakes queued Worker without local notification',
  {skip:!process.env.O2_TEST_PG_URL},async()=>{
  const origin=process.env.O2_TEST_PG_URL;
  const admin=new Client({connectionString:origin});await admin.connect();
  const suffix=id().replaceAll('-',''),database='dbp_fair_'+suffix,role='dbp_fair_role_'+suffix;
  const instance=id(),tenant=id(),connections=[];let madeDb=false,madeRole=false;
  let worker=null;
  try{
    await admin.query('CREATE ROLE '+role+' LOGIN');madeRole=true;
    await admin.query('CREATE DATABASE '+database);madeDb=true;
    const open=async()=>{
      const u=new URL(origin);u.pathname='/'+database;
      const c=new Client({connectionString:u.toString()});connections.push(c);await c.connect();return c;
    };
    const owner=await open();
    const ownerName=(await owner.query('SELECT current_user AS owner')).rows[0].owner;
    await provisionDatabase(owner,{cluster:'DB02',node:'DB02-01',instance,database,role,owner:ownerName,budget:30000});
    // Both v4 normal cap and a v5 reconciliation reserve leave one ordinary slot.
    await owner.query("SELECT cluster_db_plugin.register_permit_pool('db01.data','DB01',2,1,5000,500,2,0,600000)");
    const c1=await open();
    await c1.query('SET ROLE '+role);
    const env={O2_DATABASE_URL:'postgresql://runtime:fixture@ep-original.neon.tech/db?sslmode=verify-full',DATABASE_URL_3:'postgresql://runtime:fixture@ep-state.neon.tech/db?sslmode=verify-full',DATABASE_PLUGIN_ID_DB02:instance};
    const adapter=c=>()=>neonSchedulerAdapter('pg',()=>({query:async(sql,args)=>(await c.query(sql,args)).rows}));
    const one=createPermitCoordinator(env,{adapter:adapter(c1),ownerId:id()});
    const args={tenantId:tenant,operationName:'resource.read',units:1,ttlMs:4000,effectiveLimit:1};
    const held=await one.acquirePermit(args);assert.equal(held.granted,true);
    // A separate node worker is a distinct runtime isolate with its own
    // queue, coordinator, and PostgreSQL connection.
    const conn=new URL(origin);conn.pathname='/'+database;
    worker=new Worker(new URL('./fixtures/database-queue-worker.mjs',import.meta.url),{workerData:{
      connectionString:conn.toString(),role,env,args
    }});
    let blockedResolve,grantedResolve,releasedResolve,errorReject;
    const blocked=new Promise(r=>blockedResolve=r),granted=new Promise(r=>grantedResolve=r),released=new Promise(r=>releasedResolve=r);
    const error=new Promise((_,reject)=>{errorReject=reject;});
    error.catch(()=>{});
    worker.on('message',m=>{if(m.type==='blocked')blockedResolve();if(m.type==='granted')grantedResolve(m);if(m.type==='released')releasedResolve();});
    worker.on('error',errorReject);
    worker.on('exit',code=>{if(code!==0)errorReject(Error('WORKER_EXIT_'+code));});
    const wait=async promise=>{
      let timer;
      try{return await Promise.race([promise,error,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('WORKER_QUEUE_TIMEOUT')),5000);})]);}
      finally{clearTimeout(timer);}
    };
    await wait(blocked);await sleep(250);
    await one.releasePermit({permitId:held.permitId,token:held.token,outcome:'ok'});
    // No local release signal or direct message telling the waiter to retry.
    const grant=await wait(granted);assert.ok(grant.attempts>=2&&grant.attempts<=8,grant.attempts);
    const pool=(await owner.query("SELECT cluster_db_plugin.permit_pool_status($1,'db01.data') AS v",[instance])).rows[0].v;
    assert.equal(pool.activeUnits,1);assert.equal(pool.quarantinedUnits,0);
    worker.postMessage({type:'release'});await wait(released);
  }finally{
    if(worker)await worker.terminate();await Promise.allSettled(connections.map(c=>c.end()));
    if(madeDb)await admin.query('DROP DATABASE '+database+' WITH (FORCE)');
    if(madeRole)await admin.query('DROP ROLE '+role);await admin.end();
  }
});
