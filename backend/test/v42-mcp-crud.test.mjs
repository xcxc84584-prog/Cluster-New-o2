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
 assert.ok(list.result.commands.some(c=>c.command==='artifact pdf template list'&&c.accountScoped&&c.mountedTemplateAccess===false&&c.via.endsWith('template-read')));
 assert.ok(list.result.commands.some(c=>c.command==='artifact pdf reference list'&&c.via.endsWith('reference')));
 const read=await f.core.execute('md file read --resource root --path doc.md',ctx);
 assert.equal(read.status,'SUCCESS');assert.equal(read.result.text,'hello');
 await f.core.setRule('wps direct file read','DENY');
 assert.equal((await f.core.execute('md file read --resource root --path doc.md',ctx)).error,'COMMAND_DENIED');
});

test('MCP Artifact gateway requires a claimed session and limits commands to room-scoped MD/PDF/Text',async()=>{
 const calls=[],data=new Map(),sessionId=crypto.randomUUID();
 let active=true;
 const core=createCommandCore({actorId:'actor',storage:{getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)},engine:{},locks:{request:async(_k,_o,f)=>f({})},
  approve:async()=> 'once',audit:()=>true,artifactApi:async(op,args,ctx)=>{await ctx.verify();calls.push({op,args,ctx});return {status:'SUCCESS',roomId:'room-a'}}});
 const remote=()=>({agentSession:sessionId,remoteTask:crypto.randomUUID(),remoteBudgetMs:60000,verifyRemote:async()=>{if(!active)throw Object.assign(Error('closed'),{code:'TASK_CLOSED'})}});
 const run=(cmd,extra='')=>core.execute("wps collab remote-artifact run --room room-a --command '"+cmd+"' "+extra,remote());
 assert.equal((await core.execute('wps collab remote-artifact room',{owner:true})).error,'COLLAB_MCP_CLAIM_REQUIRED');
 assert.equal((await core.execute('wps collab remote-artifact room',remote())).result.roomId,'room-a');
 assert.equal((await run('artifact md write --id art_'+ 'a'.repeat(32)+' --content-ref content_inline','--content-base64 aGVsbG8=')).status,'SUCCESS');
 assert.equal(calls.at(-1).ctx.content,'hello');
 assert.equal((await run('artifact text write --id art_'+ 'a'.repeat(32)+' --content-ref content_inline','--content-base64 aGVsbG8=')).status,'SUCCESS');
 assert.equal(calls.at(-1).ctx.content,'hello');
 assert.equal((await run('artifact pdf template list')).error,'COLLAB_MCP_ARTIFACT_UNSUPPORTED');
 const catalog=(leaf,cmd)=>core.execute("wps collab remote-artifact "+leaf+" --room room-a --command '"+cmd+"'",remote());
 assert.equal((await catalog('template-read','artifact pdf template list')).status,'SUCCESS');
 assert.equal(calls.at(-1).op,'template-read');
 assert.equal((await catalog('reference','artifact pdf reference list')).status,'SUCCESS');
 assert.equal((await catalog('template-read','artifact pdf reference list')).error,'COLLAB_MCP_ARTIFACT_UNSUPPORTED');
 assert.equal((await catalog('template-read','artifact pdf template unregister --template-id tpl_'+'a'.repeat(32))).error,'COLLAB_MCP_ARTIFACT_UNSUPPORTED');
 await core.setRule('wps collab remote-artifact template-read','DENY');
 assert.equal((await catalog('template-read','artifact pdf template list')).error,'COMMAND_DENIED');
 assert.equal((await run('artifact pdf review-page --id art_'+ 'a'.repeat(32)+' --if-revision 1 --page 1')).error,'COLLAB_MCP_ARTIFACT_UNSUPPORTED');
 await assert.rejects(core.authorizeArtifact({source:'mcp',roomId:'room-a',commandId:'artifact.md.read',agentSession:sessionId,taskId:crypto.randomUUID()},{verify:async()=>true}),{code:'SESSION_CLOSED'});
 await core.setRule('wps collab remote-artifact run','DENY');
 assert.equal((await run('artifact md create --name test.md')).error,'COMMAND_DENIED');
 active=false;
 assert.equal((await core.execute('wps collab remote-artifact room',remote())).error,'TASK_CLOSED');
});

