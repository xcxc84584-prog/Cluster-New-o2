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

test('USER deletion is exact, isolated, compacted and durable',async()=>{
 const storage=new Map();
 const ctx=vm.createContext({crypto:globalThis.crypto,localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}});
 vm.runInContext(await readFile(new URL('../../ui/user-log.js',import.meta.url),'utf8'),ctx);
 const a=ctx.createUserLog('a'),b=ctx.createUserLog('b');
 a.add('A','a');a.add('B','b');b.add('A','a');
 const ids=a.read().filter(x=>x.event_type==='A').map(x=>x.event_id);
 assert.equal(a.remove(ids),true);assert.equal(a.read().length,1);assert.equal(a.read()[0].event_type,'B');
 assert.equal(JSON.parse(storage.get('cluster-o2:user-log:a')).bodies.length,1);
 assert.equal(ctx.createUserLog('a').read().length,1);assert.equal(b.read().length,1);
});
