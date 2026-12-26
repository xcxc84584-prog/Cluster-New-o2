import test from 'node:test';
import assert from 'node:assert/strict';
import {parse,COMMANDS,exportCommands} from '../../modules/command-core/registry.mjs';
import {createPolicy} from '../../modules/command-core/policy.mjs';
import {createCommandCore} from '../../modules/command-core/index.mjs';
import {createWps} from '../../modules/wps/index.mjs';
const storage=()=>{const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v)};};
const locks={request:async(_,opts,fn)=>fn({})};
const policy=(p='A')=>({R:p,W:p,X:p,D:p});
const errorCode=code=>({code});
function fixture({initialExists=true,clock=()=>performance.now(),fileName='test.txt'}={}){
 let body='hello',revision='one',native='granted',rights=policy(),removed=false,exists=initialExists,stamp=1,abort=0;
 let beforeWrite=()=>{},requests=[],logs=[],approval='once',nativeRequest=()=>native,permissionCalls=0;
 const f={kind:'file',name:fileName,isSameEntry:async other=>other===f,
  getFile:async()=>{const b=new Blob([body]);return Object.assign(b,{lastModified:stamp});},
  createWritable:async()=>{let data;return {write:async v=>{data=v;beforeWrite();},close:async()=>{body=new TextDecoder().decode(data);stamp++;},abort:async()=>abort++};}};
 const dir={kind:'directory',name:'root',queryPermission:async()=>native,requestPermission:async()=>{permissionCalls++;return nativeRequest();},
  getFileHandle:async(name,opts)=>{if(name!==fileName)throw Object.assign(Error(),{name:'NotFoundError'});if(!exists&&!opts?.create)throw Object.assign(Error(),{name:'NotFoundError'});if(!exists){exists=true;body='';stamp++;}return f;},
  getDirectoryHandle:async()=>{throw Object.assign(Error(),{name:'NotFoundError'});},
  removeEntry:async()=>{removed=true;exists=false;},
  async *entries(){if(exists)yield [fileName,f];}};
 const mounts={capability:async id=>{if(id!=='root')throw Error('MOUNT_LOST');return {handle:dir,revision,kind:'directory'};},list:async()=>[{id:'root',kind:'directory'}]};
 const engine=createWps({permissions:{get:async()=>rights},mounts});
 const store=storage();
 const core=createCommandCore({actorId:'actor',storage:store,engine,approve:async r=>{requests.push(r);if(r.kind==='browser'&&approval==='once')return await r.requestPermission()==='granted'?'once':'reject';return approval;},audit:e=>{logs.push(e);return true;},locks,clock});
 return {core,store,requests,logs,get body(){return body;},get exists(){return exists;},get permissionCalls(){return permissionCalls;},nativeRequest:fn=>nativeRequest=()=>{const result=fn();native=result;return result;},get removed(){return removed;},get abort(){return abort;},rights:p=>rights=p,native:s=>native=s,revision:s=>revision=s,approval:a=>approval=a,beforeWrite:fn=>beforeWrite=fn};
}
test('registry drives CLI, rejects unknown, duplicate flags, traversal and oversized Direct data',()=>{
 assert.equal(parse('wps file read --resource root --path "hello world.txt"').args.path,'hello world.txt');
 assert.equal(parse('wps file write --resource root --data "a b"').args.data,'a b');
 assert.equal(parse('wps file read root "hello world.txt"').args.path,'hello world.txt');
 assert.throws(()=>parse('lps file read'),errorCode('UNKNOWN_COMMAND'));
 assert.throws(()=>parse('wps file read --resource root --resource other'),errorCode('INVALID_ARGUMENT'));
 for(const path of ['../x','/etc/passwd','dir/../x','dir\\x'])assert.throws(()=>parse('wps file read --resource root --path '+path),errorCode('INVALID_PATH'));
 assert.throws(()=>parse('wps file write --resource root --data "'+'a'.repeat(1048577)+'"',1),errorCode('DIRECT_LIMIT_EXCEEDED'));
 assert.throws(()=>parse('wps file execute --resource root --executor eval'),errorCode('NOT_SUPPORTED'));
 for(const c of COMMANDS)assert.ok(exportCommands().includes(c.id));
});
test('default AUTO, parent DENY wins and cascade clears all descendant overrides and grants',()=>{
 const s=storage(),p=createPolicy({storage:s,actorId:'a'});
 assert.equal(p.effective('wps file read'),'AUTO');
 p.setRule('wps file','DENY');p.setRule('wps file read','AUTO');
 assert.equal(p.effective('wps file read'),'DENY');
 p.setRule('wps','QUERY',true);assert.equal(p.effective('wps file read'),'QUERY');
 const req=parse('wps file read --resource root --path test.txt');
 p.grant(req,p.read().revision);assert.equal(p.allowed(req),true);
 assert.equal(p.allowed(parse('wps file read --resource other --path test.txt')),false);
 p.setRule('wps','QUERY',true);assert.equal(p.allowed(req),false);
 assert.equal(createPolicy({storage:s,actorId:'b'}).effective('wps file read'),'AUTO');
});
test('Direct R/W/X/D, listing and real event chains; no payload in audit',async()=>{
 const f=fixture(),cmd=s=>f.core.execute(s);
 assert.equal((await cmd('wps file read --resource root --path test.txt')).result.text,'hello');
 assert.equal((await cmd('wps file write --resource root --path test.txt --data "new secret"')).status,'SUCCESS');
 assert.equal(f.body,'new secret');
 assert.match((await cmd('wps file execute --resource root --path test.txt --executor sha256')).result.sha256,/^[a-f0-9]{64}$/);
 assert.equal((await cmd('wps fold list --resource root')).result.entries.length,1);
 assert.equal((await cmd('wps file delete --resource root --path test.txt --confirm yes')).status,'SUCCESS');
 assert.equal(f.removed,true);assert.ok(!JSON.stringify(f.logs).includes('new secret'));
 assert.equal(f.logs[0].operation_id,f.logs[1].operation_id);
});
test('command allowlist never overrides resource or browser permissions',async()=>{
 const f=fixture(),cmd='wps file read --resource root --path test.txt';
 f.rights(policy('-'));assert.equal((await f.core.execute(cmd)).error,'RWXD_DENIED');
 f.rights(policy());f.native('prompt');assert.equal((await f.core.execute(cmd)).error,'BROWSER_PERMISSION_REQUIRED');
 f.native('granted');await f.core.setRule('wps','DENY',true);assert.equal((await f.core.execute(cmd)).error,'COMMAND_DENIED');
 assert.equal(f.requests.length,0);
});
test('once and scoped always approval; RWXD Q independent; revision changes fail closed',async()=>{
 const f=fixture(),cmd='wps file read --resource root --path test.txt';
 await f.core.setRule('wps file read','QUERY');f.rights(policy('Q'));
 assert.equal((await f.core.execute(cmd)).status,'SUCCESS');assert.equal(f.requests.length,2);
 f.rights(policy());f.approval('always');assert.equal((await f.core.execute(cmd)).status,'SUCCESS');
 const n=f.requests.length;assert.equal((await f.core.execute(cmd)).status,'SUCCESS');assert.equal(f.requests.length,n);
 f.rights(policy('Q'));assert.equal((await f.core.execute(cmd)).error,'RWXD_DENIED'); // resource always rejected
 f.rights(policy());f.beforeWrite(()=>f.revision('changed'));
 assert.equal((await f.core.execute('wps file write --resource root --path test.txt --data new')).error,'MOUNT_CHANGED');
 assert.equal(f.body,'hello');assert.equal(f.abort,1);
});
test('failed audit prevents execution, interrupted mutation is not reported as rollback',async()=>{
 let called=false;
 const c=createCommandCore({actorId:'a',storage:storage(),locks,engine:{execute:async()=>{called=true;}},approve:async()=> 'once',audit:()=>false});
 assert.equal((await c.execute('wps system status')).error,'AUDIT_UNAVAILABLE');assert.equal(called,false);
 const c2=createCommandCore({actorId:'a',storage:storage(),locks,engine:{execute:async(_r,ctx)=>{ctx.markMutation();throw Error('interrupted');}},approve:async()=> 'once',audit:()=>true});
 assert.equal((await c2.execute('wps system status')).status,'UNKNOWN_OUTCOME');
});
test('policy persistence failure and corruption are fail closed',()=>{
 const s=storage(),p=createPolicy({storage:s,actorId:'a'});p.setRule('wps','DENY');
 assert.equal(createPolicy({storage:s,actorId:'a'}).effective('wps file read'),'DENY');
 s.setItem(p.key,'bad');assert.throws(()=>p.effective('wps file read'),errorCode('POLICY_UNAVAILABLE'));
});

