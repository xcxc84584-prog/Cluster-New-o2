import test from 'node:test';
import assert from 'node:assert/strict';
import {createMountRegistry} from '../../modules/permission-registry/mounts.mjs';
test('metadata only, batch progress reflects real results, scoped memory',async()=>{
 const map=new Map(),store={
 list:actor=>[...map.values()].filter(r=>r.actor===actor).map(r=>({...r})),
 put:r=>map.set(JSON.stringify([r.actor,r.id]),{...r}),
 remove:(a,id)=>map.delete(JSON.stringify([a,id]))
 };
 let n=0;
 const make=(name,result)=>({name,kind:'file',queryPermission:async()=> 'prompt',
  requestPermission:async()=>result,isSameEntry:async h=>h.name===name,
  getFile(){throw new Error('MUST_NOT_READ');}});
 const a=createMountRegistry({store,actorId:'a',newId:()=>String(++n)});
 const b=createMountRegistry({store,actorId:'b'});
 const first=await a.mount(make('ok','granted'));
 assert.equal('handle' in first,false);
 assert.equal((await a.mount(make('ok','granted'))).id,first.id);
 await a.mount(make('lost','denied'));
 const progress=[];
 const done=await a.recover(null,p=>progress.push(p));
 assert.deepEqual(done,{total:2,completed:2,success:1,failed:1});
 assert.deepEqual(progress.map(p=>p.completed),[0,1,2]);
 assert.deepEqual((await a.list()).map(r=>r.state),['granted','lost']);
 assert.equal((await b.list()).length,0);
 a.dispose();
 await assert.rejects(a.list(),/REGISTRY_UNAVAILABLE/);
 assert.equal(map.size,2);
});
