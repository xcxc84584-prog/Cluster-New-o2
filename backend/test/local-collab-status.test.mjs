import test from 'node:test';
import assert from 'node:assert/strict';
import {createCommandCore} from '../../modules/command-core/index.mjs';

const command='wps collab runtime status';
function fixture({approve=async()=> 'once',status}={}){
 const entries=new Map(),calls=[],events=[];
 const core=createCommandCore({actorId:'fixture',
  storage:{getItem:k=>entries.get(k)??null,setItem:(k,v)=>entries.set(k,v)},
  engine:{execute:()=>assert.fail('Chat runtime status cannot touch a mounted engine')},
  approve,audit:e=>events.push(e),
  collabApi:async(op,args,options)=>{
   calls.push({op,args,options});
   return status?status(options.signal):{runtimeEnabled:true,mode:'READ_ONLY',providerConfigured:true,tree:{secret:'must not leave'}};
  },locks:{request:async(_key,_options,fn)=>fn({})}});
 return {core,calls,events};
}
test('only the trusted local Chat port can check runtime status, and only exposes status',async()=>{
 const {core,calls,events}=fixture();
 assert.equal((await core.execute(command,{source:'chat',verifyRemote:async()=>true})).error,'COLLAB_RUNTIME_OWNER_ONLY');
 assert.equal((await core.execute(command,{agentSession:crypto.randomUUID(),remoteTask:crypto.randomUUID(),verifyRemote:async()=>true})).error,'COLLAB_RUNTIME_OWNER_ONLY');
 assert.equal((await core.execute(command,{}, {verify:async()=>true})).error,'COLLAB_RUNTIME_OWNER_ONLY');
 assert.equal((await core.executeChat(command)).error,'SESSION_CLOSED');
 assert.equal((await core.executeChat(command+' --owner yes',{verify:async()=>true})).status,'ERROR');
 assert.deepEqual(calls,[]);
 const result=await core.executeChat('wps c runtime status',{verify:async()=>true});
 assert.equal(result.status,'SUCCESS');
 assert.deepEqual(result.result,{runtimeEnabled:true,mode:'READ_ONLY',agentMergeEnabled:false});
 assert.equal(calls.length,1);
 assert.deepEqual(calls[0].args,{});
 assert.equal(calls[0].op,'status');
 assert.equal(calls[0].options.remote,undefined);
 assert.equal(events.findLast(e=>e.status==='SUCCESS').attributes.caller_scope,'CHAT');
});
test('DENY and QUERY still apply and revocation during approval prevents Worker dispatch',async()=>{
 let valid=true,answer='once',revoke=false,approvals=0;
 const {core,calls}=fixture({approve:async()=>{approvals++;if(revoke)valid=false;return answer}});
 const verify=async()=>valid;
 await core.setRule('wps collab runtime','DENY');
 assert.equal((await core.executeChat(command,{verify})).status,'DENIED');
 assert.equal(approvals,0);
 await core.setRule('wps collab runtime','QUERY');
 answer='reject';
 assert.equal((await core.executeChat(command,{verify})).error,'COMMAND_DENIED');
 answer='once';revoke=true;
 assert.equal((await core.executeChat(command,{verify})).error,'SESSION_CLOSED');
 assert.equal(calls.length,0);
 valid=true;revoke=false;
 assert.equal((await core.executeChat(command,{verify})).status,'SUCCESS');
 assert.equal(approvals,3);
});
test('local Chat status cannot be widened to runtime control, factor mutation, or remote commands',async()=>{
 const {core,calls}=fixture(),verify=async()=>true;
 const tree=crypto.randomUUID();
 for(const text of ['create --prompt harmless --budget 1000','inspect --tree-id '+tree,'run --tree-id '+tree,'stop --tree-id '+tree]){
  const result=await core.executeChat('wps collab runtime '+text,{verify});
  assert.equal(result.status,'DENIED');
  assert.equal(result.error,'COLLAB_RUNTIME_OWNER_ONLY');
 }
 assert.equal((await core.executeChat('wps collab factor reset --scope all',{verify})).error,'COLLAB_FACTOR_OWNER_ONLY');
 assert.equal((await core.executeChat('wps collab remote-artifact room',{verify})).error,'COLLAB_MCP_CLAIM_REQUIRED');
 assert.deepEqual(calls,[]);
});
test('abort or a lost session during status does not produce a successful result',async()=>{
 const controller=new AbortController();
 const canceled=fixture({status:async signal=>{controller.abort();signal.throwIfAborted()}});
 assert.equal((await canceled.core.executeChat(command,{verify:async()=>true,signal:controller.signal})).status,'CANCELLED');
 let valid=true;
 const revoked=fixture({status:async()=>{valid=false;return {runtimeEnabled:true}}});
 assert.equal((await revoked.core.executeChat(command,{verify:async()=>valid})).error,'SESSION_CLOSED');
 assert.equal(revoked.events.some(e=>e.status==='SUCCESS'),false);
});
