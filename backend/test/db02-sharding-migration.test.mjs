import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  DEFAULT_SHARD_COUNT,
  computeShardForActor,
  createDb02ShardRouter,
} from '../src/plugins/database/shard-router.mjs';
import {
  computeRebalancePlan,
  createShardMigrationCoordinator,
} from '../src/plugins/database/shard-migration.mjs';
import { neonDb02ShardAdapter } from '../src/plugins/database/provider.mjs';
import { provisionDatabase } from '../scripts/database-plugin-migrate.mjs';

const require = createRequire(import.meta.url);
const pgUrl = process.env.O2_TEST_PG_URL;

// Adapter wrapping node-pg Client into the narrow neon-compatible { query, transaction } interface.
function makePgClientFactory(connectionByUrl) {
  const { Client } = require('pg');
  const pool = new Map();
  const getClient = async (connStr) => {
    const url = connectionByUrl.get(connStr) || connStr;
    if (pool.has(url)) return pool.get(url);
    const c = new Client({ connectionString: url });
    await c.connect();
    pool.set(url, c);
    return c;
  };
  const factory = (connStr) => ({
    async query(text, params = []) {
      const c = await getClient(connStr);
      const res = await c.query(text, params);
      return res.rows;
    },
    async transaction(build) {
      const c = await getClient(connStr);
      await c.query('BEGIN');
      try {
        const tx = {
          query: (text, params = []) => ({ text, params }),
        };
        const stmts = build(tx);
        const out = [];
        for (const s of stmts) {
          const r = await c.query(s.text, s.params);
          out.push(r.rows);
        }
        await c.query('COMMIT');
        return out;
      } catch (e) {
        await c.query('ROLLBACK').catch(() => {});
        throw e;
      }
    },
  });
  factory.closeAll = async () => {
    for (const c of pool.values()) await c.end().catch(() => {});
    pool.clear();
  };
  return factory;
}

test('route cache hit/invalidation, shard mapping independence, and control-plane outage fallback', async () => {
  const id1 = '11111111-1111-4111-8111-111111111111';
  const id2 = '22222222-2222-4222-8222-222222222222';
  const conn1 = 'postgresql://test:fixture@ep-db02-01.neon.tech/db02';
  const conn2 = 'postgresql://test:fixture@ep-db02-02.neon.tech/db02';
  const env = {
    O2_DATABASE_URL: 'postgresql://test:fixture@ep-db00-legacy.neon.tech/legacy',
    DATABASE_URL_3: conn1,
    DATABASE_PLUGIN_ID_DB02: id1,
    DATABASE_URL_3_NODE_02: conn2,
    DATABASE_PLUGIN_ID_DB02_NODE_02: id2,
  };
  const actor = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const shardBefore = computeShardForActor(actor, DEFAULT_SHARD_COUNT);

  let failLoader = false;
  let loads = 0;
  let nodes = [
    { nodeId: 'DB02-01', instanceId: id1, binding: 'DATABASE_URL_3', role: 'primary', lifecycle: 'ACTIVE', healthStatus: 'healthy', schemaVersion: 21, capacityWeight: 100, maxShards: 256 },
  ];
  let shards = Array.from({ length: DEFAULT_SHARD_COUNT }, (_, shardId) => ({
    shardId, hashLower: shardId * 1024, hashUpper: (shardId + 1) * 1024 - 1,
    ownerNode: 'DB02-01', authorityEpoch: '1', migrationState: 'STEADY', writeFenced: false,
  }));

  const router = createDb02ShardRouter(env, {
    ttlMs: 60_000,
    topologyLoader: async () => {
      loads++;
      if (failLoader) throw Object.assign(Error('registry down'), { code: 'ECONNREFUSED' });
      return { routeVersion: String(loads), shardCount: DEFAULT_SHARD_COUNT, nodes, shards, migrations: [] };
    },
  });

  // First lookup misses, second hits cache.
  const r1 = await router.resolveActor(actor);
  const r2 = await router.resolveActor(actor);
  assert.equal(loads, 1);
  assert.equal(r1.shardId, shardBefore);
  assert.equal(r2.nodeId, 'DB02-01');
  assert.ok(router.snapshot().routeMetrics.cacheHits >= 1);

  // Joining DB02-02 does NOT shift existing actor -> shard mapping.
  nodes = [
    ...nodes,
    { nodeId: 'DB02-02', instanceId: id2, binding: 'DATABASE_URL_3_NODE_02', role: 'shard', lifecycle: 'ACTIVE', healthStatus: 'healthy', schemaVersion: 21, capacityWeight: 100, maxShards: 256 },
  ];
  router.invalidate('node-join');
  const r3 = await router.resolveActor(actor);
  assert.equal(loads, 2);
  assert.equal(r3.shardId, shardBefore);
  assert.equal(r3.nodeId, 'DB02-01');

  // Control plane outage preserves cached routing authority (data/control plane isolation).
  failLoader = true;
  router.invalidate('test-outage');
  const r4 = await router.resolveActor(actor);
  assert.equal(r4.shardId, shardBefore);
  assert.equal(r4.nodeId, 'DB02-01');
  assert.equal(r4.controlPlaneDegraded, true);
  assert.equal(router.snapshot().controlPlaneDegraded, true);
});

