import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {deflateSync} from 'node:zlib';
import {chatRoute} from '../src/plugins/chat-api.mjs';
import {readImagineBinaryResponse,createImagineBinaryResponse,verifiedImage,decodeProviderImageStream,sanitizeStreamDiagnostic,IMAGINE_STREAM_TYPE} from '../../modules/imagine/image-stream.mjs';
import {createChatPlugins,createWorkerImagineProvider} from '../../modules/chat/plugin-host.mjs';
import {PROFILE_VERSION,IMAGINE_WEB_POLICY} from '../../modules/core/ai-main-core.mjs';

const crc32=buf=>{let c=~0;for(const b of buf){c^=b;for(let j=0;j<8;j++)c=(c>>>1)^((c&1)?0xedb88320:0)}return (~c)>>>0};
const pngChunk=(name,data)=>{const type=Buffer.from(name),crc=Buffer.alloc(4),len=Buffer.alloc(4);len.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([type,data])));return Buffer.concat([len,type,data,crc])};
function realPng(){
 const w=1550,h=1550,ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(w);ihdr.writeUInt32BE(h,4);ihdr[8]=8;ihdr[9]=2;
 const rows=Buffer.alloc((w*3+1)*h);for(let y=0;y<h;y++)randomBytes(w*3).copy(rows,y*(w*3+1)+1);
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),pngChunk('IHDR',ihdr),pngChunk('IDAT',deflateSync(rows)),pngChunk('IEND',Buffer.alloc(0))]);
}
const b64OnePx='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aMkAAAAASUVORK5CYII=';
const actor={id:crypto.randomUUID(),kind:'member'},db={session:async()=>actor,recordSystemEvent:async()=>{}};
const body=()=>({op:'image_generate',actorId:actor.id,model:'luna',modelId:'gpt-6-luna',key:'fixture-secret',provider:'openai',imageModel:'gpt-image-2.6-flare',prompt:'fixture',count:1,format:'png',profileLevel:'INF',profileVersion:PROFILE_VERSION,roomId:crypto.randomUUID(),taskId:crypto.randomUUID(),callId:crypto.randomUUID(),requestId:'op_'+crypto.randomUUID().replaceAll('-','')});
const invoke=(input,fetcher,signal)=>chatRoute(new Request('https://cluster.test/api/v1/chat',{method:'POST',headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},body:JSON.stringify(input),signal}),{},db,{fetcher});
const splitResponse=(raw,chunkSize=65537,contentType='application/json')=>{const all=new TextEncoder().encode(raw);let at=0;return new Response(new ReadableStream({pull(c){if(at>=all.length){c.close();return}const part=all.subarray(at,at+=chunkSize);c.enqueue(part)}}),{headers:{'Content-Type':contentType}})};

test('T01: structural JSON parser handles pretty-print, escaped b64_json key, escaped slashes, multi-byte UTF-8, and tiny chunk splits',async()=>{
 const escapedB64=b64OnePx.replaceAll('/','\\/').replace(/\+/g,'\\u002b');
 const promptText='星空銀河 🌌✨ テスト';
 const raw=`{\n  "created": 1735100000,\n  "data": [\n    {\n      "revised_prompt": ${JSON.stringify(promptText)},\n      "\\u006264_json": "${escapedB64}"\n    }\n  ],\n  "usage": {\n    "total_tokens": 42\n  }\n}`;
 // Chunk size 3 splits right through UTF-8 multi-byte characters and JSON \uXXXX escapes.
 const out=await decodeProviderImageStream(splitResponse(raw,3),null,1);
 assert.equal(out.data.length,1);
 assert.deepEqual(Buffer.from(out.data[0].bytes),Buffer.from(b64OnePx,'base64'));
 assert.equal(out.usage.total_tokens,42);
 assert.equal(out.diagnostics.phase,'PROVIDER_JSON_PARSE');
 assert.equal(out.diagnostics.media_type,'application/json');
 assert.equal(out.diagnostics.image_fields,1);
 assert.equal(out.diagnostics.bytes_read,Buffer.byteLength(raw,'utf8'));
 // Ensure exact UTF-8 byte accounting (non-ASCII chars weigh >1 byte unlike UTF-16 .length).
 const expectedMetaBytes=Buffer.byteLength(raw.replace(escapedB64,'__cluster_image_0__'),'utf8');
 assert.equal(out.diagnostics.meta_bytes,expectedMetaBytes);
 const rpEntry=out.diagnostics.field_summary.find(e=>e.path==='$.data[0].revised_prompt');
 assert.ok(rpEntry&&rpEntry.bytes>=Buffer.byteLength(promptText,'utf8'));
 const b64Entry=out.diagnostics.field_summary.find(e=>e.path==='$.data[0].b64_json');
 assert.equal(b64Entry?.type,'b64_string');
 assert.ok(!JSON.stringify(out.diagnostics).includes(promptText));
 assert.ok(!JSON.stringify(out.diagnostics).includes(b64OnePx.slice(0,16)));
});

