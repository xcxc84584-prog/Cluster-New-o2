import assert from 'node:assert/strict';
import test from 'node:test';
import {createPluginGateway,parsePluginCommand} from '../../modules/plugin-core/gateway.mjs';
import {createKeyedScheduler,createSingleflight} from '../../modules/plugin-core/concurrency.mjs';
import {createPluginTaskLedger,makeScopedIdempotencyKey} from '../../modules/plugin-core/task-ledger.mjs';
import {createImageRefStore,createRemoteImagineProvider} from '../../modules/imagine/adapter.mjs';
import {safeFetch} from '../../modules/web/ssrf.mjs';
import {
 calibrateModelServer,
 createExternalSearchAdapter,
 createModelServerStore,
 createNativeWebToolAdapter,
 testModelServer,
} from '../../modules/web/providers.mjs';
import {createWebHandler} from '../../modules/web/engine.mjs';
import {createChatPlugins} from '../../modules/chat/plugin-host.mjs';
import {activityIconPath,createActivityBatchScheduler,normalizeToolActivity} from '../../modules/chat/tool-activity.mjs';
import {agentRoute} from '../src/agent.mjs';
import {digest} from '../src/google-oauth.mjs';

function makePng(width=16,height=16){
 const buf=new Uint8Array(33);
 buf.set([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82],0);
 buf[16]=(width>>>24)&0xff;buf[17]=(width>>>16)&0xff;buf[18]=(width>>>8)&0xff;buf[19]=width&0xff;
 buf[20]=(height>>>24)&0xff;buf[21]=(height>>>16)&0xff;buf[22]=(height>>>8)&0xff;buf[23]=height&0xff;
 buf[24]=8;buf[25]=6;
 return buf;
}

function bytesToB64(bytes){
 return Buffer.from(bytes).toString('base64');
}

function memStorage(){
 const map=new Map();
 return {
  getItem:k=>map.get(k)??null,
  setItem:(k,v)=>map.set(k,String(v)),
  _dump:()=>JSON.stringify([...map.entries()]),
 };
}

test('R2 PRD-01/03: Fail-closed gateway, auth snapshot cache & permVersion invalidation, idempotent quota reserve/settle/release, trace, PLUGIN_UNAVAILABLE',async()=>{
 // 1. Missing authorize hook MUST fail closed with PLUGIN_AUTH_NOT_CONFIGURED
 const noAuthGw=createPluginGateway({
  handlers:{imagine:async()=>({status:'SUCCESS'})},
 });
 const unauthRes=await noAuthGw.dispatch({source:'chat',actorId:'a1',command:'imagine inspect --source-ref img_1'});
 assert.equal(unauthRes.status,'ERROR');
 assert.equal(unauthRes.error_code,'PLUGIN_AUTH_NOT_CONFIGURED');

 // 2. Auth snapshot cache reuses within same task+actor+permVersion for R actions, invalidates on permVersion change
 let authCalls=0;
 let permVer=1;
 let reserves=0,settles=0,releases=0;
 const gw=createPluginGateway({
  handlers:{
   imagine:async({spec,params})=>{
    if(params['source-ref']==='boom')return {status:'ERROR',error:{code:'IMAGINE_FAIL',reason:'boom'}};
    return {status:'SUCCESS',result_ref:'img_ok',summary:{action:spec.action},usage:{local_ops:1}};
   },
  },
  getPermissionVersion:()=>permVer,
  authorize:async()=>{authCalls++;return true;},
  quota:{
   reserve:async()=>{reserves++;return {id:'res_'+reserves};},
   settle:async()=>{settles++;},
   release:async()=>{releases++;},
  },
 });

 const r1=await gw.dispatch({source:'chat',actorId:'a1',taskId:'task-1',command:'imagine inspect --source-ref img_1',idempotencyKey:'k1'});
 assert.equal(r1.status,'SUCCESS');
 assert.deepEqual(r1.trace,['entry','registry','gateway','provider','result_ref:img_ok']);
 const r2=await gw.dispatch({source:'chat',actorId:'a1',taskId:'task-1',command:'imagine inspect --source-ref img_1',idempotencyKey:'k1'});
 assert.equal(r2.status,'SUCCESS');
 assert.equal(authCalls,1);
 assert.equal(gw.getAuthStats().hits,1);
 // Idempotent quota settlement: retry with same idempotencyKey MUST NOT double-settle
 assert.equal(reserves,2);
 assert.equal(settles,1);

 // Permission version change forces live re-verification
 permVer=2;
 await gw.dispatch({source:'chat',actorId:'a1',taskId:'task-1',command:'imagine inspect --source-ref img_1'});
 assert.equal(authCalls,2);

 // Failed execution releases reservation instead of settling
 const failed=await gw.dispatch({source:'chat',actorId:'a1',taskId:'task-2',command:'imagine inspect --source-ref boom'});
 assert.equal(failed.status,'ERROR');
 assert.equal(releases,1);

 // Missing handler returns explicit PLUGIN_UNAVAILABLE before quota reservation
 const reservesBefore=reserves;
 const missing=await gw.dispatch({source:'chat',actorId:'a1',command:'web search --query "hi"'});
 assert.equal(missing.status,'ERROR');
 assert.equal(missing.error_code,'PLUGIN_UNAVAILABLE');
 assert.equal(reserves,reservesBefore);
});

