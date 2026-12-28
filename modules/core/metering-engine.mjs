// Unified exact decimal metering engine mAPI (PR36-PR40).
// Pure ESM (zero dependencies); runs identically in Cloudflare Worker and Browser.
// Uses exact BigInt attodollars (10^-18 USD) so USD/1M-token rates with up to
// 12 decimal places have ZERO floating-point drift and ZERO rounding error per token.

export const ATTO_PER_USD = 1_000_000_000_000_000_000n; // 10^18
export const PRICING_STATUS = Object.freeze({
  PRICED: 'PRICED',
  PARTIAL: 'PARTIAL',
  UNPRICED: 'UNPRICED',
});

const DECIMAL_RE = /^(?:0|[1-9]\d{0,8})(?:\.(\d{1,12}))?$/;
const SAFE_INT = (v) => (typeof v === 'bigint' ? (v >= 0n ? v : null) : Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : null);

// Convert a decimal USD-per-1M-tokens string (up to 12 fraction digits) into
// exact BigInt attodollars per 1 token: rate * 10^18 / 10^6 = rate * 10^12.
export function parseRateToAttoPerToken(decimalStr) {
  if (decimalStr === null || decimalStr === undefined || decimalStr === '') return null;
  const text = typeof decimalStr === 'number' ? String(decimalStr) : String(decimalStr).trim();
  const match = DECIMAL_RE.exec(text);
  if (!match) return null;
  const [intPart, fracPart = ''] = text.split('.');
  const scaled = intPart + fracPart.padEnd(12, '0');
  return BigInt(scaled);
}

// Convert BigInt attodollars into an exact decimal USD string (no scientific notation).
export function attoToExactUsdString(atto) {
  if (atto === null || atto === undefined) return null;
  const value = typeof atto === 'bigint' ? atto : BigInt(String(atto));
  if (value === 0n) return '0';
  const neg = value < 0n;
  const abs = neg ? -value : value;
  const whole = abs / ATTO_PER_USD;
  const frac = (abs % ATTO_PER_USD).toString().padStart(18, '0').replace(/0+$/, '');
  return (neg ? '-' : '') + whole.toString() + (frac ? '.' + frac : '');
}

// DeepSeek peak hours: 01:00-04:00 and 06:00-10:00 UTC, Mon-Fri.
function isDeepSeekPeakUtc(tsMs) {
  const d = new Date(tsMs);
  const day = d.getUTCDay(); // 0=Sun, 6=Sat
  if (day === 0 || day === 6) return false;
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  return (mins >= 60 && mins < 240) || (mins >= 360 && mins < 600);
}

function selectRateSnapshot({ requestedAt, rateTable, rateHistory, rateRevision }) {
  const list = Array.isArray(rateHistory) ? [...rateHistory] : [];
  if (rateTable) list.unshift(rateTable);
  const pinned = rateRevision != null && String(rateRevision) !== '';
  if (requestedAt == null) return pinned
    ? list.find(s => String(s?.revision) === String(rateRevision)) ?? null
    : list[0] ?? null;
  const time = Date.parse(requestedAt);
  if (!Number.isFinite(time)) return null;
  let best = null, latest = -Infinity;
  for (const snapshot of list) {
    if (pinned && String(snapshot?.revision) !== String(rateRevision)) continue;
    const at = Date.parse(snapshot?.effectiveAt);
    if (!Number.isFinite(at) || at > time || at < latest) continue;
    if (at === latest && BigInt(snapshot.revision ?? 0) <= BigInt(best.revision ?? 0)) continue;
    best = snapshot;
    latest = at;
  }
  return best;
}

function matchRateEntry(rows, provider, modelId) {
  if (!Array.isArray(rows) || !modelId) return null;
  const normModel = String(modelId).trim();
  const normProv = provider ? String(provider).trim().toLowerCase() : null;
  if (normProv) {
    const qualified = rows.find(r => r?.model === `${normProv}/${normModel}`);
    if (qualified) return qualified;
    const providerExact = rows.find(r => r?.model === normModel && (!r.provider || r.provider.toLowerCase() === normProv));
    return providerExact ?? null;
  }
  const matches = rows.filter(r => r?.model === normModel);
  return matches.length === 1 ? matches[0] : null;
}

