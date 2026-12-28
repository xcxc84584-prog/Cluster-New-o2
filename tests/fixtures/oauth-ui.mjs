import {createParameterRegistry,createProviderRegistry} from '../../backend/src/plugins/admin-catalogs.mjs';
import {adminCatalogsFor} from '../../backend/src/plugins/admin-catalog-api.mjs';
import {queryObservations} from '../../backend/src/observations.mjs';
import {createDatabasePlugin} from '../../backend/src/plugins/database/index.mjs';
import {expectedSchemaVersion} from '../../backend/src/plugins/database/registry.mjs';
import {ARTIFACT_ASSET_PATHS} from '../../backend/src/artifact-assets.mjs';
import {PLUGIN_ASSET_PATHS} from '../../backend/src/plugin-assets.mjs';
import {CODE_EDITOR_ASSET_PATHS,isCodeMirrorAssetPath} from '../../backend/src/code-editor-assets.mjs';
import {LPS_ASSET_PATHS} from '../../backend/src/lps-assets.mjs';
import {EXTENSION_ASSET_PATHS} from '../../backend/src/extension-assets.mjs';
/* HTTPS harness for Chromium: real Worker handlers, a fake Google callback,
   and isolated in-memory persistence; PostgreSQL is covered separately. */
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:https';
import {makeWorker} from '../../backend/src/index.mjs';

