import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fixtureAuditSchema} from './audit-fixture.mjs';
import {createCollabAudit} from '../src/collab-audit.mjs';
import {createCollabOutbox} from '../src/collab-outbox.mjs';
import {createCollabCertificates} from '../src/collab-certificates.mjs';
import {createCollabLeases} from '../src/collab-leases.mjs';
import {createCollabAuthority} from '../src/collab-authority.mjs';
import {COLLAB_AUTHORITY_POLICY} from '../../modules/core/ai-main-core.mjs';

const migration=new URL('../../db/011_collab_authority.sql',import.meta.url);
const leasesMigration=new URL('../../db/012_collab_leases.sql',import.meta.url);
const outboxMigration=new URL('../../db/013_collab_outbox.sql',import.meta.url);
const certificateMigration=new URL('../../db/014_collab_lease_certificate.sql',import.meta.url);
const projectionMigration=new URL('../../db/015_collab_audit_projection.sql',import.meta.url);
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

async function exerciseLeases(sendA,sendB,admin){
 const actor=id(),actorB=id(),resourceId=id(),baseVersion='a'.repeat(64),change='b'.repeat(64);
 for(const [query,owner] of [[sendA,actor],[sendB,actorB]]){
  const authority=createCollabAuthority({query,verifiedActorId:owner});
  await authority.create(first());
  for(const [i,taskId] of ['one','two'].entries())await authority.enqueue({treeId:'tree',expected:i,operationId:id(),taskId});
 }
 const a=createCollabLeases({query:sendA,verifiedActorId:actor}),b=createCollabLeases({query:sendB,verifiedActorId:actor});
 const other=createCollabLeases({query:sendB,verifiedActorId:actorB});
 const firstAttempt={resourceId,treeId:'tree',taskId:'one',leaseId:id(),baseVersion};
 const second={...firstAttempt,taskId:'two',leaseId:id()};
 assert.equal((await a.acquire({...firstAttempt,taskId:'missing'})).status,'TASK_UNAVAILABLE');
 const race=await Promise.all([a.acquire(firstAttempt),b.acquire(second)]);
 assert.deepEqual(race.map(r=>r.status).sort(),['LEASE_ACQUIRED','RESOURCE_BUSY']);
 const chosen=race[0].status==='LEASE_ACQUIRED'?firstAttempt:second;
 const losing=chosen===firstAttempt?second:firstAttempt;
 const old={...chosen,generation:'1',operationId:id(),observedVersion:baseVersion};
 assert.equal((await b.acquire(chosen)).status,'LEASE_REPLAYED');
 assert.equal((await b.acquire({...chosen,baseVersion:change})).status,'LEASE_REQUEST_CONFLICT');
 assert.equal((await a.renew(old)).status,'LEASE_RENEWED');
 assert.equal((await other.reserveWriteIntent(old)).status,'STALE_LEASE');
 // Model expiry using a test-admin update, never accepting client time.
 await admin("UPDATE cluster_o2_collab.resource_lease SET expires_at=clock_timestamp()-interval '1 second' WHERE actor_id=$1 AND resource_id=$2",[actor,resourceId]);
 const next=await b.acquire(losing);
 assert.equal(next.status,'LEASE_ACQUIRED');
 assert.equal(next.generation,'2');
 assert.equal((await a.reserveWriteIntent(old)).status,'STALE_LEASE');
 assert.equal((await a.release(old)).status,'STALE_LEASE');
 const active={...losing,generation:'2',operationId:id(),observedVersion:baseVersion};
 assert.equal((await b.reserveWriteIntent({...active,observedVersion:change})).status,'RESOURCE_VERSION_CONFLICT');
 const verdict=await Promise.all([a.reserveWriteIntent(active),b.reserveWriteIntent(active)]);
 assert.deepEqual(verdict.map(x=>x.status).sort(),['INTENT_REPLAYED','INTENT_RESERVED']);
 assert.equal((await a.reserveWriteIntent({...active,operationId:id()})).status,'RECONCILIATION_REQUIRED');
 assert.equal((await a.release(active)).status,'RECONCILIATION_REQUIRED');
 await admin("UPDATE cluster_o2_collab.resource_lease SET expires_at=clock_timestamp()-interval '1 second' WHERE actor_id=$1 AND resource_id=$2",[actor,resourceId]);
 assert.equal((await b.acquire({...chosen,leaseId:id()})).status,'RECONCILIATION_REQUIRED');
 assert.equal((await other.acquire(chosen)).generation,'1');
 const clean={...firstAttempt,resourceId:id(),leaseId:id()};
 const acquired=await a.acquire(clean);
 assert.equal((await a.release({...clean,generation:acquired.generation})).status,'LEASE_RELEASED');
 assert.equal((await b.acquire(clean)).status,'STALE_LEASE');
 assert.equal((await b.acquire({...clean,leaseId:id()})).generation,'2');
 const [count]=await admin('SELECT count(*)::int AS n FROM cluster_o2_collab.write_intent WHERE actor_id=$1 AND resource_id=$2',[actor,resourceId]);
 assert.equal(count.n,1);
}

