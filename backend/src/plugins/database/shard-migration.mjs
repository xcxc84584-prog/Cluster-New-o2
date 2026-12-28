import {expectedSchemaVersion} from './registry.mjs';
// DB02 online virtual shard migration, node lifecycle, and telemetry-driven rebalance (PR21-PR25).
// Flow: PREPARE -> COPY -> SYNC -> VERIFY -> FENCE -> SWITCH -> CLEANUP.
// Only the final authority switch briefly fences writes on the single migrating shard.

const err = (code, extra = {}) => Object.assign(new Error(code), { code, ...extra });

const safeNum = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

// Dynamic telemetry-driven node load scoring (PR25 — no static hardcoded rebalance thresholds).
// Uses relative dispersion across healthy active nodes weighted by capacityWeight and live metrics.
export function computeRebalancePlan({
  topology,
  telemetry = {},
  executionPolicy = {},
} = {}) {
  const nodes = (topology?.nodes || []).filter(n => n.lifecycle === 'ACTIVE' && n.healthStatus !== 'unhealthy');
  const shards = topology?.shards || [];
  if (nodes.length < 2 || !shards.length) {
    return Object.freeze({ recommended: false, moves: [], nodeScores: [], reason: nodes.length < 2 ? 'INSUFFICIENT_NODES' : 'NO_SHARDS' });
  }

  const byNode = new Map(nodes.map(n => [n.nodeId, { node: n, shards: [] }]));
  for (const s of shards) {
    if (s.migrationState === 'STEADY' && byNode.has(s.ownerNode)) {
      byNode.get(s.ownerNode).shards.push(s);
    }
  }

  const maxStorage = Math.max(1, ...nodes.map(n => safeNum(telemetry[n.nodeId]?.storageBytes ?? n.storageBytes, 0)));
  const maxLatency = Math.max(1, ...nodes.map(n => safeNum(telemetry[n.nodeId]?.p95LatencyMs ?? n.p95LatencyMs, 0)));
  const maxQps = Math.max(1, ...nodes.map(n => safeNum(telemetry[n.nodeId]?.qpsObserved ?? n.qpsObserved, 0)));
  const maxTx = Math.max(1, ...nodes.map(n => safeNum(telemetry[n.nodeId]?.txLoadScore ?? n.txLoadScore, 0)));
  const totalCap = Math.max(1, nodes.reduce((sum, n) => sum + Math.max(1, safeNum(n.capacityWeight, 100)), 0));
  const totalShards = shards.length;

  const nodeScores = nodes.map(n => {
    const cap = Math.max(1, safeNum(n.capacityWeight, 100));
    const owned = byNode.get(n.nodeId)?.shards || [];
    const targetShards = (totalShards * cap) / totalCap;
    const shardRatio = owned.length / Math.max(1, targetShards);
    const live = telemetry[n.nodeId] || {};
    const storageNorm = safeNum(live.storageBytes ?? n.storageBytes, 0) / maxStorage;
    const latencyNorm = safeNum(live.p95LatencyMs ?? n.p95LatencyMs, 0) / maxLatency;
    const qpsNorm = safeNum(live.qpsObserved ?? n.qpsObserved, 0) / maxQps;
    const txNorm = safeNum(live.txLoadScore ?? n.txLoadScore, 0) / maxTx;
    const hasLiveMetrics = ['storageBytes', 'p95LatencyMs', 'qpsObserved', 'txLoadScore'].some(k => safeNum(live[k] ?? n[k], 0) > 0);
    // Blend normalized capacity share with live resource pressure when observed.
    const loadScore = hasLiveMetrics
      ? shardRatio * 0.4 + storageNorm * 0.2 + latencyNorm * 0.15 + qpsNorm * 0.15 + txNorm * 0.1
      : shardRatio;
    return {
      nodeId: n.nodeId,
      ownedShards: owned.length,
      targetShards: Number(targetShards.toFixed(2)),
      maxShards: Math.max(1, safeNum(n.maxShards, 256)),
      loadScore: Number(loadScore.toFixed(4)),
    };
  });

  const mean = nodeScores.reduce((s, x) => s + x.loadScore, 0) / nodeScores.length;
  const variance = nodeScores.reduce((s, x) => s + (x.loadScore - mean) ** 2, 0) / nodeScores.length;
  const stddev = Math.sqrt(variance);
  // Derive move ceiling dynamically from observed batch policy & cluster size.
  const maxMoves = Math.max(1, Math.min(Math.floor(totalShards / 2), Number.isSafeInteger(executionPolicy.maxBatchSize) ? executionPolicy.maxBatchSize : Math.max(1, nodes.length)));
  const moves = [];
  const working = nodeScores.map(x => ({ ...x, queue: [...(byNode.get(x.nodeId)?.shards || [])] }));
  const triggerRatio = Math.max(1 / Math.max(1, totalShards), stddev);

  while (moves.length < maxMoves) {
    working.sort((a, b) => b.ownedShards - a.ownedShards || b.loadScore - a.loadScore);
    const heavy = working[0];
    const light = working[working.length - 1];
    if (!heavy || !light || heavy.nodeId === light.nodeId) break;
    if (light.ownedShards >= light.maxShards) break;
    const shardGap = heavy.ownedShards - light.ownedShards;
    const loadGap = heavy.loadScore - light.loadScore;
    if (shardGap <= 1 && loadGap <= triggerRatio) break;
    if (heavy.ownedShards <= Math.floor(heavy.targetShards) && loadGap <= triggerRatio) break;
    const candidate = heavy.queue.pop();
    if (!candidate) break;
    heavy.ownedShards--;
    light.ownedShards++;
    moves.push({
      shardId: candidate.shardId,
      sourceNode: heavy.nodeId,
      targetNode: light.nodeId,
      reason: loadGap > triggerRatio ? 'TELEMETRY_PRESSURE' : 'CAPACITY_BALANCE',
    });
  }

  return Object.freeze({
    recommended: moves.length > 0,
    moves,
    nodeScores,
    dispersion: Number(stddev.toFixed(4)),
    reason: moves.length > 0 ? 'IMBALANCE_DETECTED' : 'BALANCED',
  });
}