test('T02: distinct PROVIDER_METADATA_LIMIT, PROVIDER_UNEXPECTED_CONTENT_TYPE, and PROVIDER_URL_OUTPUT_UNSUPPORTED without leaking secrets/URLs',async()=>{
 const bigMeta=JSON.stringify({created:1,extra:'星'.repeat(90000),data:[{b64_json:b64OnePx}]});
 assert.ok(bigMeta.length<IMAGINE_WEB_POLICY.imagineStreamMetadataBytes,'Fixture must exceed UTF-8 byte limit while staying below UTF-16 length');
 assert.ok(Buffer.byteLength(bigMeta,'utf8')>IMAGINE_WEB_POLICY.imagineStreamMetadataBytes);
 await assert.rejects(
  decodeProviderImageStream(splitResponse(bigMeta,16384),null,1),
  err=>{
   assert.equal(err.code,'IMAGINE_INVALID_RESPONSE');
   assert.equal(err.diagnostic.reason_code,'PROVIDER_METADATA_LIMIT');
   assert.equal(err.diagnostic.phase,'PROVIDER_JSON_STREAM');
   assert.ok(err.diagnostic.meta_bytes>IMAGINE_WEB_POLICY.imagineStreamMetadataBytes);
   assert.ok(Array.isArray(err.diagnostic.field_summary)&&err.diagnostic.field_summary.some(e=>e.path==='$.extra'));
   assert.ok(!JSON.stringify(err.diagnostic).includes('星'));
   assert.ok(!JSON.stringify(err.diagnostic).includes(b64OnePx.slice(0,16)));
   return true;
  }
 );

 // Non-JSON content-type (e.g. SSE stream)
 await assert.rejects(
  decodeProviderImageStream(new Response('data: {}\n\n',{headers:{'Content-Type':'text/event-stream; charset=utf-8'}}),null,1),
  err=>{
   assert.equal(err.diagnostic.reason_code,'PROVIDER_UNEXPECTED_CONTENT_TYPE');
   assert.equal(err.diagnostic.phase,'PROVIDER_HEADERS');
   assert.equal(err.diagnostic.media_type,'text/event-stream');
   return true;
  }
 );

 // URL-only output must fail closed without leaking the URL
 const secretUrl='https://private.example.invalid/signed/secret-token-123';
 await assert.rejects(
  decodeProviderImageStream(splitResponse(JSON.stringify({data:[{url:secretUrl}]})),null,1),
  err=>{
   assert.equal(err.diagnostic.reason_code,'PROVIDER_URL_OUTPUT_UNSUPPORTED');
   assert.ok(!JSON.stringify(err.diagnostic).includes(secretUrl));
   assert.ok(!JSON.stringify(err.diagnostic).includes('secret-token-123'));
   return true;
  }
 );

 // Sanitizer drops raw strings and keeps only safe structural fields
 const clean=sanitizeStreamDiagnostic({phase:'PROVIDER_JSON_STREAM',media_type:'application/json; charset=utf-8',http_status:200,bytes_read:99,prompt:'secret',field_summary:[{path:'$.data[0].b64_json',type:'b64_string',bytes:50,raw:'AAAA'}]});
 assert.equal(clean.media_type,'application/json');
 assert.equal(clean.prompt,undefined);
 assert.equal(clean.field_summary[0].raw,undefined);
});

