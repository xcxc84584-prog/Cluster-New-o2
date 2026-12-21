import test from 'node:test';
import assert from 'node:assert/strict';
import {createCommandCore} from '../../modules/command-core/index.mjs';

test('command core isolates remote execution and Web Locks per agent session',async()=>{
 const storage=new Map();let active=0,peak=0,release,bothStarted;
 const gate=new Promise(resolve=>release=resolve),ready=new Promise(resolve=>bothStarted=resolve);
 const core=createCommandCore({
  actorId:'test-account',storage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)},
  engine:{async execute(){active++;peak=Math.max(peak,active);if(active===2)bothStarted();await gate;active--;return {ok:true};}},
  approve:async()=> 'once',audit:()=>true,
  locks:{request:async(_name,_options,callback)=>callback({})}
 });
 try{
  const first=core.execute('wps direct system status',{agentSession:'session-a',remoteTask:'task-a'});
  const second=core.execute('wps direct system status',{agentSession:'session-b',remoteTask:'task-b'});
  await Promise.race([ready,new Promise((_,reject)=>setTimeout(()=>reject(Error('sessions were serialized')),3000))]);
  assert.equal(peak,2);
  assert.equal((await core.execute('wps direct system status',{agentSession:'session-a',remoteTask:'task-a2'})).error,'COMMAND_BUSY');
  release();
  assert.equal((await first).status,'SUCCESS');
  assert.equal((await second).status,'SUCCESS');
 }finally{core.dispose();}
});

test('different sessions may read while an account writer is active but cannot publish concurrently',async()=>{
 const storage=new Map(),held=new Set();let release,started;
 const gate=new Promise(r=>release=r),ready=new Promise(r=>started=r);
 const locks={async request(name,opts,fn){if(held.has(name))return fn(null);held.add(name);try{return await fn({})}finally{held.delete(name)}}};
 const core=createCommandCore({actorId:'a',storage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)},locks,audit:()=>true,approve:async()=> 'once',
  engine:{async execute(request){if(request.action==='file.write'){started();await gate;}return {ok:true}}}});
 const first=core.execute('wps direct file write --resource root --data one',{agentSession:'a'});
 try{
  await ready;
  assert.equal((await core.execute('wps direct file write --resource root --data two',{agentSession:'b'})).error,'COMMAND_BUSY');
  assert.equal((await core.execute('wps direct system status',{agentSession:'b'})).status,'SUCCESS');
 }finally{release();await first;core.dispose();}
});
