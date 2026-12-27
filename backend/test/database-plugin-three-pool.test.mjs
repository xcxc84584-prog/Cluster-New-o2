import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID as id} from 'node:crypto';
import {Client} from 'pg';
import {provisionDatabase} from '../scripts/database-plugin-migrate.mjs';
import {boundControlAdapter} from '../src/plugins/database/control-budget.mjs';
import {neonSchedulerAdapter} from '../src/plugins/database/provider.mjs';

const policy={operationBudgetMs:5000,permitTtlMs:5000,cleanupReserveMs:50,maxConcurrency:16};
test('fenced control adapter dispatches exactly once through authority, not raw RPC or redundant release',async()=>{
 const calls=[],permitId=id();
 const coordinator={ready:true,poolId:'db02.state',
  acquirePermit:async()=>({granted:true,permitId,token:'1',leaseUntil:new Date(Date.now()+5000).toISOString(),fencedExecution:true,lane:'static',preferredLane:'dynamic'}),
  transferPermit:async a=>{calls.push(['transfer',a.lane]);return {transferred:true,lane:'dynamic'};},
  executeFenced:async a=>{calls.push(['execute',a.operationName,a.params]);return {revision:'1'};},
  releasePermit:async()=>assert.fail('atomic success must not release again')};
 const port=boundControlAdapter({read:()=>assert.fail('raw RPC must not run')},{coordinator,policy,operations:{read:{name:'parameter.read',tenant:false}}});
 const params=[id()];
 assert.deepEqual(await port.read(params),{revision:'1'});
 assert.deepEqual(calls,[['transfer','dynamic'],['execute','parameter.read',params]]);
});
test('fenced transport failure uses independent cleanup signal even when caller aborts',async()=>{
 const caller=new AbortController();let cleaned=0;
 const coordinator={ready:true,poolId:'db02.state',
  acquirePermit:async()=>({granted:true,permitId:id(),token:'1',leaseUntil:new Date(Date.now()+5000).toISOString(),fencedExecution:true}),
  executeFenced:async()=>{caller.abort();throw Error('lost acknowledgement');},
  releasePermit:async a=>{assert.equal(a.signal.aborted,false);assert.equal(a.outcome,'unknown');cleaned++;return {status:'QUARANTINED'};}};
 const port=boundControlAdapter({read:()=>assert.fail('raw RPC must not run')},{coordinator,policy,operations:{read:{name:'parameter.read',tenant:false}}});
 await assert.rejects(port.read([id()],caller.signal));assert.equal(cleaned,1);
});