test('T03: binary stream-v1 manifest overflow reports BINARY_MANIFEST_LIMIT distinct from PROVIDER_METADATA_LIMIT',async()=>{
 for(const declared of [0,IMAGINE_WEB_POLICY.imagineStreamMetadataBytes+1]){
  const hdr=new Uint8Array(4);
  new DataView(hdr.buffer).setUint32(0,declared);
  await assert.rejects(
   readImagineBinaryResponse(new Response(hdr,{headers:{'Content-Type':IMAGINE_STREAM_TYPE}}),null,{count:1,format:'png'}),
   err=>{
    assert.equal(err.code,'IMAGINE_INVALID_RESPONSE');
    assert.equal(err.diagnostic.reason_code,'BINARY_MANIFEST_LIMIT');
    assert.equal(err.diagnostic.phase,'BINARY_MANIFEST_HEADER');
    assert.equal(err.diagnostic.declared_manifest_bytes,declared);
    return true;
   }
  );
 }
});

test('T04: real PNG with >8 MiB encoded provider response crosses bounded binary stream without legacy envelope, validates hash',async()=>{
 const png=realPng(),raw=JSON.stringify({created:1,data:[{b64_json:png.toString('base64')}],usage:{total_tokens:17}});
 assert.ok(Buffer.byteLength(raw)>IMAGINE_WEB_POLICY.imagineWorkerResponseBytes);
 assert.ok(png.length<IMAGINE_WEB_POLICY.maxImageBytes);
 let calls=0;const fetcher=async()=>{calls++;return splitResponse(raw)};
 const legacy=await invoke(body(),fetcher);assert.equal(legacy.status,502);assert.equal((await legacy.json()).error.diagnostic.reason_code,'RESPONSE_SIZE_LIMIT');
 const res=await invoke({...body(),transport:'stream-v1'},fetcher);
 assert.equal(res.status,200);assert.ok(res.headers.get('content-type').includes(IMAGINE_STREAM_TYPE));
 const out=await readImagineBinaryResponse(res,null,{count:1,format:'png'});
 assert.deepEqual(Buffer.from(out.images[0].bytes),png);assert.equal(out.usage.tokens,17);assert.equal(calls,2);
 console.log('Imagine binary fixture:',JSON.stringify({rawBytes:png.length,providerJsonBytes:Buffer.byteLength(raw)}));
});

test('T05: strict stream parser refuses truncated/duplicate/escaped-duplicate/non-string/bad-pad/tampered/trailing data',async()=>{
 for(const [raw,expectedReason] of [
  ['{"data":[{"b64_json":"AAAA','RESPONSE_BODY_INTERRUPTED'],
  ['{"data":[{"b64_json":"'+b64OnePx+'","b64_json":"'+b64OnePx+'"}]}','DUPLICATE_IMAGE_FIELD'],
  ['{"data":[{"b64_json":"'+b64OnePx+'","\\u006264_json":"'+b64OnePx+'"}]}','DUPLICATE_IMAGE_FIELD'],
  ['{"data":[{"b64_json":123}]}','INVALID_IMAGE_FIELD_TYPE'],
  ['{"data":[{"b64_json":"AB=="}]}','INVALID_BASE64'],
 ]){
  await assert.rejects(decodeProviderImageStream(splitResponse(raw,11),null,1),err=>{
   assert.equal(err.code,'IMAGINE_INVALID_RESPONSE');
   assert.equal(err.diagnostic.reason_code,expectedReason);
   return true;
  });
 }
 const img=await verifiedImage(new Uint8Array(Buffer.from(b64OnePx,'base64')),'png');
 const make=()=>createImagineBinaryResponse({images:[img],usage:{tokens:1},timing:{}});
 for(const mode of ['truncated','tampered','trailing']){
  let raw=new Uint8Array(await make().arrayBuffer());
  if(mode==='truncated')raw=raw.slice(0,-1);
  else if(mode==='tampered')raw[raw.length-1]^=1;
  else {const b=new Uint8Array(raw.length+1);b.set(raw);raw=b;}
  await assert.rejects(readImagineBinaryResponse(new Response(raw),null,{count:1,format:'png'}),{code:'IMAGINE_INVALID_RESPONSE'});
 }
});

