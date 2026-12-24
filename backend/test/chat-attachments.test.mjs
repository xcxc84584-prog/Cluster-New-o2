import test from 'node:test';
import assert from 'node:assert/strict';
import {chatRoute} from '../src/plugins/chat-api.mjs';
import {createChatLinker} from '../../modules/chat/linker.mjs';
import {prepareUserAttachmentContent,validateUserAttachmentContent} from '../../modules/chat/ai-io-processor/model-attachments.mjs';
import {PROFILE_VERSION,profileSnapshot} from '../../modules/core/ai-profile.mjs';

const actor={id:crypto.randomUUID(),kind:'google'},roomId=crypto.randomUUID();
const file={name:'資料.txt',size:3,_file:'source'},
 image={name:'pixel.png',size:8,_file:'image'};
const data={source:'data:application/octet-stream;base64,YWJj',image:'data:image/png;base64,iVBORw0KGgo='};
const source={role:'user',text:'',modelAttachments:true,modelAttachmentIds:['source','image'],files:[file,image]};
const task=()=>crypto.randomUUID(),signal=new AbortController().signal;
const response=()=>new Response('data: '+JSON.stringify({type:'response.completed',response:{model:'gpt-6-luna',status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'read'}]}],usage:{input_tokens:10,output_tokens:2,total_tokens:12}}})+'\n\n',{headers:{'Content-Type':'text/event-stream'}});
function route(body,{fetcher,db={}}={}){
 return chatRoute(new Request('https://cluster.test/api/v1/chat',{method:'POST',headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},body:JSON.stringify({actorId:actor.id,...body})}),{},{
  session:async()=>actor,beginChatRound:async args=>({decision:'OK',snapshot:args.snapshot,remainingMs:10000}),finishChatRound:async()=>true, ...db,
 },{fetcher});
}
const bodyWith=content=>({op:'stream',actorId:actor.id,model:'luna',modelId:'gpt-6-luna',key:'personal-key',taskId:task(),roomId,profileLevel:'L3',profileVersion:PROFILE_VERSION,requestId:task(),round:1,messages:[{role:'user',content}],contexts:[],tools:false});

