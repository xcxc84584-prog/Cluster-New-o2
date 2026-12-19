import test from 'node:test';
import assert from 'node:assert/strict';
import {createStreamCheckpoint} from '../../modules/chat/stream-checkpoint.mjs';

function fakeClock() {
 let time = 0, seq = 0;
 const jobs = new Map();
 return {
  setTimer(fn,delay) { jobs.set(++seq,{fn,at:time+delay}); return seq; },
  clearTimer(id) { jobs.delete(id); },
  advance(ms) {
   const end=time+ms;
   for (;;) {
    const next=[...jobs].sort((a,b)=>a[1].at-b[1].at)[0];
    if(!next||next[1].at>end)break;
    jobs.delete(next[0]);time=next[1].at;next[1].fn();
   }
   time=end;
  },
 };
}

test('checkpoints continuous tokens against a fixed deadline, not a reset-on-change debounce',async()=>{
 const clock=fakeClock(), writes=[];
 const batch=createStreamCheckpoint(clock);
 let text='';
 for(let i=0;i<35;i++){
  text+='x';batch.defer(()=>writes.push(text));clock.advance(10);
 }
 assert.deepEqual(writes,['x'.repeat(35)]);
 await Promise.resolve();
 text+='y';batch.defer(()=>writes.push(text));clock.advance(350);
 assert.equal(writes.length,2);
 assert.equal(writes.at(-1).endsWith('y'),true);
});

test('while a write is pending, many chunks collapse into one trailing checkpoint',async()=>{
 const clock=fakeClock(), writes=[];
 const batch=createStreamCheckpoint(clock);
 let finish;
 const slow=new Promise(resolve=>{finish=resolve});
 batch.defer(()=>{writes.push('first');return slow});clock.advance(350);
 for(let i=0;i<200;i++)batch.defer(()=>writes.push('text-'+i));
 clock.advance(5000);assert.deepEqual(writes,['first']);
 finish();await slow;clock.advance(349);assert.equal(writes.length,1);
 clock.advance(1);assert.deepEqual(writes,['first','text-199']);
});

test('an immediate durable snapshot supersedes scheduled deltas; close synchronously drains accepted text',async()=>{
 const clock=fakeClock(), writes=[];
 const batch=createStreamCheckpoint(clock);
 batch.defer(()=>writes.push('stale partial'));
 batch.cancel();writes.push('tool started + partial');clock.advance(1000);
 assert.deepEqual(writes,['tool started + partial']);
 let oldRoomAvailable=true;
 batch.defer(()=>writes.push(oldRoomAvailable?'old room: latest reply':'wrong room'));
 const saved=batch.close();
 oldRoomAvailable=false;
 batch.defer(()=>writes.push('late provider event'));
 clock.advance(1000);await saved;
 assert.deepEqual(writes,['tool started + partial','old room: latest reply']);
});