test('MCP Artifact drafts enforce session ownership and published immutability',async()=>{
 const {createArtifactCli}=await import('../../modules/artifact/cli.mjs');
 let state;const cli=createArtifactCli({actorId:'actor',roomId:'room-a',store:{load:async()=>state,save:async v=>{state=structuredClone(v)}},authorize:async()=>true,audit:async()=>true,exportAttachment:async()=>{}});
 const sid=crypto.randomUUID(),other=crypto.randomUUID();
 const run=(command,agentSession=sid,content)=>cli.run({command,source:'mcp',agentSession,taskId:crypto.randomUUID(),callId:crypto.randomUUID(),content});
 const created=await run('artifact md create --name test.md');assert.equal(created.status,'SUCCESS');
 const id=created.artifact_id,write='artifact md write --id '+id+' --content-ref content_inline';
 assert.equal((await run(write,other,'wrong')).error.code,'ARTIFACT_TASK_OWNERSHIP_DENIED');
 assert.equal((await run(write,sid,'hello')).status,'SUCCESS');
 assert.equal((await run('artifact md validate --id '+id)).status,'SUCCESS');
 assert.equal((await run('artifact md commit --id '+id)).status,'SUCCESS');
 assert.equal((await run('artifact md export --id '+id+' --target chat')).status,'SUCCESS');
 assert.equal((await run(write,sid,'changed')).error.code,'ARTIFACT_TASK_OWNERSHIP_DENIED');
 const text=await run('artifact text create --name example.cpp');assert.equal(text.status,'SUCCESS');
 const textId=text.artifact_id,textWrite='artifact text write --id '+textId+' --content-ref content_inline';
 assert.equal((await run(textWrite,other,'wrong')).error.code,'ARTIFACT_TASK_OWNERSHIP_DENIED');
 assert.equal((await run(textWrite,sid,'int main() {return 0;}')).status,'SUCCESS');
 assert.equal((await run('artifact text validate --id '+textId)).status,'SUCCESS');
 assert.equal((await run('artifact text commit --id '+textId)).status,'SUCCESS');
 assert.equal((await run('artifact text export --id '+textId+' --target chat')).status,'SUCCESS');
 assert.equal((await run(textWrite,sid,'wrong')).error.code,'ARTIFACT_TASK_OWNERSHIP_DENIED');
});

test('MCP catalogue reads require separate bound scope and never invoke mounted template tools or mutations',async()=>{
 const {createArtifactCli}=await import('../../modules/artifact/cli.mjs');
 const id='tpl_'+'a'.repeat(32),fileId='tf_'+'b'.repeat(32),approved=[];
 const localId='tpl_'+'c'.repeat(32),localFile='tf_'+'d'.repeat(32),prompt='local prompt';
 const templates=[{id,name:'Mounted template',files:[{id:fileId,name:'prompt.md',role:'prompt',source:'mount',resource:'root',relativePath:'prompt.md'}]},{id:localId,name:'Local template',files:[{id:localFile,name:'prompt.md',role:'prompt',source:'indexeddb',size:prompt.length,sha256:digest(prompt)}]}];
 const cli=createArtifactCli({actorId:'actor',roomId:'room-a',store:{load:async()=>assert.fail('not room artifact'),save:async()=>assert.fail('not room artifact')},authorize:async ctx=>{approved.push(ctx);return true},audit:async()=>true,
  templateStore:{run:fn=>fn({index:{schema:1,templates},read:async key=>{assert.equal(key,localFile);return prompt},commit:async()=>assert.fail('no catalogue mutation')})},
  templateMount:async()=>assert.fail('must not invoke mounted template tools')});
 const sid=crypto.randomUUID(),run=(command,mcpCatalog)=>cli.run({command,source:'mcp',agentSession:sid,taskId:crypto.randomUUID(),callId:crypto.randomUUID(),mcpCatalog});
 assert.equal((await run('artifact pdf reference list',null)).error.code,'COLLAB_MCP_ARTIFACT_UNSUPPORTED');
 const references=await run('artifact pdf reference list','reference');assert.equal(references.status,'SUCCESS');assert.ok(references.references.length>0);
 const listed=await run('artifact pdf template list','template-read');assert.equal(listed.status,'SUCCESS');assert.equal(listed.templates[0].id,id);
 assert.equal(approved.at(-1).mcpCatalog,'template-read');
 const local=await run('artifact pdf template read-file --template-id '+localId+' --file-id '+localFile,'template-read');assert.equal(local.status,'SUCCESS');assert.equal(atob(local.content),prompt);
 assert.equal((await run('artifact pdf template inspect --template-id '+id,'template-read')).error.code,'PDF_TEMPLATE_MOUNT_UNAVAILABLE');
 assert.equal((await run('artifact pdf template unregister --template-id '+id,'template-read')).error.code,'COLLAB_MCP_ARTIFACT_UNSUPPORTED');
});