test('cancellation before commit is cooperative and does not report false rollback',async()=>{
 let enter,release;
 const entered=new Promise(r=>enter=r),wait=new Promise(r=>release=r);
 const engine={execute:async(_r,ctx)=>{enter();await wait;ctx.guard();ctx.markMutation();return {written:true};}};
 const core=createCommandCore({actorId:'cancel',storage:storage(),engine,approve:async()=> 'once',audit:()=>true,locks});
 const pending=core.execute('wps file write --resource root --data hello');await entered;
 assert.equal(core.cancel(),true);release();
 assert.equal((await pending).status,'CANCELLED');
});

test('V4 mode dispatch rejects reserved aliases without fallback',()=>{
 for(const mode of ['stream','s','collab','c'])assert.throws(()=>parse('wps '+mode+' system status'),{code:'MODE_NOT_IMPLEMENTED'});
 assert.equal(parse('wps system status').command,'wps direct system status');
 assert.equal(parse('wps d system status').command,'wps direct system status');
});
test('V3 rules migrate without broadening and persist on edit',()=>{
 const s=storage(),actorId='migration';s.setItem('cluster-o2:commands:'+actorId,JSON.stringify({revision:7,rules:{'wps file':'DENY','wps system status':'QUERY'},grants:[],settings:{limitMiB:8,timeoutSec:30}}));
 const p=createPolicy({storage:s,actorId});
 assert.equal(p.effective('wps direct file read'),'DENY');assert.equal(p.effective('wps direct system status'),'QUERY');
 assert.equal(p.effective('wps stream'),'AUTO');p.setRule('wps direct system status','AUTO');
 assert.equal(JSON.parse(s.getItem(p.key)).schema,4);
});