import {memoryAgent} from './agent-memory.mjs';
import {memoryLps} from './lps-memory.mjs';
let origin;
const sessions=new Map();
const devices=new Map();
const events=[];
const chatAiAdminFixture=process.argv[4]==='database-chat-ai';
const db02ShardingFixture=process.argv[4]==='db02-sharding';
const adminFixture=process.argv[4]==='database'||chatAiAdminFixture||db02ShardingFixture;
// Notes regression needs the same Google identity across logout/re-login.
const noteAccounts=process.argv[4]==='notes'?new Map():null;
const adminSessions=new Set();
if(adminFixture)for(let i=0;i<62;i++){
 const id=crypto.randomUUID(),timestamp=new Date(Date.now()-i*1000-10000).toISOString();
 events.push({event_id:id,timestamp_utc:timestamp,actor_id:i%2?'actor-a':'actor-b',plugin_id:'fixture',task_id:'fixture',category:'EC',severity:'INFO',event_type:'FIXTURE',status:'SUCCESS',chain_run_id:'fixture-chain',message:i===61?'Rare oldest fixture':'Repeated fixture',attributes:{source:'fixture'}});
}
const row=e=>({envelope:e,received:e.timestamp_utc,event_id:e.event_id});
const matches=(e,f)=>String(f.type==='Plugin'?e.plugin_id:f.type==='USER ID'?e.actor_id:JSON.stringify(e)).toLowerCase().includes(f.q.toLowerCase());
const selected=(e,fs,and)=>!fs.length||(and?fs.every(f=>matches(e,f)):fs.some(f=>matches(e,f)));
const compare=(a,b)=>a.at.localeCompare(b.at)||a.id.localeCompare(b.id);
const cursor=e=>({at:e.timestamp_utc,id:e.event_id});
const requireAdmin=h=>{if(!adminSessions.has(h))throw Object.assign(Error(),{code:'28000'});};
const store={
  ...(adminFixture?{admin:{
    admit:async()=>true,issue:async h=>{adminSessions.add(h);return true},valid:async h=>adminSessions.has(h),revoke:async h=>adminSessions.delete(h),
    page:async(h,{filters,and,before,after,size,chain,reverse})=>{
     requireAdmin(h);let list=events.filter(e=>(!chain||e.chain_run_id===chain)&&selected(e,filters,and)&&(!before||compare(cursor(e),before)<0)&&(!after||compare(cursor(e),after)>0)).sort((a,b)=>compare(cursor(b),cursor(a)));
     if(reverse)list.reverse();const rows=list.slice(0,size+1);return {rows:rows.map(row),scanMore:list.length>rows.length,scanHead:rows.length?cursor(rows[0]):null,scanTail:rows.length?cursor(rows.at(-1)):null};
    },
    summary:async(h,fs,and)=>{requireAdmin(h);const list=events.filter(e=>selected(e,fs,and));return {total:list.length,http:0,errors:0,runs:1,truncated:false,bins:[{hour:12,label:'other',n:list.length}]}},
   },recordSystemEvent:async e=>events.push(e)}:{}),
  agent:memoryAgent(sessions),
  lps:memoryLps(),
  ready:async()=>true,
  signIn:async({id,subject,name,tokenHash,audit,previous})=>{
    if(noteAccounts){id=noteAccounts.get(subject)||id;noteAccounts.set(subject,id)}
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
let fixturePlugin;
const fixturePluginFor=env=>{
  if(!fixturePlugin){
    const ids=['DB01','DB02','DB03'];
    const entries=ids.map((cluster,i)=>({cluster,node:cluster+'-01',binding:'DATABASE_URL_'+(i+2),instance:env['DATABASE_PLUGIN_ID_'+cluster],version:String(i+1)}));
    const candidates=[{cluster:'DB01',node:'DB01-02',binding:'DATABASE_URL_2_NODE_02',instance:env.DATABASE_PLUGIN_ID_DB01_NODE_02,version:'3',lifecycle:'VALIDATING'}];
    const shardTopologyLoader=db02ShardingFixture?async()=>({
      routeVersion:'7',shardCount:4,
      nodes:[
        {nodeId:'DB02-01',instanceId:env.DATABASE_PLUGIN_ID_DB02,binding:'DATABASE_URL_3',role:'primary',lifecycle:'ACTIVE',healthStatus:'healthy',schemaVersion:20,capacityWeight:100,maxShards:256},
        {nodeId:'DB02-02',instanceId:env.DATABASE_PLUGIN_ID_DB02_NODE_02,binding:'DATABASE_URL_3_NODE_02',role:'shard',lifecycle:'ACTIVE',healthStatus:'healthy',schemaVersion:20,capacityWeight:100,maxShards:256},
      ],
      shards:[
        {shardId:0,hashLower:0,hashUpper:16383,ownerNode:'DB02-01',authorityEpoch:'2',migrationState:'STEADY',writeFenced:false},
        {shardId:1,hashLower:16384,hashUpper:32767,ownerNode:'DB02-01',authorityEpoch:'3',migrationState:'SYNC',writeFenced:false},
        {shardId:2,hashLower:32768,hashUpper:49151,ownerNode:'DB02-02',authorityEpoch:'2',migrationState:'STEADY',writeFenced:false},
        {shardId:3,hashLower:49152,hashUpper:65535,ownerNode:'DB02-02',authorityEpoch:'4',migrationState:'STEADY',writeFenced:true},
      ],
      migrations:[
        {migrationId:'mig-fixture-1',shardId:1,sourceNode:'DB02-01',targetNode:'DB02-02',sourceEpoch:'3',targetEpoch:'4',phase:'SYNC',copiedRows:'128',syncedEvents:'14',lagEvents:'2'},
      ],
    }):undefined;
    fixturePlugin=createDatabasePlugin(env,{adapter:secret=>{
      const node=[...entries,...candidates].find(n=>env[n.binding]===secret);
      return {health:async()=>{},identity:async()=>({cluster_id:node.cluster,node_id:node.node,instance_id:node.instance,schema_version:expectedSchemaVersion[node.cluster]}),
        registry:async()=>({version:'3',nodes:entries,candidates}),
        backupOverview:async()=>[{source:'DB01',usedBytes:'1024',maxBytes:'1048576',rpoSeconds:3600,pending:true,
          completedAt:'2026-01-02T01:00:00Z',dueAt:'2026-01-02T02:00:00Z',kind:'full'}]};
    },shardTopologyLoader});fixturePlugin.start();
    if(db02ShardingFixture){
      const r=fixturePlugin.db02Router();
      r.recordSyncLag('DB02-01',1,2);
      void r.resolveActor('11111111-1111-4111-8111-111111111111').then(()=>r.resolveActor('11111111-1111-4111-8111-111111111111')).catch(()=>{});
    }
  }
  return fixturePlugin;
};
let fixtureCatalogs,memParams={revision:'0',values:{}};
function catalogFixture(currentEnv){
 if(chatAiAdminFixture){
  return adminCatalogsFor(currentEnv,()=>({
   adminParameterStore:()=>({
    read:async()=>structuredClone(memParams),
    write:async(revision,values)=>{
     if(revision!==memParams.revision)return null;
     memParams={revision:String(Number(revision)+1),values:structuredClone(values)};return memParams.revision;
    }
   })
  }));
 }
 if(fixtureCatalogs)return fixtureCatalogs;
 const providers=createProviderRegistry(),providerModule=providers.forModule('fixture');
 providerModule.registerProvider({id:'fixture.provider',name:'Fixture Provider',description:'Provider annotation',icon:{kind:'system',name:'provider'}});
 providerModule.registerService('fixture.provider',{id:'fixture.gateway',name:'Fixture Gateway',status:'DEGRADED',region:'Fixture region',
  metrics:[{id:'rps',name:'RPS',value:0}],icon:{kind:'system',name:'service'}});
 let stored={revision:'0',values:{}};
 const parameters=createParameterRegistry({persistence:{read:async()=>structuredClone(stored),write:async(revision,values)=>{
  if(revision!==stored.revision)return null;
  stored={revision:String(Number(revision)+1),values:structuredClone(values)};return stored.revision;
 }}});
 const parameterModule=parameters.forModule('fixture');
 parameterModule.registerCategory({id:'fixture.category',name:'Fixture category',icon:{kind:'system',name:'category'}});
 parameterModule.registerParameters([{id:'fixture.interval',name:'Fixture interval',remark:'Fixture note',categoryId:'fixture.category',
  type:'integer',currentValue:12,defaultValue:12,mutable:true,exportable:true,validation:{min:1,max:120},unit:'ms'},
 {id:'fixture.secret',name:'Protected fixture',type:'string',currentValue:'browser-secret-canary',sensitive:true}]);
 return fixtureCatalogs={providers,parameters};
}
const worker=makeWorker(()=>store,async(code,flow)=>{
  if(code!=='browser-fixture-code'||!flow.verifier) throw Error('fixture mismatch');
  return {sub:'browser-fixture-sub',name:'Browser Fixture'};
},adminFixture?fixturePluginFor:undefined,adminFixture?catalogFixture:undefined);
const assets=new Set(['/assets/admin-catalog.mjs','/assets/admin-catalog.css','/assets/mind-map-note/index.mjs','/assets/mind-map-note/loading.mjs','/assets/mind-map-note/graph.mjs','/assets/mind-map-note/canvas.mjs','/assets/mind-map-note/canvas.css','/assets/mind-map-note/cli.mjs','/assets/mind-map-note/recycle.mjs','/assets/mind-map-note/recycle-ui.mjs',...['backup-format.mjs','backup-data.mjs','backup-store.mjs','backup-ui.mjs','backup-zip.mjs'].map(n=>'/assets/mind-map-note/'+n),'/signin.html','/workspace.html','/assets/theme.js','/assets/style.js','/assets/appearance.css','/assets/starlight.css','/assets/starlight.js','/assets/portal.js','/assets/cloud-workspace.js','/assets/database-management.mjs','/assets/database-management.css','/assets/workspace-sidebar.js','/assets/user-log.js','/assets/favicon.svg','/assets/permission-host.mjs','/assets/agent-bridge.mjs','/assets/chat/tool-activity.mjs','/assets/collab/factor.mjs','/assets/collab/native-merge.mjs','/assets/collab/agent-executor.mjs','/assets/collab/autonomous-orchestrator.mjs','/assets/runtime/tree.mjs','/assets/mermaid/mermaid.min.js','/assets/mermaid/LICENSE','/assets/md/document.mjs','/assets/md/write-journal.mjs','/assets/stream/core.mjs','/assets/stream/session.mjs','/assets/stream/storage.mjs','/assets/stream/vendor/sha256.mjs',...['index.mjs','resource-id.mjs','inheritance.mjs','storage.mjs','mounts.mjs','mount-storage.mjs','bridge.mjs','panel.mjs','panel.css'].map(n=>'/assets/permission-registry/'+n),...['registry.mjs','policy.mjs','linker.mjs','index.mjs'].map(n=>'/assets/command-core/'+n),...['compact-number.mjs','metering-engine.mjs','metering-state.mjs','ai-main-core.mjs','ai-profile.mjs','resource-policy-linker.mjs','execution-contract.mjs','collab-lps-logger.mjs'].map(n=>'/assets/core/'+n),...ARTIFACT_ASSET_PATHS,...PLUGIN_ASSET_PATHS,...CODE_EDITOR_ASSET_PATHS,...LPS_ASSET_PATHS,...EXTENSION_ASSET_PATHS,...['index.mjs','panel.mjs','panel.css'].map(n=>'/assets/wps/'+n)]);
const env={
   ...(process.argv[4]==='local-byok'?{O2_LOCAL_BYOK:'1'}:{}),
   ...(adminFixture?{
    DATABASE_PASSWORD:'fixture-database-admin-password',DATABASE_PLUGIN_ID_DB01:'11111111-1111-4111-8111-111111111111',
    DATABASE_PLUGIN_ID_DB02:'22222222-2222-4222-8222-222222222222',DATABASE_PLUGIN_ID_DB03:'33333333-3333-4333-8333-333333333333',
    DATABASE_PLUGIN_ID_DB01_NODE_02:'44444444-4444-4444-8444-444444444444',
    DATABASE_URL_2:'postgresql://test:fixture@ep-db01.neon.tech/fixture',DATABASE_URL_3:'postgresql://test:fixture@ep-db02.neon.tech/fixture',
    DATABASE_URL_4:'postgresql://test:fixture@ep-db03.neon.tech/fixture',DATABASE_URL_2_NODE_02:'postgresql://test:fixture@ep-db01-candidate.neon.tech/fixture',
    ...(db02ShardingFixture?{
      DATABASE_PLUGIN_SCHEDULER_ENABLED:'1',DATABASE_PLUGIN_STATE_ENABLED:'1',
      DATABASE_PLUGIN_ID_DB02_NODE_02:'55555555-5555-4555-8555-555555555555',
      DATABASE_URL_3_NODE_02:'postgresql://test:fixture@ep-db02-node2.neon.tech/fixture',
    }:{}),
   }:{}),
  O2_ENABLED:'1',O2_FLOW_KEY:'f1'.repeat(32),
  O2_GOOGLE_CLIENT_ID:'fixture.apps.googleusercontent.com',O2_GOOGLE_CLIENT_SECRET:'fixture-only',
  O2_DATABASE_URL:'postgresql://test:fixture@ep-example.neon.tech/fixture',
  ASSETS:{fetch:async request=>{
    const path=new URL(request.url).pathname;
    if(!assets.has(path)&&!isCodeMirrorAssetPath(path)&&!/^\/assets\/chat\/[a-z0-9/.-]+$/.test(path)&&!/^\/assets\/typst\/(?:compiler\.mjs|manifest\.json|wasm-[0-9]+\.bin|NotoSansCJK-(?:Regular|Bold)\.ttc|math\.ttf|FONT-LICENSE|MATH-LICENSE|COMPILER-LICENSE)$/.test(path)&&!/^\/assets\/pdfjs\/(?:pdf(?:\.worker)?\.min\.mjs|LICENSE|(?:cmaps|standard_fonts|wasm|iccs)\/[a-zA-Z0-9_.-]+)$/.test(path))return new Response(null,{status:404});
    const filename=new URL('../../backend/dist'+path,import.meta.url);
    const body=await readFile(filename);
    const contentType=/\.m?js$/.test(path)?'text/javascript':path.endsWith('.css')?'text/css':path.endsWith('.json')?'application/json':path.endsWith('.ps1')?'text/plain; charset=utf-8':path.endsWith('.woff2')?'font/woff2':path.endsWith('.svg')?'image/svg+xml':path.endsWith('.wasm')?'application/wasm':path.endsWith('.ttc')?'font/collection':path.endsWith('.html')?'text/html':'application/octet-stream';
    const etag='"'+createHash('sha256').update(body).digest('hex').slice(0,32)+'"';
    return new Response(body,{headers:{'Content-Type':contentType,'ETag':etag}});
  }}
};
// Populate real passive-observation summaries for the DB00 layout regression.
if(process.argv[4]==='database'){
 const observations=queryObservations(env);
 await observations.observe('DB00-01','SELECT $1',[('x').repeat(4096)],async()=>[{value:'fixture'}]);
 await observations.observe('DB00-01','SELECT $1',['sample'],async()=>[{value:'fixture'}]);
 try{await observations.observe('DB00-01','SELECT $1',['failure'],async()=>{throw Error('fixture');});}catch{}
}
const [key,cert]=await Promise.all(process.argv.slice(2,4).map(x=>readFile(x)));
const server=createServer({key,cert},async (req,res)=>{
  try {
    if(req.url.startsWith('/__fixture/client-callback?')){res.writeHead(200,{'Content-Type':'text/plain'});res.end('Authorized');return;}
    if(adminFixture&&req.method==='POST'&&req.url==='/__fixture/database-late-event'){
      const timestamp=new Date(Date.parse(events[0].timestamp_utc)-5500).toISOString();
      events.push({...events[0],event_id:crypto.randomUUID(),timestamp_utc:timestamp,message:'Late committed fixture'});
      res.writeHead(204);res.end();return;
    }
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

