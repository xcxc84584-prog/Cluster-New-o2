import assert from 'node:assert/strict';
import test from 'node:test';
import {
 createPluginCapabilityRegistry,
 defaultPluginRegistry,
 IMAGINE_COMMANDS,
 WEB_COMMANDS,
} from '../../modules/plugin-core/registry.mjs';
import {createPluginGateway,parsePluginCommand} from '../../modules/plugin-core/gateway.mjs';
import {validateImageBytes} from '../../modules/imagine/image-validator.mjs';
import {createImageProcessor} from '../../modules/imagine/image-processor.mjs';
import {
 createImageArtifactStore,
 createImageRefStore,
 createImagineHandler,
 createCollabPluginHandoff,
 stageImageStreamChunks,
 toChatImageAttachment,
} from '../../modules/imagine/adapter.mjs';
import {createPluginTaskLedger} from '../../modules/plugin-core/task-ledger.mjs';
import {createChatPlugins} from '../../modules/chat/plugin-host.mjs';
import {PROFILE_VERSION} from '../../modules/core/ai-profile.mjs';
import {supportsImage,isViewableImage} from '../../modules/chat/image-viewer.mjs';
import {assertSafeHttpUrl,isPrivateOrReservedIp,safeFetch} from '../../modules/web/ssrf.mjs';
import {extractWebContent,formatWebCitationDocument} from '../../modules/web/extractor.mjs';
import {
 calibrateModelServer,
 createModelServerStore,
 DEFAULT_WEB_PROVIDERS,
 testModelServer,
} from '../../modules/web/providers.mjs';
import {createWebHandler} from '../../modules/web/engine.mjs';
import {createActivityThrottle,formatActivitySummary,normalizeToolActivity,phaseLabel} from '../../modules/chat/tool-activity.mjs';
import {chatRoute as rawChatRoute,imagineTool,webTool} from '../src/plugins/chat-api.mjs';

function makePng(width=16,height=16){
 const buf=new Uint8Array(33);
 buf.set([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82],0);
 buf[16]=(width>>>24)&0xff;buf[17]=(width>>>16)&0xff;buf[18]=(width>>>8)&0xff;buf[19]=width&0xff;
 buf[20]=(height>>>24)&0xff;buf[21]=(height>>>16)&0xff;buf[22]=(height>>>8)&0xff;buf[23]=height&0xff;
 buf[24]=8;buf[25]=6;
 return buf;
}

function makeJpeg(width=32,height=24){
 const buf=new Uint8Array(13);
 buf.set([0xff,0xd8,0xff,0xc0,0x00,0x09,0x08],0);
 buf[7]=(height>>8)&0xff;buf[8]=height&0xff;
 buf[9]=(width>>8)&0xff;buf[10]=width&0xff;
 buf[11]=0xff;buf[12]=0xd9;
 return buf;
}