const createCmd='wps direct file create --resource root --path test.txt';
test('Create requires WX, refuses overwrite, Write requires an existing file',async()=>{
 const f=fixture({initialExists:false});
 assert.throws(()=>parse('wps direct file create --resource root'),errorCode('INVALID_ARGUMENT'));
 assert.equal((await f.core.execute('wps file write --resource root --path test.txt --data fail')).error,'FILE_NOT_FOUND');
 for(const key of ['W','X']){
  f.rights({...policy(),[key]:'-'});
  assert.equal((await f.core.execute(createCmd)).error,'RWXD_DENIED');assert.equal(f.exists,false);
 }
 f.rights({...policy(),R:'-',D:'-'});
 assert.equal((await f.core.execute(createCmd)).status,'SUCCESS');assert.equal(f.body,'');
 assert.equal((await f.core.execute(createCmd+' --data overwrite')).error,'FILE_ALREADY_EXISTS');assert.equal(f.body,'');
 assert.equal((await f.core.execute('wps file write --resource root --path test.txt --data updated')).status,'SUCCESS');
 assert.equal(f.body,'updated');
});
test('Create data encoding and compensating rollback on write failure',async()=>{
 const f=fixture({initialExists:false});
 f.beforeWrite(()=>{throw Error('write failed');});
 const result=await f.core.execute(createCmd+' --data payload');
 assert.equal(result.status,'ERROR');assert.equal(f.exists,false);assert.equal(f.abort,1);
 f.beforeWrite(()=>{});
 assert.equal((await f.core.execute(createCmd+' --data aGVsbG8= --encoding base64')).status,'SUCCESS');
 assert.equal(f.body,'hello');
});
test('recover native readwrite via trusted approval; no RWXD bypass',async()=>{
 const f=fixture({initialExists:false});f.native('prompt');
 f.nativeRequest(()=>'granted');
 assert.equal((await f.core.execute(createCmd)).status,'SUCCESS');
 assert.equal(f.requests[0].kind,'browser');assert.equal(f.permissionCalls,1);
 const denied=fixture({initialExists:false});denied.native('denied');denied.approval('reject');
 assert.equal((await denied.core.execute(createCmd)).error,'BROWSER_PERMISSION_REQUIRED');assert.equal(denied.exists,false);
 denied.rights({...policy(),X:'-'});let count=denied.permissionCalls;
 assert.equal((await denied.core.execute(createCmd)).error,'RWXD_DENIED');assert.equal(denied.permissionCalls,count);
});

test('browser authorization wait does not consume execution timeout or replay create',async()=>{
 let now=0;const f=fixture({initialExists:false,clock:()=>now}),phases=[];
 f.native('prompt');f.nativeRequest(()=>{now+=45000;return 'granted';});
 const result=await f.core.execute(createCmd+' --data hello',{remoteBudgetMs:60000,onPhase:async p=>phases.push(p)});
 assert.equal(result.status,'SUCCESS');assert.equal(f.body,'hello');assert.equal(f.permissionCalls,1);
 assert.deepEqual(phases,['WAITING_FOR_PERMISSION','RUNNING']);assert.equal(result.timing.permission_wait_ms,45000);
 assert.equal(result.timing.execution_ms,0);
 assert.equal((await f.core.execute(createCmd)).error,'FILE_ALREADY_EXISTS');
});
test('expired remote budget after browser approval cannot create a file',async()=>{
 let now=0;const f=fixture({initialExists:false,clock:()=>now});f.native('prompt');
 f.nativeRequest(()=>{now+=45000;return 'granted';});
 const result=await f.core.execute(createCmd,{remoteBudgetMs:40000});
 assert.equal(result.error,'TASK_EXPIRED');assert.equal(f.exists,false);
});
test('DOMException numeric code is converted to symbolic file error',async()=>{
 const f=fixture({initialExists:false});f.beforeWrite(()=>{throw new DOMException('missing','NotFoundError');});
 assert.equal((await f.core.execute(createCmd)).error,'FILE_NOT_FOUND');assert.equal(f.exists,false);
});

