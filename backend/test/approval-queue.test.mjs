import test from 'node:test';
import assert from 'node:assert/strict';
import {createApprovalQueue} from '../../modules/wps/approval-queue.mjs';

test('approval requests retain independent FIFO decisions and deadlines',async()=>{
 const activated=[],queue=createApprovalQueue({limit:2,onActivate:item=>activated.push(item.detail.id)});
 const first=queue.request({id:'agent-a'},1000),second=queue.request({id:'agent-b'},1000);
 assert.equal(queue.current().detail.id,'agent-a');
 assert.equal(await queue.request({id:'overflow'},1000),'reject');
 assert.equal(queue.finish('once'),true);assert.equal(await first,'once');
 await new Promise(resolve=>setTimeout(resolve,0));
 assert.equal(queue.current().detail.id,'agent-b');
 assert.equal(queue.finish('reject'),true);assert.equal(await second,'reject');
 assert.deepEqual(activated,['agent-a','agent-b']);queue.dispose();
});

test('queued approval timeout and disposal resolve only their own request',async()=>{
 const queue=createApprovalQueue({limit:3});
 const active=queue.request({id:'active'},1000),expired=queue.request({id:'expired'},5),queued=queue.request({id:'queued'},1000);
 assert.equal(await expired,'reject');assert.equal(queue.current().detail.id,'active');
 queue.dispose();assert.equal(await active,'reject');assert.equal(await queued,'reject');
});