async function exerciseOutbox(sendA,sendB,admin){
 const actor=id(),otherId=id();
 const authority=createCollabAuthority({query:sendA,verifiedActorId:actor});
 const otherAuthority=createCollabAuthority({query:sendB,verifiedActorId:otherId});
 await authority.create(first());
 await authority.enqueue({treeId:'tree',expected:0,operationId:id(),taskId:'one'});
 await otherAuthority.create(first());
 const a=createCollabOutbox({query:sendA,verifiedActorId:actor});
 const b=createCollabOutbox({query:sendB,verifiedActorId:actor});
 const other=createCollabOutbox({query:sendB,verifiedActorId:otherId});
 const race=await Promise.all([a.claim(),b.claim()]);
 assert.deepEqual(race.map(x=>x.status).sort(),['CLAIMED','EMPTY']);
 const e=race.find(x=>x.status==='CLAIMED');
 assert.equal(e.revision,0);
 assert.equal((await other.deliver(e)).status,'STALE_CLAIM');
 assert.equal((await b.claim()).status,'EMPTY');
 assert.equal((await a.retry(e)).status,'RETRY_SCHEDULED');
 assert.equal((await b.claim()).status,'EMPTY');
 await admin("UPDATE cluster_o2_collab.outbox_delivery SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE actor_id=$1",[actor]);
 const again=await b.claim();
 assert.equal(again.attempt,'2');
 assert.equal(again.revision,0);
 assert.equal((await a.deliver(e)).status,'STALE_CLAIM');
 await admin("UPDATE cluster_o2_collab.outbox_delivery SET lease_until=clock_timestamp()-interval '1 second' WHERE actor_id=$1",[actor]);
 const recovered=await a.claim();
 assert.equal(recovered.attempt,'3');
 assert.equal((await b.deliver(again)).status,'STALE_CLAIM');
 // A failure after receiver insertion must roll it back with the delivery.
 await admin(`CREATE OR REPLACE FUNCTION cluster_o2_collab.test_break_delivery()
 RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN
 IF NEW.delivered_at IS NOT NULL THEN RAISE EXCEPTION 'fixture delivery unavailable'; END IF;
 RETURN NEW; END $fixture$;
 CREATE TRIGGER test_break_delivery BEFORE UPDATE ON cluster_o2_collab.outbox_delivery
 FOR EACH ROW EXECUTE FUNCTION cluster_o2_collab.test_break_delivery()`,[]);
 try{
  await assert.rejects(a.deliver(recovered),/fixture delivery unavailable/);
  const [n]=await admin('SELECT count(*)::int AS n FROM cluster_o2_collab.event_inbox WHERE actor_id=$1',[actor]);
  assert.equal(n.n,0);
 }finally{
  await admin('DROP TRIGGER test_break_delivery ON cluster_o2_collab.outbox_delivery; DROP FUNCTION cluster_o2_collab.test_break_delivery()',[]);
 }
 assert.equal((await a.deliver(recovered)).status,'DELIVERED');
 assert.equal((await b.deliver(recovered)).status,'DELIVERED');
 assert.equal((await b.retry(recovered)).status,'STALE_CLAIM');
 assert.deepEqual(await a.drain(),{delivered:1,retried:0,stale:0});
 assert.equal((await b.claim()).status,'EMPTY');
 assert.deepEqual(await other.drain(),{delivered:1,retried:0,stale:0});
 const rows=await admin('SELECT revision FROM cluster_o2_collab.event_inbox WHERE actor_id=$1 ORDER BY revision',[actor]);
 assert.deepEqual(rows,[{revision:0},{revision:1}]);
 const [n]=await admin('SELECT count(*)::int AS n FROM cluster_o2_collab.tree_outbox WHERE actor_id=$1',[actor]);
 assert.equal(n.n,2);
}

