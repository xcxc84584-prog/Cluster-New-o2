// Runtime Provider sAPI (PRD 25, 33, 39).
// Upper Chat/AI modules depend ONLY on this standardized contract — never directly
// on Cloudflare SDK, Durable Objects bindings, Workflows, or Google Cloud Run HTTP.

import { SUBMISSION_STATES } from '../../../modules/chat/ai-error-contract.mjs';
import { providerEvidenceFor } from '../observations.mjs';

export function createCloudflareAgentsRuntimeAdapter(env = {}) {
  const binding = env.CHAT_TASK_AGENT || null;
  const enabled = env.CHAT_CLOUDFLARE_AGENT_ENABLED === '1' && Boolean(binding?.idFromName && binding?.get);
  const capabilities = Object.freeze({
    durableExecution: true,
    hibernatingWebSocket: true,
    alarmScheduling: true,
    maxAlarmWallTimeMs: 15 * 60 * 1000,
    configured: enabled,
  });

  return Object.freeze({
    id: 'cloudflare-agents',
    kind: 'primary',
    capabilities: () => capabilities,
    async health() {
      return { status: enabled ? 'HEALTHY' : 'UNCONFIGURED', runtimeId: 'cloudflare-agents' };
    },
    async dispatch({ actorId, taskId, roomId, signal }) {
      if (!enabled) throw Object.assign(Error('RUNTIME_UNAVAILABLE'), { code: 'RUNTIME_UNAVAILABLE' });
      const stub = binding.get(binding.idFromName(`${actorId}:${taskId}`));
      return providerEvidenceFor(env).observe('cloudflare.agents_runtime','passive',signal,async()=>{
        const res = await stub.fetch('https://chat-task-agent.internal/dispatch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ actorId, taskId, roomId }),
          signal,
        });
        if (!res.ok) throw Object.assign(Error('RUNTIME_UNAVAILABLE'), { code: 'RUNTIME_UNAVAILABLE', status: res.status });
        const result=await res.json();
        if(result?.accepted!==true||result.taskId!==taskId)throw Object.assign(Error('RUNTIME_DISPATCH_UNVERIFIED'),{code:'RUNTIME_DISPATCH_UNVERIFIED'});
        return result;
      });
    },
    async cancel({ actorId, taskId, signal }) {
      if (!enabled) return { ok: false, code: 'RUNTIME_UNAVAILABLE' };
      const stub = binding.get(binding.idFromName(`${actorId}:${taskId}`));
      const res = await stub.fetch('https://chat-task-agent.internal/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actorId, taskId }),
        signal,
      });
      return res.json().catch(() => ({ ok: res.ok }));
    },
  });
}

