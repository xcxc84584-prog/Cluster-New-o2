import test from 'node:test';
import assert from 'node:assert/strict';
import {createWps} from '../../modules/wps/index.mjs';
import {createCommandCore} from '../../modules/command-core/index.mjs';
import {mergeText} from '../../modules/collab/native-merge.mjs';
import {digest,encode} from '../../modules/stream/core.mjs';
const sha=digest, base='a\nb\nc\n', local='A\nb\nc\n', proposed='a\nb\nC\n', result='A\nb\nC\n';
function fixture(){
 let body=local,stamp=1,writes=0,ready=true,rights={R:'A',W:'A'},decision='once',closeError=false,revision=1;
 const records=new Map(),approvals=[],lockNames=[],data=new Map();
 const file={isSameEntry:async h=>h===file,getFile:async()=>Object.assign(new Blob([body]),{lastModified:stamp}),createWritable:async()=>{
  const parts=[];return {write:async b=>parts.push(b),abort:async()=>{},close:async()=>{body=await new Blob(parts).text();writes++;stamp++;if(closeError)throw Error('close interrupted');}};
 }};
 const root={queryPermission:async()=> 'granted',getFileHandle:async()=>file};
 const mergeStore=async(id,scope)=>{
  let r=records.get(id);
  const scoped=JSON.stringify(scope);
  if(r&&r.scope!==scoped)throw Object.assign(Error('scope'),{code:'STREAM_SESSION_NOT_FOUND'});
  return {start(){r={scope:scoped,chunks:new Map()};records.set(id,r)},close(){},read(){return structuredClone(r.meta)},
   save(m,i,b){r.meta=structuredClone(m);if(b)r.chunks.set(i,b)},chunk:i=>r.chunks.get(i),clear(){records.delete(id)},trimChunks(){r.chunks.clear()}};
 };
 const engine=createWps({permissions:{get:async()=>rights},mounts:{capability:async()=>({handle:root,kind:'directory',revision})},mergeStore});
 const core=createCommandCore({actorId:'actor',storage:{getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)},engine,approve:async d=>{approvals.push(d);return decision},audit:()=>true,
  locks:{request:async(name,opts,fn)=>{lockNames.push(name);return fn({})}},collabApi:async()=>({runtimeEnabled:ready,mergeEnabled:false})});
 const prefix='wps collab merge ',scope=' --resource root --path doc.md';
 const run=(command,opts={owner:true})=>core.execute(prefix+command,opts);
 const prepare=()=>run('prepare'+scope+' --base "'+base+'" --base-sha256 '+sha(base)+' --data "'+proposed+'"');
 const commit=(plan,overrides='')=>run('commit'+scope+' --session '+plan.session+' --idempotency-key merge-1 --if-version '+plan.base+' --sha256 '+(overrides||plan.sha256));
 return {core,run,prepare,commit,scope,approvals,lockNames,records,body:()=>body,writes:()=>writes,setBody:x=>{body=x;stamp++},ready:x=>ready=x,rights:x=>rights=x,decision:x=>decision=x,closeError:x=>closeError=x,remount:()=>revision++};
}
test('three-way disjoint edits preserve both writers; ambiguous overlapping edits fail',()=>{
 assert.equal(mergeText(base,local,proposed),result);
 assert.equal(mergeText(base,base,proposed),proposed);
 assert.equal(mergeText(base,local,base),local);
 assert.throws(()=>mergeText(base,local,'Z\nb\nc\n'),{code:'COLLAB_MERGE_CONFLICT'});
 assert.throws(()=>mergeText('xy','xAy','xBy'),{code:'COLLAB_MERGE_CONFLICT'});
 // The two authors change different UTF-16 halves of the same character;
 // neither may silently produce a third character.
 assert.throws(()=>mergeText('A🐱B','A😀B','A🠱B'),{code:'COLLAB_MERGE_CONFLICT'});
 assert.equal(mergeText('A🐱B','A😀B','A🐱C'),'A😀C');
 assert.throws(()=>mergeText('abc','a\uD800c','abc'),{code:'UNSUPPORTED_ENCODING'});

});
test('owner-only merge prepares durable bytes without touching original, commits once under common writer lock',async()=>{
 const f=fixture();const p=await f.prepare();assert.equal(p.status,'SUCCESS');const plan=p.result;
 assert.equal(plan.rebased,true);assert.equal(plan.sha256,sha(result));assert.equal(f.body(),local);assert.equal(f.writes(),0);
 assert.equal((await f.commit(plan,sha('wrong'))).error,'COLLAB_MERGE_MANIFEST_MISMATCH');
 f.decision('always');assert.equal((await f.commit(plan)).error,'COMMAND_DENIED');assert.equal(f.writes(),0);
 f.decision('once');assert.equal((await f.commit(plan)).result.state,'COMMITTED');
 assert.equal((await f.commit(plan)).result.state,'COMMITTED');assert.equal(f.writes(),1);assert.equal(f.body(),result);
 assert.ok(f.lockNames.includes('cluster-o2:wps-writer:actor'));assert.ok(f.approvals.some(a=>a.onceOnly));
});
test('runtime gate, remote callers, stream policy, RWXD and mount revision remain enforced',async()=>{
 const f=fixture();const plan=(await f.prepare()).result;
 assert.equal((await f.run('status'+f.scope+' --session '+plan.session,{agentSession:'agent',owner:true})).error,'COLLAB_MERGE_OWNER_ONLY');
 assert.equal((await f.run('status'+f.scope+' --session '+plan.session,{})).error,'COLLAB_MERGE_OWNER_ONLY');
 f.ready(false);assert.equal((await f.commit(plan)).error,'COLLAB_RUNTIME_UNAVAILABLE');f.ready(true);
 await f.core.setRule('wps stream commit','DENY');assert.equal((await f.commit(plan)).error,'COMMAND_DENIED');
 await f.core.setRule('wps stream commit','AUTO');f.rights({R:'A',W:'-'});assert.equal((await f.commit(plan)).error,'RWXD_DENIED');
 f.rights({R:'A',W:'A'});f.remount();assert.equal((await f.commit(plan)).error,'STREAM_SESSION_NOT_FOUND');assert.equal(f.writes(),0);
});
test('unrelated external edit blocks publish; unknown close can reconcile without replay',async()=>{
 const f=fixture();const plan=(await f.prepare()).result;f.setBody('external');
 assert.equal((await f.commit(plan)).error,'STREAM_VERSION_CONFLICT');assert.equal(f.writes(),0);
 f.setBody(local);f.closeError(true);const c=await f.commit(plan);assert.equal(c.status,'UNKNOWN_OUTCOME');assert.equal(f.writes(),1);
 const recovery=await f.run('reconcile'+f.scope+' --session '+plan.session);
 assert.equal(recovery.result.state,'COMMITTED');assert.equal(recovery.result.verified,true);assert.equal(f.writes(),1);
 f.setBody('external again');assert.equal((await f.commit(plan)).error,'UNKNOWN_OUTCOME');assert.equal(f.writes(),1);
});
test('binary and large file stage chunks retain the original until final publish',async()=>{
 const f=fixture(),payload=new Uint8Array(1024*1024+7).fill(65),hash=sha(payload);
 const opened=await f.run('open'+f.scope+' --size '+payload.length+' --sha256 '+hash+' --if-version '+sha(local));
 assert.equal(opened.status,'SUCCESS');const plan=opened.result;
 for(let i=1;i>=0;i--){
  const offset=i*1024*1024,b=payload.subarray(offset,offset+1024*1024);
  const write=await f.run('write'+f.scope+' --session '+plan.session+' --index '+i+' --offset '+offset+' --sha256 '+sha(b)+' --data '+encode(b));
  assert.equal(write.status,'SUCCESS');assert.equal(f.writes(),0);
 }
 assert.equal((await f.commit(plan)).status,'SUCCESS');assert.equal(f.body().length,payload.length);
});
test('multiple non-overlapping hunks rebase without losing independent edits',()=>{
 assert.equal(mergeText('a\nb\nc\nd\ne\nf\n','A\nb\nc\nd\nE\nf\n','a\nB\nc\nD\ne\nf\n'),'A\nB\nc\nD\nE\nf\n');
 assert.equal(mergeText('a\nb\nc\n','A\nb\nC\n','A\nB\nc\n'),'A\nB\nC\n');
 assert.throws(()=>mergeText('a\nb\nc\nd\n','A\nb\nC\nd\n','Z\nb\nc\nD\n'),{code:'COLLAB_MERGE_CONFLICT'});
});
test('512 MiB owner merge staging permits a 500 MiB manifest without materializing the file',async()=>{
 const f=fixture();
 const r=await f.run('open'+f.scope+' --size '+500*1024*1024+' --sha256 '+sha('fixture manifest')+' --if-version '+sha(local));
 assert.equal(r.status,'SUCCESS');assert.equal(r.result.missing.length,500);assert.equal(r.result.stageLimit,512*1024*1024);
 assert.equal(f.writes(),0);assert.equal((await f.run('cancel'+f.scope+' --session '+r.result.session)).result.state,'CANCELLED');
});

