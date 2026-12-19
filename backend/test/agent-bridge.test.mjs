import test from 'node:test';
import assert from 'node:assert/strict';
import {createAgentBridge} from '../../ui/agent-bridge.mjs';
import {systemEnvelope,systemEvent} from '../src/log-contract.mjs';
test('wake during a claimed task retries validation but never reclaims or replays',async()=>{
 const bus=new EventTarget(),doc=new EventTarget(),storage={};
 globalThis.addEventListener=bus.addEventListener.bind(bus);globalThis.removeEventListener=bus.removeEventListener.bind(bus);
 globalThis.document=doc;globalThis.localStorage={getItem:k=>storage[k]??null,setItem:(k,v)=>storage[k]=v};
 const originalFetch=globalThis.fetch;let claims=0,validations=0,executions=0,complete;
 const done=new Promise(resolve=>complete=resolve);
 const now=Date.now(),id=crypto.randomUUID();
 globalThis.fetch=async(_url,opts)=>{
  const {op}=JSON.parse(opts.body);
  if(op==='device.claim'){claims++;return Response.json({status:'OK',output:claims===1?{id,session:id,channel:id,command:'wps direct system status',expires_at:new Date(now+60000).toISOString(),session_expires_at:new Date(now+60000).toISOString(),server_now:new Date(now).toISOString()}:null});}
  if(op==='validate'&&++validations===1)throw Error('offline');
  if(op==='complete')complete();
  return Response.json({status:'OK',output:true});
 };
 const bridge=createAgentBridge({id:'test'},{async execute(_cmd,{verifyRemote}){executions++;bus.dispatchEvent(new Event('focus'));await verifyRemote();return {status:'SUCCESS'};}});
 let timer;
 try{await Promise.race([done,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('timeout')),5000);})]);assert.equal(executions,1);assert.equal(claims,1);assert.equal(validations,2);}
 finally{clearTimeout(timer);bridge.dispose();globalThis.fetch=originalFetch;}
});
test('server event envelope is scoped and omits credentials and command data',async()=>{
 const actor=crypto.randomUUID(),task=crypto.randomUUID();
 const event=systemEnvelope(actor,'WPS_TASK_QUEUED','SUCCESS',{task,category:'HTTP',route:'/mcp',method:'POST',httpStatus:200});
 assert.equal(event.actor_id,actor);assert.equal(event.chain_run_id,task);assert.equal(event.attributes.status_code,200);
 assert.equal(Object.hasOwn(event.attributes,'command'),false);
 let captured;await systemEvent({recordSystemEvent:async e=>{captured=e;}},actor,'WPS_TASK_COMPLETED','ERROR',{task});
 assert.equal(captured.severity,'ERROR');assert.equal(captured.actor_id,actor);
});
