// DB02 Vitess-style application-layer shard router mAPI (PR06-PR15, PR28).
// Deterministic actor-ID routing, local route cache with epoch invalidation,
// control/data plane isolation, and transaction-level Authority Epoch Fencing.
// Never uses random load balancing for stateful account data.

import { neon } from '@neondatabase/serverless';
import {
  bootstrapRegistry,
  candidateConfiguration,
  candidateDefinition,
  expectedIdentity,
} from './registry.mjs';
import { PROBE_SAFETY } from './adaptive.mjs';

export const DEFAULT_SHARD_COUNT = 64;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STALE_ERRORS = new Set(['SHARD_AUTHORITY_STALE', 'SHARD_WRITE_FENCED', 'SHARD_NOT_OWNED']);
const err = (code, extra = {}) => Object.assign(new Error(code), { code, ...extra });

// Compact pure-JS SHA-256 so computeShardForActor stays synchronous and O(1)
// in both Node.js and Cloudflare Workers, matching PG sha256() bit-for-bit.
const K256 = new Uint32Array([
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
]);
const enc = new TextEncoder();
const ror = (x, n) => (x >>> n) | (x << (32 - n));

function sha256FirstTwoBytes(text) {
  const bytes = enc.encode(text);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  for (let i = 0; i < paddedLen; i += 64) {
    for (let j = 0; j < 16; j++) w[j] = view.getUint32(i + j * 4, false);
    for (let j = 16; j < 64; j++) {
      const s0 = ror(w[j - 15], 7) ^ ror(w[j - 15], 18) ^ (w[j - 15] >>> 3);
      const s1 = ror(w[j - 2], 17) ^ ror(w[j - 2], 19) ^ (w[j - 2] >>> 10);
      w[j] = (w[j - 16] + s0 + w[j - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let j = 0; j < 64; j++) {
      const S1 = ror(e, 6) ^ ror(e, 11) ^ ror(e, 25);
      const ch = (e & f) ^ ((~e) & g);
      const t1 = (h + S1 + ch + K256[j] + w[j]) >>> 0;
      const S0 = ror(a, 2) ^ ror(a, 13) ^ ror(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [(h0 >>> 24) & 0xff, (h0 >>> 16) & 0xff];
}

// Unified Shard Key (PR07): identical to PG cluster_db_plugin.db02_shard_for_actor.
export function computeShardForActor(actorId, shardCount = DEFAULT_SHARD_COUNT) {
  if (typeof actorId !== 'string' || !UUID_RE.test(actorId)) throw err('SHARD_KEY_INVALID');
  if (!Number.isInteger(shardCount) || shardCount < 1 || shardCount > 4096) throw err('SHARD_KEY_INVALID');
  const [b0, b1] = sha256FirstTwoBytes('db02.account:' + actorId.toLowerCase());
  const bucket = b0 * 256 + b1;
  return Math.floor((bucket * shardCount) / 65536);
}

// Discover configured DB02 physical nodes from deployment bindings (PR09).
export function discoverDb02Nodes(env) {
  const nodes = new Map();
  const primary = bootstrapRegistry(env).find(e => e.id === 'DB02');
  const primaryId = primary ? expectedIdentity(env, primary) : null;
  if (primary?.configuration === 'configured' && primaryId) {
    nodes.set('DB02-01', {
      nodeId: 'DB02-01',
      instanceId: primaryId,
      binding: primary.binding,
      connection: env[primary.binding],
      role: 'control-shard',
    });
  }
  for (const key of Object.keys(env || {})) {
    const match = /^DATABASE_URL_3_NODE_([0-9]{2})$/.exec(key);
    if (!match) continue;
    const nodeId = `DB02-${match[1]}`;
    const def = candidateDefinition(nodeId);
    const cfg = def ? candidateConfiguration(env, def) : null;
    if (!cfg) continue;
    nodes.set(nodeId, {
      nodeId,
      instanceId: cfg.id,
      binding: def.binding,
      connection: cfg.connection,
      role: 'shard',
    });
  }
  return nodes;
}

function defaultTopologySqlLoader(connection, instanceId, createClient = neon) {
  return async (signal) => {
    const rows = await createClient(connection).query(
      'SELECT cluster_db_plugin.db02_topology_snapshot($1::uuid) AS value',
      [instanceId],
      { fetchOptions: { signal } },
    );
    if (rows?.length !== 1 || !rows[0]?.value) throw err('DB02_TOPOLOGY_INVALID');
    return rows[0].value;
  };
}

function normalizeSnapshot(raw, configuredNodes, fetchedAt) {
  const shardCount = Number.isInteger(raw?.shardCount) ? raw.shardCount : DEFAULT_SHARD_COUNT;
  const routeVersion = String(raw?.routeVersion ?? '1');
  const nodesById = new Map();
  for (const n of raw?.nodes || []) {
    const cfg = configuredNodes.get(n.nodeId);
    nodesById.set(n.nodeId, {
      ...n,
      connection: cfg?.connection ?? null,
      configured: Boolean(cfg),
    });
  }
  for (const [nodeId, cfg] of configuredNodes) {
    if (!nodesById.has(nodeId)) {
      nodesById.set(nodeId, {
        nodeId,
        instanceId: cfg.instanceId,
        binding: cfg.binding,
        role: cfg.role,
        lifecycle: 'ACTIVE',
        healthStatus: 'unknown',
        capacityWeight: 100,
        maxShards: 256,
        connection: cfg.connection,
        configured: true,
      });
    }
  }
  const shardsById = new Map();
  for (const s of raw?.shards || []) {
    shardsById.set(Number(s.shardId), {
      shardId: Number(s.shardId),
      hashLower: Number(s.hashLower),
      hashUpper: Number(s.hashUpper),
      ownerNode: s.ownerNode,
      authorityEpoch: String(s.authorityEpoch ?? '1'),
      migrationState: s.migrationState || 'STEADY',
      targetNode: s.targetNode || null,
      migrationId: s.migrationId || null,
      writeFenced: s.writeFenced === true,
    });
  }
  return {
    routeVersion,
    shardCount,
    nodesById,
    shardsById,
    migrations: Array.isArray(raw?.migrations) ? raw.migrations : [],
    fetchedAt,
  };
}

function bootstrapSingleNodeTopology(configuredNodes, fetchedAt) {
  const primary = configuredNodes.get('DB02-01');
  if (!primary) return null;
  const nodesById = new Map([[primary.nodeId, {
    nodeId: primary.nodeId,
    instanceId: primary.instanceId,
    binding: primary.binding,
    role: 'control-shard',
    lifecycle: 'ACTIVE',
    healthStatus: 'unknown',
    capacityWeight: 100,
    maxShards: 256,
    connection: primary.connection,
    configured: true,
  }]]);
  const shardsById = new Map();
  const step = 65536 / DEFAULT_SHARD_COUNT;
  for (let s = 0; s < DEFAULT_SHARD_COUNT; s++) {
    shardsById.set(s, {
      shardId: s,
      hashLower: s * step,
      hashUpper: (s + 1) * step,
      ownerNode: 'DB02-01',
      authorityEpoch: '1',
      migrationState: 'STEADY',
      targetNode: null,
      migrationId: null,
      writeFenced: false,
    });
  }
  return {
    routeVersion: '1',
    shardCount: DEFAULT_SHARD_COUNT,
    nodesById,
    shardsById,
    migrations: [],
    fetchedAt,
    bootstrapFallback: true,
  };
}

function extractErrorCode(error) {
  if (error?.code === 'P0001' && typeof error.message === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.message)) {
    return error.message;
  }
  if (typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)) return error.code;
  return 'DB02_NODE_UNAVAILABLE';
}

export function createDb02ShardRouter(env, {
  topologyLoader,
  nodeClientFactory = neon,
  ttlMs = 30_000,
  now = Date.now,
  onTelemetry,
} = {}) {
  let cache = null;
  let inflight = null;
  let controlPlaneDegraded = false;
  let lastRefreshError = null;
  const stats = {
    cacheHits: 0,
    cacheMisses: 0,
    invalidations: 0,
    staleRejections: 0,
    fencedRejections: 0,
    controlPlaneFallbacks: 0,
    requests: 0,
    failures: 0,
  };
  const shardStats = new Map();
  const samples = [];

  const pushSample = (sample) => {
    samples.push(sample);
    while (samples.length > PROBE_SAFETY.maxSamples) samples.shift();
    try { onTelemetry?.(sample); } catch { /* telemetry never breaks routing */ }
  };

  const recordShard = (shardId, nodeId, ok, latencyMs) => {
    stats.requests++;
    if (!ok) stats.failures++;
    const cur = shardStats.get(shardId) || { shardId, nodeId, requests: 0, failures: 0, latencyMs: 0 };
    cur.nodeId = nodeId;
    cur.requests++;
    if (!ok) cur.failures++;
    cur.latencyMs = cur.requests === 1 ? latencyMs : Math.round(cur.latencyMs * 0.75 + latencyMs * 0.25);
    shardStats.set(shardId, cur);
    const totalLookups = stats.cacheHits + stats.cacheMisses;
    const cacheHitRate = totalLookups > 0 ? stats.cacheHits / totalLookups : 1;
    pushSample({
      at: now(),
      node: nodeId,
      shardId,
      routeCacheHitRate: cacheHitRate,
      shardLoad: cur.latencyMs,
      traffic: 1,
      syncLag: 0,
      failures: ok ? 0 : 1,
    });
  };

  const configuredNodes = () => discoverDb02Nodes(env);

  async function loadTopology({ force = false, signal } = {}) {
    const t = now();
    if (!force && cache && t - cache.fetchedAt < ttlMs) {
      stats.cacheHits++;
      return cache;
    }
    stats.cacheMisses++;
    if (inflight) return inflight;
    const nodes = configuredNodes();
    const primary = nodes.get('DB02-01');
    const loader = topologyLoader
      ? (sig) => topologyLoader(sig, nodes)
      : primary
        ? defaultTopologySqlLoader(primary.connection, primary.instanceId, nodeClientFactory)
        : null;
    if (!loader) {
      if (cache) {
        controlPlaneDegraded = true;
        stats.controlPlaneFallbacks++;
        return cache;
      }
      throw err('DB02_CONTROL_UNAVAILABLE');
    }
    inflight = (async () => {
      try {
        const raw = await loader(signal);
        cache = normalizeSnapshot(raw, nodes, now());
        controlPlaneDegraded = false;
        lastRefreshError = null;
        return cache;
      } catch (e) {
        lastRefreshError = extractErrorCode(e);
        // Control/data plane isolation (PR28): keep serving with valid cached authority.
        if (cache) {
          controlPlaneDegraded = true;
          stats.controlPlaneFallbacks++;
          return cache;
        }
        // Single-node bootstrap fallback ONLY when no secondary DB02 nodes are configured.
        if (nodes.size === 1 && nodes.has('DB02-01')) {
          controlPlaneDegraded = true;
          stats.controlPlaneFallbacks++;
          cache = bootstrapSingleNodeTopology(nodes, now());
          return cache;
        }
        throw err('DB02_CONTROL_UNAVAILABLE', { cause: e });
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  function invalidate(reason = 'manual') {
    if (cache) cache.fetchedAt = 0;
    stats.invalidations++;
    pushSample({
      at: now(),
      node: 'DB02-01',
      shardId: -1,
      routeCacheHitRate: (stats.cacheHits + stats.cacheMisses) > 0 ? stats.cacheHits / (stats.cacheHits + stats.cacheMisses) : 1,
      shardLoad: 0,
      traffic: 0,
      syncLag: 0,
      failures: 0,
      reason,
    });
  }

  function routeFromTopology(topo, actorId) {
    const shardId = computeShardForActor(actorId, topo.shardCount);
    const shard = topo.shardsById.get(shardId);
    if (!shard) throw err('SHARD_NOT_FOUND');
    const node = topo.nodesById.get(shard.ownerNode);
    if (!node || !node.connection) throw err('DB02_NODE_UNAVAILABLE');
    return {
      shardId,
      nodeId: node.nodeId,
      instanceId: node.instanceId,
      connection: node.connection,
      authorityEpoch: shard.authorityEpoch,
      routeVersion: topo.routeVersion,
      migrationState: shard.migrationState,
      writeFenced: shard.writeFenced,
      controlPlaneDegraded,
    };
  }

  async function resolveActor(actorId, { force = false, signal } = {}) {
    const topo = await loadTopology({ force, signal });
    return routeFromTopology(topo, actorId);
  }

  async function groupActors(actorIds, { force = false, signal } = {}) {
    const topo = await loadTopology({ force, signal });
    const byNode = new Map();
    const seen = new Set();
    for (const raw of actorIds || []) {
      if (typeof raw !== 'string' || !UUID_RE.test(raw)) continue;
      const actorId = raw.toLowerCase();
      if (seen.has(actorId)) continue;
      seen.add(actorId);
      const route = routeFromTopology(topo, actorId);
      let nodeGroup = byNode.get(route.nodeId);
      if (!nodeGroup) {
        nodeGroup = {
          nodeId: route.nodeId,
          instanceId: route.instanceId,
          connection: route.connection,
          shardsMap: new Map(),
        };
        byNode.set(route.nodeId, nodeGroup);
      }
      let shardGroup = nodeGroup.shardsMap.get(route.shardId);
      if (!shardGroup) {
        shardGroup = {
          shardId: route.shardId,
          authorityEpoch: route.authorityEpoch,
          writeFenced: route.writeFenced,
          actorIds: [],
        };
        nodeGroup.shardsMap.set(route.shardId, shardGroup);
      }
      shardGroup.actorIds.push(actorId);
    }
    return [...byNode.values()].map(({ shardsMap, ...rest }) => ({
      ...rest,
      shards: [...shardsMap.values()],
    }));
  }

  // Executes a single-actor operation pinned to its authoritative shard node.
  // When write=true and the client supports transactions, sets transaction-local
  // cluster_db02.expected_epoch so stale authority writes are rejected inside PG.
  async function executeForActor(actorId, fn, {
    write = false,
    idempotent = false,
    signal,
    allowRetry = true,
  } = {}) {
    const runAttempt = async (forceRefresh) => {
      const route = await resolveActor(actorId, { force: forceRefresh, signal });
      if (write && route.writeFenced) {
        stats.fencedRejections++;
        throw err('SHARD_WRITE_FENCED', { shardId: route.shardId, nodeId: route.nodeId });
      }
      const started = now();
      try {
        const result = await fn(route, {
          setEpochSql: write ? { text: "SELECT set_config('cluster_db02.expected_epoch',$1,true)", params: [route.authorityEpoch] } : null,
          client: nodeClientFactory(route.connection),
        });
        recordShard(route.shardId, route.nodeId, true, Math.max(0, now() - started));
        return result;
      } catch (e) {
        const code = extractErrorCode(e);
        recordShard(route.shardId, route.nodeId, false, Math.max(0, now() - started));
        if (code === 'SHARD_AUTHORITY_STALE') stats.staleRejections++;
        if (code === 'SHARD_WRITE_FENCED') stats.fencedRejections++;
        throw Object.assign(e, { shardCode: code });
      }
    };

    try {
      return await runAttempt(false);
    } catch (e) {
      const code = e?.shardCode || extractErrorCode(e);
      if (allowRetry && STALE_ERRORS.has(code) && (!write || idempotent || code === 'SHARD_WRITE_FENCED' || code === 'SHARD_AUTHORITY_STALE' || code === 'SHARD_NOT_OWNED')) {
        invalidate(code);
        return runAttempt(true);
      }
      throw e;
    }
  }

  async function executeGrouped(actorIds, fn, { signal } = {}) {
    const groups = await groupActors(actorIds, { signal });
    const results = await Promise.allSettled(groups.map(group => fn(group, signal)));
    return groups.map((group, idx) => ({
      nodeId: group.nodeId,
      shards: group.shards,
      ...(results[idx].status === 'fulfilled'
        ? { ok: true, value: results[idx].value }
        : { ok: false, errorCode: extractErrorCode(results[idx].reason) }),
    }));
  }

  async function executeAcrossNodes(fn, { nodeIds = null, signal } = {}) {
    const topo = await loadTopology({ signal });
    const targets = [...topo.nodesById.values()].filter(n =>
      n.lifecycle !== 'REMOVED' && n.connection && (!nodeIds || nodeIds.includes(n.nodeId)),
    );
    const settled = await Promise.allSettled(targets.map(n => fn(n, signal)));
    return targets.map((node, i) => ({
      nodeId: node.nodeId,
      ...(settled[i].status === 'fulfilled'
        ? { ok: true, value: settled[i].value }
        : { ok: false, errorCode: extractErrorCode(settled[i].reason) }),
    }));
  }

  function snapshot() {
    const totalLookups = stats.cacheHits + stats.cacheMisses;
    return {
      routeVersion: cache?.routeVersion ?? '0',
      shardCount: cache?.shardCount ?? DEFAULT_SHARD_COUNT,
      controlPlaneDegraded,
      lastRefreshError,
      nodes: cache ? [...cache.nodesById.values()].map(({ connection, ...pub }) => pub) : [],
      shards: cache ? [...cache.shardsById.values()] : [],
      migrations: cache?.migrations ?? [],
      routeMetrics: {
        ...stats,
        cacheHitRate: totalLookups > 0 ? stats.cacheHits / totalLookups : 1,
        shardStats: [...shardStats.values()],
      },
    };
  }

  return Object.freeze({
    computeShardForActor,
    loadTopology,
    invalidate,
    resolveActor,
    groupActors,
    executeForActor,
    executeGrouped,
    executeAcrossNodes,
    snapshot,
    metrics: () => snapshot().routeMetrics,
    samples: () => samples.slice(),
    recordSyncLag(nodeId, shardId, lagEvents) {
      pushSample({
        at: now(),
        node: nodeId,
        shardId,
        routeCacheHitRate: (stats.cacheHits + stats.cacheMisses) > 0 ? stats.cacheHits / (stats.cacheHits + stats.cacheMisses) : 1,
        shardLoad: 0,
        traffic: 0,
        syncLag: Math.max(0, Number(lagEvents) || 0),
        failures: 0,
      });
    },
  });
}
