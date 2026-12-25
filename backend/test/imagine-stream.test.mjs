import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {deflateSync} from 'node:zlib';
import {chatRoute} from '../src/plugins/chat-api.mjs';
import {readImagineBinaryResponse,createImagineBinaryResponse,verifiedImage,decodeProviderImageStream,IMAGINE_STREAM_TYPE} from '../../modules/imagine/image-stream.mjs';
import {PROFILE_VERSION,IMAGINE_WEB_POLICY} from '../../modules/core/ai-main-core.mjs';

const crc32=buf=>{let c=~0;for(const b of buf){c^=b;for(let j=0;j<8;j++)c=(c>>>1)^((c&1)?0xedb88320:0)}return (~c)>>>0};
const pngChunk=(name,data)=>{const type=Buffer.from(name),crc=Buffer.alloc(4),len=Buffer.alloc(4);len.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([type,data])));return Buffer.concat([len,type,data,crc])};
function realPng(){
 const w=1550,h=1550,ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(w);ihdr.writeUInt32BE(h,4);ihdr[8]=8;ihdr[9]=2;
 const rows=Buffer.alloc((w*3+1)*h);for(let y=0;y<h;y++)randomBytes(w*3).copy(rows,y*(w*3+1)+1);
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),pngChunk('IHDR',ihdr),pngChunk('IDAT',deflateSync(rows)),pngChunk('IEND',Buffer.alloc(0))]);
}
const actor={id:crypto.randomUUID(),kind:'member'},db={session:async()=>actor,recordSystemEvent:async()=>{}};
const body=()=>({op:'image_generate',actorId:actor.id,model:'luna',modelId:'gpt-6-luna',key:'fixture-secret',provider:'openai',imageModel:'gpt-image-2.6-flare',prompt:'fixture',count:1,format:'png',profileLevel:'INF',profileVersion:PROFILE_VERSION,roomId:crypto.randomUUID(),taskId:crypto.randomUUID(),callId:crypto.randomUUID(),requestId:'op_'+crypto.randomUUID().replaceAll('-','')});
const invoke=(input,fetcher)=>chatRoute(new Request('https://cluster.test/api/v1/chat',{method:'POST',headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},body:JSON.stringify(input)}),{},db,{fetcher});
const splitResponse=raw=>{const all=new TextEncoder().encode(raw);let at=0;return new Response(new ReadableStream({pull(c){if(at>=all.length){c.close();return}const part=all.subarray(at,at+=65537);c.enqueue(part)}}),{headers:{'Content-Type':'application/json'}})};

test('real PNG with >8 MiB encoded provider response crosses bounded binary stream without legacy envelope, validates hash',async()=>{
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

test('strict stream parser refuses truncated/duplicate/malformed provider data',async()=>{
 const b64='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aMkAAAAASUVORK5CYII=';
 for(const raw of ['{"data":[{"b64_json":"AAAA','{"data":[{"b64_json":"'+b64+'","b64_json":"'+b64+'"}]}','{"data":[{"b64_json":"AB=="}]}']){
  await assert.rejects(decodeProviderImageStream(splitResponse(raw),null,1),{code:'IMAGINE_INVALID_RESPONSE'});
 }
 const img=await verifiedImage(new Uint8Array(Buffer.from(b64,'base64')),'png');
 const make=()=>createImagineBinaryResponse({images:[img],usage:{tokens:1},timing:{}});
 for(const mode of ['truncated','tampered','trailing']){
  let raw=new Uint8Array(await make().arrayBuffer());
  if(mode==='truncated')raw=raw.slice(0,-1);
  else if(mode==='tampered')raw[raw.length-1]^=1;
  else {const b=new Uint8Array(raw.length+1);b.set(raw);raw=b;}
  await assert.rejects(readImagineBinaryResponse(new Response(raw),null,{count:1,format:'png'}),{code:'IMAGINE_INVALID_RESPONSE'});
 }
});
