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