test('computeRebalancePlan scores live telemetry dispersion and guards against empty/single nodes', () => {
  const shards = Array.from({ length: 16 }, (_, shardId) => ({
    shardId,
    ownerNode: 'DB02-01',
    migrationState: 'STEADY',
  }));
  const nodes = [
    { nodeId: 'DB02-01', lifecycle: 'ACTIVE', healthStatus: 'healthy', capacityWeight: 100, maxShards: 64 },
    { nodeId: 'DB02-02', lifecycle: 'ACTIVE', healthStatus: 'healthy', capacityWeight: 100, maxShards: 64 },
  ];
  const single = computeRebalancePlan({ topology: { nodes: [nodes[0]], shards } });
  assert.equal(single.recommended, false);
  assert.equal(single.reason, 'INSUFFICIENT_NODES');

  const plan = computeRebalancePlan({
    topology: { nodes, shards },
    telemetry: {
      'DB02-01': { storageBytes: 900_000, p95LatencyMs: 85, qpsObserved: 120, txLoadScore: 80 },
      'DB02-02': { storageBytes: 10_000, p95LatencyMs: 12, qpsObserved: 5, txLoadScore: 5 },
    },
  });
  assert.equal(plan.recommended, true);
  assert.ok(plan.moves.length >= 1);
  assert.ok(plan.moves.every(m => m.sourceNode === 'DB02-01' && m.targetNode === 'DB02-02'));
  assert.ok(plan.dispersion > 0);
});

