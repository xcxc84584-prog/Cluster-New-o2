import test from 'node:test';
import assert from 'node:assert/strict';
import {createWps} from '../../modules/wps/index.mjs';
import {createCommandCore} from '../../modules/command-core/index.mjs';
import {digest,encode} from '../../modules/stream/core.mjs';
const err=(name)=>Object.assign(Error(name),{name});
function fixture(){
 let body=null,stamp=0,writerCount=0,rights={R:'A',W:'A',X:'A',D:'A'},lost=false,failClose=false,failDelete=false,handle=null;
 const records=new Map(),data=new Map(),events=[],sid=crypto.randomUUID();
 function makeHandle(){
  const h={isSameEntry:async other=>other===h,getFile:async()=>{if(handle!==h)throw err('NotFoundError');return Object.assign(new Blob([body]),{lastModified:stamp})},
   createWritable:async()=>{const parts=[];return {write:async b=>parts.push(b),abort:async()=>{},close:async()=>{body=await new Blob(parts).text();stamp++;writerCount++;if(failClose)throw Error('interrupted')}}}};
  return h;
 }
 const root={kind:'directory',isSameEntry:async other=>other===root,queryPermission:async()=> 'granted',
  getFileHandle:async(name,opt)=>{if(!handle){if(!opt?.create)throw err('NotFoundError');body='';stamp++;handle=makeHandle()}return handle},
  removeEntry:async()=>{handle=null;body=null;stamp++;if(failDelete)throw Error('lost ack')}};
 const mergeStore=async(id,scope)=>{
  let r=records.get(id);const key=JSON.stringify(scope);
  if(r&&r.scope!==key)throw Object.assign(Error('scope'),{code:'STREAM_SESSION_NOT_FOUND'});
  return {start(){r={scope:key,chunks:new Map()};records.set(id,r)},close(){},read(){if(!r)throw Object.assign(Error('missing'),{code:'STREAM_SESSION_NOT_FOUND'});return structuredClone(r.meta)},save(m,i,b){r.meta=structuredClone(m);if(b)r.chunks.set(i,b)},chunk:i=>r.chunks.get(i),clear(){records.delete(id)},trimChunks(){r.chunks.clear()}};
 };
 const engine=createWps({permissions:{get:async()=>rights},mounts:{capability:async()=>({handle:root,kind:'directory',revision:1})},mergeStore});
 const core=createCommandCore({actorId:'actor',storage:{getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)},engine,
  approve:async d=>{events.push(d);return 'once'},audit:()=>true,locks:{request:async(_k,_o,fn)=>fn({})}});
 const run=(kind,phase,args='',session=sid)=>core.execute('wps collab remote-'+kind+' '+phase+' --resource root --path doc.md '+args,
  {agentSession:session,remoteTask:crypto.randomUUID(),remoteBudgetMs:60000,verifyRemote:async()=>{if(lost)throw Object.assign(Error('revoked'),{code:'TASK_CLOSED'})}});
 return {core,run,body:()=>body,writes:()=>writerCount,events,rights:x=>rights=x,revoked:x=>lost=x,failClose:x=>failClose=x,failDelete:x=>failDelete=x,
  external:x=>{body=x;stamp++;handle=x===null?null:makeHandle()}};
}
const sha=digest,bytes=new TextEncoder().encode('new content'),hash=sha(bytes);
test('MCP staged CREATE and DELETE are deferred until consented commit, session isolated and idempotent',async()=>{
 const f=fixture();
 const open=await f.run('create','open','--size '+bytes.length+' --sha256 '+hash);assert.equal(open.status,'SUCCESS');const id=open.result.session;
 assert.equal(f.body(),null);
 assert.equal((await f.run('create','status','--session '+id,crypto.randomUUID())).error,'STREAM_SESSION_NOT_FOUND');
 const write=await f.run('create','write','--session '+id+' --index 0 --offset 0 --sha256 '+hash+' --data '+encode(bytes));
 assert.equal(write.status,'SUCCESS');assert.equal(f.body(),null);
 const c='--session '+id+' --idempotency-key create-1 --sha256 '+hash;
 f.rights({R:'A',W:'A',X:'-',D:'A'});assert.equal((await f.run('create','commit',c)).error,'RWXD_DENIED');
 f.rights({R:'A',W:'A',X:'A',D:'A'});f.revoked(true);assert.equal((await f.run('create','commit',c)).error,'TASK_CLOSED');assert.equal(f.body(),null);
 f.revoked(false);assert.equal((await f.run('create','commit',c)).result.state,'COMMITTED');assert.equal(f.body(),'new content');
 assert.equal((await f.run('create','commit',c)).result.state,'COMMITTED');assert.equal(f.writes(),1);
 const d=await f.run('delete','open','--if-version '+hash);assert.equal(d.status,'SUCCESS');assert.equal(f.body(),'new content');
 const del='--session '+d.result.session+' --idempotency-key delete-1 --if-version '+hash;
 f.rights({R:'A',W:'A',X:'A',D:'-'});assert.equal((await f.run('delete','commit',del)).error,'RWXD_DENIED');
 f.rights({R:'A',W:'A',X:'A',D:'A'});assert.equal((await f.run('delete','commit',del)).result.state,'COMMITTED');assert.equal(f.body(),null);
 assert.equal((await f.run('delete','commit',del)).result.state,'COMMITTED');
 assert.ok(f.events.some(x=>x.request.command==='wps collab remote-create commit'&&x.onceOnly));
});
test('CREATE refuses external collision and DELETE refuses changed baseline; uncertain publication reconciles',async()=>{
 const f=fixture(),open=await f.run('create','open','--size 0 --sha256 '+sha(''));
 const c='--session '+open.result.session+' --idempotency-key c --sha256 '+sha('');
 f.external('external');assert.equal((await f.run('create','commit',c)).error,'STREAM_VERSION_CONFLICT');assert.equal(f.body(),'external');
 f.external(null);f.failClose(true);assert.equal((await f.run('create','commit',c)).status,'UNKNOWN_OUTCOME');
 const resolved=await f.run('create','reconcile','--session '+open.result.session);assert.equal(resolved.result.verified,true);
 const d=await f.run('delete','open','--if-version '+sha(''));const dc='--session '+d.result.session+' --idempotency-key d --if-version '+sha('');
 f.external('changed');assert.equal((await f.run('delete','commit',dc)).error,'STREAM_VERSION_CONFLICT');assert.equal(f.body(),'changed');
 f.external('');f.failDelete(true);assert.equal((await f.run('delete','commit',dc)).status,'UNKNOWN_OUTCOME');
 assert.equal((await f.run('delete','reconcile','--session '+d.result.session)).result.verified,true);assert.equal(f.body(),null);
});

test('MCP discovery includes mounted MD/PDF aliases and scoped operation flags',async()=>{
 const f=fixture(),session=crypto.randomUUID(),ctx={agentSession:session,remoteTask:crypto.randomUUID(),remoteBudgetMs:60000,verifyRemote:async()=>true};
 f.external('hello');
 const list=await f.core.execute('wps direct command list',ctx);
 assert.equal(list.status,'SUCCESS');
 assert.ok(list.result.commands.some(c=>c.command==='md file read'&&c.mcpSupported&&c.policy==='wps direct file read'));
 assert.ok(list.result.commands.some(c=>c.command==='wps collab remote-create commit'&&c.mcpClaimOnly&&c.requiresConsent));
 const read=await f.core.execute('md file read --resource root --path doc.md',ctx);
 assert.equal(read.status,'SUCCESS');assert.equal(read.result.text,'hello');
 await f.core.setRule('wps direct file read','DENY');
 assert.equal((await f.core.execute('md file read --resource root --path doc.md',ctx)).error,'COMMAND_DENIED');
});