test('explicit merge AUTO persists, is not implied by parent AUTO, and still checks owner and RWXD',async()=>{
 const f=fixture(),plan=(await f.prepare()).result;
 await f.core.setRule('wps collab','AUTO',true);
 assert.equal(f.core.effective('wps collab merge commit'),'QUERY');
 await f.core.setRule('wps collab merge commit','AUTO');
 assert.equal(f.core.effective('wps collab merge commit'),'AUTO');
 f.decision('deny');
 assert.equal((await f.run('commit'+f.scope+' --session '+plan.session+' --idempotency-key merge-1 --if-version '+plan.base+' --sha256 '+plan.sha256,{agentSession:'remote',owner:true})).error,'COLLAB_MERGE_OWNER_ONLY');
 f.rights({R:'A',W:'-'});assert.equal((await f.commit(plan)).error,'RWXD_DENIED');
 f.rights({R:'A',W:'A'});
 const approvals=f.approvals.length;
 assert.equal((await f.commit(plan)).status,'SUCCESS');assert.equal(f.writes(),1);
 assert.equal(f.approvals.length,approvals);
 await f.core.setRule('wps collab','DENY');
 assert.equal(f.core.effective('wps collab merge commit'),'DENY');
});

test('claimed MCP merge uses separate consent and encrypted session scope; owner and other agents cannot access',async()=>{
 const f=fixture(),sid=crypto.randomUUID(),other=crypto.randomUUID();let live=true;
 const context=session=>({agentSession:session,remoteTask:crypto.randomUUID(),remoteBudgetMs:60000,verifyRemote:async()=>{if(!live)throw Object.assign(Error('revoked'),{code:'TASK_CLOSED'});return true}});
 const run=(command,session=sid)=>f.core.execute('wps collab remote-merge '+command,context(session));
 const open='prepare'+f.scope+' --base "'+base+'" --base-sha256 '+sha(base)+' --data "'+proposed+'"';
 await f.core.setRule('wps collab merge prepare','AUTO');
 assert.equal(f.core.effective('wps collab remote-merge prepare'),'QUERY');
 const p=await run(open);assert.equal(p.status,'SUCCESS');assert.equal(p.result.mergeScope,'MCP_SESSION');assert.equal(f.writes(),0);
 const status='status'+f.scope+' --session '+p.result.session;
 assert.equal((await run(status,other)).error,'STREAM_SESSION_NOT_FOUND');
 assert.equal((await f.run(status)).error,'STREAM_SESSION_NOT_FOUND');
 assert.equal((await f.core.execute('wps collab remote-merge '+status,{agentSession:sid})).error,'COLLAB_MCP_CLAIM_REQUIRED');
 const commit='commit'+f.scope+' --session '+p.result.session+' --idempotency-key remote-1 --if-version '+p.result.base+' --sha256 '+p.result.sha256;
 assert.equal((await run(commit,other)).error,'STREAM_SESSION_NOT_FOUND');
 live=false;assert.equal((await run(commit)).error,'TASK_CLOSED');assert.equal(f.writes(),0);
 live=true;await f.core.setRule('wps stream commit','DENY');assert.equal((await run(commit)).error,'COMMAND_DENIED');
 await f.core.setRule('wps stream commit','AUTO');f.rights({R:'A',W:'-'});assert.equal((await run(commit)).error,'RWXD_DENIED');
 f.rights({R:'A',W:'A'});const done=await run(commit);assert.equal(done.status,'SUCCESS');assert.equal(done.result.state,'COMMITTED');
 assert.equal((await run(commit)).result.state,'COMMITTED');assert.equal(f.writes(),1);assert.equal(f.body(),result);
 assert.ok(f.approvals.some(x=>x.request.command==='wps collab remote-merge commit'&&x.onceOnly));
});