export function resolveModelRate({
  provider = null,
  modelId = null,
  requestedAt = null,
  promptTokens = 0n,
  rateTable = null,
  rateHistory = null,
  rateRevision = null,
} = {}) {
  const snapshot = selectRateSnapshot({ requestedAt, rateTable, rateHistory, rateRevision });
  if (!snapshot) return null;
  const entry = matchRateEntry(snapshot.rates, provider, modelId);
  if (!entry) return null;

  const reqMs = requestedAt ? Date.parse(requestedAt) : NaN;
  if (entry.effective_at && Number.isFinite(reqMs) && !(Date.parse(entry.effective_at) <= reqMs)) return null;
  let input = entry.input;
  let output = entry.output;
  let cachedInput = entry.cached_input ?? null;
  let cacheWrite = entry.cache_write ?? null;
  let appliedRule = 'standard';

  const scheduled = entry.special_rules?.scheduled_change;
  if (scheduled && Number.isFinite(reqMs) && Number.isFinite(Date.parse(scheduled.effective_at)) && reqMs >= Date.parse(scheduled.effective_at)) {
    if (scheduled.input !== undefined) input = scheduled.input;
    if (scheduled.output !== undefined) output = scheduled.output;
    if (scheduled.cached_input !== undefined) cachedInput = scheduled.cached_input;
    if (scheduled.cache_write !== undefined) cacheWrite = scheduled.cache_write;
    appliedRule = 'scheduled_change';
  }

  const offPeak = entry.special_rules?.off_peak;
  if (offPeak && Number.isFinite(reqMs) && !isDeepSeekPeakUtc(reqMs)) {
    if (offPeak.input !== undefined) input = offPeak.input;
    if (offPeak.output !== undefined) output = offPeak.output;
    if (offPeak.cached_input !== undefined) cachedInput = offPeak.cached_input;
    appliedRule = 'off_peak';
  }

  const promptBig = typeof promptTokens === 'bigint' ? promptTokens : BigInt(Math.max(0, Number(promptTokens) || 0));
  const lc = entry.long_context;
  if (lc && Number.isSafeInteger(lc.threshold_tokens)) {
    const thr = BigInt(lc.threshold_tokens);
    if (lc.inclusive ? promptBig >= thr : promptBig > thr) {
      input = lc.input;
      output = lc.output;
      cachedInput = lc.cached_input ?? null;
      if (lc.cache_write !== undefined) cacheWrite = lc.cache_write;
      appliedRule = 'long_context';
    }
  }

  const cacheIncludedInInput = entry.special_rules?.cache_included_in_input !== false;
  return {
    revision: snapshot.revision != null ? String(snapshot.revision) : null,
    effectiveAt: snapshot.effectiveAt ?? entry.effective_at ?? null,
    provider: entry.provider ?? provider ?? 'unknown',
    model: entry.model,
    source: entry.source ?? snapshot.source ?? null,
    appliedRule,
    cacheIncludedInInput,
    rates: {
      input: input ?? null,
      output: output ?? null,
      cached_input: cachedInput,
      cache_write: cacheWrite,
    },
    attoPerToken: {
      input: parseRateToAttoPerToken(input),
      output: parseRateToAttoPerToken(output),
      cached_input: parseRateToAttoPerToken(cachedInput),
      cache_write: parseRateToAttoPerToken(cacheWrite),
    },
  };
}