test('T06: aborting stalled binary responses under backpressure releases activeImageRequests cleanly',async()=>{
 const limit=IMAGINE_WEB_POLICY.imagineWorkerConcurrent;
 const raw=JSON.stringify({data:[{b64_json:b64OnePx}],usage:{total_tokens:5}});
 const controllers=[];
 const responses=[];
 for(let i=0;i<limit;i++){
  const ac=new AbortController();
  controllers.push(ac);
  const res=await invoke({...body(),transport:'stream-v1'},async()=>splitResponse(raw),ac.signal);
  assert.equal(res.status,200);
  responses.push(res);
 }
 // Verify concurrency slot limit is currently saturated.
 const overflow=await invoke({...body(),transport:'stream-v1'},async()=>assert.fail('must not fetch when saturated'));
 assert.equal(overflow.status,429);
 assert.equal((await overflow.json()).error.code,'IMAGINE_BUDGET_EXCEEDED');
 // Abort without pulling body (simulates backpressure stall).
 for(const ac of controllers)ac.abort(new Error('client-abort'));
 for(const res of responses){
  await res.body.cancel().catch(()=>{});
 }
 await new Promise(r=>setTimeout(r,20));
 // Slot must be fully released back to 0 so the next call succeeds.
 const after=await invoke({...body(),transport:'stream-v1'},async()=>splitResponse(raw));
 assert.equal(after.status,200);
 const out=await readImagineBinaryResponse(after,null,{count:1,format:'png'});
 assert.equal(out.usage.tokens,5);
});

test('T07: mid-response failure marks provider_request_submitted=true without blind retry, and publish rollback returns non-persistent receipt metadata',async()=>{
 let calls=0;const auditEvents=[];
 const auditDb={session:async()=>actor,recordSystemEvent:async e=>{auditEvents.push(e);}};
 const b=body();
 const badRes=await chatRoute(new Request('https://cluster.test/api/v1/chat',{
  method:'POST',headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},
  body:JSON.stringify({...b,transport:'stream-v1'}),
 }),{},auditDb,{fetcher:async()=>{
  calls++;
  return new Response('{"data":[{"b64_json":"AAAA',{headers:{'Content-Type':'application/json'}});
 }});
 assert.equal(badRes.status,502);
 const badJson=await badRes.json();
 assert.equal(calls,1);
 assert.equal(badJson.error.code,'IMAGINE_INVALID_RESPONSE');
 assert.equal(badJson.error.diagnostic.provider_request_submitted,true);
 assert.equal(badJson.error.diagnostic.retryable,false);
 assert.equal(badJson.error.diagnostic.usage,undefined);
 assert.equal(auditEvents.length,1);
 assert.equal(auditEvents[0].attributes?.provider_request_submitted,true);
 assert.equal(auditEvents[0].attributes?.reason_code,'RESPONSE_BODY_INTERRUPTED');

 // Unsubmitted failure (rejected before fetch) must not consume batch image quota for the same task/room scope.
 const roomId=crypto.randomUUID(),taskId=crypto.randomUUID();
 const unsubBody={...body(),roomId,taskId,callId:'unsub-1',imageModel:'gpt-6-luna'};
 const unsubRes=await invoke(unsubBody,async()=>assert.fail('must reject before fetch'));
 assert.equal(unsubRes.status,422);
 assert.equal((await unsubRes.json()).error.diagnostic.provider_request_submitted,false);

 // Publish failure rolls back staged blobs and returns safe non-sensitive receipt metadata.
 const raw=JSON.stringify({data:[{b64_json:b64OnePx}],usage:{total_tokens:9}});
 const provider=createWorkerImagineProvider({
  getModelConfig:()=>({model:'luna',modelId:'gpt-6-luna',key:'fixture-secret',profileLevel:'INF'}),
  request:(req,sig)=>invoke({...req,actorId:actor.id},async()=>splitResponse(raw),sig),
 });
 const host=createChatPlugins({
  actorId:actor.id,roomId,providers:{imagine:provider},
  authorize:()=>()=>true,
  publishBatch:async()=>{throw Object.assign(new Error('disk-full'),{code:'IMAGINE_PUBLISH_FAILED'});},
 });
 let rolledBackId=null;
 await assert.rejects(
  host.run({command:'imagine generate --prompt "sky"',taskId:crypto.randomUUID(),callId:'pub-fail-1'},{id:'msg-1'}),
  err=>{
   assert.equal(err.code,'IMAGINE_PUBLISH_FAILED');
   assert.equal(err.diagnostic.stage,'PUBLISH');
   assert.equal(err.diagnostic.persistent_staging,false);
   assert.equal(err.diagnostic.provider_request_submitted,true);
   assert.equal(err.diagnostic.images.length,1);
   rolledBackId=err.diagnostic.images[0].ref_id;
   assert.equal(err.diagnostic.images[0].mime,'image/png');
   assert.match(err.diagnostic.images[0].sha256,/^[0-9a-f]{64}$/);
   assert.ok(!JSON.stringify(err.diagnostic).includes(b64OnePx));
   return true;
  }
 );
 assert.equal(host.refStore.getBytes(rolledBackId),null,'Failed publish must roll back all staged blobs');
});