test('mounted PDF CRUD uses binary stream reads, SHA versions and existing RWXD policies',async()=>{
 const f=fixture({initialExists:false,fileName:'test.pdf'}),arg=' --resource root --path test.pdf';
 const run=(verb,extra='')=>f.core.execute('pdf file '+verb+arg+extra);
 const text='%PDF-1.7\nfixture\n%%EOF',data=btoa(text);
 assert.equal((await run('create',' --data '+btoa('bad'))).error,'PDF_INVALID_OUTPUT');
 assert.equal((await run('create',' --data '+data)).status,'SUCCESS');
 const inspect=await run('inspect');assert.equal(inspect.status,'SUCCESS');const version=inspect.result.version;
 const read=await run('read',' --offset 0 --length 5');assert.equal(read.status,'SUCCESS');assert.equal(atob(read.result.data),'%PDF-');assert.equal(read.result.version,version);
 assert.equal((await run('write',' --data '+data+' --if-version '+'0'.repeat(64))).error,'STREAM_VERSION_CONFLICT');
 const next=text.replace('fixture','updated');assert.equal((await run('write',' --data '+btoa(next)+' --if-version '+version)).status,'SUCCESS');
 assert.equal((await run('delete',' --confirm yes --if-version '+version)).error,'STREAM_VERSION_CONFLICT');
 const newVersion=(await run('inspect')).result.version;
 f.rights({...policy(),D:'-'});assert.equal((await run('delete',' --confirm yes --if-version '+newVersion)).error,'RWXD_DENIED');
 f.rights(policy());assert.equal((await run('delete',' --confirm yes --if-version '+newVersion)).status,'SUCCESS');
 assert.throws(()=>parse('pdf file read --resource root --path test.pdf'),{code:'UNKNOWN_COMMAND'});
 assert.throws(()=>parse('pdf file read --resource root --path test.txt',64,{internal:true}),{code:'INVALID_PATH'});
});

test('mounted Markdown DELETE validates content hash even when size and timestamp agree',async()=>{
 const f=fixture({fileName:'notes.md'});
 const base='md file delete --resource root --path notes.md --confirm yes --if-version ';
 assert.equal((await f.core.execute(base+'0'.repeat(64))).error,'STREAM_VERSION_CONFLICT');
 assert.equal(f.exists,true);
 const hash=(await import('../../modules/stream/core.mjs')).digest('hello');
 assert.equal((await f.core.execute(base+hash)).status,'SUCCESS');
 assert.equal(f.exists,false);
});

test('full-permission mode skips discretionary command and mounted RWXD only, restores rules and fences commit',async()=>{
 const f=fixture(),cmd='wps file read --resource root --path test.txt';
 const p=createPolicy({storage:f.store,actorId:'actor'});
 assert.equal(p.read().fullPermission,false);
 await f.core.setRule('wps','DENY',true);f.rights(policy('-'));
 const old=p.read();assert.equal((await f.core.execute(cmd)).error,'COMMAND_DENIED');
 p.setFullPermission(true,old.revision);
 assert.deepEqual(p.read().rules,old.rules);
 assert.equal((await f.core.execute(cmd)).result.text,'hello');
 assert.equal(f.requests.length,0);
 f.native('prompt');assert.equal((await f.core.execute(cmd)).error,'BROWSER_PERMISSION_REQUIRED');
 f.native('granted');assert.equal((await f.core.execute('wps file read --resource missing')).error,'MOUNT_LOST');
 assert.equal(p.effective('wps collab runtime create'),'DENY');
 const other=createPolicy({storage:f.store,actorId:'other'});
 assert.equal(other.read().fullPermission,false);
 f.beforeWrite(()=>p.setFullPermission(false,p.read().revision));
 const write=await f.core.execute('wps file write --resource root --path test.txt --data changed');
 assert.notEqual(write.status,'SUCCESS');assert.equal(f.body,'hello');assert.equal(f.abort,1);
 assert.equal(p.read().fullPermission,false);
 assert.equal((await f.core.execute(cmd)).error,'COMMAND_DENIED');
 assert.deepEqual(p.read().rules,old.rules);
 assert.throws(()=>p.setFullPermission(true,old.revision),{code:'POLICY_CHANGED'});
});