// Compute exact USD costs and explicit pricing status for one usage record.
// Never treats missing rates as $0; preserves confirmed raw unpriced tokens.
export function meterUsageRecord({
  provider = null,
  modelId = null,
  usage = null,
  requestedAt = null,
  rateTable = null,
  rateHistory = null,
  rateRevision = null,
  cacheIncludedInInput = undefined,
} = {}) {
  const inputTokens = SAFE_INT(usage?.input_tokens ?? usage?.prompt_tokens ?? usage?.input);
  const outputTokens = SAFE_INT(usage?.output_tokens ?? usage?.completion_tokens ?? usage?.output);
  const cachedTokens = SAFE_INT(usage?.cached_tokens ?? usage?.cache_read_input_tokens ?? usage?.input_tokens_details?.cached_tokens ?? usage?.prompt_tokens_details?.cached_tokens ?? usage?.cached);
  const cacheWriteTokens = SAFE_INT(usage?.cache_write_tokens ?? usage?.cache_creation_input_tokens ?? usage?.cacheWrite);
  const reasoningTokens = SAFE_INT(usage?.reasoning_tokens ?? usage?.output_tokens_details?.reasoning_tokens);

  const safeIn = inputTokens ?? 0n;
  const safeOut = outputTokens ?? 0n;
  const safeCached = cachedTokens ?? 0n;
  const safeWrite = cacheWriteTokens ?? 0n;

  // Determine total prompt tokens for long-context threshold checks.
  const preliminaryTotalPrompt = safeIn + safeCached + safeWrite;
  const rate = resolveModelRate({
    provider,
    modelId,
    requestedAt,
    promptTokens: cacheIncludedInInput === false ? preliminaryTotalPrompt : safeIn,
    rateTable,
    rateHistory,
    rateRevision,
  });
  const cacheIncluded = cacheIncludedInInput !== undefined
    ? cacheIncludedInInput
    : (rate ? rate.cacheIncludedInInput : String(provider || '').toLowerCase() !== 'anthropic');

  const promptForThreshold = cacheIncluded ? safeIn : (safeIn + safeCached + safeWrite);
  const resolved = rate && promptForThreshold !== (cacheIncludedInInput === false ? preliminaryTotalPrompt : safeIn)
    ? resolveModelRate({ provider, modelId, requestedAt, promptTokens: promptForThreshold, rateTable, rateHistory, rateRevision })
    : rate;

  // Prevent double-billing cached input tokens when provider reports cached_tokens inside input_tokens.
  const billableCached = cacheIncluded ? (safeCached <= safeIn ? safeCached : safeIn) : safeCached;
  const normalInputTokens = cacheIncluded ? (safeIn - billableCached) : safeIn;
  const totalTokens = SAFE_INT(usage?.total_tokens) ?? (cacheIncluded ? safeIn + safeOut : safeIn + safeCached + safeWrite + safeOut);

  if (!resolved || resolved.attoPerToken.input === null || resolved.attoPerToken.output === null) {
    return {
      pricingStatus: PRICING_STATUS.UNPRICED,
      provider: provider || 'unknown',
      modelId: modelId || 'unknown',
      rateRevision: resolved?.revision ?? null,
      rateEffectiveAt: resolved?.effectiveAt ?? null,
      appliedRule: resolved?.appliedRule ?? null,
      inputTokens: inputTokens,
      outputTokens: outputTokens,
      cachedTokens: cachedTokens,
      cacheWriteTokens: cacheWriteTokens,
      reasoningTokens,
      totalTokens,
      inputAtto: null,
      outputAtto: null,
      cachedAtto: null,
      cacheWriteAtto: null,
      specialAtto: 0n,
      totalAtto: null,
      unpricedInputTokens: inputTokens ?? 0n,
      unpricedOutputTokens: outputTokens ?? 0n,
      unpricedCachedTokens: cachedTokens ?? 0n,
      unpricedCacheWriteTokens: cacheWriteTokens ?? 0n,
      unpricedTotalTokens: totalTokens,
      cacheIncludedInInput: cacheIncluded,
    };
  }

  const rIn = resolved.attoPerToken.input;
  const rOut = resolved.attoPerToken.output;
  const rCache = resolved.attoPerToken.cached_input;
  const rWrite = resolved.attoPerToken.cache_write;

  let unpricedInputTokens = 0n;
  let unpricedCachedTokens = 0n;
  let unpricedCacheWriteTokens = 0n;
  let partial = false;

  const inputAtto = normalInputTokens * rIn;
  const outputAtto = safeOut * rOut;

  let cachedAtto = 0n;
  if (billableCached > 0n) {
    if (rCache === null) {
      cachedAtto = null;
      unpricedCachedTokens = billableCached;
      partial = true;
    } else {
      cachedAtto = billableCached * rCache;
    }
  }

  let cacheWriteAtto = 0n;
  if (safeWrite > 0n) {
    if (rWrite === null) {
      cacheWriteAtto = null;
      unpricedCacheWriteTokens = safeWrite;
      partial = true;
    } else {
      cacheWriteAtto = safeWrite * rWrite;
    }
  }

  const totalAtto = inputAtto + outputAtto + (cachedAtto ?? 0n) + (cacheWriteAtto ?? 0n);
  const unpricedTotalTokens = unpricedInputTokens + unpricedCachedTokens + unpricedCacheWriteTokens;
  const pricingStatus = partial ? PRICING_STATUS.PARTIAL : PRICING_STATUS.PRICED;

  return {
    pricingStatus,
    provider: resolved.provider,
    modelId: resolved.model,
    rateRevision: resolved.revision,
    rateEffectiveAt: resolved.effectiveAt,
    appliedRule: resolved.appliedRule,
    inputTokens,
    outputTokens,
    cachedTokens,
    cacheWriteTokens,
    reasoningTokens,
    totalTokens,
    inputAtto,
    outputAtto,
    cachedAtto,
    cacheWriteAtto,
    specialAtto: 0n,
    totalAtto,
    unpricedInputTokens,
    unpricedOutputTokens: 0n,
    unpricedCachedTokens,
    unpricedCacheWriteTokens,
    unpricedTotalTokens,
    cacheIncludedInInput: cacheIncluded,
  };
}