test('production-shaped ImagesResponse: documented opaque encrypted_edit_state is skipped, canonical image bytes and usage retained',async()=>{
 const opaque='opaque-state-not-for-storage-'.repeat(50000);
 const raw=JSON.stringify({created:1,data:[{encrypted_edit_state:opaque,b64_json:b64OnePx},{b64_json:b64OnePx,encrypted_edit_state:opaque}],usage:{total_tokens:17}});
 assert.ok(opaque.length>IMAGINE_WEB_POLICY.imagineStreamMetadataBytes);
 const out=await decodeProviderImageStream(splitResponse(raw,16381),null,2);
 assert.equal(out.data.length,2);
 for(const item of out.data)assert.deepEqual(item.bytes,new Uint8Array(Buffer.from(b64OnePx,'base64')));
 assert.equal(out.usage.total_tokens,17);
 assert.equal(out.diagnostics.discarded_edit_state_bytes,2*opaque.length);
 assert.ok(out.diagnostics.meta_bytes<1024);
 assert.ok(out.diagnostics.field_summary.some(e=>e.path==='$.data[0].encrypted_edit_state'&&e.type==='discarded_string'));
 assert.ok(!JSON.stringify(out.diagnostics).includes(opaque.slice(0,40)));
 // Escapes are validated across chunk boundaries; their raw wire bytes count.
 const escaped='{"data":[{"b64_json":"'+b64OnePx+'","\\u0065ncrypted_edit_state":"星\\u0041\\\\\\\"\\/"}]}';
 const escapedOut=await decodeProviderImageStream(splitResponse(escaped,1),null,1);
 assert.deepEqual(escapedOut.data[0].bytes,new Uint8Array(Buffer.from(b64OnePx,'base64')));
});

test('edit-state skipping cannot evade JSON syntax, field placement, duplicate or total resource guards',async()=>{
 for(const [raw,reason] of [
  ['{"data":[{"encrypted_edit_state":"\\q","b64_json":"'+b64OnePx+'"}]}','INVALID_JSON'],
  ['{"data":[{"encrypted_edit_state":"\\u00xx","b64_json":"'+b64OnePx+'"}]}','INVALID_JSON'],
  ['{"data":[{"encrypted_edit_state":"unfinished','RESPONSE_BODY_INTERRUPTED'],
  ['{"data":[{"encrypted_edit_state":"one","encrypted_edit_state":"two","b64_json":"'+b64OnePx+'"}]}','INVALID_JSON'],
  ['{"data":[{"b64_json":{}}]}','INVALID_IMAGE_FIELD_TYPE'],
  [JSON.stringify({encrypted_edit_state:'A'.repeat(IMAGINE_WEB_POLICY.imagineStreamMetadataBytes+1),data:[{b64_json:b64OnePx}]}),'PROVIDER_METADATA_LIMIT'],
 ]){
  await assert.rejects(decodeProviderImageStream(splitResponse(raw,1021),null,1),e=>e.diagnostic.reason_code===reason);
 }
 const enc=new TextEncoder(),block=enc.encode('A'.repeat(65536));
 let emitted=false,left=IMAGINE_WEB_POLICY.imagineStreamEditStateBytes+1,cancelled=false;
 const oversized=new Response(new ReadableStream({
  pull(c){if(!emitted){emitted=true;c.enqueue(enc.encode('{"data":[{"encrypted_edit_state":"'));return;}
   if(left>0){const n=Math.min(left,block.length);left-=n;c.enqueue(block.subarray(0,n));return;}
   c.enqueue(enc.encode('","b64_json":"'+b64OnePx+'"}]}'));c.close();
  },cancel(){cancelled=true;}
 }),{headers:{'Content-Type':'application/json'}});
 await assert.rejects(decodeProviderImageStream(oversized,null,1),e=>e.diagnostic.reason_code==='PROVIDER_EDIT_STATE_LIMIT'&&e.diagnostic.limit_field==='$.data[0].encrypted_edit_state');
 assert.equal(cancelled,true);
});

