import test from 'node:test';
import assert from 'node:assert/strict';
import {createCommandCore} from '../../modules/command-core/index.mjs';
import {exportCommandCatalog, UI_COMMANDS, parse} from '../../modules/command-core/registry.mjs';

function fixture(){
 const map=new Map(), events=[], approvals=[];
 let answer='once', verified=true, onApprove=()=>{};
 const storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)};
 const mk=actorId=>createCommandCore({actorId,storage,engine:{execute:async()=>({ok:true})},
  locks:{request:(_key,_opts,fn)=>fn({})},
  approve:async detail=>{approvals.push(detail);onApprove();return answer;},
  audit:e=>{events.push(e);return true;}});
 const core=mk('test-actor');
 const run=(ctx={}, verify=()=>verified)=>core.authorizeArtifact({commandId:'artifact.md.read',source:'chat',roomId:'room-a',artifactId:'art_a',...ctx},{verify});
 return {mk,core,run,approvals,events,decision:value=>answer=value,verify:value=>verified=value,approving:fn=>onApprove=fn};
}
test('Artifact catalog uses the same policy tree while WPS syntax is not extended',()=>{
 const catalog=exportCommandCatalog('zh');
 const artifacts=UI_COMMANDS.filter(c=>c.id.startsWith('artifact '));
 assert.equal(artifacts.filter(c=>c.id.startsWith("artifact md ")).length,9);
 assert.equal(artifacts.filter(c=>c.id.startsWith("artifact pdf ")&&!c.id.startsWith("artifact pdf template ")&&!c.id.startsWith("artifact pdf reference ")).length,15);
 assert.equal(artifacts.filter(c=>c.id.startsWith("artifact pdf template ")).length,10);
 assert.equal(artifacts.every(c=>catalog.includes(c.id)&&catalog.includes(c.description.zh)),true);
 assert.match(catalog,/wps direct file read/);
 assert.match(catalog,/Remote queue control/);
 assert.throws(()=>parse('wps direct artifact md create'),{code:'UNKNOWN_COMMAND'});
});
test('Artifact effective mode persists, verifies live sessions, and does not change WPS rules',async()=>{
 const f=fixture();
 assert.equal((await f.run())(),true);
 f.verify(false);await assert.rejects(f.run(),{code:'SESSION_CLOSED'});
 f.verify(true);
 await f.core.setRule('artifact','DENY',true);
 await f.core.setRule('artifact md read','AUTO');
 assert.equal(f.mk('test-actor').effective('artifact md read'),'DENY');
 assert.equal(f.mk('another').effective('artifact md read'),'AUTO');
 assert.equal(f.core.effective('wps direct file read'),'AUTO');
 await assert.rejects(f.run(),{code:'COMMAND_DENIED'});
});
test('Artifact QUERY scope binds grants to actor, room, source and artifact; policy change invalidates guard',async()=>{
 const f=fixture();
 await f.core.setRule('artifact md','QUERY',true);
 f.decision('always');
 const g=await f.run({taskId:'task-a',operationId:'operation-a'});
 assert.equal(f.approvals[0].request.args.room,'room-a');
 assert.equal(f.events.find(e=>e.event_type==='COMMAND_APPROVED').operation_id,'operation-a');
 assert.equal((await f.run())(),true);
 assert.equal(f.approvals.length,1);
 f.decision('reject');
 for(const context of [{artifactId:'art_other'},{roomId:'room-b'},{source:'web'}]){
  await assert.rejects(f.run(context),{code:'COMMAND_DENIED'});
 }
 await f.core.setRule('artifact md read','DENY');
 assert.throws(()=>g(),{code:'POLICY_CHANGED'});
});
test('Artifact AUTO cannot authorize an external caller or delegated agent session',async()=>{
 const f=fixture();
 let verified=false;
 for(const ctx of [{source:'mcp'},{source:'web',agentSession:'remote-session'}]){
  await assert.rejects(f.run(ctx,()=>{verified=true;return true;}),{code:'SESSION_CLOSED'});
 }
 assert.equal(verified,false);
 assert.equal(f.approvals.length,0);
});

test('Artifact approval cannot continue if the session expires during the approval dialog',async()=>{
 const f=fixture();
 await f.core.setRule('artifact md','QUERY',true);
 f.approving(()=>f.verify(false));
 await assert.rejects(f.run(),{code:'SESSION_CLOSED'});
});

test('PDF image consent defaults to QUERY; only deliberate leaf AUTO changes it',async()=>{
 const f=fixture(),review={commandId:'artifact.pdf.review-page',taskId:'task-a',page:2,revision:4};
 await f.core.setRule('artifact','AUTO',true);
 assert.equal(f.core.effective('artifact pdf review-page'),'QUERY');
 await assert.rejects(f.run({...review,source:'web'}),{code:'COMMAND_DENIED'});
 f.decision('always');await assert.rejects(f.run(review),{code:'COMMAND_DENIED'});
 f.decision('once');const guard=await f.run(review);
 assert.equal(guard(),true);
 assert.equal(f.approvals.at(-1).onceOnly,true);
 assert.deepEqual(f.approvals.at(-1).request.args,{id:'art_a',room:'room-a',page:2,revision:4});
 f.decision('reject');await assert.rejects(f.run(review),{code:'COMMAND_DENIED'});
 assert.equal(f.core.state().grants.length,0);
 await f.core.setRule('artifact pdf review-page','AUTO');
 assert.equal(f.mk('test-actor').effective('artifact pdf review-page'),'AUTO');
 const count=f.approvals.length,auto=await f.run(review);assert.equal(auto(),true);
 assert.equal(f.approvals.length,count);
 assert.ok(f.events.some(e=>e.attributes?.decision==='auto'));
 await assert.rejects(f.run({...review,source:'web'}),{code:'COMMAND_DENIED'});
 f.verify(false);await assert.rejects(f.run(review),{code:'SESSION_CLOSED'});f.verify(true);
 await f.core.setRule('artifact pdf','DENY');
 assert.throws(()=>guard(),{code:'POLICY_CHANGED'});
 assert.throws(()=>auto(),{code:'POLICY_CHANGED'});
 await assert.rejects(f.run(review),{code:'COMMAND_DENIED'});
 await f.core.setRule('artifact','AUTO',true);
 assert.equal(f.core.effective('artifact pdf review-page'),'QUERY');
});
