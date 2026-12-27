import test from 'node:test';
import assert from 'node:assert/strict';
import {providerEvidenceFor,queryObservations} from '../src/observations.mjs';
import {observedNeon} from '../src/plugins/database/provider.mjs';
import {createGoogleCloudRunRuntimeAdapter} from '../src/plugins/ai-runtime-provider.mjs';
import {makeStore} from '../src/google-store.mjs';

test('query observations preserve business results and errors with bounded, redacted size coverage',async()=>{
 const env={},other={},marker='fixture-sensitive-value';
 let at=100;
 const observe=queryObservations(env,{now:()=>at});
 assert.equal(queryObservations(other,{now:()=>at}).summary('DB00-01'),null);
 const result=await observe.observe('DB00-01','SELECT $1',[marker],async()=>{
  at+=4;
  return [{value:'漢😀'}];
 });
 assert.deepEqual(result,[{value:'漢😀'}]);
 const failure=Object.assign(Error(marker),{code:'08006'});
 await assert.rejects(observe.observe('DB00-01','SELECT $1',['x'.repeat(10000)],async()=>{
  at+=5;throw failure;
 }),error=>error===failure);
 const summary=observe.summary('DB00-01',0,200);
 assert.equal(summary.sampleCount,2);
 assert.equal(summary.input.samples,1);
 assert.equal(summary.output.samples,1);
 assert.equal(summary.output.bytes,Buffer.byteLength(JSON.stringify(result)));
 assert.equal(summary.errors,1);
 assert.equal(summary.p95Ms,5);
 assert.equal(summary.scope,'isolate');
 assert(!JSON.stringify(summary).includes(marker));
 assert.equal(observe.summary('DB00-01',200,300),null);
 assert.equal(observe.summary('DB02-01',0,200),null);
});

test('DB00 store query hook does not write another query for observation',async()=>{
 const env={},observation=queryObservations(env);
 let roundTrips=0;
 const store=makeStore({query:async()=>{roundTrips++;return [{present:true}];}},null,observation);
 await store.ready();
 assert.equal(roundTrips,1);
 assert.equal(observation.summary('DB00-01').sampleCount,1);
});

test('query adapters preserve Neon options and aggregate only actual calls by cluster',async()=>{
 const evidence=queryObservations({});
 const options={fetchOptions:{signal:new AbortController().signal}};
 const calls=[];
 const client=connection=>({query:async(...args)=>{calls.push([connection,...args]);return [{value:true}];}});
 await observedNeon(evidence,'DB02-01',client)('fixture').query('SELECT $1',[true],options);
 await observedNeon(evidence,'DB02-02',client)('other').query('SELECT $1',[true],options);
 assert.equal(calls[0][3],options);
 assert.equal(calls.length,2);
 assert.equal(evidence.summary('DB02').sampleCount,2);
 assert.equal(evidence.summary('DB02-02').sampleCount,1);
 assert.equal(evidence.summary('DB03'),null);
});

test('runtime dispatch and reachability preserve results and separate app success from auth failure',async()=>{
 const env={CHAT_GCP_RUNTIME_URL:'https://runtime.example',CHAT_GCP_RUNTIME_TOKEN:'secret-canary'};
 let time=1;
 const evidence=providerEvidenceFor(env,{now:()=>time});
 const paths=[];
 const runtime=createGoogleCloudRunRuntimeAdapter(env,{fetcher:async(url,init)=>{
  time+=10;paths.push([new URL(url).pathname,init.method,init.redirect]);
  return init.method==='GET'?new Response(null,{status:401}):Response.json({accepted:true,taskId:'fixture-task'});
 }});
 assert.equal((await runtime.dispatch({taskId:'fixture-task'})).accepted,true);
 assert.equal((await runtime.health()).status,'DEGRADED');
 assert.deepEqual(paths,[['/runtime/v1/dispatch','POST',undefined],['/health','GET','manual']]);
 const dispatch=evidence.summary('google.cloud_run_runtime');
 const probe=evidence.summary('google.cloud_run_health','probe');
 assert.equal(dispatch.successRate,1);
 assert.equal(probe.counts.authorization,1);
 assert.equal(probe.p95Ms,10);
 assert(!JSON.stringify({dispatch,probe}).includes('secret-canary'));
 assert.equal(evidence.summary('google.cloud_run_health'),null);
 time+=61000;
 assert.equal(evidence.summary('google.cloud_run_runtime').stale,true);
});