test('PG16 multi-node DB02 sharding: parity, candidate isolation, 7-phase migration, epoch fencing, rollback & batch jobs', { skip: !pgUrl }, async () => {
  const { Client } = require('pg');
  const suffix = crypto.randomUUID().slice(0, 8);
  const db1Name = `o2_db02a_${suffix}`;
  const db2Name = `o2_db02b_${suffix}`;
  const ownerName = `o2_own_${suffix}`;
  const roleName = `o2_wrk_${suffix}`;
  const id1 = crypto.randomUUID();
  const id2 = crypto.randomUUID();
  const pwd = new URL(pgUrl).password || 'ci-fixture-only';

  const makeUrl = (dbName, user = null) => {
    const u = new URL(pgUrl);
    u.pathname = '/' + dbName;
    if (user) { u.username = user; u.password = pwd; }
    return u.toString();
  };

  const admin = new Client({ connectionString: pgUrl });
  await admin.connect();
  let owner1, owner2, clientFactory;
  try {
    await admin.query(`CREATE ROLE "${ownerName}" LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${pwd.replace(/'/g, "''")}'`);
    await admin.query(`CREATE ROLE "${roleName}" LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${pwd.replace(/'/g, "''")}'`);
    await admin.query(`CREATE DATABASE "${db1Name}" OWNER "${ownerName}"`);
    await admin.query(`CREATE DATABASE "${db2Name}" OWNER "${ownerName}"`);

    const url1 = makeUrl(db1Name, ownerName);
    const url2 = makeUrl(db2Name, ownerName);
    owner1 = new Client({ connectionString: url1 });
    owner2 = new Client({ connectionString: url2 });
    await owner1.connect();
    await owner2.connect();

    // Provision DB02-01 (primary control + data) and DB02-02 (secondary shard runtime opt-in).
    assert.equal((await provisionDatabase(owner1, { cluster: 'DB02', node: 'DB02-01', instance: id1, database: db1Name, owner: ownerName, role: roleName, budget: 30000 })).version, 21);
    assert.equal((await provisionDatabase(owner2, { cluster: 'DB02', node: 'DB02-02', instance: id2, database: db2Name, owner: ownerName, role: roleName, budget: 30000, shardRuntime: true })).version, 21);

    // 1. Verify bit-exact JS computeShardForActor <-> PG db02_shard_for_actor parity across 100 UUIDs.
    const actors = Array.from({ length: 100 }, () => crypto.randomUUID());
    const pgRows = (await owner1.query(
      'SELECT u, cluster_db_plugin.db02_shard_for_actor(u, 64) AS s FROM unnest($1::uuid[]) AS u',
      [actors]
    )).rows;
    for (const r of pgRows) {
      assert.equal(computeShardForActor(r.u, 64), r.s, `mismatch for actor ${r.u}`);
    }

    // Pick two actors on DISTINCT shards so we can verify single-shard fencing keeps sibling writable.
    const actorA = actors[0];
    const shardA = computeShardForActor(actorA, 64);
    const actorB = actors.find(a => computeShardForActor(a, 64) !== shardA);
    const shardB = computeShardForActor(actorB, 64);
    assert.notEqual(shardA, shardB);

    // Seed account policy & bill on actorA and actorB on DB02-01.
    await owner1.query(
      "SELECT cluster_db_plugin.chat_admin_system($1,'adjust',$2::jsonb)",
      [id1, JSON.stringify({ actionId: crypto.randomUUID(), actors: [actorA, actorB], delta: 5000 })]
    );
    const billOp = crypto.randomUUID();
    await owner1.query(
      "SELECT cluster_db_plugin.chat_usage_bill_record($1,$2,$3::jsonb)",
      [id1, actorA, JSON.stringify({ operationId: billOp, modelId: 'gpt-4o', provider: 'openai', pricingStatus: 'PRICED', inputTokens: 1000, outputTokens: 200, cachedTokens: 0, totalAtto: '4500000000000', rateRevision: '1' })]
    );

    // Verify stale epoch write rejection directly inside PG.
    await owner1.query('BEGIN');
    await owner1.query("SELECT set_config('cluster_db02.expected_epoch','999',true)");
    await assert.rejects(
      owner1.query('SELECT cluster_db_plugin.assert_shard_write_authority($1)', [actorA]),
      err => err.code === 'P0001' && err.message === 'SHARD_AUTHORITY_STALE'
    );
    await owner1.query('ROLLBACK');

    // Wire router & migration coordinator over real PG16 nodes using Neon-style DSNs mapped locally.
    const neonUrl1 = `postgresql://test:fixture@ep-db02-01.neon.tech/${db1Name}`;
    const neonUrl2 = `postgresql://test:fixture@ep-db02-02.neon.tech/${db2Name}`;
    clientFactory = makePgClientFactory(new Map([
      [neonUrl1, url1],
      [neonUrl2, url2],
    ]));
    const env = {
      O2_DATABASE_URL: 'postgresql://test:fixture@ep-db00-legacy.neon.tech/legacy',
      DATABASE_URL_3: neonUrl1,
      DATABASE_PLUGIN_ID_DB02: id1,
      DATABASE_URL_3_NODE_02: neonUrl2,
      DATABASE_PLUGIN_ID_DB02_NODE_02: id2,
    };
    const router = createDb02ShardRouter(env, { nodeClientFactory: clientFactory });
    const controlAdapter = neonDb02ShardAdapter(neonUrl1, clientFactory);
    const coord = createShardMigrationCoordinator({
      router,
      controlAdapter,
      controlInstance: id1,
      nodeAdapterFor: (node) => neonDb02ShardAdapter(node.connection, clientFactory),
    });

    // 2. Join DB02-02 and verify removeNode guard refuses removing DB02-01 while it owns shards.
    await coord.joinNode({ nodeId: 'DB02-02', instanceId: id2, binding: 'DATABASE_URL_3_NODE_02', role: 'shard' });
    await assert.rejects(() => coord.removeNode('DB02-01'), { code: 'NODE_OWNS_SHARDS' });

    // 3. Test safe rollback before SWITCH (invalid target node or fence check).
    await assert.rejects(
      () => coord.migrateShard({ shardId: shardA, targetNodeId: 'DB02-01' }),
      { code: 'MIGRATION_SAME_NODE' }
    );

    const claim={migrationId:crypto.randomUUID(),shardId:shardA,sourceNode:'DB02-01',targetNode:'DB02-02',sourceEpoch:'1',targetEpoch:'2',phase:'PREPARE'};
    const phase=body=>controlAdapter.migrationUpsert([id1,JSON.stringify(body)]);
    await phase(claim);
    await assert.rejects(()=>phase({...claim,migrationId:crypto.randomUUID()}),/MIGRATION_CONFLICT/);
    await assert.rejects(()=>phase({...claim,phase:'SWITCH'}),/MIGRATION_CONFLICT/);
    await phase({...claim,phase:'ABORTED'});
    await assert.rejects(()=>phase({...claim,phase:'COPY'}),/MIGRATION_CONFLICT/);

    // 4. Full 7-phase online migration of shardA from DB02-01 -> DB02-02.
    const mig = await coord.migrateShard({ shardId: shardA, targetNodeId: 'DB02-02' });
    assert.equal(mig.status, 'COMPLETED');
    assert.equal(mig.sourceDigest, mig.targetDigest);
    assert.equal(mig.targetEpoch, 2);

    // After migration, shardA routes to DB02-02 epoch 2; sibling shardB stays writable on DB02-01 epoch 1.
    const routeA = await router.resolveActor(actorA, { force: true });
    const routeB = await router.resolveActor(actorB, { force: true });
    assert.equal(routeA.nodeId, 'DB02-02');
    assert.equal(routeA.authorityEpoch, '2');
    assert.equal(routeB.nodeId, 'DB02-01');
    assert.equal(routeB.authorityEpoch, '1');

    // Old DB02-01 shardA is fenced & cleaned up; writes to actorA on old node fail with SHARD_WRITE_FENCED.
    await assert.rejects(
      owner1.query('SELECT cluster_db_plugin.assert_shard_write_authority($1)', [actorA]),
      err => err.code === 'P0001' && (err.message === 'SHARD_WRITE_FENCED' || err.message === 'SHARD_NOT_OWNED')
    );

    // Migrated bill exists on DB02-02!
    const billsOnTarget = (await owner2.query(
      'SELECT cluster_db_plugin.chat_usage_bill_list($1,$2,NULL,NULL,10) AS v',
      [id2, actorA]
    )).rows[0].v;
    assert.equal(billsOnTarget.length, 1);
    assert.equal(billsOnTarget[0].operationId, billOp);

    // Sibling shardB remains writable on DB02-01.
    const sibCheck = (await owner1.query('SELECT cluster_db_plugin.assert_shard_write_authority($1) AS s', [actorB])).rows[0].s;
    assert.equal(sibCheck, shardB);

    // 5. Idempotent submit / cancel consistency on DB02-02 shardA using fenced writes.
    const taskId = crypto.randomUUID();
    const reqHash = 'a'.repeat(64);
    const reserveRes = (await owner2.query(
      "SELECT cluster_db_plugin.chat_task_submit($1,$2,$3,'room-1','idem-1',$4,$5::jsonb,NULL,60000) AS v",
      [id2, actorA, taskId, reqHash, JSON.stringify({ modelId: 'gpt-4o', profileLevel: 'L3' })]
    )).rows[0].v;
    assert.equal(reserveRes.duplicate, false);
    assert.equal(reserveRes.state, 'QUEUED');
    // Double-submit same idempotency_key is idempotent (no duplicate task).
    const dupRes = (await owner2.query(
      "SELECT cluster_db_plugin.chat_task_submit($1,$2,$3,'room-1','idem-1',$4,$5::jsonb,NULL,60000) AS v",
      [id2, actorA, taskId, reqHash, JSON.stringify({ modelId: 'gpt-4o', profileLevel: 'L3' })]
    )).rows[0].v;
    assert.equal(dupRes.duplicate, true);
    const cancelRes = (await owner2.query(
      'SELECT cluster_db_plugin.chat_task_cancel($1,$2,$3) AS v',
      [id2, actorA, taskId]
    )).rows[0].v;
    assert.equal(cancelRes.cancelled, true);
    assert.equal(cancelRes.state, 'CANCELLED');

    // 6. Batch job persistence & idempotent listing.
    const jobId = crypto.randomUUID();
    await controlAdapter.batchJobRecord([id1, JSON.stringify({
      actionId: jobId,
      operation: 'adjust',
      payload: { delta: 100 },
      shards: [
        { shardId: shardA, targetNode: 'DB02-02', authorityEpoch: '2', status: 'COMPLETED', affected: 1 },
        { shardId: shardB, targetNode: 'DB02-01', authorityEpoch: '1', status: 'FAILED', affected: 0, errorCode: 'SHARD_UNAVAILABLE' },
      ],
    })]);
    const jobs = await controlAdapter.batchJobList([id1, 10]);
    assert.ok(jobs.some(j => j.actionId === jobId && j.status === 'PARTIAL_FAILED'));
  } finally {
    await clientFactory?.closeAll().catch(() => {});
    await owner1?.end().catch(() => {});
    await owner2?.end().catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS "${db1Name}" WITH (FORCE)`).catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS "${db2Name}" WITH (FORCE)`).catch(() => {});
    await admin.query(`DROP ROLE IF EXISTS "${roleName}"`).catch(() => {});
    await admin.query(`DROP ROLE IF EXISTS "${ownerName}"`).catch(() => {});
    await admin.end().catch(() => {});
  }
});