test('BYOK attachment-only through actual Linker and Worker: native document/image content, no text placeholder, real usage',async()=>{
 let requests=0,completed=false,usage;const audit=[];
 const runId=task(),snapshot=profileSnapshot({taskId:runId,actorId:actor.id,roomId,modelId:'gpt-6-luna',modelMode:'luna',profileLevel:'L3'});
 const linker=createChatLinker({request:body=>route(body,{db:{recordSystemEvent:async e=>audit.push(e)},fetcher:async(url,opts)=>{
  requests++;assert.equal(url,'https://api.openai.com/v1/responses');
  assert.equal(opts.headers.Authorization,'Bearer personal-key');assert.equal(JSON.parse(opts.body).store,false);
  assert.deepEqual(JSON.parse(opts.body).input,[{role:'user',content:[
   {type:'input_file',filename:'資料.txt',file_data:'data:text/plain;base64,YWJj'},
   {type:'input_image',image_url:data.image,detail:'auto'}
  ]}]);return response();
 }}),tool:()=>assert.fail('no tools')});
 await linker.run({messages:[source],config:{model:'luna',modelId:'gpt-6-luna',key:'personal-key'},snapshot,signal,runId,readAttachment:async f=>({data:data[f._file]}),emit:e=>{if(e.type==='usage')usage=e.usage},publish:()=>{completed=true},getOutput:()=>''});
 assert.equal(requests,1);assert.equal(completed,true);assert.deepEqual([usage.input,usage.output],[10,2]);
 const event=audit.find(e=>e.event_type==='CHAT_PROVIDER_STREAM');assert.equal(event.attributes.attachment_count,2);assert.equal(event.attributes.provider_request_dispatched,true);assert.equal(event.attributes.room_id,roomId);assert.equal(event.attributes.model_mode,'luna');assert.ok(!JSON.stringify(event).includes('personal-key')&&!JSON.stringify(event).includes('YWJj')&&!JSON.stringify(event).includes('資料.txt'));
});
test('attachment preflight does not read bytes beyond limit, unknown format or explicitly cancelled',async()=>{
 const readFile=()=>assert.fail('must not read attachment');
 await assert.rejects(prepareUserAttachmentContent([source],{readFile,limit:2,signal}),/CHAT_ATTACHMENT_LIMIT/);
 await assert.rejects(prepareUserAttachmentContent([{...source,files:[{...file,name:'archive.zip'}]}],{readFile,limit:65536,signal}),/CHAT_ATTACHMENT_FORMAT_UNSUPPORTED/);
 const abort=new AbortController();abort.abort();
 await assert.rejects(prepareUserAttachmentContent([source],{readFile,limit:65536,signal:abort.signal}),/Abort/);
 const mixed={...source,text:'read these'};
 const content=await prepareUserAttachmentContent([mixed],{readFile:async f=>({data:data[f._file]}),limit:65536,signal});
 assert.equal(content.get(mixed)[0].text,'read these');
 await assert.rejects(prepareUserAttachmentContent([source],{readFile:async()=>({data:'data:text/plain;base64,YQ=='}),limit:65536,signal}),/CHAT_ATTACHMENT_BYTES_INVALID/);
});
test('Worker rejects URL, forged file_id, invalid image or local-only key path without provider submission',async()=>{
 const fetcher=()=>assert.fail('must not contact provider');
 const arrays=[
  [{type:'input_image',detail:'auto',image_url:'https://external.test/secret'}],
  [{type:'input_file',filename:'file.pdf',file_id:'secret'}],
  [{type:'input_image',detail:'auto',image_url:'data:image/png;base64,YWJj'}],
  [{type:'input_file',filename:'../secret.txt',file_data:'data:text/plain;base64,YWJj'}],
  [{type:'input_text',text:'fake placeholder'}],
 ];
 for(const content of arrays){const r=await route(bodyWith(content),{fetcher});assert.equal(r.status,422);assert.match((await r.json()).error.code,/CHAT_ATTACHMENT_/);}
 const content=[{type:'input_file',filename:'doc.txt',file_data:'data:text/plain;base64,YWJj'}];
 const keyless={...bodyWith(content),model:'web',modelId:'',key:''};
 const denied=await chatRoute(new Request('https://cluster.test/api/v1/chat',{method:'POST',headers:{Origin:'https://cluster.test',Cookie:'__Host-cluster-o2='+'A'.repeat(43),'Content-Type':'application/json'},body:JSON.stringify(keyless)}),{OPENAI_API_KEY:'fixture'}, {session:async()=>actor},{fetcher});
 assert.equal((await denied.json()).error.code,'CHAT_ATTACHMENT_BYOK_REQUIRED');
 const unsupported=await route({...bodyWith(content),model:'custom',modelId:'text-embedding-3-large'},{fetcher});
 assert.equal((await unsupported.json()).error.code,'CHAT_MODEL_ATTACHMENT_UNSUPPORTED');
});
test('provider-specific unsupported input error is preserved; duplicate request is refused before paid provider call',async()=>{
 const content=[{type:'input_file',filename:'a.txt',file_data:'data:text/plain;base64,YWJj'}],b=bodyWith(content);
 let hits=0,admissions=0;
 const db={beginChatRound:async args=>({decision:++admissions===1?'OK':'DUPLICATE',snapshot:args.snapshot,remainingMs:10000})};
 const fetcher=async()=>{hits++;return Response.json({error:{code:'unsupported_input_type',message:'sensitive contents'}},{status:400})};
 const first=await route(b,{fetcher,db}),err=(await first.json()).error;
 assert.equal(err.code,'CHAT_MODEL_ATTACHMENT_UNSUPPORTED');assert.equal(err.diagnostic.provider_error,'unsupported_input_type');assert.equal(err.diagnostic.retryable,false);
 assert.ok(!JSON.stringify(err).includes('sensitive contents'));
 const second=await route(b,{fetcher,db});assert.equal(second.status,409);assert.equal(hits,1);
});
test('old local-only attachments are not implicitly sent by later API-key binding',async()=>{
 const requests=[],linker=createChatLinker({request:async b=>{requests.push(b);return new Response('data: '+JSON.stringify({choices:[{delta:{content:'ok'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}})},tool:()=>assert.fail()});
 await linker.run({messages:[{...source,modelAttachments:false},{role:'user',text:'plain'}],config:{model:'luna',modelId:'gpt-6-luna',key:'personal'},runId:task(),signal,readAttachment:()=>assert.fail('previous local attachment must not be sent'),emit:()=>{},publish:()=>{},getOutput:()=>''});
 assert.deepEqual(requests[0].messages,[{role:'user',content:'plain'}]);
});

test('known non-attachment model fails locally before decrypting an input or issuing HTTP',async()=>{
 const runId=task(),config={model:'custom',modelId:'text-embedding-3-large',key:'personal-fixture'},snapshot=profileSnapshot({taskId:runId,actorId:actor.id,roomId,modelId:config.modelId,modelMode:config.model,profileLevel:'L3'});
 const linker=createChatLinker({request:()=>assert.fail('unexpected HTTP'),tool:()=>assert.fail('unexpected tool')});
 await assert.rejects(linker.run({messages:[source],config,snapshot,runId,signal,readAttachment:()=>assert.fail('unnecessary attachment read'),emit:()=>{},publish:()=>{},getOutput:()=>''}),/CHAT_MODEL_ATTACHMENT_UNSUPPORTED/);
});

test('pure PNG from a validated personal room reaches actual Responses HTTP payload and completion',async()=>{
 const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aMkAAAAASUVORK5CYII=';
 const f={name:'sky.png',size:atob(png.split(',')[1]).length,_file:'png'},m={role:'user',text:'',files:[f],modelAttachments:true,modelAttachmentIds:['png']};
 const runId=task(),config={model:'sol',modelId:'gpt-6.2-sol',key:'fixture-personal-key'},snapshot=profileSnapshot({taskId:runId,actorId:actor.id,roomId,modelId:config.modelId,modelMode:config.model,profileLevel:'L3'});
 let hits=0,published=false;
 const linker=createChatLinker({request:body=>route(body,{fetcher:async(url,opts)=>{hits++;assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(opts.headers.Authorization,'Bearer fixture-personal-key');assert.deepEqual(JSON.parse(opts.body).input,[{role:'user',content:[{type:'input_image',image_url:png,detail:'auto'}]}]);return response();}}),tool:()=>assert.fail('no tools')});
 await linker.run({messages:[m],config,snapshot,runId,signal,readAttachment:async()=>({data:png}),emit:()=>{},publish:()=>{published=true},getOutput:()=>''});assert.equal(hits,1);assert.equal(published,true);
});
