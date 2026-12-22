import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRoomReplica} from '../../modules/chat/room-replica.mjs';
import {CHAT_REPLICA_POLICY as policy} from '../../modules/core/ai-main-core.mjs';
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('room replica coalesces invalidations and drops the in-flight previous room',async()=>{
 const requested=[], applied=[], gates=[];
 const reader=createRoomReplica({actor:'replica-unit',read:id=>{
  requested.push(id);return new Promise(resolve=>gates.push(resolve));
 },apply:x=>applied.push(x)});
 try{
  reader.watch('old');reader.refresh();reader.watch('new');
  gates.shift()('old');await tick();
  assert.deepEqual(requested,['old','new']);
  assert.deepEqual(applied,[]);
  reader.refresh();reader.refresh();
  gates.shift()('new1');await tick();
  assert.deepEqual(requested,['old','new','new']);
  reader.close();gates.shift()('new2');await tick();
  assert.deepEqual(applied,['new1']);
 }finally{reader.close();}
});

test('handoff is an actor-scoped expiring request, never a grant',async()=>{
 const requests=[],other=[];
 const actor='handoff-'+crypto.randomUUID();
 const owner=createRoomReplica({actor,read:async()=>null,apply:()=>{},onHandoff:x=>requests.push(x)});
 const reader=createRoomReplica({actor,read:async()=>null,apply:()=>{}});
 const foreign=createRoomReplica({actor:actor+'-other',read:async()=>null,apply:()=>{},onHandoff:x=>other.push(x)});
 const malformed=new BroadcastChannel('cluster-o2:room-replica:v'+policy.version+':'+actor);
 try{
  reader.requestHandoff('room-1');
  for(let i=0;i<100&&!requests.length;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(requests.length,1);
  assert.equal(requests[0].room,'room-1');
  assert.ok(requests[0].deadline>Date.now());
  assert.deepEqual(other,[]);
  malformed.postMessage({version:policy.version,type:'room-handoff',room:'room-1',deadline:Date.now()-1});
  malformed.postMessage({version:policy.version,type:'room-handoff',room:'room-1',deadline:Date.now()+10*policy.takeoverWaitMs});
  await new Promise(r=>setTimeout(r,20));
  assert.equal(requests.length,1);
 }finally{malformed.close();owner.close();reader.close();foreign.close();}
});