test('Chat → authorized Worker → image Provider → attachment with edit state; failure diagnostics survive both log sinks',async()=>{
 const rawPng=realPng(),opaque='SECRET-OPAQUE-STATE-'.repeat(120000);
 const good=JSON.stringify({data:[{encrypted_edit_state:opaque,b64_json:rawPng.toString('base64')}],usage:{total_tokens:19}});
 const bad=JSON.stringify({data:[{b64_json:b64OnePx}],secretKeyMustNotLeak:'X'.repeat(IMAGINE_WEB_POLICY.imagineStreamMetadataBytes+1)});
 const system=[],local=[],published=[];
 const accountDb={session:async()=>actor,recordSystemEvent:async e=>{system.push(e)}};
 const roomId=crypto.randomUUID();let upstreamCalls=0,response=good;
 const provider=createWorkerImagineProvider({
  getModelConfig:()=>({model:'luna',modelId:'gpt-6-luna',key:'fixture-secret',profileLevel:'INF'}),
  request:(req,signal)=>chatRoute(new Request('https://cluster.test/api/v1/chat',{method:'POST',headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},body:JSON.stringify({...req,actorId:actor.id}),signal}),{},accountDb,{fetcher:async(url,opts)=>{
   upstreamCalls++;assert.equal(url,'https://api.openai.com/v1/images/generations');
   assert.equal(JSON.parse(opts.body).model,IMAGINE_WEB_POLICY.imagineModelDefault);
   return splitResponse(response,65537);
  }}),
 });
 const host=createChatPlugins({actorId:actor.id,roomId,authorize:()=>()=>true,providers:{imagine:provider},
  audit:e=>{local.push(e);return true},publishBatch:async(_target,attachments)=>{published.push(...attachments);}});
 const run=(callId)=>host.run({command:'imagine generate --prompt "sky"',taskId:crypto.randomUUID(),callId},{id:'msg-'+callId});
 const success=await run('success');assert.equal(success.status,'SUCCESS',JSON.stringify(success.error));
 assert.equal(published.length,1);assert.equal(published[0].size,rawPng.length);
 assert.deepEqual(Buffer.from(host.refStore.getBytes(success.result_ref)),rawPng);
 assert.equal(upstreamCalls,1);
 assert.equal(system.at(-1).attributes.discarded_edit_state_bytes,opaque.length);
 assert.ok(!JSON.stringify(success).includes(opaque.slice(0,20)));
 response=bad;
 const failure=await run('failure');assert.equal(failure.status,'ERROR');assert.equal(upstreamCalls,2);
 assert.equal(failure.error.reason_code,'PROVIDER_METADATA_LIMIT');
 assert.equal(failure.error.limit_field,'$._unknown');
 assert.equal(failure.error.phase,'PROVIDER_JSON_STREAM');
 assert.equal(failure.error.provider_request_submitted,true);
 assert.ok(failure.error.meta_bytes>IMAGINE_WEB_POLICY.imagineStreamMetadataBytes);
 for(const event of [system.at(-1),local.findLast(e=>e.error_code==='IMAGINE_INVALID_RESPONSE')]){
  assert.equal(event.attributes.reason_code,'PROVIDER_METADATA_LIMIT');
  assert.equal(event.attributes.limit_field,'$._unknown');
  assert.ok(event.attributes.field_summary.some(e=>e.path==='$._unknown'));
  assert.ok(!JSON.stringify(event).includes('secretKeyMustNotLeak'));
  assert.ok(!JSON.stringify(event).includes(opaque.slice(0,20)));
 }
 assert.equal(published.length,1,'failed response must never publish an attachment');
});
