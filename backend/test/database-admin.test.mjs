import test from 'node:test';
import assert from 'node:assert/strict';
import {makeWorker} from '../src/index.mjs';
import {packRows} from '../src/plugins/database-admin-api.mjs';
import {createDatabasePlugin} from '../src/plugins/database/index.mjs';
const origin='https://worker.test',password='fixture-admin-password-only';
const env={O2_ENABLED:'1',O2_ORIGIN:origin,O2_FLOW_KEY:'a1'.repeat(32),O2_GOOGLE_CLIENT_ID:'fixture.apps.googleusercontent.com',O2_GOOGLE_CLIENT_SECRET:'fixture-only',O2_DATABASE_URL:'postgresql://fake:fixture@ep-example.neon.tech/test',DATABASE_PASSWORD:password,ASSETS:{fetch:async r=>new Response(new URL(r.url).pathname)}};
function makeFixture(){
 const sessions=new Set(),events=[],calls=[],summaries=[];let attempts=0;
 const worker=makeWorker(()=>({admin:{
  admit:async()=>++attempts<=5,issue:async h=>{sessions.add(h);return true},
  valid:async h=>sessions.has(h),revoke:async h=>sessions.delete(h),
  page:async(h,p)=>{if(!sessions.has(h))throw Object.assign(Error(),{code:'28000'});calls.push(p);return {rows:[],scanMore:false,scanHead:null,scanTail:null}},
  summary:async h=>{if(!sessions.has(h))throw Object.assign(Error(),{code:'28000'});summaries.push(h);return {total:0,bins:[]}}
 },recordSystemEvent:async e=>events.push(e),session:async()=>null}),undefined,testEnv=>{
  const plugin=createDatabasePlugin(testEnv,{adapter:()=>({health:async()=>{}})});
  plugin.start();
  return plugin;
 });
 const call=(op,body={},cookie='',overrides={})=>worker.fetch(new Request(origin+'/api/v1/database/'+op,{method:'POST',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json',...overrides.headers},body:JSON.stringify(body)}),{...env,...overrides.env});
 return {worker,call,events,sessions,calls,summaries};
}
test('admin route serves the shared shell, isolated password session, authorization and revocation',async()=>{
 const {worker,call,sessions,events,calls}=makeFixture();
 assert.equal(await (await worker.fetch(new Request(origin+'/database'),env)).text(),'/workspace.html');
 assert.equal((await call('logs',{},'__Host-cluster-o2='+'a'.repeat(64))).status,401);
 assert.equal((await call('login',{password:'wrong'})).status,401);
 assert.equal((await call('login',{password},'',{headers:{Origin:'https://foreign.test'}})).status,403);
 const r=await call('login',{password});assert.equal(r.status,200);
 const set=r.headers.get('Set-Cookie');assert.match(set,/^__Host-cluster-o2-admin=[0-9a-f]{64}; Path=\/; Max-Age=1800; Secure; HttpOnly; SameSite=Strict$/);
 const cookie=set.split(';')[0];assert.equal(sessions.size,1);assert(![...sessions][0].includes(cookie.split('=')[1]));
 assert.equal((await call('session',{},cookie)).status,200);
 assert.equal((await call('logs',{filters:[{type:'ALL',q:'literal %_'}],size:999999},cookie)).status,200);
 assert.equal(calls[0].size,25);assert.deepEqual(calls[0].filters,[{type:'ALL',q:'literal %_'}]);
 assert.equal((await call('logs',{filters:[{type:'SQL',q:'anything'}]},cookie)).status,400);
 assert.equal((await call('logs',{before:{at:'invalid',id:'bad'}},cookie)).status,400);
 const rowId='a1234567-1234-1234-1234-123456789abc';
 assert.equal((await call('logs',{reconcile:[rowId,rowId]},cookie)).status,400);
 assert.equal((await call('logs',{reconcile:[rowId],after:{at:'2026-12-20T10:03:00Z',id:rowId}},cookie)).status,400);
 assert.equal((await call('export',{reconcile:[]},cookie)).status,400);
 const emptyDelta=await call('logs',{reconcile:[rowId]},cookie);
 assert.deepEqual((await emptyDelta.json()).output.order,[]);

 assert.equal((await call('session',{},cookie,{env:{DATABASE_PASSWORD:'different-fixture-password'}})).status,401);
 assert.equal((await call('session',{},cookie,{env:{DATABASE_PASSWORD:''}})).status,503);
 assert.equal((await worker.fetch(new Request(origin+'/api/v1/auth/session',{method:'POST',headers:{Origin:origin,Cookie:cookie}}),env)).status,401);
 assert.equal((await call('logout',{},cookie)).status,200);
 assert.equal((await call('logs',{},cookie)).status,401);
 assert(!JSON.stringify(events).includes(password));assert(!JSON.stringify(events).includes(cookie.split('=')[1]));
 assert.deepEqual(events.map(e=>[e.event_type,e.status]),[['DATABASE_LOGIN','DENIED'],['DATABASE_LOGIN','SUCCESS'],['DATABASE_LOGOUT','SUCCESS']]);
});
test('login is bounded and rate limited, unknown admin routes are not accepted',async()=>{
 const {call}=makeFixture();
 for(let i=0;i<5;i++)assert.equal((await call('login',{password:'incorrect'})).status,401);
 assert.equal((await call('login',{password})).status,429);
 assert.equal((await call('login',{password:'x'.repeat(20000)})).status,413);
 assert.equal((await call('delete')).status,404);
});
test('lossless transport dictionary preserves every occurrence and cursor precision',()=>{
 const row=(id,time)=>({event_id:id,received:time,envelope:{event_id:id,timestamp_utc:time,actor_id:id,chain_run_id:id,message:'duplicate',attributes:{source:'test'}}});
 const rows=[row('1','2026-12-20 10:00:00.123456+00'),row('2','2026-12-20 10:00:00.123457+00')];
 const packed=packRows(rows);assert.equal(packed.bodies.length,1);
 assert.deepEqual(packed.items.map(x=>({...packed.bodies[x.body],...x.extra})),rows.map(x=>x.envelope));
 assert.deepEqual(packed.items.map(x=>x.cursor.at),rows.map(x=>x.received));
});

test('only identical authenticated summary queries coalesce, refresh bypasses cache, and revocation beats cache',async()=>{
 const {call,summaries}=makeFixture();
 const login=await call('login',{password}),cookie=login.headers.get('Set-Cookie').split(';')[0];
 const statuses=await Promise.all(Array.from({length:4},()=>call('summary',{},cookie)));
 assert(statuses.every(r=>r.status===200));assert.equal(summaries.length,1);
 assert.equal((await call('summary',{fresh:true},cookie)).status,200);assert.equal(summaries.length,2);
 const other=await call('login',{password}),otherCookie=other.headers.get('Set-Cookie').split(';')[0];
 assert.equal((await call('summary',{},otherCookie)).status,200);assert.equal(summaries.length,3);
 await call('logout',{},cookie);
 assert.equal((await call('summary',{},cookie)).status,401);
 assert.equal((await call('summary',{},otherCookie)).status,200);assert.equal(summaries.length,3);
});

test('database management is behind existing admin session and returns no credentials or fake health',async()=>{
 const {call,events}=makeFixture();
 const testEnv={DATABASE_URL_2:'postgresql://fixture:secret-only@ep-two.neon.tech/test'};
 assert.equal((await call('management-overview',{},'',{env:testEnv})).status,401);
 assert.equal((await call('management-probe-intent',{},'',{env:testEnv})).status,401);
 assert.equal((await call('provider-probe-intent',{},'',{env:testEnv})).status,401);
 assert.equal((await call('management-backups')).status,401);
 const login=await call('login',{password}),cookie=login.headers.get('Set-Cookie').split(';')[0];
 const response=await call('management-overview',{},cookie,{env:testEnv});
 assert.equal(response.status,200);
 const text=await response.text(), nodes=JSON.parse(text).output.clusters.flatMap(c=>c.nodes);
 assert.deepEqual(nodes.map(n=>n.configuration),['configured','configured','missing','missing']);
 assert.equal(nodes[0].id,'DB00-01');assert.equal(nodes[0].role,'stateful');
 assert(nodes.every(n=>n.health==='unknown'));assert(!text.includes('secret-only'));
 assert.equal((await call('management-probe',{node:'DB00-01'},cookie,{env:testEnv})).status,200);
 const audit=events.find(event=>event.event_type==='DATABASE_PROBE');
 assert.equal(audit.task_id,'database.probe.DB00-01');
 assert.equal(audit.attributes.observation_source,'probe');
 assert.match(audit.trace_id,/^[0-9a-f-]{36}$/);
 assert(!JSON.stringify(audit).includes('neon.tech'));
 assert.equal((await call('management-probe',{node:'DB00-02'},cookie,{env:testEnv})).status,400);
 assert.equal((await call('management-probe',{node:'DB02-01'},cookie,{env:testEnv})).status,200);
 assert.equal((await call('management-overview',{},cookie,{headers:{Origin:'https://foreign.test'}})).status,403);
 assert.equal((await call('management-backups',{},cookie,{headers:{Origin:'https://foreign.test'}})).status,403);
 assert.equal((await call('management-backups',{sql:'SELECT 1'},cookie)).status,400);
 assert.equal((await call('management-overview',{},cookie,{env:{DATABASE_PLUGIN_ENABLED:'0'}})).status,503);
 assert.equal((await call('management-resource-mutate',{operation:'resource.create'},cookie)).status,404);
 await call('logout',{},cookie);
 assert.equal((await call('management-overview',{},cookie,{env:testEnv})).status,401);
});