test('S1 PRD-01/02/03: Plugin registry rejects duplicates, generates Chat/MCP schemas, and Gateway normalizes contracts',async()=>{
 assert.equal(IMAGINE_COMMANDS.length,7);
 assert.equal(WEB_COMMANDS.length,15);
 assert.throws(()=>createPluginCapabilityRegistry([IMAGINE_COMMANDS,IMAGINE_COMMANDS]),{code:'PLUGIN_COMMAND_DUPLICATE'});
 assert.ok(defaultPluginRegistry.exportHelp('zh','imagine').includes('imagine generate'));
 assert.equal(imagineTool.name,'imagine_cli');
 assert.equal(webTool.name,'web_cli');
 const mcpMeta=defaultPluginRegistry.toMcpMetadata();
 assert.equal(mcpMeta.plugins.imagine.length,7);
 assert.equal(mcpMeta.plugins.web.length,15);

 // Reject large inline Base64 in CLI commands
 assert.throws(()=>parsePluginCommand(`imagine inspect --source-ref "data:image/png;base64,${'A'.repeat(1100)}"`),{code:'PLUGIN_INLINE_BINARY_REJECTED'});

 // Gateway across cli, chat, mcp produces equivalent normalized results and enforces RWXD + quota
 const auditEvents=[];
 let quotaCalls=0;
 const gateway=createPluginGateway({
  handlers:{imagine:async({spec})=>({phase:'DONE',status:'SUCCESS',result_ref:'img_1',summary:{action:spec.action},usage:{local_ops:1}})},
  authorize:async ctx=>ctx.params['source-ref']!=='forbidden',
  audit:e=>auditEvents.push(e),
  quota:{check:async()=>{quotaCalls++;},record:async()=>{}},
 });
 for(const source of ['cli','chat','mcp']){
  const res=await gateway.dispatch({
   source,
   actorId:'actorA',
   roomId:'room1',
   ...(source==='mcp'?{agentSession:'sess-1'}:{}),
   command:'imagine inspect --source-ref img_1',
  });
  assert.equal(res.status,'SUCCESS');
  assert.equal(res.result_ref,'img_1');
  assert.ok(res.task_id&&res.operation_id);
 }
 assert.equal(quotaCalls,3);
 assert.ok(auditEvents.length>=6);

 const denied=await gateway.dispatch({source:'chat',actorId:'actorA',command:'imagine inspect --source-ref forbidden'});
 assert.equal(denied.status,'ERROR');
 assert.equal(denied.error_code,'PLUGIN_PERMISSION_DENIED');

 const abort=new AbortController();abort.abort();
 const cancelled=await gateway.dispatch({source:'chat',actorId:'actorA',command:'imagine inspect --source-ref img_1',signal:abort.signal});
 assert.equal(cancelled.status,'CANCELLED');
 assert.equal(cancelled.error_code,'PLUGIN_CANCELLED');
});

test('S2-S3 PRD-07..15: Image validator, local processor, Viewer attachment adapter, cache cleanup, and binary Image Artifact CAS',async()=>{
 const png=makePng(64,48);
 const jpeg=makeJpeg(120,80);

 const vPng=validateImageBytes(png,{declaredMime:'image/png'});
 assert.equal(vPng.width,64);
 assert.equal(vPng.height,48);
 assert.equal(validateImageBytes(jpeg,{declaredMime:'image/jpeg'}).format,'jpeg');

 // Spoofed MIME and oversized/truncated headers rejected
 assert.throws(()=>validateImageBytes(png,{declaredMime:'image/jpeg'}),{code:'IMAGINE_MIME_MISMATCH'});
 assert.throws(()=>validateImageBytes(new Uint8Array([1,2,3,4,5,6,7,8,9,10])),{code:'IMAGINE_INVALID_HEADER'});
 assert.throws(()=>validateImageBytes(makePng(20000,20000)),{code:'IMAGINE_DIMENSIONS_EXCEEDED'});

 // Local processor preserves original and validates resized output
 const proc=createImageProcessor({
  resample:async({params})=>params.format==='jpeg'?makeJpeg(params.width,params.height):makePng(params.width,params.height),
 });
 const resized=await proc.transform({bytes:png,op:'resize',params:{width:32,height:24,format:'jpeg'}});
 assert.equal(resized.meta.width,32);
 assert.equal(resized.meta.height,24);
 assert.equal(resized.meta.mime,'image/jpeg');
 assert.equal(validateImageBytes(png).width,64); // original immutable

 // Attachment adapter is directly viewable by existing Image Viewer
 const attachment=toChatImageAttachment({id:'img_test1',bytes:png});
 assert.equal(supportsImage(attachment),true);
 assert.equal(isViewableImage(attachment),true);

 // Thumbnail cache removes orphan thumbnail when image is deleted
 const refStore=createImageRefStore();
 const saved=refStore.put({bytes:png,taskId:'t1'});
 refStore.setThumbnail(saved.sha256,new Uint8Array([1,2,3]));
 assert.equal(refStore.thumbnailCount(),1);
 refStore.delete(saved.ref_id);
 assert.equal(refStore.thumbnailCount(),0);

 // Multi-image generate & vision analyze
 const handler=createImagineHandler({
  refStore,
  processor:proc,
  provider:{
   generate:async({count})=>({images:Array.from({length:count},()=>({bytes:makePng(100,100)})),usage:{tokens:42}}),
   analyze:async({meta})=>({text:`Image ${meta.width}x${meta.height}`,usage:{tokens:15}}),
  },
 });
 const gateway=createPluginGateway({handlers:{imagine:handler},authorize:async()=>true});
 const gen=await gateway.dispatch({source:'chat',actorId:'actorA',command:'imagine generate --prompt "mountain" --count 2'});
 assert.equal(gen.status,'SUCCESS');
 assert.equal(gen.summary.count,2);
 assert.equal(gen.summary.images.length,2);

 const ana=await gateway.dispatch({source:'chat',actorId:'actorA',command:`imagine analyze --source-ref ${gen.result_ref}`});
 assert.equal(ana.status,'SUCCESS');
 assert.equal(ana.summary.text,'Image 100x100');

 // Binary Image Artifact CAS lifecycle
 const imgArtifacts=createImageArtifactStore({refStore});
 const art=imgArtifacts.create({name:'render.png',bytes:png,actorId:'actorA'});
 assert.throws(()=>imgArtifacts.exportAttachment({id:art.id}),{code:'ARTIFACT_COMMIT_REQUIRED'});
 assert.throws(()=>imgArtifacts.update({id:art.id,bytes:jpeg,ifRevision:99}),{code:'ARTIFACT_VERSION_CONFLICT'});
 const committed=imgArtifacts.commit({id:art.id,ifRevision:0,actorId:'actorA'});
 assert.equal(committed.commit.version,1);
 const exported=imgArtifacts.exportAttachment({id:art.id});
 assert.equal(exported.artifactId,art.id);
 assert.equal(isViewableImage(exported),true);
});