async function exerciseBatchOutbox(sendA,sendB,admin){
 const actor=id(),otherId=id();
 const authority=createCollabAuthority({query:sendA,verifiedActorId:actor});
 const otherAuthority=createCollabAuthority({query:sendB,verifiedActorId:otherId});
 await authority.create(first());
 for(let revision=0;revision<31;revision++)await authority.enqueue({treeId:'tree',expected:revision,operationId:id(),taskId:'batch-'+revision});
 await otherAuthority.create(first());
 let trips=0;
 const outbox=createCollabOutbox({query:async(sql,args)=>{trips++;return sendA(sql,args)},verifiedActorId:actor});
 assert.deepEqual(await outbox.drainBatched(),{delivered:32,retried:0,stale:0,round_trips:1,mode:'SQL_ATOMIC_BATCH'});
 assert.equal(trips,1);
 const inbox=await admin('SELECT revision FROM cluster_o2_collab.event_inbox WHERE actor_id=$1 ORDER BY revision',[actor]);
 assert.deepEqual(inbox,Array.from({length:32},(_,revision)=>({revision})));
 assert.equal((await outbox.drainBatched()).delivered,0);
 const [otherCount]=await admin('SELECT count(*)::int AS n FROM cluster_o2_collab.event_inbox WHERE actor_id=$1',[otherId]);
 assert.equal(otherCount.n,0);
 // Lost response after commit: next drain cannot re-deliver.
 await authority.enqueue({treeId:'tree',expected:31,operationId:id(),taskId:'lost-response'});
 const lost=createCollabOutbox({query:async(sql,args)=>{await sendA(sql,args);throw Error('fixture lost response')},verifiedActorId:actor});
 await assert.rejects(lost.drainBatched(),/fixture lost response/);
 assert.equal((await outbox.drainBatched()).delivered,0);
 // Actual database trigger failure in the second event rolls back all
 // deliveries and claims in this SQL transaction; retry preserves order.
 await authority.enqueue({treeId:'tree',expected:32,operationId:id(),taskId:'first-retry'});
 await authority.enqueue({treeId:'tree',expected:33,operationId:id(),taskId:'second-retry'});
 await admin(`CREATE FUNCTION cluster_o2_collab.test_batch_abort() RETURNS trigger LANGUAGE plpgsql AS $fixture$
 BEGIN IF NEW.delivered_at IS NOT NULL AND NEW.revision=34 THEN RAISE EXCEPTION 'fixture batch abort'; END IF; RETURN NEW; END $fixture$;
 CREATE TRIGGER test_batch_abort BEFORE UPDATE ON cluster_o2_collab.outbox_delivery FOR EACH ROW EXECUTE FUNCTION cluster_o2_collab.test_batch_abort()`,[]);
 try{
  await assert.rejects(outbox.drainBatched(),/fixture batch abort/);
  const [n]=await admin('SELECT count(*)::int AS n FROM cluster_o2_collab.event_inbox WHERE actor_id=$1 AND revision>=33',[actor]);
  assert.equal(n.n,0);
 }finally{await admin('DROP TRIGGER test_batch_abort ON cluster_o2_collab.outbox_delivery; DROP FUNCTION cluster_o2_collab.test_batch_abort()',[]);}
 assert.equal((await outbox.drainBatched()).delivered,2);
 assert.equal((await outbox.drainBatched()).delivered,0);
}

