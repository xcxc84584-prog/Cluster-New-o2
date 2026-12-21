import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createCollabAuthority} from '../src/collab-authority.mjs';
import {COLLAB_AUTHORITY_POLICY} from '../../modules/core/ai-main-core.mjs';

const migration=new URL('../../db/011_collab_authority.sql',import.meta.url);
const id=()=>crypto.randomUUID();
const first=()=>({treeId:'tree',rootId:'root',operationId:id(),tokenBudget:1200,lifetimeMs:60000});
test('Collab authority is actor-bound and rejects invalid or unbounded requests before storage',async()=>{
 assert.throws(()=>createCollabAuthority({query:()=>[],verifiedActorId:'not-verified'}),{code:'COLLAB_AUTHORITY_REQUIRED'});
 const authority=createCollabAuthority({query:()=>assert.fail('invalid input must not reach storage'),verifiedActorId:id()});
 await assert.rejects(authority.create({...first(),lifetimeMs:COLLAB_AUTHORITY_POLICY.maxLifetimeMs+1}),{code:'COLLAB_INVALID_TREE'});
 await assert.rejects(authority.enqueue({treeId:'tree',expected:1,operationId:id(),taskId:'t',depends:Array(65).fill('task')}),{code:'COLLAB_INVALID_TASK'});
});

async function exercise(writeA,writeB,admin){
 const actor=id(),actorB=id(),create=first();
 const a=createCollabAuthority({query:writeA,verifiedActorId:actor});
 const b=createCollabAuthority({query:writeB,verifiedActorId:actor});
 const other=createCollabAuthority({query:writeB,verifiedActorId:actorB});
 assert.deepEqual(await a.create(create),{status:'COMMITTED',revision:0,event:'TREE_CREATED',subject:'root'});
 assert.equal((await b.create(create)).status,'REPLAYED');
 assert.equal((await b.create({...create,tokenBudget:800})).status,'IDEMPOTENCY_CONFLICT');
 assert.equal(await other.read('tree'),null);
 assert.equal((await other.create(create)).status,'COMMITTED');
 const x={treeId:'tree',expected:0,operationId:id(),taskId:'one'};
 const y={...x,operationId:id(),taskId:'two'};
 const race=await Promise.all([a.enqueue(x),b.enqueue(y)]);
 assert.deepEqual(race.map(r=>r.status).sort(),['COMMITTED','STATE_CONFLICT']);
 const winner=race[0].status==='COMMITTED'?x:y;
 assert.deepEqual(await a.enqueue(winner),{status:'REPLAYED',revision:1,event:'TASK_CREATED',subject:winner.taskId});
 assert.equal((await a.enqueue({...winner,taskId:'mismatch'})).status,'IDEMPOTENCY_CONFLICT');
 assert.equal((await other.read('tree')).revision,0);
 assert.deepEqual((await other.read('tree')).agents[0].capabilities,[]);
 const [rows]=await admin('SELECT count(*)::int AS n FROM cluster_o2_collab.tree_outbox WHERE actor_id=$1 AND tree_id=$2',[actor,'tree']);
 assert.equal(rows.n,2);

 // Force a failure after the state UPDATE but before the receipt can be written.
 await admin(`CREATE OR REPLACE FUNCTION cluster_o2_collab.test_break_outbox()
 RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.subject_id='fail-outbox' THEN RAISE EXCEPTION 'fixture outbox unavailable'; END IF;
 RETURN NEW; END $$;
 CREATE TRIGGER test_break_outbox BEFORE INSERT ON cluster_o2_collab.tree_outbox
 FOR EACH ROW EXECUTE FUNCTION cluster_o2_collab.test_break_outbox()`,[]);
 try{
  await assert.rejects(a.enqueue({treeId:'tree',operationId:id(),expected:1,taskId:'fail-outbox'}),/fixture outbox unavailable/);
  assert.equal((await a.read('tree')).revision,1);
  const [remaining]=await admin('SELECT count(*)::int AS n FROM cluster_o2_collab.tree_outbox WHERE actor_id=$1',[actor]);
  assert.equal(remaining.n,2);
 }finally{
  await admin('DROP TRIGGER test_break_outbox ON cluster_o2_collab.tree_outbox; DROP FUNCTION cluster_o2_collab.test_break_outbox()',[]);
 }
 const baseline=await a.read('tree');
 const altered=structuredClone(baseline);altered.revision=2;
 altered.agents[0].budget++;
 altered.tasks.push({id:'invalid',agentId:'root',state:'QUEUED',fence:0,attempt:0});
 const raw=(tree,expected,snapshot,event,subject)=>admin(
  'SELECT cluster_o2_collab.commit_tree($1::uuid,$2,$3::int,$4::uuid,$5,$6::jsonb,$7,$8) AS receipt',
  [actor,tree,expected,id(),'f'.repeat(64),JSON.stringify(snapshot),event,subject]);
 await assert.rejects(raw('tree',1,altered,'TASK_CREATED','invalid'),/COLLAB_INVALID_TASK_APPEND/);
 assert.deepEqual(await a.read('tree'),baseline);
 const expired={...baseline,id:'expired',revision:0,tasks:[],deadline:1};
 const [timeout]=await raw('expired',-1,expired,'TREE_CREATED','root');
 assert.deepEqual(timeout.receipt,{status:'TREE_EXPIRED'});
 assert.equal(await a.read('expired'),null);
 const [acl]=await admin(`SELECT
  NOT EXISTS(SELECT 1 FROM pg_namespace n, LATERAL aclexplode(n.nspacl) acl WHERE n.nspname='cluster_o2_collab' AND acl.grantee=0) AS private_schema,
  NOT EXISTS(SELECT 1 FROM pg_proc f JOIN pg_namespace n ON n.oid=f.pronamespace,
   LATERAL aclexplode(f.proacl) acl WHERE n.nspname='cluster_o2_collab' AND f.proname='commit_tree' AND acl.grantee=0) AS private_commit`,[]);
 assert.deepEqual(acl,{private_schema:true,private_commit:true});
}

test('PostgreSQL Collab authority: competing connections, tenant scope, idempotency and atomic outbox',
 {skip:!process.env.O2_TEST_PG_URL},async()=>{
 const {Client}=await import('pg');
 const clients=Array.from({length:3},()=>new Client({connectionString:process.env.O2_TEST_PG_URL}));
 await Promise.all(clients.map(c=>c.connect()));
 const [admin, a,b]=clients.map(c=>async(sql,args=[])=>{
  const response=await c.query(sql,args);return response.rows;
 });
 try{
  const ddl=await readFile(migration,'utf8');
  await admin(ddl);await admin(ddl); // deployment is rerunnable
  await exercise(a,b,admin);
 }finally{await Promise.all(clients.map(c=>c.end()));}
});

test('local PostgreSQL engine smoke with the same SQL and fixture (not separate connections)',
 {skip:!process.env.O2_TEST_PGLITE_MODULE},async()=>{
 const {PGlite}=await import(process.env.O2_TEST_PGLITE_MODULE),db=new PGlite();
 try{
  const ddl=await readFile(migration,'utf8');
  await db.exec(ddl);await db.exec(ddl);
  const query=async(sql,args)=>{
   if(sql.includes(';')&&!args.length)return (await db.exec(sql)).at(-1)?.rows;
   return (await db.query(sql,args)).rows;
  };
  await exercise(query,query,query);
 }finally{await db.close();}
});
