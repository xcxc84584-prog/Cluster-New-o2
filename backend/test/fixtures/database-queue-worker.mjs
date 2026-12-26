// Disposable PostgreSQL integration worker; no shared JS scheduler state.
import {workerData,parentPort} from 'node:worker_threads';
import {Client} from 'pg';
import {createFairQueue,createPermitCoordinator} from '../../src/plugins/database/scheduler.mjs';
import {neonSchedulerAdapter} from '../../src/plugins/database/provider.mjs';
const {connectionString,role,env,args}=workerData;
if(!/^dbp_fair_role_[a-f0-9]+$/.test(role))throw Error('fixture role invalid');
const c=new Client({connectionString});
const q=createFairQueue({random:()=>0.5});
try{
  await c.connect();await c.query('SET ROLE '+role);
  const coord=createPermitCoordinator(env,{adapter:()=>neonSchedulerAdapter('pg',()=>({query:async(sql,args)=>(await c.query(sql,args)).rows}))});
  const deadline=Date.now()+4000;
  let attempts=0;
  for(;;){
    attempts++;
    const permit=await coord.acquirePermit(args);
    if(permit.granted){
      parentPort.postMessage({type:'granted',attempts});
      await new Promise(resolve=>parentPort.once('message',resolve));
      await coord.releasePermit({permitId:permit.permitId,token:permit.token,outcome:'ok'});
      parentPort.postMessage({type:'released'});break;
    }
    if(permit.reason!=='POOL_EXHAUSTED')throw Error(permit.reason);
    if(attempts===1)parentPort.postMessage({type:'blocked'});
    await q.enqueue({tenantId:args.tenantId,deadlineAt:deadline,retryAfterHintMs:100});
  }
}finally{q.drain();await c.end();parentPort.close();}