test('S4-S5 PRD-16..25: SSRF blocks private/metadata/rebinding/redirects, Extractor strips scripts, and Model Server calibration rolls back safely',async()=>{
 assert.equal(isPrivateOrReservedIp('127.0.0.1'),true);
 assert.equal(isPrivateOrReservedIp('10.0.0.5'),true);
 assert.equal(isPrivateOrReservedIp('169.254.169.254'),true);
 assert.equal(isPrivateOrReservedIp('172.16.0.1'),true);
 assert.equal(isPrivateOrReservedIp('192.168.1.1'),true);
 assert.equal(isPrivateOrReservedIp('::1'),true);
 assert.equal(isPrivateOrReservedIp('fe80::1'),true);
 assert.equal(isPrivateOrReservedIp('93.184.216.34'),false);

 for(const bad of ['http://localhost:8080/a','http://169.254.169.254/latest/meta-data','file:///etc/passwd','https://user:pass@example.com','http://intranet.internal/api']){
  assert.throws(()=>assertSafeHttpUrl(bad),bad);
 }

 // DNS rebinding blocked before fetch
 await assert.rejects(
  safeFetch({url:'https://rebind.example.com',resolveHost:async()=>['127.0.0.1'],fetcher:async()=>new Response('nope')}),
  {code:'WEB_SSRF_BLOCKED'}
 );

 // Redirect to private IP blocked
 await assert.rejects(
  safeFetch({
   url:'https://public.example.com/start',
   resolveHost:async()=>['93.184.216.34'],
   allowUnpinnedFetch:true,
   fetcher:async()=>new Response(null,{status:302,headers:{location:'http://10.0.0.1/secret'}}),
  }),
  {code:'WEB_SSRF_BLOCKED'}
 );

 // Extractor strips scripts and preserves citations
 const html='<html><head><title>Test &amp; Page</title><script>alert(1)</script></head><body><p>Hello world</p><a href="/docs">Docs</a></body></html>';
 const extracted=extractWebContent(html,{url:'https://example.com/home'});
 assert.equal(extracted.untrusted,true);
 assert.equal(extracted.title,'Test & Page');
 assert.ok(!extracted.text.includes('alert(1)'));
 assert.equal(extracted.links[0].url,'https://example.com/docs');
 const mdCitation=formatWebCitationDocument(extracted,{format:'md'});
 assert.ok(mdCitation.includes('https://example.com/home'));

 // Model server catalog, secret-free export, calibration failure preservation, and rollback
 const msStore=createModelServerStore();
 assert.equal(DEFAULT_WEB_PROVIDERS.every(p=>p.status==='UNCONFIGURED'),true);
 msStore.set('actorA','openai-web-search',{toolName:'web_search_v2',apiKey:'SECRET_SHOULD_NOT_EXPORT'});
 const exported=msStore.exportConfig('actorA','openai-web-search');
 assert.equal(JSON.stringify(exported).includes('SECRET_SHOULD_NOT_EXPORT'),false);

 const failedCal=await calibrateModelServer({
  store:msStore,
  actorId:'actorA',
  id:'openai-web-search',
  apply:true,
  probe:async()=>({ok:false,error_code:'AUTH_FAILED'}),
 });
 assert.equal(failedCal.status,'ERROR');
 assert.equal(failedCal.schema_valid,true);
 assert.equal(failedCal.live_probe_ok,false);
 assert.equal(failedCal.applied,false);
 assert.equal(msStore.inspect('actorA','openai-web-search').config.toolName,'web_search_v2');

 const okCal=await calibrateModelServer({
  store:msStore,
  actorId:'actorA',
  id:'openai-web-search',
  apply:true,
  probe:async()=>({ok:true,detectedToolName:'web_search_2026'}),
 });
 assert.equal(okCal.status,'SUCCESS');
 assert.equal(okCal.applied,true);
 assert.equal(msStore.inspect('actorA','openai-web-search').config.toolName,'web_search_2026');
 const rolled=msStore.rollback('actorA','openai-web-search');
 assert.equal(rolled.config.toolName,'web_search_v2');

 // Diagnostics test
 const diagFail=await testModelServer({store:msStore,actorId:'actorA',id:'openai-web-search',runner:async()=>({ok:false,error_code:'RATE_LIMITED'})});
 assert.equal(diagFail.error_code,'RATE_LIMITED');
 assert.ok(diagFail.suggestion);

 // Web handler search + extract end-to-end via Gateway
 const webHandler=createWebHandler({
  searchProvider:async()=>({provider:'mock',results:[{title:'One',url:'https://example.com/1',snippet:'S1'},{title:'Dup',url:'https://example.com/1',snippet:'S1'}]}),
  resolveHost:async()=>['93.184.216.34'],
  allowUnpinnedFetch:true,
  fetcher:async()=>new Response(html,{status:200,headers:{'content-type':'text/html'}}),
  modelServerStore:msStore,
 });
 const webGateway=createPluginGateway({handlers:{web:webHandler.handle},authorize:async()=>true});
 const searchRes=await webGateway.dispatch({source:'chat',actorId:'actorA',command:'web search --query "cluster"'});
 assert.equal(searchRes.status,'SUCCESS');
 assert.equal(searchRes.summary.total,1); // deduplicated
 const extractRes=await webGateway.dispatch({source:'mcp',actorId:'actorA',agentSession:'s1',command:'web extract --url https://example.com/home'});
 assert.equal(extractRes.status,'SUCCESS');
 assert.equal(extractRes.summary.title,'Test & Page');
});

