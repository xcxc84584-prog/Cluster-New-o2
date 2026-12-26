import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {createDatabaseCache,neonCacheAdapter} from '../src/plugins/database/cache.mjs';
import {provisionDatabase} from '../scripts/database-plugin-migrate.mjs';
const id=()=>randomUUID();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const req={namespace:'metadata',key:'item',consistency:'eventual'};
test('authorization revision fence, local singleflight, bounded LRU, strong read and disposal',async()=>{
 const actor=id(),tenant=id();let rev='1',reads=0,allowed=true;
 const d={kind:'derived',version:'1',authorize:async()=>allowed?{actor,tenant,scope:'projection-v1',revision:rev}:null,read:async()=>{reads++;await sleep(10);return {revision:rev,value:{rev}};}};
 const c=createDatabaseCache({enabled:true,descriptors:{metadata:d},maxEntries:1});
 const both=await Promise.all([c.read(req,{}),c.read(req,{})]);assert.equal(reads,1);assert.equal(both[0].value.rev,'1');
 assert.equal((await c.read(req,{})).tier,'L1');
 both[0].value.rev='mutated';assert.equal((await c.read(req,{})).value.rev,'1');
 rev='2';assert.equal((await c.read(req,{})).value.rev,'2');assert.equal(reads,2);
 assert.equal((await c.read({...req,consistency:'strong'},{})).tier,'source');assert.equal(reads,3);
 await c.read({...req,key:'other'},{});assert.equal(c.metrics().entries,1);assert.equal(c.metrics().evicted,1);
 allowed=false;await assert.rejects(c.read(req,{}),{code:'CACHE_DENIED'});
 c.dispose();assert.equal(c.metrics().entries,0);await assert.rejects(c.read(req,{}),{code:'CACHE_ABORTED'});
});
test('shared failure falls back to authorized source and concurrent invalidation rejects stale result',async()=>{
 const actor=id(),tenant=id();let rev='1',unblock,start;
 const gate=new Promise(r=>unblock=r),entered=new Promise(r=>start=r);
 const d={kind:'derived',version:'1',authorize:async()=>({actor,tenant,scope:'projection-v1',revision:rev}),read:async()=>{const current=rev;start();await gate;return {revision:current,value:current};}};
 const c=createDatabaseCache({enabled:true,instance:id(),adapter:{claim:async()=>{throw Error('offline');}},descriptors:{metadata:d}});
 const work=c.read(req,{});await entered;rev='2';unblock();await assert.rejects(work,{code:'CACHE_REVISION_CONFLICT'});
 assert.equal(c.metrics().entries,0);assert.equal(c.metrics().sharedFailures,1);
 assert.equal((await c.read(req,{})).value,'2');
});
test('two PostgreSQL connections: shared hit, fence, restricted RPC, no stale resurrection', {skip:!process.env.O2_TEST_PG_URL}, async()=>{
 const admin=new Client({connectionString:process.env.O2_TEST_PG_URL});await admin.connect();
 const suffix=id().replaceAll('-',''),database='dbp_cache_'+suffix,role='dbp_cache_role_'+suffix,instance=id(),tenant=id(),actor=id(),connections=[];
 let madeDb=false,madeRole=false;
 try{
  await admin.query('CREATE ROLE '+role+' LOGIN');madeRole=true;await admin.query('CREATE DATABASE '+database);madeDb=true;
  const open=async()=>{const u=new URL(process.env.O2_TEST_PG_URL);u.pathname='/'+database;const c=new Client({connectionString:u.toString()});connections.push(c);await c.connect();return c;};
  const owner=await open(),ownerName=(await owner.query('SELECT current_user AS owner')).rows[0].owner;
  await provisionDatabase(owner,{cluster:'DB02',node:'DB02-01',instance,database,role,owner:ownerName,budget:30000});
  const x=await open(),y=await open();await x.query('SET ROLE '+role);await y.query('SET ROLE '+role);
  const adapter=c=>neonCacheAdapter('pg',()=>({query:async(sql,args)=>(await c.query(sql,args)).rows}));
  const ax=adapter(x),ay=adapter(y),key='a'.repeat(64);
  const a=await ax.claim([instance,tenant,key,'1',5000]);assert.equal(a.status,'claimed');
  assert.equal((await ay.claim([instance,tenant,key,'1',5000])).status,'busy');
  assert.equal(await ay.invalidate([instance,tenant,key,'2']),true);
  assert.equal(await ax.publish([instance,tenant,key,'1',a.token,JSON.stringify({bad:true}),1000]),false);
  assert.equal((await ax.claim([instance,tenant,key,'1',5000])).status,'stale');
  const b=await ay.claim([instance,tenant,key,'2',5000]);assert.equal(b.status,'claimed');
  assert.equal(await ay.publish([instance,tenant,key,'2',b.token,JSON.stringify({ok:true}),1000]),true);
  assert.equal((await ax.claim([instance,tenant,key,'2',5000])).value.ok,true);
  let reads=0;const d={kind:'derived',version:'1',authorize:async()=>({actor,tenant,scope:'projection-v1',revision:'2'}),read:async()=>{reads++;return {revision:'2',value:{ok:true}};}};
  const one=createDatabaseCache({enabled:true,instance,adapter:ax,descriptors:{metadata:d}}),two=createDatabaseCache({enabled:true,instance,adapter:ay,descriptors:{metadata:d}});
  assert.equal((await one.read(req,{})).tier,'source');assert.equal((await two.read(req,{})).tier,'L2');assert.equal(reads,1);
  await assert.rejects(x.query('SELECT * FROM cluster_db_plugin.derived_cache_v6'),{code:'42501'});
  await assert.rejects(ax.claim([id(),tenant,key,'2',5000]));
 }finally{
  for(const c of connections.reverse())await c.end();
  if(madeDb)await admin.query('DROP DATABASE '+database+' WITH (FORCE)');
  if(madeRole)await admin.query('DROP ROLE '+role);
  await admin.end();
 }
});

test('derived version and projection scope partition; adaptive capacity and opt-in measured L2 bypass',async()=>{
 const actor=id(),tenant=id();let calls=0,clock=0,scope='one';
 const descriptors={metadata:{kind:'derived',version:'v1',allowL2Bypass:true,authorize:async()=>({actor,tenant,scope,revision:'1'}),read:async()=>{clock++;return {revision:'1',value:scope};}}};
 const adapter={claim:async()=>{clock+=50;calls++;return {status:'capacity'};}};
 const c=createDatabaseCache({enabled:true,instance:id(),adapter,descriptors,now:()=>clock,maxEntries:64});
 for(let n=0;n<16;n++)await c.read({...req,key:'cold'+n},{});
 assert.ok(c.metrics().l2Bypassed>0);assert.ok(calls<16);assert.ok(c.metrics().effectiveEntries<32);
 assert.equal((await c.read(req,{})).value,'one');scope='two';assert.equal((await c.read(req,{})).value,'two');
 const unversioned=createDatabaseCache({enabled:true,descriptors:{metadata:{...descriptors.metadata,version:undefined}}});
 await assert.rejects(unversioned.read(req,{}),{code:'CACHE_DENIED'});
});