async function exerciseCertificates(sendA,sendB,admin){
 const actor=id(),otherActor=id(),baseVersion='a'.repeat(64),treeId='tree',taskId='proof-task';
 for(const [query,owner] of [[sendA,actor],[sendB,otherActor]]){
  const authority=createCollabAuthority({query,verifiedActorId:owner});
  await authority.create(first());
  assert.equal((await authority.enqueue({treeId,expected:0,taskId,operationId:id()})).status,'COMMITTED');
 }
 const lease=createCollabLeases({query:sendA,verifiedActorId:actor});
 const holder=createCollabCertificates({query:sendA,verifiedActorId:actor});
 const second=createCollabCertificates({query:sendB,verifiedActorId:actor});
 const other=createCollabCertificates({query:sendB,verifiedActorId:otherActor});
 async function mount(){
  const args={resourceId:id(),leaseId:id(),treeId,taskId,baseVersion};
  const result=await lease.acquire(args);assert.equal(result.status,'LEASE_ACQUIRED');
  return {...args,generation:result.generation,leaseExpires:result.expiresAt};
 }
 const scope=await mount();
 const race=await Promise.all([holder.issueLease(scope),second.issueLease(scope)]);
 assert.deepEqual(race.map(r=>r.status).sort(),['CERTIFICATE_ISSUED','CERTIFICATE_REPLAYED']);
 assert.equal(race[0].certificateId,race[1].certificateId);
 assert.ok(Date.parse(race[0].expiresAt)<=Date.parse(scope.leaseExpires));
 const active={...scope,certificateId:race[0].certificateId};
 assert.equal((await holder.verifyLease(active)).status,'CERTIFICATE_VALID');
 assert.equal((await other.verifyLease(active)).status,'CERTIFICATE_REJECTED');
 for(const overrides of [{resourceId:id()},{leaseId:id()},{taskId:'wrong'},{generation:'2'},{certificateId:id()}]){
  const wrong={...active,...overrides};assert.equal((await holder.verifyLease(wrong)).status,'CERTIFICATE_REJECTED');
 }
 const write={...active,operationId:id(),observedVersion:baseVersion};
 assert.equal((await other.reserveCertifiedIntent(write)).status,'CERTIFICATE_REJECTED');
 assert.equal((await holder.reserveCertifiedIntent({...write,observedVersion:'b'.repeat(64)})).status,'RESOURCE_VERSION_CONFLICT');
 assert.equal((await holder.reserveCertifiedIntent(write)).status,'INTENT_RESERVED');
 assert.equal((await second.reserveCertifiedIntent(write)).status,'INTENT_REPLAYED');
 assert.equal((await holder.revokeLease(active)).status,'CERTIFICATE_REVOKED');
 assert.equal((await second.revokeLease(active)).status,'CERTIFICATE_REVOKED');
 assert.equal((await second.verifyLease(active)).status,'CERTIFICATE_REJECTED');
 assert.equal((await second.reserveCertifiedIntent(write)).status,'CERTIFICATE_REJECTED');
 assert.equal((await lease.acquire({...scope,leaseId:id()})).status,'RECONCILIATION_REQUIRED');
 const [count]=await admin('SELECT count(*)::int AS n FROM cluster_o2_collab.write_intent WHERE actor_id=$1 AND resource_id=$2',[actor,scope.resourceId]);
 assert.equal(count.n,1);
 const expiring=await mount(), proof=await holder.issueLease(expiring);
 await admin(`UPDATE cluster_o2_collab.lease_certificate SET issued_at=clock_timestamp()-interval '10 seconds',
  expires_at=clock_timestamp()-interval '1 second' WHERE actor_id=$1 AND certificate_id=$2`,[actor,proof.certificateId]);
 assert.equal((await holder.verifyLease({...expiring,certificateId:proof.certificateId})).status,'CERTIFICATE_REJECTED');
 assert.equal((await holder.issueLease(expiring)).status,'CERTIFICATE_REJECTED');
 // A still-unexpired proof cannot outlive release and generation change.
 const released=await mount(), old=await holder.issueLease(released);
 assert.equal((await lease.release(released)).status,'LEASE_RELEASED');
 const replacement={...released,leaseId:id()};
 const next=await lease.acquire(replacement);assert.equal(next.generation,'2');
 assert.equal((await holder.verifyLease({...released,certificateId:old.certificateId})).status,'CERTIFICATE_REJECTED');
 const fresh=await second.issueLease({...replacement,generation:next.generation});
 assert.equal(fresh.status,'CERTIFICATE_ISSUED');
 assert.notEqual(fresh.certificateId,old.certificateId);
 const [acl]=await admin(`SELECT NOT EXISTS(
  SELECT 1 FROM pg_proc f JOIN pg_namespace n ON f.pronamespace=n.oid,
    LATERAL aclexplode(f.proacl) acl WHERE n.nspname='cluster_o2_collab' AND
    f.proname='use_lease_certificate' AND acl.grantee=0
 ) AS private_callable`,[]);
 assert.equal(acl.private_callable,true);
}

test('Collab audit validates the actor, batch bound and durable acknowledgement',async()=>{
 assert.throws(()=>createCollabAudit({query:()=>[],verifiedActorId:'unverified'}),{code:'COLLAB_AUTHORITY_REQUIRED'});
 const audit=createCollabAudit({query:()=>assert.fail('bad input reached storage'),verifiedActorId:id()});
 for(const limit of [0,129,NaN,'1'])await assert.rejects(audit.project({limit}),{code:'COLLAB_INVALID_AUDIT_REQUEST'});
 const unknown=createCollabAudit({query:()=>[],verifiedActorId:id()});
 await assert.rejects(unknown.project(),{code:'COLLAB_AUDIT_UNKNOWN'});
});

