import test from 'node:test';
import assert from 'node:assert/strict';
import {createPermitCoordinator} from '../src/plugins/database/scheduler.mjs';
const instance='22222222-2222-4222-8222-222222222222';
const permitId='11111111-1111-4111-8111-111111111111';
const env={
  O2_DATABASE_URL:'postgresql://worker:fixture@ep-main.neon.tech/db?sslmode=verify-full',
  DATABASE_URL_2:'postgresql://worker:fixture@ep-data.neon.tech/db?sslmode=verify-full',
  DATABASE_URL_3:'postgresql://worker:fixture@ep-state.neon.tech/db?sslmode=verify-full',
  DATABASE_URL_4:'postgresql://worker:fixture@ep-backup.neon.tech/db?sslmode=verify-full',
  DATABASE_PLUGIN_ID_DB02:instance, DATABASE_PLUGIN_SCHEDULER_ENABLED:'1',
  DATABASE_PLUGIN_ID_DB01:'33333333-3333-4333-8333-333333333333',
  DATABASE_PLUGIN_ID_DB03:'44444444-4444-4444-8444-444444444444'
};
test('malformed grant or release ACK is not authorization or terminal evidence',async()=>{
  let grant={granted:true,permitId,token:'1',units:1,leaseUntil:new Date(Date.now()+3000).toISOString()};
  let release={status:'RELEASED',permitId};
  const coordinator=createPermitCoordinator(env,{adapter:()=>({
    acquirePermit:async()=>grant,releasePermit:async()=>release
  })});
  assert.equal(coordinator.ready,true);
  assert.equal((await coordinator.acquirePermit({ttlMs:1000})).granted,true);
  const valid=grant;
  for(const bad of [{permitId:null},{token:'0'},{token:'9223372036854775808'}, {units:2},
    {leaseUntil:'invalid'},{leaseUntil:new Date(0).toISOString()}]){
    grant={...valid,...bad};
    await assert.rejects(coordinator.acquirePermit({ttlMs:1000}),{code:'DB_PLUGIN_SCHEDULER_UNAVAILABLE'});
  }
  assert.equal((await coordinator.releasePermit({permitId,token:'1',outcome:'ok'})).status,'RELEASED');
  for(const bad of [null,{}, {status:'UNKNOWN'}, {status:'RELEASED',permitId:instance}]){
    release=bad;
    await assert.rejects(coordinator.releasePermit({permitId,token:'1',outcome:'ok'}),{code:'DB_PLUGIN_SCHEDULER_UNAVAILABLE'});
  }
});
