import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRoomReplica} from '../../modules/chat/room-replica.mjs';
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