test('S6 PRD-26..30: Unified Tool Activity Descriptor, 6-locale labels, and progress throttling never drop terminal states',()=>{
 for(const lang of ['zh','en','fr','ja','es','hi']){
  assert.ok(phaseLabel('GENERATING',lang));
  assert.ok(phaseLabel('SEARCHING',lang));
  assert.ok(phaseLabel('PROBING_PROVIDER',lang));
 }
 const desc=normalizeToolActivity({tool:'imagine',action:'generate',phase:'GENERATING',state:'running',done:1,total:2,unit:'image'},'zh');
 assert.equal(desc.icon,'sparkles');
 assert.equal(desc.done,1);
 assert.equal(desc.total,2);

 let t=1000;
 const throttle=createActivityThrottle({intervalMs:100,now:()=>t});
 assert.equal(throttle.shouldEmit('task1','running'),true);
 t=1020;
 assert.equal(throttle.shouldEmit('task1','running'),false);
 assert.equal(throttle.shouldEmit('task1','done'),true); // terminal state never dropped

 // Object summaries format cleanly instead of "[object Object]" and strip URL query params
 assert.equal(formatActivitySummary({kind:'image_result',count:2}),'2 image(s)');
 assert.equal(formatActivitySummary({kind:'vision_analysis',text:'Clear sky'}),'Clear sky');
 assert.equal(formatActivitySummary({results:[{url:'https://example.com'}]}),'1 result(s)');
 assert.equal(formatActivitySummary({url:'https://example.com/path?token=secret'}),'https://example.com/path');
 assert.equal(formatActivitySummary({unknown:true}),null);
 assert.equal(normalizeToolActivity({tool:'imagine',action:'generate',state:'done',summary:{kind:'image_result',count:1}}).summary,'1 image(s)');
});