export function createShardMigrationCoordinator({
  router,
  controlAdapter,
  controlInstance,
  nodeAdapterFor,
  adaptiveController = null,
  now = Date.now,
  onEvent = () => {},
} = {}) {
  const emit = (type, status, attrs = {}) => {
    try { onEvent({ type, status, at: now(), ...attrs }); } catch { /* logging never breaks migration */ }
  };

  const deriveBatchSize = (observedBatchMs) => {
    const ceiling = adaptiveController?.policy?.().maxBatchSize ?? 64;
    const opBudget = adaptiveController?.policy?.().operationBudgetMs ?? 5000;
    const perBatchTarget = Math.max(50, Math.min(opBudget / 4, observedBatchMs || 150));
    const factor = observedBatchMs > 0 ? Math.max(0.25, Math.min(2, perBatchTarget / Math.max(1, observedBatchMs))) : 1;
    return Math.max(1, Math.min(500, Math.round(Math.min(ceiling, 100) * factor)));
  };

  async function joinNode({
    nodeId,
    instanceId,
    binding,
    role = 'shard',
    capacityWeight = 100,
    maxShards = 256,
    schemaVersion = expectedSchemaVersion.DB02,
    healthStatus = 'healthy',
    signal,
  }) {
    const res = await controlAdapter.nodeUpsert([controlInstance, JSON.stringify({
      nodeId, instanceId, binding, role, lifecycle: 'ACTIVE', schemaVersion, healthStatus, capacityWeight, maxShards,
    })], signal);
    router.invalidate('node-join');
    await router.loadTopology({ force: true, signal });
    emit('DB02_NODE_JOIN', 'SUCCESS', { nodeId, role });
    return res;
  }

  async function drainNode(nodeId, { signal } = {}) {
    const topo = await router.loadTopology({ force: true, signal });
    const node = topo.nodesById.get(nodeId);
    if (!node) throw err('NODE_NOT_FOUND');
    await controlAdapter.nodeUpsert([controlInstance, JSON.stringify({
      nodeId: node.nodeId,
      instanceId: node.instanceId,
      binding: node.binding,
      role: 'draining',
      lifecycle: 'DRAINING',
      schemaVersion: node.schemaVersion || expectedSchemaVersion.DB02,
      healthStatus: node.healthStatus || 'healthy',
      capacityWeight: node.capacityWeight || 100,
      maxShards: node.maxShards || 256,
    })], signal);
    router.invalidate('node-drain');
    const targets = [...topo.nodesById.values()].filter(n => n.nodeId !== nodeId && n.lifecycle === 'ACTIVE' && n.connection);
    const owned = [...topo.shardsById.values()].filter(s => s.ownerNode === nodeId);
    const plan = targets.length
      ? owned.map((s, idx) => ({ shardId: s.shardId, sourceNode: nodeId, targetNode: targets[idx % targets.length].nodeId, reason: 'NODE_DRAIN' }))
      : [];
    emit('DB02_NODE_DRAIN', 'SUCCESS', { nodeId, plannedMoves: plan.length });
    return { nodeId, lifecycle: 'DRAINING', plannedMoves: plan };
  }

  async function removeNode(nodeId, { signal } = {}) {
    const topo = await router.loadTopology({ force: true, signal });
    const node = topo.nodesById.get(nodeId);
    if (!node) throw err('NODE_NOT_FOUND');
    const owned = [...topo.shardsById.values()].filter(s => s.ownerNode === nodeId);
    if (owned.length > 0) throw err('NODE_OWNS_SHARDS', { ownedCount: owned.length });
    const res = await controlAdapter.nodeUpsert([controlInstance, JSON.stringify({
      nodeId: node.nodeId,
      instanceId: node.instanceId,
      binding: node.binding,
      role: 'removed',
      lifecycle: 'REMOVED',
      schemaVersion: node.schemaVersion || expectedSchemaVersion.DB02,
      healthStatus: node.healthStatus || 'unknown',
      capacityWeight: node.capacityWeight || 100,
      maxShards: node.maxShards || 256,
    })], signal);
    router.invalidate('node-remove');
    emit('DB02_NODE_REMOVE', 'SUCCESS', { nodeId });
    return res;
  }

  // 7-phase online shard migration: PREPARE -> COPY -> SYNC -> VERIFY -> FENCE -> SWITCH -> CLEANUP.
  async function migrateShard({ shardId, targetNodeId, signal, maxSyncRounds = 20 }) {
    const topo = await router.loadTopology({ force: true, signal });
    const shard = topo.shardsById.get(shardId);
    if (!shard) throw err('SHARD_NOT_FOUND');
    const sourceNode = topo.nodesById.get(shard.ownerNode);
    const targetNode = topo.nodesById.get(targetNodeId);
    if (!sourceNode?.connection || !targetNode?.connection) throw err('DB02_NODE_UNAVAILABLE');
    if (sourceNode.nodeId === targetNode.nodeId) throw err('MIGRATION_SAME_NODE');
    if (targetNode.lifecycle !== 'ACTIVE') throw err('TARGET_NODE_NOT_ACTIVE');

    const src = nodeAdapterFor(sourceNode);
    const dst = nodeAdapterFor(targetNode);
    const migrationId = crypto.randomUUID();
    const sourceEpoch = Number(shard.authorityEpoch);
    const targetEpoch = sourceEpoch + 1;
    let copiedRows = 0;
    let syncedEvents = 0;
    let lastOutboxSeq = '0';
    let prepared = false, activationStarted = false;
    let switchedInRegistry = false;

    const recordPhase = (phase, extra = {}) => controlAdapter.migrationUpsert([controlInstance, JSON.stringify({
      migrationId,
      shardId,
      sourceNode: sourceNode.nodeId,
      targetNode: targetNode.nodeId,
      sourceEpoch: String(sourceEpoch),
      targetEpoch: String(targetEpoch),
      phase,
      copiedRows: String(copiedRows),
      syncedEvents: String(syncedEvents),
      lastOutboxSeq,
      ...extra,
    })], signal);

    const replayOutbox = async () => {
      let rounds = 0;
      let lag = Infinity;
      let batchMs = 0;
      while (rounds < maxSyncRounds) {
        signal?.throwIfAborted?.();
        const limit = deriveBatchSize(batchMs);
        const t0 = now();
        const page = await src.readOutbox([sourceNode.instanceId, shardId, lastOutboxSeq, limit], signal);
        const events = page?.events || [];
        lag = Number(page?.lagEvents ?? events.length);
        router.recordSyncLag(sourceNode.nodeId, shardId, lag);
        if (!events.length) {
          lastOutboxSeq = String(page?.maxSeq ?? lastOutboxSeq);
          break;
        }
        const applied = await dst.applyOutbox([targetNode.instanceId, shardId, String(targetEpoch), JSON.stringify(events)], signal);
        syncedEvents += Number(applied?.applied ?? events.length);
        lastOutboxSeq = String(applied?.lastSeq ?? events.at(-1).seq);
        batchMs = Math.max(1, now() - t0);
        rounds++;
        if (events.length < limit && Number(page?.lagEvents ?? 0) <= events.length) break;
      }
      return lag;
    };

    try {
      // Phase 1: PREPARE — enable transactional outbox capture on source shard.
      await recordPhase('PREPARE');
      prepared = true;
      await src.setLocalAuthority([sourceNode.instanceId, shardId, String(sourceEpoch), true, true, 'MIGRATION_PREPARE'], signal);
      emit('DB02_MIGRATION_PREPARE', 'STARTED', { migrationId, shardId, sourceNode: sourceNode.nodeId, targetNode: targetNode.nodeId });

      // Phase 2: COPY — paginated snapshot copy while source stays writable.
      await recordPhase('COPY');
      let afterActor = null;
      let batchMs = 0;
      let firstWatermark = true;
      for (;;) {
        signal?.throwIfAborted?.();
        const limit = deriveBatchSize(batchMs);
        const t0 = now();
        const snap = await src.exportSnapshot([sourceNode.instanceId, shardId, afterActor, limit], signal);
        if (firstWatermark) {
          lastOutboxSeq = String(snap?.outboxSeq ?? '0');
          firstWatermark = false;
        }
        const applied = await dst.applySnapshot([targetNode.instanceId, shardId, String(targetEpoch), JSON.stringify(snap)], signal);
        copiedRows += Number(applied?.applied ?? 0);
        batchMs = Math.max(1, now() - t0);
        if (!snap?.hasMore || !snap?.nextActor) break;
        afterActor = snap.nextActor;
      }
      await recordPhase('COPY', { copiedRows: String(copiedRows), lastOutboxSeq });

      // Phase 3: SYNC — ordered replay of incremental outbox events until converged.
      const lag = await replayOutbox();
      await recordPhase('SYNC', { lagEvents: String(lag) });

      // Phase 4: VERIFY — initial integrity check before brief write fence.
      await recordPhase('VERIFY');
      const preSrcDigest = await src.verifyDigest([sourceNode.instanceId, shardId], signal);
      const preDstDigest = await dst.verifyDigest([targetNode.instanceId, shardId], signal);
      if (preSrcDigest?.digest !== preDstDigest?.digest) {
        // Re-sync once if live writes arrived between SYNC and VERIFY before fencing.
        await replayOutbox();
      }

      // Phase 5: FENCE — brief write fence ONLY on this single shard on source.
      const fenceStarted = now();
      await src.setLocalAuthority([sourceNode.instanceId, shardId, String(sourceEpoch), false, true, 'MIGRATION_FENCE'], signal);
      await recordPhase('FENCE');
      await replayOutbox();
      const srcDigest = await src.verifyDigest([sourceNode.instanceId, shardId], signal);
      const dstDigest = await dst.verifyDigest([targetNode.instanceId, shardId], signal);
      if (!srcDigest?.digest || srcDigest.digest !== dstDigest?.digest) {
        throw err('MIGRATION_VERIFY_MISMATCH', { sourceDigest: srcDigest?.digest, targetDigest: dstDigest?.digest });
      }

      // Phase 6: SWITCH — activate target epoch, commit Shard Registry, bump route_version.
      activationStarted = true;
      await dst.setLocalAuthority([targetNode.instanceId, shardId, String(targetEpoch), true, false, 'MIGRATION_SWITCH'], signal);
      const sw = await recordPhase('SWITCH', {
        sourceDigest: srcDigest.digest,
        targetDigest: dstDigest.digest,
        fenceMs: Math.max(0, now() - fenceStarted),
        lagEvents: '0',
      });
      switchedInRegistry = true;
      router.invalidate('migration-switch');
      await router.loadTopology({ force: true, signal });
      const fenceMs = Math.max(0, now() - fenceStarted);
      emit('DB02_MIGRATION_SWITCH', 'SUCCESS', { migrationId, shardId, targetEpoch, fenceMs });

      // Phase 7: CLEANUP — remove old rows on fenced source shard and finalize.
      await recordPhase('CLEANUP', { fenceMs });
      const cleaned = await src.cleanupShard([sourceNode.instanceId, shardId, String(sourceEpoch)], signal);
      await recordPhase('COMPLETED', { fenceMs, lagEvents: '0' });
      emit('DB02_MIGRATION_COMPLETED', 'SUCCESS', { migrationId, shardId, deletedRows: cleaned?.deletedRows ?? '0', fenceMs });

      return {
        migrationId,
        shardId,
        sourceNode: sourceNode.nodeId,
        targetNode: targetNode.nodeId,
        sourceEpoch,
        targetEpoch,
        routeVersion: sw?.routeVersion,
        copiedRows,
        syncedEvents,
        fenceMs,
        sourceDigest: srcDigest.digest,
        targetDigest: dstDigest.digest,
        deletedRows: cleaned?.deletedRows ?? '0',
        status: 'COMPLETED',
      };
    } catch (e) {
      const code = typeof e?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(e.code) ? e.code : 'MIGRATION_FAILED';
      // A rejected PREPARE owns no locks. A lost activation or SWITCH ACK
      // may mean the target is already writable. Keep the source fenced
      // until the durable registry and both node authorities are reconciled.
      if (switchedInRegistry) {
        await recordPhase('FAILED', { errorCode: code }).catch(() => {});
      } else if (activationStarted) {
        router.invalidate('migration-outcome-unknown');
        throw err('MIGRATION_RECONCILIATION_REQUIRED', { migrationId, shardId, cause: e });
      } else if (prepared) {
        await src.setLocalAuthority([sourceNode.instanceId, shardId, String(sourceEpoch), true, false, 'MIGRATION_ABORTED'], signal);
        await recordPhase('ABORTED', { errorCode: code });
      }
      emit('DB02_MIGRATION_FAILED', 'ERROR', { migrationId, shardId, errorCode: code, switchedInRegistry });
      throw e;
    }
  }

  return Object.freeze({
    joinNode,
    drainNode,
    removeNode,
    migrateShard,
    planRebalance: async (telemetry = {}, { signal } = {}) => {
      await router.loadTopology({ signal });
      return computeRebalancePlan({
        topology: router.snapshot(),
        telemetry,
        executionPolicy: adaptiveController?.policy?.() || {},
      });
    },
  });
}