test('R2 PRD-02: MCP tools/list stays single wps with discoverable imagine/web summary and full enqueue -> claim -> gateway -> encrypted poll round-trip',async()=>{
 const bearer='o2o_'+'a'.repeat(64);
 const tokenHash=await digest(bearer);
 const env={O2_FLOW_KEY:'r2-test-flow-key'};
 const session={id:crypto.randomUUID(),actor_id:crypto.randomUUID(),online:true,json_mib:4,expires_at:new Date(Date.now()+60000).toISOString()};
 const tasks=new Map();

 const db={
  logs:[],
  session:async()=>({id:session.actor_id}),
  agent:{
   agent:async h=>h===tokenHash?session:null,
   browser:async()=>session,
   enqueue:async(sid,id,cipher)=>{
    const row={id,session_id:sid,state:'QUEUED',request_cipher:cipher,result_cipher:null,created_at:new Date().toISOString(),expires_at:new Date(Date.now()+60000).toISOString(),server_now:new Date().toISOString()};
    tasks.set(id,row);
    return row;
   },
   busy:async()=>null,
   claim:async sid=>{
    const row=[...tasks.values()].find(t=>t.session_id===sid&&t.state==='QUEUED');
    if(!row)return null;
    row.state='CLAIMED';
    row.claimed_at=new Date().toISOString();
    return row;
   },
   complete:async(sid,id,cipher)=>{
    const row=tasks.get(id);
    if(!row||row.session_id!==sid)return null;
    row.state='DONE';
    row.result_cipher=cipher;
    return row;
   },
   poll:async(sid,id)=>{
    const row=tasks.get(id);
    return row&&row.session_id===sid?row:null;
   },
  },
 };

 const mcpCall=(body,tok=bearer)=>agentRoute(new Request('https://cluster.test/mcp',{
  method:'POST',
  headers:{'Content-Type':'application/json',Accept:'application/json',Authorization:`Bearer ${tok}`},
  body:JSON.stringify(body),
 }),env,db);

 // 1. tools/list stays single 'wps' and exposes imagine/web discovery in description
 const listRes=await (await mcpCall({jsonrpc:'2.0',id:1,method:'tools/list'})).json();
 assert.deepEqual(listRes.result.tools.map(t=>t.name),['wps']);
 assert.match(listRes.result.tools[0].description,/Imagine \(/);
 assert.match(listRes.result.tools[0].description,/Web \(/);

 // 2. Reject missing/invalid session token
 const noAuth=await mcpCall({jsonrpc:'2.0',id:2,method:'tools/list'},'o2o_'+'b'.repeat(64));
 assert.equal(noAuth.status,401);

 // 3. Reject unknown plugin command
 const unknownRes=await (await mcpCall({jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'wps',arguments:{command:'imagine teleport --to mars'}}})).json();
 assert.equal(unknownRes.result.isError,true);
 assert.match(unknownRes.result.content[0].text,/PLUGIN_UNKNOWN_COMMAND/);

 // 4. Full enqueue -> claim -> parsePluginCommand -> createPluginGateway -> complete -> poll
 const enqueueRes=await (await mcpCall({jsonrpc:'2.0',id:4,method:'tools/call',params:{name:'wps',arguments:{command:'web search --query "cluster r2"'}}})).json();
 const queued=JSON.parse(enqueueRes.result.content[0].text);
 assert.equal(queued.status,'QUEUED');

 const claimReq=new Request('https://cluster.test/api/v1/agent',{
  method:'POST',
  headers:{Origin:'https://cluster.test','Content-Type':'application/json',Cookie:'__Host-cluster-o2='+'C'.repeat(43)},
  body:JSON.stringify({op:'claim',channel:crypto.randomUUID()}),
 });
 const claimed=(await (await agentRoute(claimReq,env,db)).json()).output;
 assert.equal(claimed.id,queued.task_id);
 assert.equal(parsePluginCommand(claimed.command).spec.id,'web.search');

 const webHandler=createWebHandler({
  searchProvider:async({query})=>({provider:'mock',results:[{title:`Result for ${query}`,url:'https://example.com/r2',snippet:'ok'}]}),
 });
 const gw=createPluginGateway({handlers:{web:webHandler.handle},authorize:async()=>true});
 const execRes=await gw.dispatch({source:'mcp',actorId:session.actor_id,agentSession:session.id,command:claimed.command});
 assert.equal(execRes.status,'SUCCESS');

 const completeReq=new Request('https://cluster.test/api/v1/agent',{
  method:'POST',
  headers:{Origin:'https://cluster.test','Content-Type':'application/json',Cookie:'__Host-cluster-o2='+'C'.repeat(43)},
  body:JSON.stringify({op:'complete',channel:crypto.randomUUID(),id:claimed.id,result:execRes}),
 });
 assert.equal((await agentRoute(completeReq,env,db)).status,200);

 // 5. Cross-actor / other session cannot poll
 const otherSession=crypto.randomUUID();
 assert.equal(await db.agent.poll(otherSession,queued.task_id),null);

 // 6. Authorized poll returns decrypted normalized gateway result
 const pollRes=await (await mcpCall({jsonrpc:'2.0',id:5,method:'tools/call',params:{name:'wps',arguments:{task_id:queued.task_id}}})).json();
 const polled=JSON.parse(pollRes.result.content[0].text);
 assert.equal(polled.status,'SUCCESS');
 assert.equal(polled.summary.total,1);
});

test('R2 PRD-04: modelServerStore persists across instances, strips secrets at write time, and emits signal-only invalidations',()=>{
 const storage=memStorage();
 const signals=[];
 const storeA=createModelServerStore({storage,onInvalidate:s=>signals.push(s)});
 storeA.set('actor1','openai-web-search',{
  toolName:'web_search_r2',
  apiKey:'sk-secret-123',
  headers:{'X-Api-Key':'top-secret',Authorization:'Bearer abc'},
 });
 storeA.saveCalibrationDraft('actor1','openai-web-search',{proposedPatch:{token:'draft-secret',status:'READY'}});

 // Secrets never persisted into storage or history
 const dumped=storage._dump();
 assert.equal(dumped.includes('sk-secret-123'),false);
 assert.equal(dumped.includes('top-secret'),false);
 assert.equal(dumped.includes('draft-secret'),false);

 // Cross-tab invalidation carries only {kind, id, version}
 assert.equal(signals.length,1);
 assert.deepEqual(Object.keys(signals[0]).sort(),['id','kind','version']);
 assert.equal(signals[0].kind,'model_server');
 assert.equal(signals[0].version,1);

 // Rehydrated store keeps version & config cleanly
 const storeB=createModelServerStore({storage});
 const info=storeB.inspect('actor1','openai-web-search');
 assert.equal(info.version,1);
 assert.equal(info.config.toolName,'web_search_r2');
 assert.equal(info.has_calibration_draft,true);
});

test('R2 PRD-05: taskLedger enforces state machine, scoped actor idempotency, and rejects unbacked BACKEND_PERSISTED',()=>{
 const kA=makeScopedIdempotencyKey({actorId:'actorA',command:'imagine generate --prompt "cat"',userKey:'req-1'});
 const kB=makeScopedIdempotencyKey({actorId:'actorB',command:'imagine generate --prompt "cat"',userKey:'req-1'});
 const kA2=makeScopedIdempotencyKey({actorId:'actorA',command:'imagine generate --prompt "dog"',userKey:'req-1'});
 assert.notEqual(kA,kB);
 assert.notEqual(kA,kA2);

 const ledger=createPluginTaskLedger({storage:memStorage()});
 assert.throws(
  ()=>ledger.begin({actorId:'actorA',plugin:'imagine',action:'generate',executionScope:'BACKEND_PERSISTED'}),
  {code:'PLUGIN_DURABLE_WORKER_REQUIRED'}
 );
 const durable=ledger.begin({actorId:'actorA',plugin:'imagine',action:'generate',executionScope:'BACKEND_PERSISTED',hasDurableWorker:true});
 assert.equal(durable.execution_scope,'BACKEND_PERSISTED');

 const task=ledger.begin({actorId:'actorA',plugin:'imagine',action:'generate',idempotencyKey:kA,initialState:'QUEUED'});
 ledger.update(task.task_id,{state:'RUNNING'});
 ledger.update(task.task_id,{state:'PUBLISHING',stage:'PUBLISHING_TO_CHAT'});
 ledger.update(task.task_id,{state:'DONE',published_refs:['img_1']});
 assert.deepEqual(ledger.get(task.task_id).published_refs,['img_1']);
 // Illegal regression from terminal DONE -> QUEUED rejected
 assert.throws(()=>ledger.update(task.task_id,{state:'QUEUED'}),{code:'PLUGIN_INVALID_TRANSITION'});
});

test('R2 PRD-06/07/08: Remote Imagine provider, atomic batch publish with rollback, and paramsKey thumbnail cache budget',async()=>{
 // PRD-06 unconfigured fails explicitly
 const unconf=createRemoteImagineProvider({});
 await assert.rejects(()=>unconf.generate({prompt:'x'}),{code:'IMAGINE_PROVIDER_UNAVAILABLE'});

 // PRD-06 configured contract + split timing breakdown + timeout
 const png=makePng(48,48);
 const remote=createRemoteImagineProvider({
  endpoint:'https://imagine.example.test/v1',
  apiKey:'k-test',
  fetcher:async()=>Response.json({data:[{b64_json:bytesToB64(png),name:'r.png'}],usage:{tokens:9}}),
 });
 const gen=await remote.generate({prompt:'sunset',count:1});
 assert.equal(gen.images.length,1);
 assert.equal(gen.images[0].meta.width,48);
 assert.equal(typeof gen.timing.provider_ms,'number');
 assert.equal(typeof gen.timing.validate_ms,'number');

 const slow=createRemoteImagineProvider({
  endpoint:'https://imagine.example.test/v1',
  apiKey:'k-test',
  timeoutMs:25,
  fetcher:(_url,init)=>new Promise((_res,rej)=>{init.signal.addEventListener('abort',()=>rej(new Error('aborted')));}),
 });
 await assert.rejects(()=>slow.generate({prompt:'slow'}),{code:'IMAGINE_PROVIDER_TIMEOUT'});

 // PRD-07 atomic batch publish succeeds in one call and rolls back orphan refs on failure
 let batchCalls=0;
 const published=[];
 const refStore=createImageRefStore();
 const host=createChatPlugins({
  actorId:'actorA',
  roomId:'roomA',
  authorize:async()=>true,
  refStore,
  publishBatch:async(_target,items)=>{batchCalls++;published.push(...items);},
  providers:{imagine:{generate:async({count})=>({images:Array.from({length:count},(_,i)=>({bytes:makePng(20+i,20),name:`b-${i}.png`}))})}},
 });
 const ok=await host.run({command:'imagine generate --prompt "batch" --count 3',idempotencyKey:'batch-1'},{id:'msg-1'});
 assert.equal(ok.status,'SUCCESS');
 assert.equal(batchCalls,1);
 assert.equal(published.length,3);
 assert.equal(refStore.size(),3);

 // Duplicate completed idempotencyKey does NOT re-publish
 const dup=await host.run({command:'imagine generate --prompt "batch" --count 3',idempotencyKey:'batch-1'},{id:'msg-1'});
 assert.equal(dup.deduplicated,true);
 assert.equal(batchCalls,1);

 // Mid-batch failure rolls back generated orphan refs
 const failRefs=createImageRefStore();
 const failHost=createChatPlugins({
  actorId:'actorA',
  roomId:'roomA',
  authorize:async()=>true,
  refStore:failRefs,
  publishBatch:async()=>{throw Object.assign(new Error('disk full'),{code:'QUOTA_EXCEEDED'});},
  providers:{imagine:{generate:async()=>({images:[{bytes:makePng(24,24)}]})}},
 });
 await assert.rejects(()=>failHost.run({command:'imagine generate --prompt "fail"'},{id:'msg-2'}),{code:'QUOTA_EXCEEDED'});
 assert.equal(failRefs.size(),0);

 // PRD-08 thumbnail cache keys by sha256:paramsKey and enforces byte-budget LRU eviction
 const thumbStore=createImageRefStore({maxThumbnailBytes:10});
 const saved=thumbStore.put({bytes:png});
 thumbStore.setThumbnail(saved.sha256,new Uint8Array(6),'64x64');
 thumbStore.setThumbnail(saved.sha256,new Uint8Array(6),'128x128');
 assert.equal(thumbStore.getThumbnail(saved.sha256,'64x64'),null); // evicted
 assert.equal(thumbStore.getThumbnail(saved.sha256,'128x128').byteLength,6); // hit
 const stats=thumbStore.getStats();
 assert.equal(stats.thumbnail_bytes,6);
 assert.equal(stats.authoritative_bytes,png.byteLength);
 assert.ok(stats.evictions>=1);
 assert.equal(stats.cache_hits,1);
 assert.equal(stats.cache_misses,1);
});

test('R2 PRD-09/10: External search & native web adapters, diagnostic repair hints, fail-closed WEB_EGRESS_UNPINNED, and redirect header stripping',async()=>{
 // PRD-10 default strict fail-closed rejects unpinned fetch even with resolveHost
 await assert.rejects(
  safeFetch({url:'https://example.com/data',resolveHost:async()=>['93.184.216.34'],fetcher:async()=>new Response('ok')}),
  {code:'WEB_EGRESS_UNPINNED'}
 );

 // Cross-origin redirect strips Authorization/Cookie/X-Api-Key and drops Host override
 const seenHeaders=[];
 const fetched=await safeFetch({
  url:'https://origin-a.example.com/start',
  headers:{Authorization:'Bearer secret',Cookie:'s=1','X-Api-Key':'k','Host':'evil.internal',Accept:'text/plain'},
  resolveHost:async()=>['93.184.216.34'],
  allowUnpinnedFetch:true,
  fetcher:async(url,init)=>{
   seenHeaders.push({url,headers:init.headers});
   if(url.startsWith('https://origin-a.example.com'))return new Response(null,{status:302,headers:{location:'https://origin-b.example.com/end'}});
   return new Response('done',{status:200,headers:{'content-type':'text/plain'}});
  },
 });
 assert.equal(fetched.status,200);
 assert.equal(fetched.dns_ip_bound,false);
 assert.equal(seenHeaders[0].headers.Host,undefined);
 assert.equal(seenHeaders[1].headers.Authorization,undefined);
 assert.equal(seenHeaders[1].headers.Cookie,undefined);
 assert.equal(seenHeaders[1].headers['X-Api-Key'],undefined);
 assert.equal(seenHeaders[1].headers.Accept,'text/plain');

 // PRD-09 ExternalSearchAdapter & NativeWebToolAdapter
 const extSearch=createExternalSearchAdapter({
  endpoint:'https://search.example.test/api',
  apiKey:'k-search',
  resolveHost:async()=>['93.184.216.34'],
  allowUnpinnedFetch:true,
  fetcher:async()=>Response.json({results:[{title:'Hit',url:'https://example.com/hit',snippet:'Snippet'}]}),
 });
 const extOut=await extSearch({query:'hello'});
 assert.equal(extOut.results.length,1);

 const store=createModelServerStore();
 const nativeSearch=createNativeWebToolAdapter({
  modelServerStore:store,
  actorId:'actor1',
  endpoint:'https://model.example.test/web',
  apiKey:'k-native',
  fetcher:async()=>Response.json({output:{results:[{title:'Native',url:'https://example.com/native',snippet:'OK'}]}}),
 });
 const nativeOut=await nativeSearch({query:'hello'});
 assert.equal(nativeOut.results[0].title,'Native');

 // Calibration and diagnostic failures include location and repair_hint
 const calErr=await calibrateModelServer({store,actorId:'actor1',id:'openai-web-search',probe:async()=>({ok:false,error_code:'AUTH_FAILED'})});
 assert.ok(calErr.location&&calErr.repair_hint);
 const testErr=await testModelServer({store,actorId:'actor1',id:'openai-web-search',runner:async()=>({ok:false,error_code:'EMPTY_RESULT'})});
 assert.ok(testErr.location&&testErr.repair_hint);
});

test('R2 PRD-17/19: KeyedScheduler runs independent reads concurrently and serializes same-key writes; Singleflight never crosses tenant boundaries',async()=>{
 const sched=createKeyedScheduler({maxConcurrent:4,maxQueue:16});
 let concurrentReads=0,maxReads=0;
 await Promise.all([1,2,3,4].map(()=>sched.run({key:'r',serialize:false},async()=>{
  concurrentReads++;
  if(concurrentReads>maxReads)maxReads=concurrentReads;
  await new Promise(r=>setTimeout(r,15));
  concurrentReads--;
 })));
 assert.ok(maxReads>=2,`expected concurrent reads >= 2, got ${maxReads}`);

 const order=[];
 await Promise.all([
  sched.run({key:'img_1',serialize:true},async()=>{order.push('a-start');await new Promise(r=>setTimeout(r,15));order.push('a-end');}),
  sched.run({key:'img_1',serialize:true},async()=>{order.push('b-start');await new Promise(r=>setTimeout(r,5));order.push('b-end');}),
 ]);
 assert.deepEqual(order,['a-start','a-end','b-start','b-end']);

 // Tenant-scoped Singleflight in createWebHandler
 let searchCalls=0;
 const webHandler=createWebHandler({
  searchProvider:async({query})=>{
   searchCalls++;
   await new Promise(r=>setTimeout(r,15));
   return {provider:'mock',results:[{title:query,url:'https://example.com/1',snippet:'s'}]};
  },
 });
 const gw=createPluginGateway({handlers:{web:webHandler.handle},authorize:async()=>true});
 await Promise.all([
  gw.dispatch({source:'chat',actorId:'actorA',permissionVersion:1,command:'web search --query "same"'}),
  gw.dispatch({source:'chat',actorId:'actorA',permissionVersion:1,command:'web search --query "same"'}),
  gw.dispatch({source:'chat',actorId:'actorB',permissionVersion:1,command:'web search --query "same"'}),
  gw.dispatch({source:'chat',actorId:'actorA',permissionVersion:2,command:'web search --query "same"'}),
 ]);
 // Same actorA+v1 coalesced (1 call), actorB+v1 separate (1 call), actorA+v2 separate (1 call) => 3 total!
 assert.equal(searchCalls,3);
 assert.equal(webHandler.getSingleflightStats().hits,1);
});

test('R2 PRD-11/12/13: Activity icons, monotonic ordering, visibility gating, and 10,000-event batch stress test never drop terminal states',async()=>{
 assert.ok(activityIconPath('sparkles').length>10);
 assert.ok(activityIconPath('search').length>10);
 assert.ok(activityIconPath('unknown').length>10);

 const desc=normalizeToolActivity({task_id:'t1',operation_id:'op1',tool:'imagine',action:'generate',phase:'GENERATING',state:'running',started_at:12345},'zh');
 assert.equal(desc.started_at,12345);
 assert.equal(desc.task_id,'t1');

 let visible=false;
 const flushed=[];
 let nowMs=0;
 const batcher=createActivityBatchScheduler({
  intervalMs:50,
  isVisible:()=>visible,
  requestFrame:cb=>queueMicrotask(cb),
  now:()=>nowMs,
  onFlush:rows=>flushed.push(...rows),
 });

 // 10,000 rapid updates while hidden must not flood flushes
 for(let i=0;i<10000;i++){
  nowMs=i;
  batcher.push({task_id:'stress',tool:'imagine',action:'generate',phase:'GENERATING',state:'running',done:i,total:10000,unit:'px'});
 }
 assert.equal(flushed.length,0);

 // Regression update (lower done) rejected monotonically
 batcher.push({task_id:'stress',tool:'imagine',action:'generate',phase:'GENERATING',state:'running',done:50,total:10000,unit:'px'});
 assert.equal(batcher.getLatest('stress').done,9999);

 // Terminal state MUST flush immediately even when hidden
 batcher.push({task_id:'stress',tool:'imagine',action:'generate',phase:'DONE',state:'done',done:10000,total:10000,unit:'px'});
 assert.equal(flushed.length,1);
 assert.equal(flushed[0].state,'done');

 // Post-terminal regression dropped
 batcher.push({task_id:'stress',tool:'imagine',action:'generate',phase:'GENERATING',state:'running',done:10,total:10000,unit:'px'});
 assert.equal(batcher.getLatest('stress').state,'done');
 assert.ok(batcher.getStats().regressed_dropped>=2);
});