test('S4 SSRF hardening blocks hex IPv4-mapped IPv6, NAT64, unspecified, and trailing-dot hostnames',async()=>{
 for(const ip of ['::ffff:127.0.0.1','::ffff:7f00:1','::ffff:169.254.169.254','0:0:0:0:0:0:0:1','64:ff9b::127.0.0.1','192.0.2.1','198.18.0.1','100.64.0.1']){
  assert.equal(isPrivateOrReservedIp(ip),true,`expected private/reserved: ${ip}`);
 }
 assert.equal(isPrivateOrReservedIp('2606:2800:220:1:248:1893:25c8:1946'),false);
 for(const badUrl of [
  'http://[::ffff:127.0.0.1]/',
  'http://[::ffff:7f00:1]/',
  'http://[::ffff:169.254.169.254]/latest/meta-data',
  'http://[0:0:0:0:0:0:0:1]/',
  'http://[64:ff9b::127.0.0.1]/',
  'http://localhost./',
  'http://metadata.google.internal./',
 ]){
  assert.throws(()=>assertSafeHttpUrl(badUrl),{code:'WEB_SSRF_BLOCKED'},badUrl);
 }
});

test('S7 PRD-31/33/34 & S8 PRD-36: Task ledger, Stream chunk staging, Collab handoff, Chat plugin host, and chatRoute gating',async()=>{
 // PRD-34 Task ledger with idempotency, scope tagging, cancel intent, and recovery
 const memStorage=(()=>{const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v)};})();
 const ledger=createPluginTaskLedger({storage:memStorage});
 const t1=ledger.begin({plugin:'imagine',action:'generate',executionScope:'SAME_DOCUMENT',idempotencyKey:'idem-1'});
 assert.equal(t1.deduplicated,false);
 assert.equal(t1.execution_scope,'SAME_DOCUMENT');
 const t1Dup=ledger.begin({plugin:'imagine',action:'generate',executionScope:'SAME_DOCUMENT',idempotencyKey:'idem-1'});
 assert.equal(t1Dup.deduplicated,true);
 assert.equal(t1Dup.task_id,t1.task_id);
 ledger.requestCancel(t1.task_id);
 assert.equal(ledger.get(t1.task_id).cancel_intent,true);
 const rehydrated=createPluginTaskLedger({storage:memStorage}).recover();
 assert.equal(rehydrated.find(r=>r.task_id===t1.task_id).state,'CANCELLED');

 // PRD-31 Stream chunk staging
 const bigPng=makePng(128,128);
 const staged=await stageImageStreamChunks(bigPng,{chunkBytes:16});
 assert.equal(staged.total_bytes,bigPng.byteLength);
 assert.equal(staged.chunks.length,Math.ceil(bigPng.byteLength/16));
 assert.equal(staged.mode,'DIRECT');

 // PRD-33 Collab ref-only fenced handoff
 const lease={agentId:'a1',fence:5,expiresAt:Date.now()+60000};
 const handoff=createCollabPluginHandoff({taskId:'t-1',plugin:'imagine',action:'generate',resultRef:'img_1',summary:{count:1},lease,currentFence:5});
 assert.equal(handoff.snapshot.result_ref,'img_1');
 assert.throws(()=>createCollabPluginHandoff({taskId:'t-1',plugin:'imagine',action:'generate',resultRef:'img_1',lease,currentFence:6}),{code:'COLLAB_FENCE_STALE'});
 assert.throws(()=>createCollabPluginHandoff({taskId:'t-1',plugin:'imagine',action:'generate',resultRef:'img_1',summary:{bytes:'secret'},lease,currentFence:5}),{code:'COLLAB_SNAPSHOT_FORBIDDEN_PAYLOAD'});

 // PRD-13/14 createChatPlugins publishes single and multi images directly without Base64 in tool JSON
 const published=[];
 const chatPlugins=createChatPlugins({
  actorId:'actorA',
  roomId:'roomA',
  authorize:async()=>true,
  publish:async(_target,att)=>{published.push(att);},
  providers:{
   imagine:{
    generate:async({count})=>({images:Array.from({length:count},(_,i)=>({bytes:makePng(40+i,40),name:`out-${i}.png`}))}),
   },
  },
 });
 const target={id:'msg-1'};
 const singleRes=await chatPlugins.run({command:'imagine generate --prompt "sky" --count 1'},target);
 assert.equal(singleRes.status,'SUCCESS');
 assert.equal(published.length,1);
 assert.equal(isViewableImage(published[0]),true);
 assert.equal(JSON.stringify(singleRes).includes('data:image/'),false);
 const multiRes=await chatPlugins.run({command:'imagine generate --prompt "sky" --count 2'},target);
 assert.equal(multiRes.status,'SUCCESS');
 assert.equal(published.length,3);

 // PRD-36 chatRoute plugin flag validation and disabled-tool rejection
 const actor={id:crypto.randomUUID(),kind:'visitor'};
 const env={O2_CHAT_WEB_MODEL:'fixture-model',O2_CHAT_WEB_KEY:'fixture-key'};
 const sse=events=>new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});
 const makeReq=body=>new Request('https://cluster.test/api/v1/chat',{
  method:'POST',
  headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},
  body:JSON.stringify({actorId:actor.id,op:'stream',model:'web',requestId:crypto.randomUUID(),taskId:crypto.randomUUID(),roomId:crypto.randomUUID(),profileLevel:'L3',profileVersion:PROFILE_VERSION,round:1,messages:[{role:'user',content:'Hi'}],tools:true,...body}),
 });
 const mkDb=()=>({
  session:async()=>actor,
  chatUsage:async()=>0,
  beginChatRound:async x=>({decision:'OK',snapshot:x.snapshot,remainingMs:x.snapshot.effectiveLimits.taskMs}),
  finishChatRound:async()=>true,
 });
 // Invalid plugins payload rejected with 400
 const badPlugins=await rawChatRoute(makeReq({plugins:{bad:true}}),env,mkDb(),{fetcher:()=>assert.fail('no upstream')});
 assert.equal(badPlugins.status,400);
 assert.equal((await badPlugins.json()).error.code,'INVALID_REQUEST');

 // Valid plugins payload exposes imagine_cli and web_cli
 let seenTools=null;
 const okPlugins=await rawChatRoute(makeReq({plugins:{imagine:true,web:true}}),env,mkDb(),{
  fetcher:async(url,init)=>{
   if(url.endsWith('/responses/input_tokens'))return Response.json({input_tokens:5});
   seenTools=JSON.parse(init.body).tools.map(t=>t.name);
   return sse([{type:'response.completed',response:{status:'completed',model:'fixture-model',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'ok'}]}],usage:{total_tokens:8,input_tokens:5,output_tokens:3}}}]);
  },
 });
 assert.equal(okPlugins.status,200);
 await okPlugins.text();
 assert.deepEqual(seenTools,['wps','artifact_cli','imagine_cli','web_cli']);

 // Disabled imagine_cli call rejected by enabledTools guard (AI_TOOL_LIMIT when tools=true)
 const disabledRes=await rawChatRoute(makeReq({}),env,mkDb(),{
  fetcher:async url=>{
   if(url.endsWith('/responses/input_tokens'))return Response.json({input_tokens:5});
   return sse([{type:'response.completed',response:{status:'completed',model:'fixture-model',output:[{type:'function_call',id:'fc_1',call_id:'call_1',name:'imagine_cli',arguments:JSON.stringify({command:'imagine generate --prompt "nope"',payload:null})}],usage:{total_tokens:8,input_tokens:5,output_tokens:3}}}]);
  },
 });
 assert.equal(disabledRes.status,200);
 assert.match(await disabledRes.text(),/AI_TOOL_LIMIT/);
});

