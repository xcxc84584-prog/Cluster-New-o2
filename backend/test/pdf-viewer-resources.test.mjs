import test from 'node:test';
import assert from 'node:assert/strict';
import {createPdfMemoryManager} from '../../modules/chat/pdf-memory.mjs';
import {createDocumentIndex} from '../../modules/chat/document-index.mjs';

test('PDF raster budget counts both visible and replacement rasters',()=>{
 const low={canvasBytes:32,dpr:1.5},policy={low,standard:{canvasBytes:64},high:{canvasBytes:128}};
 const budget=createPdfMemoryManager({policy,device:{deviceMemory:2}}),old={},pending={},other={};
 assert.equal(budget.profile,low);
 assert.equal(budget.reserve(old,12),true);
 assert.equal(budget.reserve(pending,20),true);
 assert.equal(budget.reserve(other,1),false);
 budget.replace(old,pending);
 assert.equal(budget.used(),20);
 budget.release(pending);
 assert.equal(budget.used(),20);
 budget.release(old);
 assert.equal(budget.used(),0);
});
test('PDF index reuses versioned pages, misses for new document and cancels',async()=>{
 const data=new Map(),store={read:async(key,n)=>data.get(key+':'+n),write:async(key,n,text)=>data.set(key+':'+n,text)};
 const documents=['old','new'];let parsed=0;
 const viewer=id=>createDocumentIndex({
  size:3,read:async()=>new TextEncoder().encode(documents[id]),store,
  limits:{schema:1,pageBytes:128,memoryBytes:128},
  adapter:{id:'pdf',count:2,text:async n=>{parsed++;return 'page '+n+(id===1?' changed':'')}}
 });
 assert.deepEqual(await viewer(0).search('Page 2'),[2]);assert.equal(parsed,2);
 assert.deepEqual(await viewer(0).search('PAGE 1'),[1]);assert.equal(parsed,2);
 assert.deepEqual(await viewer(1).search('changed'),[1,2]);assert.equal(parsed,4);
 const controller=new AbortController();
 await assert.rejects(viewer(0).search('page',{signal:controller.signal,onProgress:()=>controller.abort()}),{name:'AbortError'});
 assert.equal(parsed,4);
});
