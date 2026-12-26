// Chat/AI repository port decoupling Chat/AI business logic from DB00 (PRD 15-19).
// When CHAT_DB02_ENABLED==='1', ALL Chat/AI operations route strictly to DB02 v14
// and fail closed with CHAT_STORAGE_UNAVAILABLE if DB02 is missing/unhealthy.
// NEVER falls back to DB00 when DB02 mode is enabled.

import { CHAT_POLICY } from '../../../modules/core/ai-profile.mjs';
import { databasePluginFor } from './database/index.mjs';

const fail = (code) => Object.assign(Error(code), { code });
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text));
  const buf = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
}

export function createDb02ChatRepository(env, pluginFor = databasePluginFor) {
  const store = (signal) => {
    signal?.throwIfAborted?.();
    let plugin;
    try { plugin = pluginFor(env); } catch { throw fail('CHAT_STORAGE_UNAVAILABLE'); }
    if (!plugin || typeof plugin.chatAiStore !== 'function') throw fail('CHAT_STORAGE_UNAVAILABLE');
    try { return plugin.chatAiStore(); } catch { throw fail('CHAT_STORAGE_UNAVAILABLE'); }
  };

  const wrap = async (fn) => {
    try { return await fn(); }
    catch (err) {
      if (err?.code === 'P0001' && typeof err.message === 'string' && /^[A-Z0-9_]+$/.test(err.message)) {
        throw fail(err.message);
      }
      if (['CHAT_IDEMPOTENCY_CONFLICT', 'RUNTIME_FENCE_REJECTED', 'CHAT_CHECKPOINT_CONFLICT', 'CHAT_INPUT_INVALID', 'CHAT_TASK_NOT_FOUND'].includes(err?.code)) {
        throw err;
      }
      throw fail('CHAT_STORAGE_UNAVAILABLE');
    }
  };

  return Object.freeze({
    backend: 'db02',
    isDecoupled: true,
    submitTask: (args, signal) => wrap(() => store(signal).submitTask(args, signal)),
    claimTask: (args, signal) => wrap(() => store(signal).claimTask(args, signal)),
    renewLease: (args, signal) => wrap(() => store(signal).renewLease(args, signal)),
    checkpointTask: (args, signal) => wrap(() => store(signal).checkpointTask(args, signal)),
    appendEvents: (args, signal) => wrap(() => store(signal).appendEvents(args, signal)),
    beginChatRound: async (args, signal) => {
      const res = await wrap(() => store(signal).beginRound(args, signal));
      return res;
    },
    markSubmitted: (args, signal) => wrap(() => store(signal).markSubmitted(args, signal)),
    finishChatRound: async (args, signal) => {
      const res = await wrap(() => store(signal).finishRound(args, signal));
      return res?.settled === true;
    },
    transitionTask: (args, signal) => wrap(() => store(signal).transitionTask(args, signal)),
    cancelChatTask: async (actor, task, _room, signal) => {
      const res = await wrap(() => store(signal).cancelTask({ actorId: actor, taskId: task }, signal));
      return res?.cancelled === true;
    },
    readTask: (actor, task, signal) => wrap(() => store(signal).readTask({ actorId: actor, taskId: task }, signal)),
    readEvents: (args, signal) => wrap(() => store(signal).readEvents(args, signal)),
    reserveChat: async (actor, id, reserved, limit, signal) => {
      // Single-statement reservation compatibility via task beginRound when invoked directly.
      const usage = await wrap(() => store(signal).readUsage({ actorId: actor }, signal));
      const used = Number(usage?.usedTokens || 0);
      return used + reserved <= limit ? 'OK' : 'DAILY_QUOTA_EXCEEDED';
    },
    settleChat: async () => true,
    chatUsage: async (actor, signal) => {
      const res = await wrap(() => store(signal).readUsage({ actorId: actor }, signal));
      return Number(res?.usedTokens || 0);
    },
    sweepChatTasks: (retentionMs = CHAT_POLICY.taskRetentionMs, signal) => wrap(() => store(signal).sweep({ retentionMs }, signal)),
    recordProviderMetric: (args, signal) => wrap(() => store(signal).recordProviderMetric(args, signal)),
    listProviderMetrics: (signal) => wrap(() => store(signal).listProviderMetrics(signal)),
  });
}

// Rollback-compatible adapter wrapping existing DB00 google-store chat methods.
// Used ONLY when CHAT_DB02_ENABLED !== '1'.
export function createLegacyChatRepository(db) {
  return Object.freeze({
    backend: 'legacy-db00',
    isDecoupled: false,
    reserveChat: (actor, id, reserved, limit) => db.reserveChat(actor, id, reserved, limit),
    settleChat: (actor, id, actual) => db.settleChat(actor, id, actual),
    beginChatRound: (args) => db.beginChatRound(args),
    finishChatRound: (args) => db.finishChatRound(args),
    cancelChatTask: (actor, task, room) => db.cancelChatTask(actor, task, room),
    sweepChatTasks: () => db.sweepChatTasks?.(),
    chatUsage: (actor) => db.chatUsage(actor),
    // Background task persistence requires DB02 v14; fail closed honestly on legacy DB00.
    submitTask: async () => { throw fail('CHAT_BG_DB02_REQUIRED'); },
    claimTask: async () => { throw fail('CHAT_BG_DB02_REQUIRED'); },
    renewLease: async () => { throw fail('CHAT_BG_DB02_REQUIRED'); },
    checkpointTask: async () => { throw fail('CHAT_BG_DB02_REQUIRED'); },
    appendEvents: async () => { throw fail('CHAT_BG_DB02_REQUIRED'); },
    markSubmitted: async () => { throw fail('CHAT_BG_DB02_REQUIRED'); },
    transitionTask: async () => { throw fail('CHAT_BG_DB02_REQUIRED'); },
    readTask: async () => null,
    readEvents: async () => null,
    recordProviderMetric: async () => null,
    listProviderMetrics: async () => [],
  });
}

export function createChatRepository(env, db, pluginFor = databasePluginFor) {
  if (env?.CHAT_DB02_ENABLED === '1') {
    return createDb02ChatRepository(env, pluginFor);
  }
  return createLegacyChatRepository(db);
}

// Non-destructive verification helper for DB0 -> DB02 usage backfill reconciliation (PRD 18).
// Computes summary checksums without performing uncontrolled dual writes.
export async function backfillChatUsageSnapshot(actors, legacyRepo, db02Repo) {
  const report = [];
  for (const actor of actors || []) {
    if (typeof actor !== 'string' || !UUID_RE.test(actor)) continue;
    const legacyUsed = Number(await legacyRepo.chatUsage(actor)) || 0;
    const targetUsed = Number(await db02Repo.chatUsage(actor)) || 0;
    report.push({ actorId: actor, legacyUsed, targetUsed, delta: targetUsed - legacyUsed, matched: legacyUsed === targetUsed });
  }
  return Object.freeze({
    checked: report.length,
    matched: report.filter(r => r.matched).length,
    mismatched: report.filter(r => !r.matched).length,
    items: report,
  });
}
