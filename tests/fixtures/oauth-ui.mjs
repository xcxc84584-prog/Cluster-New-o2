/* HTTPS harness for Chromium: real Worker handlers, a fake Google callback,
   and isolated in-memory persistence; PostgreSQL is covered separately. */
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:https';
import {makeWorker} from '../../backend/src/index.mjs';

import {memoryAgent} from './agent-memory.mjs';
let origin;
const sessions=new Map();
const devices=new Map();
const events=[];
const store={
  agent:memoryAgent(sessions),
  ready:async()=>true,
  signIn:async({id,name,tokenHash,audit,previous})=>{
    if (previous) sessions.delete(previous);
    sessions.set(tokenHash,{id,name});
    events.push(...audit.events.map(e=>({...e,actor_id:id})));
  },
  session:async hash=>sessions.get(hash)??null,
  createVisitor:async(id,hash,life,device)=>{
    const prior=devices.get(device);
    if(prior)sessions.delete(prior.hash);
    const visitor=prior?.visitor||{id,name:'visitor('+String(devices.size+1)+')',kind:'visitor',visitor_id:String(devices.size+1)};
    devices.set(device,{visitor,hash});
    id=visitor.id;
    sessions.set(hash,visitor);events.push({event_id:crypto.randomUUID(),timestamp_utc:new Date().toISOString(),actor_id:id,event_type:'VISITOR_SIGN_IN',category:'SECURITY',severity:'INFO',status:'SUCCESS',message:'Visitor signed in.',attributes:{}});
    return visitor;
  },
  bindVisitorDevice:async(hash,device)=>{const visitor=sessions.get(hash);if(!visitor)return false;devices.set(device,{visitor,hash});return true;},
  systemLogs:async hash=>events.filter(e=>e.actor_id===sessions.get(hash)?.id),

  logout:async hash=>{ sessions.delete(hash); },
  recordRejectedSignIn:async({events:batch})=>{ events.push(...batch); }
};
const worker=makeWorker(()=>store,async(code,flow)=>{
  if(code!=='browser-fixture-code'||!flow.verifier) throw Error('fixture mismatch');
  return {sub:'browser-fixture-sub',name:'Browser Fixture'};
});
const assets=new Set(['/signin.html','/workspace.html','/assets/theme.js','/assets/portal.js','/assets/cloud-workspace.js','/assets/user-log.js','/assets/favicon.svg','/assets/permission-host.mjs','/assets/agent-bridge.mjs',...['index.mjs','resource-id.mjs','inheritance.mjs','storage.mjs','mounts.mjs','mount-storage.mjs','bridge.mjs','panel.mjs','panel.css'].map(n=>'/assets/permission-registry/'+n),...['registry.mjs','policy.mjs','linker.mjs','index.mjs'].map(n=>'/assets/command-core/'+n),...['ai-main-core.mjs','ai-profile.mjs'].map(n=>'/assets/core/'+n),...['registry.mjs','cli.mjs','markdown.mjs'].map(n=>'/assets/artifact/'+n),...['index.mjs','panel.mjs','panel.css'].map(n=>'/assets/wps/'+n)]);
const env={
  O2_ENABLED:'1',O2_FLOW_KEY:'f1'.repeat(32),
  O2_GOOGLE_CLIENT_ID:'fixture.apps.googleusercontent.com',O2_GOOGLE_CLIENT_SECRET:'fixture-only',
  O2_DATABASE_URL:'postgresql://test:fixture@ep-example.neon.tech/fixture',
  ASSETS:{fetch:async request=>{
    const path=new URL(request.url).pathname;
    if(!assets.has(path)&&!/^\/assets\/chat\/[a-z0-9/.-]+$/.test(path))return new Response(null,{status:404});
    const filename=new URL('../../backend/dist'+path,import.meta.url);
    return new Response(await readFile(filename),{headers:{'Content-Type':/\.m?js$/.test(path)?'text/javascript':path.endsWith('.css')?'text/css':path.endsWith('.woff2')?'font/woff2':path.endsWith('.svg')?'image/svg+xml':'text/html'}});
  }}
};
const [key,cert]=await Promise.all(process.argv.slice(2,4).map(x=>readFile(x)));
const server=createServer({key,cert},async (req,res)=>{
  try {
    if(req.url.startsWith('/__fixture/client-callback?')){res.writeHead(200,{'Content-Type':'text/plain'});res.end('Authorized');return;}
    if(req.url==='/__fixture/audit'){
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({events:events.map(x=>[x.event_type,x.status]),sessions:sessions.size}));
      return;
    }
    if(req.url.startsWith('/__fixture/google?')){
      const url=new URL(origin+req.url);
      const q=url.searchParams;
      if(q.get('redirect_uri')!==origin+'/auth/google/callback' ||
         q.get('scope')!=='openid profile' || q.get('code_challenge_method')!=='S256' ||
         !/^[\w-]{43}$/.test(q.get('code_challenge')||'')){
        res.writeHead(400);res.end('fixture authorization mismatch');return;
      }
      const callback=new URL(q.get('redirect_uri'));
      callback.search=new URLSearchParams({state:q.get('state'),code:'browser-fixture-code'});
      res.writeHead(302,{Location:callback.toString()});res.end();return;
    }
    const chunks=[];for await(const chunk of req)chunks.push(chunk);const request=new Request(origin+req.url,{method:req.method,headers:req.headers,...(['GET','HEAD'].includes(req.method)?{}:{body:Buffer.concat(chunks)})});
    const result=await worker.fetch(request,env);
    const headers=Object.fromEntries(result.headers);
    if(req.url==='/auth/google/start' && result.status===303){
      const target=new URL(headers.location);
      if(target.origin!=='https://accounts.google.com') throw Error('unexpected authorizer');
      headers.location='https://localhost:'+server.address().port+'/__fixture/google'+target.search;
    }
    delete headers['set-cookie'];
    if(result.headers.getSetCookie().length)headers['set-cookie']=result.headers.getSetCookie();
    res.writeHead(result.status,headers);
    res.end(Buffer.from(await result.arrayBuffer()));
  } catch {
    res.writeHead(500);res.end('fixture error');
  }
});
server.listen(0,'127.0.0.1',()=>{
  origin='https://127.0.0.1:'+server.address().port;
  env.O2_ORIGIN=origin;
  process.stdout.write(origin+'\n');
});