test('lost SWITCH acknowledgement never reopens source, rejected PREPARE never touches either node',async()=>{
 const nodes=['a','b'].map(nodeId=>({nodeId,instanceId:nodeId,connection:nodeId,lifecycle:'ACTIVE'}));
 const router={loadTopology:async()=>({nodesById:new Map(nodes.map(n=>[n.nodeId,n])),shardsById:new Map([[0,{ownerNode:'a',authorityEpoch:'1'}]])}),invalidate(){},recordSyncLag(){}};
 for(const failure of ['PREPARE','SWITCH']){
  const writes=[];
  const coord=createShardMigrationCoordinator({router,controlInstance:'control',controlAdapter:{
   migrationUpsert:async([,body])=>{if(JSON.parse(body).phase===failure)throw Error('lost reply');}
  },nodeAdapterFor:n=>({
   setLocalAuthority:async args=>writes.push([n.nodeId,args[3]]),
   exportSnapshot:async()=>({hasMore:false,outboxSeq:'0'}),applySnapshot:async()=>({applied:0}),
   readOutbox:async()=>({events:[],lagEvents:0}),verifyDigest:async()=>({digest:'same'}),
  })});
  await assert.rejects(()=>coord.migrateShard({shardId:0,targetNodeId:'b'}),failure==='PREPARE'?/lost reply/:/MIGRATION_RECONCILIATION_REQUIRED/);
  assert.deepEqual(writes,failure==='PREPARE'?[]:[['a',true],['a',false],['b',true]]);
 }
});