// JSON-safe serialization for SSE events, IndexedDB ledger tuples, and DB02 bills.
export function serializeMetering(m) {
  if (!m) return null;
  const str = (v) => (v === null || v === undefined ? null : String(v));
  return {
    pricingStatus: m.pricingStatus,
    provider: m.provider,
    modelId: m.modelId,
    rateRevision: m.rateRevision,
    rateEffectiveAt: m.rateEffectiveAt,
    appliedRule: m.appliedRule ?? null,
    cacheIncludedInInput: m.cacheIncludedInInput !== false,
    totalTokens: str(m.totalTokens),
    cacheWrite: m.cacheWriteTokens == null ? null : Number(m.cacheWriteTokens),
    inputAtto: str(m.inputAtto),
    outputAtto: str(m.outputAtto),
    cachedAtto: str(m.cachedAtto),
    cacheWriteAtto: str(m.cacheWriteAtto),
    totalAtto: str(m.totalAtto),
    unpricedInputTokens: str(m.unpricedInputTokens ?? 0n),
    unpricedOutputTokens: str(m.unpricedOutputTokens ?? 0n),
    unpricedCachedTokens: str(m.unpricedCachedTokens ?? 0n),
    unpricedCacheWriteTokens: str(m.unpricedCacheWriteTokens ?? 0n),
    unpricedTotalTokens: str(m.unpricedTotalTokens ?? 0n),
    inputCostUsd: attoToExactUsdString(m.inputAtto),
    outputCostUsd: attoToExactUsdString(m.outputAtto),
    cachedCostUsd: attoToExactUsdString(m.cachedAtto),
    cacheWriteCostUsd: attoToExactUsdString(m.cacheWriteAtto),
    totalCostUsd: attoToExactUsdString(m.totalAtto),
  };
}

function parseBig(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'bigint') return v;
  return /^-?\d+$/.test(String(v)) ? BigInt(String(v)) : null;
}

