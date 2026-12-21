import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createLocalTaskRuntime} from '../../modules/chat/local-task-runtime.mjs';

test('view changes preserve the one local task; disposal cancels it and rejects re-entry',()=>{
 const events=[];
 const runtime=createLocalTaskRuntime({onState:e=>events.push(e)});
 const run=runtime.start({roomId:'r1',taskId:'t1'});
 assert.equal(runtime.start({roomId:'r2',taskId:'t2'}),null);
 runtime.setVisible(false);runtime.setVisible(false);
 assert.equal(run.signal.aborted,false);
 assert.equal(run.current(),true);
 runtime.setVisible(true);
 assert.equal(runtime.cancel(),true);
 assert.equal(runtime.cancel(),false);
 assert.equal(run.signal.aborted,true);
 run.finish('CANCELLED');
 const next=runtime.start({roomId:'r2',taskId:'t2'});
 run.finish('STALE');
 assert.equal(next.current(),true);
 runtime.close();
 assert.equal(next.signal.aborted,true);
 assert.equal(runtime.start({roomId:'r3',taskId:'t3'}),null);
 assert.deepEqual(events.map(e=>e.state),['FOREGROUND','BACKGROUND','FOREGROUND','CANCELLING','CANCELLED','FOREGROUND','DISPOSED']);
});