test('DB02 fenced dispatch keeps job and bill payloads as JSON objects',async()=>{
 const {createDatabasePlugin}=await import('../src/plugins/database/index.mjs');
 const env={O2_DATABASE_URL:'postgresql://test:fixture@ep-db00.neon.tech/db',DATABASE_URL_3:'postgresql://test:fixture@ep-db02.neon.tech/db',
  DATABASE_PLUGIN_ID_DB02:crypto.randomUUID(),DATABASE_PLUGIN_SCHEDULER_ENABLED:'1',DATABASE_PLUGIN_STATE_ENABLED:'1'};
 const sent=[];
 const plugin=createDatabasePlugin(env,{schedulerAdapter:()=>({
  acquirePermit:async()=>({granted:true,fencedExecution:true,permitId:crypto.randomUUID(),token:'1',leaseUntil:new Date(Date.now()+30000).toISOString()}),
  executeFenced:async args=>{sent.push(JSON.parse(args[5]).at(-1));return {ok:true};},
 })});
 plugin.start();
 const job={actionId:crypto.randomUUID()},bill={operationId:crypto.randomUUID()};
 await plugin.adminJobStore().record(job);
 await plugin.chatAiStore().recordBill({actorId:crypto.randomUUID(),bill});
 assert.deepEqual(sent,[job,bill]);
});

test('epoch-bound RPCs refuse clients without transaction support',async()=>{
 const {neonFencedChatAiAdapter}=await import('../src/plugins/database/provider.mjs');
 const client=()=>({query:()=>assert.fail('unfenced query')});
 await assert.rejects(()=>neonFencedChatAiAdapter('fixture','7',client).submitTask([]),/SHARD_AUTHORITY_STALE/);
 await assert.rejects(()=>neonDb02ShardAdapter('fixture',client,{expectedEpoch:'7'}).recordBill([]),/SHARD_AUTHORITY_STALE/);
});
