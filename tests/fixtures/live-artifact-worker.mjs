/* Opt-in loopback-only harness. The app Worker makes native, TLS-verified
   Responses requests. Only authentication and database records are synthetic. */
import {randomBytes,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:https';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {makeWorker} from '../../backend/src/index.mjs';
import {cookie,digest,getCookie,SESSION} from '../../backend/src/google-oauth.mjs';
import {APP_VERSION,CHAT_POLICY} from '../../backend/src/core/main-core.mjs';
import {memoryAgent} from './agent-memory.mjs';

const key=process.env.O2_LIVE_OPENAI_API_KEY, model=process.env.O2_LIVE_OPENAI_MODEL;
const bootstrap=process.env.O2_LIVE_BOOTSTRAP;
if(process.env.O2_RUN_REAL_PROVIDER!=='approved'||!key||!/^[A-Za-z0-9_.:-]{1,128}$/.test(model??'')||
   !/^[a-f0-9]{64}$/.test(bootstrap??'')||process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0')process.exit(2);

const PROOF=['create','write','append','validate','commit','export'];
const expected=/^artifact md (create|write|append|validate|commit|export|read|inspect|delete)$/;
const sessions=new Map(), reservations=new Map(), providerEvents=[], returned=new Map(),tasks=new Map();
let used=0,origin,issued=false,streams=0,counts=0,confirmed=0;
const store={
 agent:memoryAgent(sessions),
 ready:async()=>true,
 session:async hash=>sessions.get(hash)??null,
 chatUsage:async()=>used,
 reserveChat:async (_actor,id,reserved,limit)=>{
  if(reservations.has(id))return 'DUPLICATE';
  if(used+reserved>limit)return 'QUOTA';
  reservations.set(id,reserved);used+=reserved;return 'OK';
 },
 settleChat:async(_actor,id,count)=>{
  used+=count-(reservations.get(id)??0);reservations.set(id,count);
 },
 beginChatRound:async x=>{
  const old=tasks.get(x.task);
  if(old&&(old.state!=='READY'||x.round!==old.round+1||x.prior!==old.next||x.usedTools!==old.tools))return {decision:'UNKNOWN_OUTCOME'};
  if(!old&&x.round!==1)return {decision:'AI_SNAPSHOT_MISMATCH'};
  const decision=await store.reserveChat(x.actor,x.request,x.reserved,x.quota);
  if(decision!=='OK')return {decision};
  tasks.set(x.task,{round:x.round,state:'IN_FLIGHT',tools:x.usedTools,snapshot:old?.snapshot||x.snapshot});
  return {decision,snapshot:old?.snapshot||x.snapshot,remainingMs:x.snapshot.effectiveLimits.taskMs};
 },
 finishChatRound:async x=>{
  const task=tasks.get(x.task);if(!task||task.state!=='IN_FLIGHT'||task.round!==x.round)return false;
  if(x.actual!=null)await store.settleChat(x.actor,x.request,x.actual);
  Object.assign(task,{state:x.outcome,next:x.next,tools:task.tools+(x.calls||0)});return true;
 },
 cancelChatTask:async(_actor,task)=>{if(tasks.has(task))tasks.get(task).state='CANCELLED';return true;},
 recordSystemEvent:async e=>{
  if(e.event_type==='CHAT_PROVIDER_STREAM')providerEvents.push({status:e.status,code:e.error_code});
 },
 systemLogs:async()=>[],
 logout:async hash=>{sessions.delete(hash);},
};

// Pass the actual request through unchanged to the sole production endpoint.
// Count requests carrying a provider Request ID and capture only allowlisted
// outcome metadata from dispatcher returns; never retain source or headers.
const nativeFetch=globalThis.fetch.bind(globalThis);
globalThis.fetch=async (url,init)=>{
 const count=url==='https://api.openai.com/v1/responses/input_tokens';
 if((!count&&url!=='https://api.openai.com/v1/responses')||init?.method!=='POST'||init.redirect!=='manual'||(count?++counts:++streams)>10)
  throw Error('LIVE_PROVIDER_ROUTE_OR_BUDGET');
 const payload=JSON.parse(init.body);
 if(payload.model!==model||(!count&&payload.store!==false)||!payload.tools?.some(t=>t.name==='artifact_cli')||
    payload.input?.some(item=>item.type==='function_call'&&item.name!=='artifact_cli'))
  throw Error('LIVE_PROVIDER_WRONG_MODEL_OR_MISSING_TOOL');
 if(count)return nativeFetch(url,init);
 for(const item of payload.input||[]){
  if(item.type!=='function_call_output'||returned.has(item.call_id))continue;
  let x;try{x=JSON.parse(item.output);}catch{continue;}
  if(!expected.test(x.command||''))continue;
  returned.set(item.call_id,{command:x.command,status:x.status,version:x.version,size:x.size,
   sha256:/^[a-f0-9]{64}$/.test(x.sha256||'')?x.sha256:null,
   artifact_id:/^art_[a-f0-9]{32}$/.test(x.artifact_id||'')?x.artifact_id:null});
 }
 const response=await nativeFetch(url,init);
 if(response.ok&&response.headers.get('content-type')?.includes('text/event-stream')&&response.headers.get('x-request-id'))confirmed++;
 return response;
};

const worker=makeWorker(()=>store,async()=>{throw Error('LIVE_SYNTHETIC_AUTH_ONLY');});
const assetsRoot=new URL('../../backend/dist/',import.meta.url);
const env={
 O2_ENABLED:'1',O2_FLOW_KEY:randomBytes(32).toString('hex'),
 O2_GOOGLE_CLIENT_ID:'fixture.apps.googleusercontent.com',O2_GOOGLE_CLIENT_SECRET:'fixture-only',
 O2_DATABASE_URL:'postgresql://test:fixture@ep-example.neon.tech/fixture',
 OPENAI_MODEL:model,OPENAI_API_KEY:key,
 ASSETS:{fetch:async req=>{
  const path=new URL(req.url).pathname;
  if(!/^\/(?:assets\/)?[a-z0-9/.-]+$/i.test(path)||path.includes('..'))return new Response(null,{status:404});
  try{
   const type=path.endsWith('.css')?'text/css':path.endsWith('.svg')?'image/svg+xml':path.endsWith('.html')?'text/html':'text/javascript';
   return new Response(await readFile(new URL(path.slice(1),assetsRoot)),{headers:{'Content-Type':type}});
  }catch{return new Response(null,{status:404});}
 }},
};
const finish=(res,status,value,headers={})=>{
 res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store',...headers});
 res.end(JSON.stringify(value));
};
const [tlsKey,cert]=await Promise.all(process.argv.slice(2,4).map(path=>readFile(path)));
const server=createServer({key:tlsKey,cert},async(req,res)=>{
 const closed=new AbortController();
 res.on('close',()=>{if(!res.writableFinished)closed.abort();});
 try{
  if(req.headers.host!==new URL(origin).host){finish(res,403,{error:'WRONG_HOST'});return;}
  if(req.url==='/__live/session'&&req.method==='POST'){
   if(issued||req.headers['x-fixture-bootstrap']!==bootstrap){finish(res,403,{error:'FIXTURE_DENIED'});return;}
   issued=true;
   const token=randomBytes(32).toString('base64url');
   sessions.set(await digest(token),{id:randomUUID(),name:'Synthetic Artifact Acceptance',kind:'google'});
   finish(res,200,{version:APP_VERSION},{'Set-Cookie':cookie(SESSION,token,900)});return;
  }
  if(req.url==='/__live/summary'&&req.method==='GET'){
   const t=getCookie(new Request(origin,{headers:req.headers}),SESSION);
   if(!t||!sessions.has(await digest(t))){finish(res,403,{error:'FIXTURE_DENIED'});return;}
   finish(res,200,{version:APP_VERSION,proof:PROOF,streams,confirmed,providerEvents,results:[...returned.values()]});return;
  }
  const chunks=[];let size=0;
  for await(const chunk of req){if((size+=chunk.length)>CHAT_POLICY.maxBodyBytes){finish(res,413,{error:'FIXTURE_BODY_LIMIT'});return;}chunks.push(chunk);}
  const request=new Request(new URL(req.url,origin),{method:req.method,headers:req.headers,signal:closed.signal,
   ...(!['GET','HEAD'].includes(req.method)?{body:Buffer.concat(chunks)}:{})});
  const result=await worker.fetch(request,env);
  const headers=Object.fromEntries(result.headers);
  delete headers['set-cookie'];
  const cookies=result.headers.getSetCookie();
  if(cookies.length)headers['set-cookie']=cookies;
  res.writeHead(result.status,headers);
  if(result.body)await pipeline(Readable.fromWeb(result.body),res);
  else res.end();
 }catch{
  if(!res.headersSent&&!res.destroyed)finish(res,500,{error:'FIXTURE_FAILED'});
  else res.destroy();
 }
});
server.listen(0,'127.0.0.1',()=>{
 origin='https://127.0.0.1:'+server.address().port;
 env.O2_ORIGIN=origin;
 process.stdout.write(origin+'\n');
});
