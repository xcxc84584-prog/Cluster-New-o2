import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
test('USER dictionary preserves occurrences and isolates immutable actor generations',async()=>{
 const storage=new Map();
 const ctx=vm.createContext({crypto:globalThis.crypto,localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}});
 vm.runInContext(await readFile(new URL('../../ui/user-log.js',import.meta.url),'utf8'),ctx);
 const a=ctx.createUserLog('generation-a');
 a.add('OPEN','Workspace opened.');a.add('OPEN','Workspace opened.');
 const stored=JSON.parse(storage.get('cluster-o2:user-log:generation-a'));
 assert.equal(stored.bodies.length,1);assert.equal(stored.events.length,2);
 assert.notEqual(a.read()[0].event_id,a.read()[1].event_id);
 assert.equal(ctx.createUserLog('generation-b').read().length,0);
 assert.equal(ctx.createUserLog('generation-a').read().length,2);
});
