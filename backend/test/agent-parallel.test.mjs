import test from 'node:test';
import assert from 'node:assert/strict';
import {createAgentBridge} from '../../ui/agent-bridge.mjs';

test('device bridge executes claimed tasks from separate agent sessions concurrently',async()=>{
 const previous={fetch:globalThis.fetch,add:globalThis.addEventListener,remove:globalThis.removeEventListener,document:globalThis.document,localStorage:globalThis.localStorage};
 const bus=new EventTarget(),doc=new EventTarget();Object.defineProperty(doc,'hidden',{value:false,configurable:true});
 globalThis.addEventListener=bus.addEventListener.bind(bus);globalThis.removeEventListener=bus.removeEventListener.bind(bus);
 globalThis.document=doc;const values={};globalThis.localStorage={getItem:k=>values[k]??null,setItem:(k,v)=>values[k]=v,removeItem:k=>delete values[k]};
 const now=Date.now(),channel=crypto.randomUUID();
 const tasks=[crypto.randomUUID(),crypto.randomUUID()].map((session,i)=>({id:crypto.randomUUID(),session,channel,command:'wps direct system status',
  expires_at:new Date(now+60000).toISOString(),session_expires_at:new Date(now+60000).toISOString(),server_now:new Date(now).toISOString(),json_mib:8}));
 let claimIndex=0,started=0,completed=0,peak=0,release;
 const gate=new Promise(resolve=>release=resolve);
 let bothStarted;const allStarted=new Promise(resolve=>bothStarted=resolve);
 let allCompleted;const allDone=new Promise(resolve=>allCompleted=resolve);
 globalThis.fetch=async(_url,options)=>{
  const {op}=JSON.parse(options.body);
  if(op==='device.claim')return Response.json({status:'OK',output:tasks[claimIndex++]||null});
  if(op==='complete'){completed++;if(completed===2)allCompleted();return Response.json({status:'OK',output:true});}
  return Response.json({status:'OK',output:true});
 };
 const bridge=createAgentBridge({id:'parallel-test'},{async execute(){
  started++;peak=Math.max(peak,started);if(started===2)bothStarted();await gate;started--;return {status:'SUCCESS'};
 }});
 let timer;
 try{
  await Promise.race([allStarted,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('tasks were not claimed concurrently')),5000);})]);
  assert.equal(peak,2);
  release();
  await Promise.race([allDone,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('task results were not delivered')),5000);})]);
  assert.equal(completed,2);
 }finally{
  clearTimeout(timer);bridge.dispose();globalThis.fetch=previous.fetch;globalThis.addEventListener=previous.add;globalThis.removeEventListener=previous.remove;globalThis.document=previous.document;globalThis.localStorage=previous.localStorage;
 }
});