export function createGoogleCloudRunRuntimeAdapter(env = {}, { fetcher = globalThis.fetch } = {}) {
  const rawUrl = typeof env.CHAT_GCP_RUNTIME_URL === 'string' ? env.CHAT_GCP_RUNTIME_URL.trim().replace(/\/+$/, '') : '';
  let validOrigin = false;
  try {
    if (rawUrl) {
      const u = new URL(rawUrl);
      validOrigin = u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash;
    }
  } catch { validOrigin = false; }
  const enabled = validOrigin && Boolean(env.CHAT_GCP_RUNTIME_TOKEN);
  const capabilities = Object.freeze({
    durableExecution: true,
    independentControlPlane: true,
    maxHttpTimeoutMs: 60 * 60 * 1000,
    configured: enabled,
  });

  const authHeaders = () => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${env.CHAT_GCP_RUNTIME_TOKEN}`,
  });

  return Object.freeze({
    id: 'google-cloud-run',
    kind: 'standby',
    capabilities: () => capabilities,
    async health(signal) {
      if (!enabled) return { status: 'UNCONFIGURED', runtimeId: 'google-cloud-run' };
      try {
        await providerEvidenceFor(env).observe('google.cloud_run_health','probe',signal,async()=>{
          const res = await fetcher(`${rawUrl}/health`, { method: 'GET', headers: authHeaders(), signal, redirect:'manual' });
          if(res.body)await res.body.cancel().catch(()=>{});
          if(!res.ok)throw Object.assign(Error('RUNTIME_HEALTH_REJECTED'),{status:res.status});
        });
        return { status: 'HEALTHY', runtimeId: 'google-cloud-run' };
      } catch(error) {
        return { status: error?.status?'DEGRADED':'UNAVAILABLE', runtimeId: 'google-cloud-run' };
      }
    },
    async dispatch({ actorId, taskId, roomId, signal }) {
      if (!enabled) throw Object.assign(Error('RUNTIME_UNAVAILABLE'), { code: 'RUNTIME_UNAVAILABLE' });
      return providerEvidenceFor(env).observe('google.cloud_run_runtime','passive',signal,async()=>{
        const res = await fetcher(`${rawUrl}/runtime/v1/dispatch`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ actorId, taskId, roomId }),
          signal,
        });
        if (!res.ok) throw Object.assign(Error('RUNTIME_UNAVAILABLE'), { code: 'RUNTIME_UNAVAILABLE', status: res.status });
        const result=await res.json();
        if(result?.accepted!==true||result.taskId!==taskId)throw Object.assign(Error('RUNTIME_DISPATCH_UNVERIFIED'),{code:'RUNTIME_DISPATCH_UNVERIFIED'});
        return result;
      });
    },
    async cancel({ actorId, taskId, signal }) {
      if (!enabled) return { ok: false, code: 'RUNTIME_UNAVAILABLE' };
      const res = await fetcher(`${rawUrl}/runtime/v1/cancel`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ actorId, taskId }),
        signal,
      });
      return res.json().catch(() => ({ ok: res.ok }));
    },
  });
}

// Lightweight inline fallback for local tests or explicit single-isolate execution.
export function createInlineRuntimeAdapter({ runTask = null } = {}) {
  return Object.freeze({
    id: 'inline-test',
    kind: 'primary',
    capabilities: () => Object.freeze({ durableExecution: false, configured: typeof runTask === 'function' }),
    async health() { return { status: typeof runTask === 'function' ? 'HEALTHY' : 'UNCONFIGURED', runtimeId: 'inline-test' }; },
    async dispatch(args) {
      if (typeof runTask !== 'function') throw Object.assign(Error('RUNTIME_UNAVAILABLE'), { code: 'RUNTIME_UNAVAILABLE' });
      return runTask(args);
    },
    async cancel() { return { ok: true }; },
  });
}

// Failover controller with error threshold, cooldown/anti-flap, and strict
// protection against blind replay of SUBMITTED/UNKNOWN paid model rounds.
export function createRuntimeFailoverController({
  primary,
  standby = null,
  errorThreshold = 2,
  cooldownMs = 30000,
  now = Date.now,
  onFailover = null,
} = {}) {
  let primaryErrors = 0;
  let lastSwitchAt = 0;
  let preferred = primary;

  return Object.freeze({
    currentRuntimeId: () => preferred?.id || null,
    async dispatch(task, { submissionState = SUBMISSION_STATES.NOT_SUBMITTED, activeRuntimeId = null, signal } = {}) {
      if(submissionState!==SUBMISSION_STATES.NOT_SUBMITTED)throw Object.assign(Error('FAILOVER_BLOCKED_UNKNOWN_OUTCOME'),{code:'FAILOVER_BLOCKED_UNKNOWN_OUTCOME'});
      // Never interrupt a healthy running standby task when primary recovers.
      if (activeRuntimeId && standby && activeRuntimeId === standby.id) {
        return { runtimeId: standby.id, result: await standby.dispatch({ ...task, signal }), switched: false };
      }
      const attemptTarget = preferred || primary;
      try {
        const result = await attemptTarget.dispatch({ ...task, signal });
        if (attemptTarget === primary) primaryErrors = 0;
        return { runtimeId: attemptTarget.id, result, switched: false };
      } catch (err) {
        if (attemptTarget === primary) primaryErrors++;
        // Safety gate: never blindly replay an already-submitted or unknown paid round.
        if (submissionState === SUBMISSION_STATES.SUBMITTED || submissionState === SUBMISSION_STATES.UNKNOWN) {
          throw Object.assign(Error('FAILOVER_BLOCKED_UNKNOWN_OUTCOME'), { code: 'FAILOVER_BLOCKED_UNKNOWN_OUTCOME', cause: err });
        }
        const canSwitch = Boolean(standby && standby.capabilities?.().configured !== false && attemptTarget === primary);
        const withinCooldown = lastSwitchAt > 0 && (now() - lastSwitchAt) < cooldownMs;
        if (!canSwitch || withinCooldown) {
          if (withinCooldown && canSwitch) {
            throw Object.assign(Error('FAILOVER_COOLDOWN_ACTIVE'), { code: 'FAILOVER_COOLDOWN_ACTIVE', cause: err });
          }
          throw err;
        }
        lastSwitchAt = now();
        if (primaryErrors >= Math.max(1, errorThreshold)) preferred = standby;
        const result = await standby.dispatch({ ...task, signal });
        if (typeof onFailover === 'function') {
          try { onFailover({ from: primary.id, to: standby.id, taskId: task.taskId, reason: err?.code || 'RUNTIME_UNAVAILABLE' }); } catch {}
        }
        return { runtimeId: standby.id, result, switched: true, failoverFrom: primary.id };
      }
    },
    markPrimaryHealthy() {
      // Switching preferred back affects ONLY new tasks; running standby tasks keep running.
      primaryErrors = 0;
      preferred = primary;
    },
  });
}
