import test from 'node:test';
import assert from 'node:assert/strict';
import {createPermissionRegistry,encodePolicy,decodePolicy} from '../../modules/permission-registry/index.mjs';
test('all 81 policies round trip',()=>{
 for(const R of '-QA') for(const W of '-QA') for(const X of '-QA') for(const D of '-QA'){
 const p={R,W,X,D}; assert.deepEqual(decodePolicy(encodePolicy(p)),p);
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