async function exerciseAudit(sendA,sendB,admin){
 const actor=id(),other=id(),root=first(),operationId=id();
 const authority=createCollabAuthority({query:sendA,verifiedActorId:actor});
 const outbox=createCollabOutbox({query:sendA,verifiedActorId:actor});
 const audit=createCollabAudit({query:sendA,verifiedActorId:actor});
 const peer=createCollabAudit({query:sendB,verifiedActorId:actor});
 const outsider=createCollabAudit({query:sendB,verifiedActorId:other});
 const list=()=>admin(`SELECT envelope FROM cluster_o2_log.events WHERE envelope->>'actor_id'=$1
  AND envelope->>'plugin_id'='collab' ORDER BY (envelope#>>'{attributes,revision}')::int`,[actor]);
 await authority.create(root);
 const append={treeId:root.treeId,expected:0,taskId:'audit-task',operationId};
 assert.equal((await authority.enqueue(append)).status,'COMMITTED');
 assert.equal((await authority.enqueue(append)).status,'REPLAYED');
 assert.equal((await audit.project()).projected,0); // Inbox is the only source.
 assert.equal((await outbox.drain()).delivered,2);
 assert.equal((await outsider.project()).projected,0);

 // A failed dedup marker rolls back the entire statement, including the log.
 await admin(`CREATE FUNCTION cluster_o2_collab.test_break_projection()
 RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'injected audit failure';
 END; $$;
 CREATE TRIGGER test_break_projection BEFORE INSERT ON cluster_o2_collab.event_audit
 FOR EACH ROW EXECUTE FUNCTION cluster_o2_collab.test_break_projection()`,[]);
 try{
  await assert.rejects(audit.project(),/injected audit failure/);
  assert.equal((await list()).length,0);
 }finally{
  await admin('DROP TRIGGER test_break_projection ON cluster_o2_collab.event_audit; DROP FUNCTION cluster_o2_collab.test_break_projection()',[]);
 }
 const race=await Promise.all([audit.project({limit:1}),peer.project({limit:1})]);
 // With either a real race or serialized engine, no revision appears twice.
 assert.ok(race.reduce((n,row)=>n+row.projected,0)>=1);
 await peer.project();
 const rows=(await list()).map(x=>x.envelope);
 assert.equal(rows.length,2);
 const [created,task]=rows;
 assert.deepEqual(rows.map(r=>r.event_type),['COLLAB_TREE_CREATED','COLLAB_TASK_CREATED']);
 assert.deepEqual(rows.map(r=>r.operation_id),[root.operationId,operationId]);
 assert.equal(created.chain_run_id,created.event_id);
 assert.equal(task.chain_run_id,created.event_id);
 assert.equal(task.trace_id,created.trace_id);
 assert.equal(task.parent_span_id,created.span_id);
 assert.equal(created.parent_span_id,null);
 assert.equal(task.task_id,'collab.task.create');
 assert.ok(!JSON.stringify(rows).includes(append.taskId));
 assert.deepEqual(Object.keys(task.attributes).sort(),['revision','source']);
 assert.equal((await audit.project()).projected,0); // Unknown response retry is safe.
 const [acl]=await admin(`SELECT NOT has_function_privilege('cluster_o2_google_worker',
  'cluster_o2_collab.project_tree_audit(uuid,integer)','EXECUTE') AS private_callable`,[]);
 assert.equal(acl.private_callable,true);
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
  const leases=await readFile(leasesMigration,'utf8');await admin(leases);await admin(leases);
  await exerciseLeases(a,b,admin);
  const outbox=await readFile(outboxMigration,'utf8');await admin(outbox);await admin(outbox);
  await exerciseOutbox(a,b,admin);
  await exerciseBatchOutbox(a,b,admin);
  const cert=await readFile(certificateMigration,'utf8');await admin(cert);await admin(cert);
  await exerciseCertificates(a,b,admin);
  await fixtureAuditSchema(admin);
  const projection=await readFile(projectionMigration,'utf8');await admin(projection);await admin(projection);
  await exerciseAudit(a,b,admin);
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
  const leases=await readFile(leasesMigration,'utf8');await db.exec(leases);await db.exec(leases);
  await exerciseLeases(query,query,query);
  const outbox=await readFile(outboxMigration,'utf8');await db.exec(outbox);await db.exec(outbox);
  await exerciseOutbox(query,query,query);
  await exerciseBatchOutbox(query,query,query);
  const cert=await readFile(certificateMigration,'utf8');await db.exec(cert);await db.exec(cert);
  await exerciseCertificates(query,query,query);
  await fixtureAuditSchema(sql=>db.exec(sql));
  const projection=await readFile(projectionMigration,'utf8');await db.exec(projection);await db.exec(projection);
  await exerciseAudit(query,query,query);
 }finally{await db.close();}
});