test('Neon fenced execution sets server statement timeout in the same HTTP transaction',async()=>{
 const statements=[],signal=new AbortController().signal,params=[id(),id(),id(),'1','parameter.read','[]'];
 const adapter=neonSchedulerAdapter('fixture',()=>({transaction:async(fn,opts)=>{
  assert.equal(opts.fetchOptions.signal,signal);
  fn({query:(sql,args)=>{statements.push([sql,args]);return {};}});return [[{set_config:'125'}],[{value:{revision:'1'}}]];
 }}));
 assert.deepEqual(await adapter.executeFenced(params,signal,125),{revision:'1'});
 assert.match(statements[0][0],/set_config\('statement_timeout'/);assert.deepEqual(statements[0][1],['125']);
 assert.match(statements[1][0],/execute_permit_v17/);assert.deepEqual(statements[1][1],params);
});

test('real PG: three-pool capacity, FIFO preemption, cross-connection fences/rollback, lost ACK and recovery', {skip:!process.env.O2_TEST_PG_URL},async()=>{
 const origin=process.env.O2_TEST_PG_URL,suffix=id().replaceAll('-',''),role='three_'+suffix,name='three_db_'+suffix;
 const admin=new Client({connectionString:origin});await admin.connect();
 const instance=id(),owner=id(),clients=[];
 try{
  await admin.query('CREATE ROLE '+role+' LOGIN');await admin.query('CREATE DATABASE '+name);
  const url=new URL(origin);url.pathname='/'+name;
  async function open(worker=false){const c=new Client({connectionString:url.toString()});await c.connect();clients.push(c);if(worker)await c.query('SET ROLE '+role);return c;}
  const db=await open(),w=await open(true),active=await open(true),blocker=await open();
  const user=(await db.query('SELECT current_user AS u')).rows[0].u;
  await provisionDatabase(db,{cluster:'DB02',node:'DB02-01',instance,database:name,owner:user,role,budget:30000});
  await db.query("SELECT cluster_db_plugin.register_permit_pool('db02.state','DB02',7,6,15000,100,1,1,600000)");
  const value=async(c,sql,args)=> (await c.query(sql,args)).rows[0].v;
  const acquire=(op,ttl=12000,realtime=op==='parameter.read')=>value(w,"SELECT cluster_db_plugin.acquire_permit_v17($1,'db02.state',$2,NULL,NULL,$3,1,$4,16,$5) AS v",[instance,owner,op,ttl,realtime]);
  const run=(g,op,args,c=w)=>value(c,'SELECT cluster_db_plugin.execute_permit_v17($1,$2,$3,$4,$5,$6) AS v',[instance,g.permitId,owner,g.token,op,JSON.stringify(args)]);
  const release=g=>value(w,"SELECT cluster_db_plugin.release_three_pool($1,$2,$3,$4,'unknown') AS v",[instance,g.permitId,owner,g.token]);
  const status=()=>value(w,"SELECT cluster_db_plugin.permit_pool_status($1,'db02.state') AS v",[instance]);
  const sweep=()=>value(w,'SELECT cluster_db_plugin.sweep_three_pool($1) AS v',[instance]);
  const staticOp='chat.metrics.record',dynOp='parameter.read';
  const backgroundRead=await acquire(dynOp,12000,false);assert.equal(backgroundRead.lane,'static');await release(backgroundRead);
  const old=await acquire(staticOp),s2=await acquire(staticOp),s3=await acquire(staticOp);
  assert.ok([old,s2,s3].every(g=>g.granted&&g.lane==='static'));
  // Hold the target table to make a genuine SQL operation wait after acquiring its fence.
  await blocker.query('BEGIN');await blocker.query('LOCK TABLE cluster_db_plugin.chat_ai_provider_metrics IN ACCESS EXCLUSIVE MODE');
  const running=run(old,staticOp,[instance,'test.preempt',true,1,'HEALTHY'],active).then(v=>({v}),e=>({e}));
  let entered=false;
  for(let i=0;i<100;i++){
   const row=(await db.query("SELECT EXISTS(SELECT 1 FROM pg_locks WHERE pid=$1 AND locktype='advisory' AND granted) AS held",[active.processID])).rows[0];
   if(row.held){entered=true;break;}await new Promise(r=>setTimeout(r,10));
  }
  assert.equal(entered,true,'execution actually entered before cancellation');
  const newer=await acquire(staticOp);
  assert.equal(newer.granted,true);assert.equal(newer.preempted,true);
  let st=await status();assert.equal(st.staticUnits,3);assert.equal(st.pendingReleaseUnits,1);
  // Pending SQL cannot be freed by a timer, sweep, or client release.
  assert.equal((await sweep()).released,0);assert.equal((await release(old)).status,'QUARANTINED');
  const d1=await acquire(dynOp),d2=await acquire(dynOp);
  assert.ok([d1,d2].every(g=>g.granted&&g.lane==='dynamic'));
  assert.equal((await acquire(dynOp)).granted,false,'pending execution still uses physical ordinary budget');
  await blocker.query('COMMIT');
  const settled=await running;
  assert.equal(settled.e?.message,'PERMIT_PREEMPTED');
  assert.equal((await db.query("SELECT count(*)::int AS n FROM cluster_db_plugin.chat_ai_provider_metrics WHERE service_id='test.preempt'")).rows[0].n,0,'preempted write rolled back');
  await sweep();assert.equal((await status()).pendingReleaseUnits,0);
  const d3=await acquire(dynOp);assert.equal(d3.lane,'dynamic');assert.equal((await status()).activeUnits,6);
  // Static FIFO cannot dispatch after cancellation; permit cannot execute twice.
  await assert.rejects(run(old,staticOp,[instance,'test.preempt',true,1,'HEALTHY']),/PERMIT_REJECTED/);
  await run(d1,dynOp,[instance]);
  await assert.rejects(run(d1,dynOp,[instance]),/PERMIT_REJECTED/);
  assert.equal((await status()).activeUnits,5); // successful SQL already released, even if HTTP ACK had been lost
  await assert.rejects(value(w,"SELECT cluster_db_plugin.release_permit($1,$2,$3,$4,'ok') AS v",[instance,s2.permitId,owner,s2.token]),/SCHEDULER_UPGRADE_REQUIRED/);
  await assert.rejects(run(s2,dynOp,[instance]),/PERMIT_REJECTED/);
  await assert.rejects(value(w,"SELECT cluster_db_plugin.transfer_three_pool($1,$2,$3,$4,'dynamic') AS v",[instance,s2.permitId,owner,s2.token]),/PERMIT_INPUT_INVALID/);
  for(const g of [s2,s3,newer,d2,d3])await release(g);
  const expired=await acquire(staticOp,20);await new Promise(r=>setTimeout(r,40));
  assert.ok((await sweep()).released>=1);await assert.rejects(run(expired,staticOp,[instance,'test.late',true,1,'HEALTHY']),/PERMIT_REJECTED/);
  // Transfer real-time overflow reservation in both directions, using one permit.
  const ds=[await acquire(dynOp),await acquire(dynOp),await acquire(dynOp)];const overflow=await acquire(dynOp);
  assert.equal(overflow.lane,'static');await release(ds[0]);
  const transfer=lane=>value(w,'SELECT cluster_db_plugin.transfer_three_pool($1,$2,$3,$4,$5) AS v',[instance,overflow.permitId,owner,overflow.token,lane]);
  assert.equal((await transfer('dynamic')).lane,'dynamic');assert.equal((await transfer('static')).lane,'static');
  for(const g of [...ds.slice(1),overflow])await release(g);
  const committed=await acquire(staticOp);await run(committed,staticOp,[instance,'test.commit',true,4,'HEALTHY']);
  assert.equal((await release(committed)).outcome,'ok');
  await assert.rejects(run(committed,staticOp,[instance,'test.commit',true,4,'HEALTHY']),/PERMIT_REJECTED/);
  assert.equal((await db.query("SELECT requests::int AS n FROM cluster_db_plugin.chat_ai_provider_metrics WHERE service_id='test.commit'")).rows[0].n,1);
  const timed=await acquire(staticOp);
  await blocker.query('BEGIN');await blocker.query('LOCK TABLE cluster_db_plugin.chat_ai_provider_metrics IN ACCESS EXCLUSIVE MODE');
  await active.query('BEGIN');await active.query("SELECT set_config('statement_timeout','40',true)");
  await assert.rejects(run(timed,staticOp,[instance,'test.timeout',true,1,'HEALTHY'],active),{code:'57014'});
  await active.query('ROLLBACK');await blocker.query('COMMIT');
  assert.equal((await release(timed)).status,'RELEASED');
  assert.equal((await db.query("SELECT count(*)::int AS n FROM cluster_db_plugin.chat_ai_provider_metrics WHERE service_id='test.timeout'")).rows[0].n,0);
  // Legacy unknowns remain occupied; the new sweeper cannot manufacture proof.
  await db.query("INSERT INTO cluster_db_plugin.permit_grants(permit_id,pool_id,owner_id,units,token,permit_class,operation_name,status,acquired_at,lease_until,quarantine_until) VALUES($1,'db02.state',$2,1,99999,'work','chat.usage','QUARANTINED',now()-interval '2 minutes',now()-interval '1 minute',now()-interval '1 minute')",[id(),owner]);
  await sweep();st=await status();assert.equal(st.pendingReleaseUnits,1);assert.equal(st.activeUnits,0);
 }finally{
  for(const c of clients.reverse()){try{await c.query('ROLLBACK');}catch{}try{await c.end();}catch{}}
  await admin.query('DROP DATABASE IF EXISTS '+name+' WITH (FORCE)');await admin.query('DROP ROLE IF EXISTS '+role);await admin.end();
 }
});
