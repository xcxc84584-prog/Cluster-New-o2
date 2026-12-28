// Unified AI metering & effective profile limit calculation sAPI (PRD 24).
// Keeps L0-L7/INF hard ceilings intact, preserves null for unavailable fields,
// and never estimates pricing for web search calls.

import { CHAT_POLICY, resolveProfile } from '../../../modules/core/ai-profile.mjs';
import { meterUsageRecord, serializeMetering, aggregateMeteredUsage, resolveModelRate, PRICING_STATUS } from '../../../modules/core/metering-engine.mjs';

export { meterUsageRecord as meterAiUsage, serializeMetering, aggregateMeteredUsage, resolveModelRate, PRICING_STATUS };

const safeCount = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null);

export function resolveEffectiveTaskLimits({
  profileLevel = 'L0',
  providerOutputCap = null,
  accountRemaining = null,
  adminMaxActive = null,
  collabBudget = null,
} = {}) {
  const profile = resolveProfile(profileLevel);
  const base = profile.limits;
  const maxOutput = Number.isSafeInteger(providerOutputCap) && providerOutputCap > 0
    ? Math.min(base.outputTokens ?? CHAT_POLICY.unverifiedOutputCap, providerOutputCap)
    : Math.min(base.outputTokens ?? CHAT_POLICY.unverifiedOutputCap, CHAT_POLICY.unverifiedOutputCap);
  const effectiveOutput = Number.isSafeInteger(accountRemaining) && accountRemaining >= 0
    ? Math.min(maxOutput, accountRemaining)
    : maxOutput;
  const maxActiveTasks = Number.isSafeInteger(adminMaxActive) && adminMaxActive > 0
    ? Math.min(CHAT_POLICY.taskActivePerActor, adminMaxActive)
    : CHAT_POLICY.taskActivePerActor;
  const budgetCap = Number.isSafeInteger(collabBudget) && collabBudget >= 0
    ? collabBudget
    : null;
  return Object.freeze({
    profileLevel: profile.level,
    rounds: base.rounds,
    tools: base.tools,
    history: base.history,
    requestBytes: base.requestBytes,
    taskMs: base.taskMs,
    modelMs: base.modelMs,
    maxOutputTokens: Math.max(0, effectiveOutput),
    providerOutputCap: maxOutput,
    maxActiveTasks,
    collabBudget: budgetCap,
  });
}

export function extractExactUsage(rawUsage, responseBytes = 0) {
  if (!rawUsage || typeof rawUsage !== 'object') {
    return Object.freeze({
      input_tokens: null,
      output_tokens: null,
      cached_tokens: null,
      reasoning_tokens: null,
      total_tokens: null,
      response_bytes: safeCount(responseBytes) ?? 0,
      exact: false,
      consistent: false,
    });
  }
  const input_tokens = safeCount(rawUsage.input_tokens ?? rawUsage.prompt_tokens);
  const output_tokens = safeCount(rawUsage.output_tokens ?? rawUsage.completion_tokens);
  const cached_tokens = safeCount(rawUsage.input_tokens_details?.cached_tokens ?? rawUsage.prompt_tokens_details?.cached_tokens);
  const reasoning_tokens = safeCount(rawUsage.output_tokens_details?.reasoning_tokens ?? rawUsage.completion_tokens_details?.reasoning_tokens);
  const total_tokens = safeCount(rawUsage.total_tokens);
  const consistent = input_tokens !== null && output_tokens !== null && total_tokens !== null && total_tokens === input_tokens + output_tokens;
  return Object.freeze({
    input_tokens,
    output_tokens,
    cached_tokens,
    reasoning_tokens,
    total_tokens,
    response_bytes: safeCount(responseBytes) ?? 0,
    exact: consistent,
    consistent,
  });
}

export function computeReservationBudget({
  exactInputTokens,
  maxOutputTokens,
  remainingQuota = null,
  collabBudget = null,
} = {}) {
  if (!Number.isSafeInteger(exactInputTokens) || exactInputTokens < 0) {
    return { ok: false, code: 'MODEL_TOKEN_COUNT_UNAVAILABLE', reservedTokens: 0, outputLimit: 0, budgetSource: 'PROVIDER' };
  }
  let outputLimit = Number.isSafeInteger(maxOutputTokens) && maxOutputTokens > 0 ? maxOutputTokens : CHAT_POLICY.minOutputTokens;
  let budgetSource = 'PROFILE';
  let quotaBound = false;
  if (Number.isSafeInteger(remainingQuota)) {
    const avail = remainingQuota - exactInputTokens;
    if (avail < CHAT_POLICY.minOutputTokens) {
      return { ok: false, code: 'DAILY_QUOTA_EXCEEDED', reservedTokens: 0, outputLimit: 0, budgetSource: 'ACCOUNT' };
    }
    if (avail < outputLimit) {
      outputLimit = avail;
      budgetSource = 'ACCOUNT';
      quotaBound = true;
    }
  }
  if (Number.isSafeInteger(collabBudget)) {
    const avail = collabBudget - exactInputTokens;
    if (avail < CHAT_POLICY.minOutputTokens) {
      return { ok: false, code: 'COLLAB_BUDGET_EXCEEDED', reservedTokens: 0, outputLimit: 0, budgetSource: 'COLLAB' };
    }
    if (avail < outputLimit) {
      outputLimit = avail;
      budgetSource = 'COLLAB';
    }
  }
  return {
    ok: true,
    reservedTokens: exactInputTokens + outputLimit,
    outputLimit,
    budgetSource,
    quotaBound,
  };
}

export function validateSettledUsage({ usage, reservedTokens = 0, remainingQuota = null, collabBudget = null, isWeb = true } = {}) {
  if (!usage?.consistent) {
    return isWeb ? { ok: false, code: 'MODEL_USAGE_UNAVAILABLE', outcome: 'UNKNOWN_OUTCOME' } : { ok: true, actual: 0 };
  }
  const actual = isWeb ? usage.total_tokens : 0;
  if (isWeb && Number.isSafeInteger(remainingQuota) && actual > remainingQuota) {
    return { ok: false, code: 'DAILY_QUOTA_EXCEEDED', outcome: 'FAILED', actual };
  }
  if (Number.isSafeInteger(collabBudget) && usage.total_tokens > collabBudget) {
    return { ok: false, code: 'COLLAB_BUDGET_EXCEEDED', outcome: 'FAILED', actual };
  }
  if (isWeb && reservedTokens > 0 && actual > reservedTokens) {
    return { ok: false, code: 'MODEL_USAGE_MISMATCH', outcome: 'FAILED', actual };
  }
  return { ok: true, actual };
}

export function formatSearchUsageReceipt({ taskId, operationId, actorId, provider = 'openai', model = null, searchCount = 0, countSource = 'provider_reported', status = 'SUCCESS', errorCode = null, durationMs = 0 } = {}) {
  return Object.freeze({
    task_id: taskId || null,
    operation_id: operationId || null,
    actor_id: actorId || null,
    provider,
    model,
    search_count: safeCount(searchCount) ?? 0,
    count_source: countSource,
    status,
    error_code: errorCode,
    duration_ms: Math.max(0, Math.round(Number(durationMs) || 0)),
    billing_unit: 'search_call',
    cost_estimate: null,
  });
}
