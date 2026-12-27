import test from 'node:test';
import assert from 'node:assert/strict';
import {ByteLRU,createThumbnailLoader} from '../../modules/chat/loading.mjs';
test('thumbnail cache is bounded by bytes and entries and touches recent keys',()=>{
 const cache=new ByteLRU(8,2);
 cache.set('a',1,4);cache.set('b',2,4);assert.equal(cache.get('a'),1);
 cache.set('c',3,4);assert.equal(cache.get('b'),undefined);
 assert.equal(cache.get('a'),1);assert.equal(cache.get('c'),3);assert.equal(cache.size,8);
 cache.set('too-big',4,9);assert.equal(cache.get('too-big'),undefined);
 cache.clear();assert.equal(cache.size,0);
});
test('thumbnail scheduler deduplicates active jobs and avoids disconnected queued work',async()=>{
 const gates=[];let loads=0,alive=true;
 const loader=createThumbnailLoader({concurrency:1,resize:async value=>new Blob([value])});
 const one=loader.load('a',()=>{loads++;return new Promise(r=>gates.push(r));});
 const duplicate=loader.load('a',()=>{throw Error('duplicate');});
 const discarded=loader.load('b',()=>{throw Error('stale');},()=>alive);
 alive=false;await Promise.resolve();assert.equal(loads,1);gates[0]('a');
 assert.equal(await (await one).text(),'a');assert.equal(await duplicate,await one);
 assert.equal(await discarded,null);
 assert.equal(await (await loader.load('a',()=>{throw Error('cache miss');})).text(),'a');
});
test('clearing room invalidates in-flight thumbnails and releases queued work',async()=>{
 let release;
 const loader=createThumbnailLoader({concurrency:1,resize:async value=>new Blob([value])});
 const active=loader.load('a',()=>new Promise(r=>{release=r;}));
 const queued=loader.load('b',()=>{throw Error('stale');});
 await Promise.resolve();loader.clear();assert.equal(await queued,null);release('old');
 assert.equal(await active,null);
 assert.equal(await (await loader.load('a',()=> 'new')).text(),'new');
});

test('interactive viewer jobs take priority over queued gallery work',async()=>{
 let unblock;const order=[];
 const loader=createThumbnailLoader({concurrency:1,resize:async value=>new Blob([value])});
 const active=loader.load('active',()=>new Promise(r=>{unblock=r;}));
 const gallery=loader.load('gallery',()=>{order.push('gallery');return 'g';});
 const preview=loader.load('preview',()=>{order.push('preview');return 'p';},()=>true,true);
 await Promise.resolve();unblock('a');await Promise.all([active,gallery,preview]);
 assert.deepEqual(order,['preview','gallery']);
});

test('thumbnail deduplication survives first subscriber unmount during decode',async()=>{
 let release,first=true,second=true,loads=0;
 const loader=createThumbnailLoader({concurrency:1,resize:async value=>value});
 const rendered=loader.load('same',async wanted=>{
  loads++;await new Promise(r=>{release=r;});return wanted()?new Blob(['thumbnail']):null;
 },()=>first);
 await Promise.resolve();
 const next=loader.load('same',()=>{throw Error('duplicate');},()=>second,true);
 first=false;release();
 assert.equal(await (await next).text(),'thumbnail');
 assert.equal(await rendered,await next);
 assert.equal(loads,1);second=false;
});

test('variable-height virtual range keeps visible rows and bounded mounting',async()=>{
 const {virtualRange}=await import('../../modules/chat/loading.mjs');
 const heights=Array.from({length:10000},(_,i)=>i%9===0?720:40);
 for(const scroll of [0,500,20000,100000,heights.reduce((a,b)=>a+b,0)-800]){
  const range=virtualRange(heights,{scroll,viewport:800,min:20,max:40,overscan:8});
  assert.ok(range.end-range.start>=20&&range.end-range.start<=40);
  assert.ok(range.prefix[range.start]<=scroll);
  assert.ok(range.prefix[range.end]>=Math.min(range.total,scroll+800));
  assert.equal(range.top+range.bottom+(range.prefix[range.end]-range.prefix[range.start]),range.total);
 }
 assert.deepEqual(virtualRange([10,20],{scroll:5,viewport:20}).prefix,[0,10,30]);
});

test('indexed virtual range reuses an immutable prefix across repeated viewport queries',async()=>{
 const {createVirtualRangeIndex,virtualRange}=await import('../../modules/chat/loading.mjs');
 const heights=Array.from({length:120},(_,i)=>i%9===0?720:40);
 const index=createVirtualRangeIndex(heights);
 const first=index.range({scroll:0,viewport:800});
 for(const scroll of [0,1,40,720,2500,index.total-800,index.total,index.total+100]){
  const option={scroll,viewport:800,min:20,max:40,overscan:8};
  const result=index.range(option);
  assert.deepEqual(result,virtualRange(heights,option));
  assert.equal(result.prefix,first.prefix);
  assert.equal(index.offset(result.start),result.top);
  assert.equal(index.offset(result.end),result.total-result.bottom);
 }
 assert.ok(Object.isFrozen(first.prefix));
 // A changed measurement belongs to a new snapshot, not an in-place stale prefix.
 heights[0]=10;
 const updated=createVirtualRangeIndex(heights);
 assert.equal(updated.total,index.total-710);
 assert.equal(updated.offset(1),10);
 assert.equal(index.offset(1),720);
 assert.deepEqual(updated.range({scroll:300,viewport:800}),virtualRange(heights,{scroll:300,viewport:800}));
});
