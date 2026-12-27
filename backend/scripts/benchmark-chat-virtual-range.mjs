// Run from the repository root: node backend/scripts/benchmark-chat-virtual-range.mjs
// CPU-only geometry comparison. No DOM, storage, network, or browser timing.
import {performance} from 'node:perf_hooks';
import assert from 'node:assert/strict';
import {createVirtualRangeIndex} from '../../modules/chat/loading.mjs';

// Baseline range algorithm from PR141, commit 5378fe9; kept here so the
// benchmark is reproducible after the original source has been superseded.
function oldRange(heights,{scroll=0,viewport=0,min=20,max=40,overscan=8}={}){
 const prefix=[0];for(const value of heights)prefix.push(prefix.at(-1)+Math.max(1,value));
 const n=heights.length;
 if(n<=max)return {start:0,end:n,top:0,bottom:0,total:prefix.at(-1),prefix};
 const at=offset=>{let lo=0,hi=n;while(lo<hi){const mid=(lo+hi)>>>1;if(prefix[mid+1]<=offset)lo=mid+1;else hi=mid;}return Math.min(n-1,lo);};
 const first=at(Math.max(0,scroll)),last=at(Math.max(0,scroll+viewport));
 let start=Math.max(0,first-overscan),end=Math.min(n,Math.max(last+1+overscan,start+min));
 if(end-start>max){start=Math.max(0,Math.min(first,n-max,Math.max(start,last+1-max)));end=Math.min(n,start+max);}
 if(end-start<min)start=Math.max(0,end-min);
 return {start,end,top:prefix[start],bottom:prefix[n]-prefix[end],total:prefix[n],prefix};
}
for(const n of [80,120,10000]){
 const source=Array.from({length:n},(_,i)=>({key:i,h:i%9===0?720:40}));
 const measurements=new Map(source.map(x=>[x.key,x.h]));
 const runs=n===10000?2000:50000;
 const old=scroll=>{
  // Original caller copies logical messages, maps height and sums every frame.
  const heights=source.slice(0,n).map(m=>measurements.get(m.key));
  const total=heights.reduce((a,b)=>a+b,0);
  return oldRange(heights,{scroll:Math.min(scroll,total),viewport:800});
 };
 const start=performance.now(),index=createVirtualRangeIndex(source.map(m=>measurements.get(m.key))),buildMs=performance.now()-start;
 const query=scroll=>index.range({scroll,viewport:800});
 for(let i=0;i<1000;i++)assert.deepEqual(old((i*997)%index.total),query((i*997)%index.total));
 function measure(fn){let checksum=0;const begin=performance.now();for(let i=0;i<runs;i++){const r=fn((i*997)%index.total);checksum+=r.top+r.bottom+r.start+r.end;}return {ms:performance.now()-begin,checksum};}
 const a=measure(old),b=measure(query);assert.equal(a.checksum,b.checksum);
 console.log(JSON.stringify({rows:n,runs,oldMs:+a.ms.toFixed(3),indexBuildMs:+buildMs.toFixed(3),indexedQueryMs:+b.ms.toFixed(3),amortizedSpeedup:+(a.ms/(b.ms+buildMs)).toFixed(2),checksum:a.checksum}));
}