// Aggregates pre-bound historical receipts OR locally metered records (PR39/PR40).
// Never double-counts cached tokens inside unpriced total tokens.
export function aggregateMeteredUsage(records = [], { rateTable = null, rateHistory = null } = {}) {
  const mkBucket = () => ({ attoSum: 0n, hasPriced: false, unpricedTokens: 0n, rawTokens: 0n, hasUnpriced: false });
  const input = mkBucket();
  const output = mkBucket();
  const cached = mkBucket();
  const total = mkBucket();
  let cacheKnown = true;

  for (const rec of records) {
    if (!rec) continue;
    // Support tuple [iso, model, inTok, outTok, cachedTok, meta?] or object record.
    let m;
    if (Array.isArray(rec)) {
      const [requestedAt, modelId, inTok, outTok, cachedTok, meta] = rec;
      if (cachedTok == null) cacheKnown = false;
      if (meta && meta.pricingStatus && (meta.totalAtto !== undefined || meta.pricingStatus === PRICING_STATUS.UNPRICED)) {
        const cachedBig = cachedTok != null ? BigInt(cachedTok) : 0n;
        const inBig = BigInt(inTok ?? 0);
        const outBig = BigInt(outTok ?? 0);
        m = {
          pricingStatus: meta.pricingStatus,
          inputTokens: inBig,
          outputTokens: outBig,
          cachedTokens: cachedTok != null ? cachedBig : null,
          totalTokens: BigInt(meta.totalTokens ?? (inBig + outBig)),
          inputAtto: parseBig(meta.inputAtto),
          outputAtto: parseBig(meta.outputAtto),
          cachedAtto: parseBig(meta.cachedAtto),
          cacheWriteAtto: parseBig(meta.cacheWriteAtto),
          unpricedCacheWriteTokens: parseBig(meta.unpricedCacheWriteTokens) ?? 0n,
          totalAtto: parseBig(meta.totalAtto),
          unpricedInputTokens: parseBig(meta.unpricedInputTokens) ?? 0n,
          unpricedOutputTokens: parseBig(meta.unpricedOutputTokens) ?? 0n,
          unpricedCachedTokens: parseBig(meta.unpricedCachedTokens) ?? 0n,
          unpricedTotalTokens: parseBig(meta.unpricedTotalTokens) ?? 0n,
        };
      } else {
        m = meterUsageRecord({
          provider: meta?.provider ?? null,
          modelId,
          usage: { input_tokens: inTok, output_tokens: outTok, cached_tokens: cachedTok, cache_write_tokens: meta?.cacheWrite ?? null },
          requestedAt,
          rateTable,
          rateHistory,
          rateRevision: meta?.rateRevision ?? null,
        });
      }
    } else if (rec.pricingStatus) {
      if (rec.cachedTokens == null) cacheKnown = false;
      m = rec;
    } else {
      if (rec.usage?.cached_tokens == null && rec.cachedTokens == null) cacheKnown = false;
      m = meterUsageRecord({ ...rec, rateTable, rateHistory });
    }

    const addPart = (b, atto, rawTok, unpricedTok) => {
      if (rawTok !== null && rawTok !== undefined) b.rawTokens += BigInt(rawTok);
      if (atto !== null && atto !== undefined) {
        b.attoSum += BigInt(atto);
        b.hasPriced = true;
      }
      const u = unpricedTok !== null && unpricedTok !== undefined ? BigInt(unpricedTok) : 0n;
      if (u > 0n) {
        b.unpricedTokens += u;
        b.hasUnpriced = true;
      }
    };

    const inCostCombined = m.inputAtto !== null ? (BigInt(m.inputAtto) + (m.cachedAtto !== null ? BigInt(m.cachedAtto) : 0n)) : null;
    const partialCacheUnpriced = m.pricingStatus === PRICING_STATUS.PARTIAL && m.cachedAtto === null ? (m.unpricedCachedTokens ?? 0n) : 0n;
    addPart(input, inCostCombined, m.inputTokens, BigInt(m.unpricedInputTokens ?? 0n) + BigInt(partialCacheUnpriced));
    addPart(output, m.outputAtto, m.outputTokens, m.unpricedOutputTokens);
    const cacheCost = m.cachedAtto == null && (m.cacheWriteAtto == null || BigInt(m.cacheWriteAtto) === 0n)
      ? null : BigInt(m.cachedAtto ?? 0n) + BigInt(m.cacheWriteAtto ?? 0n);
    addPart(cached, cacheCost, m.cachedTokens, BigInt(m.unpricedCachedTokens ?? 0n) + BigInt(m.unpricedCacheWriteTokens ?? 0n));
    addPart(total, m.totalAtto, m.totalTokens, m.unpricedTotalTokens);
  }

  const finalize = (b) => ({
    attoUsd: b.hasPriced ? b.attoSum : null,
    unpricedTokens: b.unpricedTokens,
    rawTokens: b.rawTokens,
    pricingStatus: b.hasPriced && !b.hasUnpriced
      ? PRICING_STATUS.PRICED
      : b.hasPriced && b.hasUnpriced
        ? PRICING_STATUS.PARTIAL
        : PRICING_STATUS.UNPRICED,
  });

  return {
    input: finalize(input),
    output: finalize(output),
    cached: finalize(cached),
    total: finalize(total),
    cacheKnown,
  };
}
