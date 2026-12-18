import test from 'node:test';
import assert from 'node:assert/strict';
import {createPermissionRegistry,encodePolicy,decodePolicy,encodeHex,decodeHex} from '../../modules/permission-registry/index.mjs';
test('all 81 policies round trip',()=>{
 for(const R of '-QA') for(const W of '-QA') for(const X of '-QA') for(const D of '-QA'){
 const p={R,W,X,D}; assert.deepEqual(decodePolicy(encodePolicy(p)),p);assert.deepEqual(decodeHex(encodeHex(p)),p);
 }
 assert.throws(()=>decodePolicy('RA WA XA DA extra'));
});
test('configuration lookup never executes, accounts isolated',async()=>{
 const map=new Map();
 const store={get:k=>map.get(k),put:(k,v)=>map.set(k,v)};
 const a=createPermissionRegistry({store,actorId:'a'});
 const b=createPermissionRegistry({store,actorId:'b'});
 await a.set('f',{R:'A',W:'Q',X:'-',D:'-'});
 assert.deepEqual(await a.operation('f','R'),{resource_id:'f',permission:'RA',verified:false,executed:false});
 assert.equal((await a.operation('f','W')).permission,'WQ');
 assert.equal((await b.operation('f','R')).permission,'R-');
 await assert.rejects(a.operation('f','Z'));
 await assert.rejects(a.set('f',{R:'A'}));
});


import {decodeBits,encodeBits} from '../../modules/permission-registry/index.mjs';
import {createPermissionBridge} from '../../modules/permission-registry/bridge.mjs';
test('all five-bit encodings and mixed auto/query configuration',()=>{
 for(let i=0;i<32;i++){
   const bits=i.toString(2).padStart(5,'0');
   const p=decodeBits(bits);
   for(const [j,op] of ['R','W','X','D'].entries())
     assert.equal(p[op],bits[j]==='0'?'-':bits[4]==='1'?'A':'Q');
 }
 assert.deepEqual(encodeBits({R:'A',W:'Q',X:'-',D:'-'}),['01000','10001']);
 assert.deepEqual(encodeBits(decodeBits('00001')),[]);
 assert.throws(()=>decodePolicy('RA WA XA DA\n'));
});
test('bridge is query-only and detaches without erasing policies',async()=>{
 const map=new Map();
 const store={get:k=>map.get(k),put:(k,v)=>map.set(k,v),list:actor=>[...map].map(([k,policy])=>({pair:JSON.parse(k),policy})).filter(x=>x.pair[0]===actor).map(x=>({id:x.pair[1],policy:x.policy}))};
 const a=createPermissionRegistry({store,actorId:'visitor:1:generation:2'});
 const b=createPermissionRegistry({store,actorId:'visitor:1:generation:3'});
 await a.set('file',{R:'A',W:'Q',X:'-',D:'-'});
 const bridge=createPermissionBridge(a);
 const req=(action,payload={resource_id:'file'})=>bridge.invoke({api_version:'1.0',request_id:'r',action,payload});
 assert.equal((await req('data.read')).data.permission,'RA');
 assert.equal((await req('data.read')).data.executed,false);
 assert.equal((await req('permission.list',{})).data.length,1);
 assert.equal((await b.list()).length,0);
 assert.equal((await req('permission.set')).error_code,'UNSUPPORTED_ACTION');
 bridge.dispose();
 assert.equal((await req('data.read')).error_code,'REGISTRY_UNAVAILABLE');
 a.dispose();
 await assert.rejects(a.get('file'),/REGISTRY_UNAVAILABLE/);
 assert.equal(map.size,1);
});

import {inheritPolicy} from '../../modules/permission-registry/inheritance.mjs';
test('unset inherits and explicit override cannot exceed parent configuration',()=>{
 const p={R:'A',W:'Q',X:'-',D:'A'};
 assert.deepEqual(inheritPolicy(p,{W:'A',X:'A',D:'-'}),{R:'A',W:'Q',X:'-',D:'-'});
 assert.deepEqual(inheritPolicy(p),p);
 assert.throws(()=>inheritPolicy(p,{Z:'A'}));
});

import {childId} from '../../modules/permission-registry/resource-id.mjs';
test('nested resource configuration resolves from root, never expands parent',async()=>{
 const map=new Map(),store={get:k=>map.get(k),put:(k,v)=>map.set(k,v)};
 const r=createPermissionRegistry({store,actorId:'a'});
 const parent='root',child=childId(parent,'child'),leaf=childId(child,'file');
 await r.set(parent,{R:'A',W:'Q',X:'-',D:'-'});
 assert.equal((await r.operation(leaf,'R')).permission,'RA');
 await r.set(child,{R:'Q',W:'A',X:'A',D:'A'});
 assert.deepEqual(await r.get(leaf),{R:'Q',W:'Q',X:'-',D:'-'});
 assert.throws(()=>childId(parent,'..'));
 await r.set(parent,{R:'-',W:'-',X:'-',D:'-'});
 assert.equal((await r.operation(leaf,'R')).permission,'R-');
});

test('hex mask validation and compatibility',()=>{
 let valid=0;
 for(let i=0;i<256;i++){
   const hex=i.toString(16).padStart(2,'0');
   if((i>>4)&(i&15))assert.throws(()=>decodeHex(hex),/OVERLAPPING/);
   else{assert.equal(encodeHex(decodeHex(hex)),hex.toUpperCase());valid++;}
 }
 assert.equal(valid,81);
 assert.equal(encodeHex({R:'A',W:'Q',X:'A',D:'Q'}),'5A');
 for(const value of ['F','000','gg',' 00','00\n',null])assert.throws(()=>decodeHex(value));
});
