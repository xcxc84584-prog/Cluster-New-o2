import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  ATTO_PER_USD,
  PRICING_STATUS,
  parseRateToAttoPerToken,
  attoToExactUsdString,
  resolveModelRate,
  meterUsageRecord,
  serializeMetering,
  aggregateMeteredUsage,
} from '../../modules/core/metering-engine.mjs';
import {
  USD_UNITS,
  usdCandidates,
  bestUsdCompact,
  formatAdaptiveMeter,
  bestCompact,
  compactCandidates,
} from '../../modules/core/compact-number.mjs';
import { OFFICIAL_MODEL_RATES_DOCUMENT, OFFICIAL_RATE_SEED_VERSION } from '../src/plugins/model-rates-seed.mjs';
import { usageInvoiceRows } from '../../modules/chat/usage-ledger.mjs';
import { provisionDatabase } from '../scripts/database-plugin-migrate.mjs';

const require = createRequire(import.meta.url);
const pgUrl = process.env.O2_TEST_PG_URL;

test('parseRateToAttoPerToken and attoToExactUsdString maintain exact BigInt precision', () => {
  assert.equal(parseRateToAttoPerToken('0'), 0n);
  assert.equal(parseRateToAttoPerToken('1'), 1_000_000_000_000n);
  assert.equal(parseRateToAttoPerToken('0.000000000001'), 1n);
  assert.equal(parseRateToAttoPerToken('2.50'), 2_500_000_000_000n);
  assert.equal(parseRateToAttoPerToken('-1'), null);
  assert.equal(attoToExactUsdString(0n), '0');
  assert.equal(attoToExactUsdString(1n), '0.000000000000000001');
  assert.equal(attoToExactUsdString(ATTO_PER_USD * 2n + 160_000_000_000_000_000n), '2.16');
  assert.equal(attoToExactUsdString(45_600_000_000_000n), '0.0000456');
});

test('OpenAI cache_included_in_input=true never double-bills cached tokens', () => {
  const m = meterUsageRecord({
    provider: 'openai',
    modelId: 'gpt-4o',
    usage: { input_tokens: 1000, output_tokens: 100, cached_tokens: 400 },
    requestedAt: '2026-12-28T12:00:00Z',
    rateTable: OFFICIAL_MODEL_RATES_DOCUMENT,
  });
  assert.equal(m.pricingStatus, PRICING_STATUS.PRICED);
  assert.equal(m.cacheIncludedInInput, true);
  // 600 uncached input * $2.50/1M + 400 cached * $1.25/1M + 100 output * $10/1M
  const expectedIn = 600n * parseRateToAttoPerToken('2.5');
  const expectedCache = 400n * parseRateToAttoPerToken('1.25');
  const expectedOut = 100n * parseRateToAttoPerToken('10');
  assert.equal(m.inputAtto, expectedIn);
  assert.equal(m.cachedAtto, expectedCache);
  assert.equal(m.outputAtto, expectedOut);
  assert.equal(m.totalAtto, expectedIn + expectedCache + expectedOut);
});

test('Anthropic cache_included_in_input=false treats cache read and write as additive', () => {
  const sample = OFFICIAL_MODEL_RATES_DOCUMENT.rates.find(r => r.provider === 'anthropic');
  assert.ok(sample, 'expected verified anthropic model in seed');
  assert.equal(sample.special_rules?.cache_included_in_input, false);
  const m = meterUsageRecord({
    provider: 'anthropic',
    modelId: sample.model,
    usage: { input_tokens: 1000, output_tokens: 200, cached_tokens: 500, cache_write_tokens: 300 },
    requestedAt: '2026-12-28T12:00:00Z',
    rateTable: OFFICIAL_MODEL_RATES_DOCUMENT,
  });
  assert.equal(m.pricingStatus, PRICING_STATUS.PRICED);
  assert.equal(m.cacheIncludedInInput, false);
  const expectedIn = 1000n * parseRateToAttoPerToken(sample.input);
  const expectedOut = 200n * parseRateToAttoPerToken(sample.output);
  const expectedCache = sample.cached_input !== null ? 500n * parseRateToAttoPerToken(sample.cached_input) : 0n;
  const expectedWrite = sample.cache_write !== null ? 300n * parseRateToAttoPerToken(sample.cache_write) : 0n;
  assert.equal(m.inputAtto, expectedIn);
  assert.equal(m.outputAtto, expectedOut);
  if (sample.cached_input !== null) assert.equal(m.cachedAtto, expectedCache);
  if (sample.cache_write !== null) assert.equal(m.cacheWriteAtto, expectedWrite);
});

test('Google Gemini scheduled change, DeepSeek off-peak UTC, and xAI Grok long-context rules apply accurately', () => {
  const gBefore = resolveModelRate({
    provider: 'google',
    modelId: 'gemini-3.8-flash',
    requestedAt: '2026-12-31T23:59:59Z',
    rateTable: OFFICIAL_MODEL_RATES_DOCUMENT,
  });
  const gAfter = resolveModelRate({
    provider: 'google',
    modelId: 'gemini-3.8-flash',
    requestedAt: '2027-01-01T00:00:00Z',
    rateTable: OFFICIAL_MODEL_RATES_DOCUMENT,
  });
  assert.ok(gBefore && gAfter);
  assert.equal(gBefore.appliedRule, 'standard');
  assert.equal(gAfter.appliedRule, 'scheduled_change');
  assert.notEqual(gBefore.attoPerToken.input, gAfter.attoPerToken.input);

  const dsEntry = OFFICIAL_MODEL_RATES_DOCUMENT.rates.find(r => r.provider === 'deepseek' && r.special_rules?.off_peak);
  assert.ok(dsEntry, 'expected deepseek model with off_peak rule');
  // Monday 02:00 UTC = peak; Saturday 02:00 UTC = off-peak.
  const dsPeak = resolveModelRate({ provider: 'deepseek', modelId: dsEntry.model, requestedAt: '2026-12-28T02:00:00Z', rateTable: OFFICIAL_MODEL_RATES_DOCUMENT });
  const dsOff = resolveModelRate({ provider: 'deepseek', modelId: dsEntry.model, requestedAt: '2027-01-02T02:00:00Z', rateTable: OFFICIAL_MODEL_RATES_DOCUMENT });
  assert.equal(dsPeak.appliedRule, 'standard');
  assert.equal(dsOff.appliedRule, 'off_peak');
  assert.ok(dsOff.attoPerToken.input < dsPeak.attoPerToken.input);

  const grokEntry = OFFICIAL_MODEL_RATES_DOCUMENT.rates.find(r => r.provider === 'xai' && r.long_context);
  assert.ok(grokEntry, 'expected xai grok model with long_context rule');
  const thr = grokEntry.long_context.threshold_tokens;
  const gShort = resolveModelRate({ provider: 'xai', modelId: grokEntry.model, promptTokens: BigInt(thr - 1), rateTable: OFFICIAL_MODEL_RATES_DOCUMENT });
  const gLong = resolveModelRate({ provider: 'xai', modelId: grokEntry.model, promptTokens: BigInt(thr + 1), rateTable: OFFICIAL_MODEL_RATES_DOCUMENT });
  assert.equal(gShort.appliedRule, 'standard');
  assert.equal(gLong.appliedRule, 'long_context');
  assert.ok(gLong.attoPerToken.input > gShort.attoPerToken.input);
});

test('PRICED, PARTIAL, UNPRICED, explicit zero-rate, and hybrid aggregation never double-count cached tokens', () => {
  const rateTable = {
    currency: 'USD',
    unit_tokens: 1000000,
    revision: '9',
    effectiveAt: '2026-12-01T00:00:00Z',
    rates: [
      { model: 'priced-model', input: '1', output: '2', cached_input: '0.5' },
      { model: 'partial-model', input: '1', output: '2', cached_input: null },
      { model: 'zero-model', input: '0', output: '0', cached_input: '0' },
    ],
  };

  // Explicit zero rate is PRICED (0 USD), never UNPRICED.
  const z = meterUsageRecord({ modelId: 'zero-model', usage: { input_tokens: 500, output_tokens: 100, cached_tokens: 50 }, rateTable });
  assert.equal(z.pricingStatus, PRICING_STATUS.PRICED);
  assert.equal(z.totalAtto, 0n);

  // Missing model is UNPRICED (null USD), never $0.
  const u = meterUsageRecord({ modelId: 'unknown-xyz', usage: { input_tokens: 1000, output_tokens: 280, cached_tokens: 320 }, rateTable });
  assert.equal(u.pricingStatus, PRICING_STATUS.UNPRICED);
  assert.equal(u.totalAtto, null);
  assert.equal(u.unpricedInputTokens, 1000n);
  assert.equal(u.unpricedOutputTokens, 280n);
  assert.equal(u.unpricedCachedTokens, 320n);
  assert.equal(u.unpricedTotalTokens, 1280n);

  // Partial model with cached rate null tracks unpriced cached tokens once.
  const p = meterUsageRecord({ modelId: 'partial-model', usage: { input_tokens: 1000, output_tokens: 200, cached_tokens: 400 }, rateTable });
  assert.equal(p.pricingStatus, PRICING_STATUS.PARTIAL);
  assert.equal(p.cachedAtto, null);
  assert.equal(p.unpricedCachedTokens, 400n);
  assert.equal(p.unpricedTotalTokens, 400n);

  // Hybrid aggregate of priced + unpriced + partial never double-counts cached tokens.
  const priced = meterUsageRecord({ modelId: 'priced-model', usage: { input_tokens: 2000, output_tokens: 500, cached_tokens: 0 }, rateTable });
  const agg = aggregateMeteredUsage([priced, u, p]);
  assert.equal(agg.input.pricingStatus, PRICING_STATUS.PARTIAL);
  assert.equal(agg.input.unpricedTokens, 1400n); // 1000 unpriced input + 400 partial unpriced cached (NOT 1320+400!)
  assert.equal(agg.output.unpricedTokens, 280n);
  assert.equal(agg.cached.unpricedTokens, 720n); // 320 unpriced + 400 partial
  assert.equal(agg.total.unpricedTokens, 1680n); // 1280 unpriced total + 400 partial cached
  assert.equal(agg.total.attoUsd, priced.totalAtto + p.totalAtto);

  // Serialized historical receipt stays immutable when rateTable changes later.
  const receipt = serializeMetering(priced);
  const changedTable = { ...rateTable, revision: '10', rates: [{ model: 'priced-model', input: '999', output: '999', cached_input: '999' }] };
  const aggHist = aggregateMeteredUsage([['2026-12-28T00:00:00.000Z', 'priced-model', 2000, 500, 0, receipt]], { rateTable: changedTable });
  assert.equal(aggHist.total.attoUsd, priced.totalAtto);

  // CSV invoice includes full-precision USD columns when metering metadata is present.
  const csv = usageInvoiceRows([['2026-12-28T00:00:00.000Z', 'priced-model', 2000, 500, 0, receipt]], [], { unrecorded: 'Not recorded' });
  assert.match(csv[0], /Metering Status,Rate Revision,Input USD,Output USD,Cached USD,Total USD,Unmetered Token/);
  assert.match(csv[1], /PRICED,9,/);
});

test('compact-number adaptive USD formatting selects optimal units, tie-breaks, no font shrink, and layout rules', () => {
  assert.equal(USD_UNITS.length, 9);
  assert.equal(USD_UNITS[0].unit, 'pico USD');
  assert.equal(USD_UNITS[8].unit, 'trillion USD');

  // Legacy token compact API preserved.
  assert.deepEqual(bestCompact(10039, 'en', () => true), { number: '10,039', unit: '', error: 0n, level: 0 });
  assert.ok(compactCandidates(10039, 'en').length > 0);

  // Zero and tiny positive (< 0.005 pico USD -> '<0.01 pico USD', never '0 USD').
  assert.equal(bestUsdCompact(0n, 'en').text, '0 USD');
  assert.equal(bestUsdCompact(1n, 'en').text, '<0.01 pico USD');
  assert.equal(bestUsdCompact(4_999n, 'en').text, '<0.01 pico USD');
  assert.notEqual(bestUsdCompact(1n, 'en').text, '0 USD');

  // Clean unit bounds and tie-breaks.
  assert.equal(bestUsdCompact(2_160_000_000_000_000_000n, 'en').text, '2.16 USD');
  assert.equal(bestUsdCompact(45_600_000_000_000n, 'en').text, '45.6 micro USD');
  assert.equal(bestUsdCompact(1_000n * ATTO_PER_USD, 'en').text, '1,000 USD');
  assert.equal(bestUsdCompact(500_000_000_000_000_000n, 'en').text, '0.5 USD');
  assert.equal(bestUsdCompact(45_600_000_000_000_000n, 'en').text, '45.6 milli USD');
  assert.equal(bestUsdCompact(12_000_000_000_000n * ATTO_PER_USD, 'en', c => c.text.length <= 16).text, '12 trillion USD');

  // Card 2-line exception: hybrid renders 2 lines; pure renders 1 line.
  const cardHybrid = formatAdaptiveMeter({
    mode: 'USD',
    attoUsd: 45_600_000_000_000n,
    unpricedTokens: 1280n,
    rawTokens: 2000n,
    pricingStatus: 'PARTIAL',
    locale: 'en',
    layout: 'card-two-line',
  });
  assert.equal(cardHybrid.lines.length, 2);
  assert.equal(cardHybrid.lines[0].text, '45.6 micro USD');
  assert.equal(cardHybrid.lines[1].text, '+ 1,280 Token');
  assert.equal(cardHybrid.fullText, '0.0000456 USD + 1,280 Token');

  const cardPureUsd = formatAdaptiveMeter({
    mode: 'USD',
    attoUsd: 45_600_000_000_000n,
    unpricedTokens: 0n,
    rawTokens: 1000n,
    pricingStatus: 'PRICED',
    locale: 'en',
    layout: 'card-two-line',
  });
  assert.equal(cardPureUsd.lines.length, 1);
  assert.equal(cardPureUsd.text, '45.6 micro USD');

  const cardPureTok = formatAdaptiveMeter({
    mode: 'USD',
    attoUsd: null,
    unpricedTokens: 1280n,
    rawTokens: 1280n,
    pricingStatus: 'UNPRICED',
    locale: 'en',
    layout: 'card-two-line',
  });
  assert.equal(cardPureTok.lines.length, 1);
  assert.equal(cardPureTok.text, '1,280 Token');

  // Single-line hybrid truncates cleanly to '45.6 micro USD +...' when narrow.
  const narrowSingle = formatAdaptiveMeter({
    mode: 'USD',
    attoUsd: 45_600_000_000_000n,
    unpricedTokens: 1280n,
    rawTokens: 2000n,
    pricingStatus: 'PARTIAL',
    locale: 'en',
    maxWidth: 19,
    measure: txt => txt.length,
    layout: 'single-line',
  });
  assert.equal(narrowSingle.lines.length, 1);
  assert.equal(narrowSingle.text, '45.6 micro USD +...');
  assert.equal(narrowSingle.truncated, true);
  assert.equal(narrowSingle.fullText, '0.0000456 USD + 1,280 Token');

  // Full candidate list never contains scientific notation or >2 decimals.
  for (const c of usdCandidates(123_456_789_012_345n, 'en')) {
    assert.ok(!c.text.includes('e+') && !c.text.includes('e-'), c.text);
    const dec = c.number.split('.')[1];
    assert.ok(!dec || dec.length <= 2, c.text);
  }
});

test('PG16 migration 020 seeds official rates idempotently and never overwrites custom admin rates', { skip: !pgUrl }, async () => {
  const { Client } = require('pg');
  const dbName = 'o2_meter_' + crypto.randomUUID().slice(0, 8);
  const ownerName = 'o2_own_' + crypto.randomUUID().slice(0, 8);
  const roleName = 'o2_wrk_' + crypto.randomUUID().slice(0, 8);
  const admin = new Client({ connectionString: pgUrl });
  await admin.connect();
  const ownerUrl = new URL(pgUrl); ownerUrl.pathname = '/' + dbName;
  const db02Id = crypto.randomUUID();
  let owner;
  try {
    await admin.query(`CREATE ROLE "${ownerName}" LOGIN NOSUPERUSER NOBYPASSRLS`);
    await admin.query(`CREATE ROLE "${roleName}" LOGIN NOSUPERUSER NOBYPASSRLS`);
    await admin.query(`CREATE DATABASE "${dbName}" OWNER "${ownerName}"`);
    const pwd = new URL(pgUrl).password || 'ci-fixture-only';
    await admin.query(`ALTER ROLE "${ownerName}" PASSWORD '${pwd.replace(/'/g, "''")}'`);
    await admin.query(`ALTER ROLE "${roleName}" PASSWORD '${pwd.replace(/'/g, "''")}'`);
    owner = new Client({ connectionString: (() => { const u = new URL(ownerUrl.toString()); u.username = ownerName; u.password = pwd; return u.toString(); })() });
    await owner.connect();

    const plan = { cluster: 'DB02', node: 'DB02-01', instance: db02Id, database: dbName, owner: ownerName, role: roleName, budget: 30000 };
    assert.equal((await provisionDatabase(owner, plan)).version, 21);
    // Re-running migration stays at version 20 and does not duplicate seed revision 1.
    assert.equal((await provisionDatabase(owner, plan)).version, 21);

    const rev1 = (await owner.query("SELECT cluster_db_plugin.chat_admin_system($1,'rates','{}'::jsonb) AS v", [db02Id])).rows[0].v;
    assert.equal(String(rev1.revision), '1');
    assert.equal(rev1.seedVersion, OFFICIAL_RATE_SEED_VERSION);
    assert.equal(rev1.rates.length, OFFICIAL_MODEL_RATES_DOCUMENT.rates.length);

    // Admin writes custom revision 2; re-running provisionDatabase MUST preserve revision 2.
    const customDoc = {
      currency: 'USD',
      unit_tokens: 1000000,
      rates: [{ model: 'custom/internal-v1', input: '1.25', output: '5.00', cached_input: '0.25', provider: 'custom' }],
    };
    const writeRes = (await owner.query(
      "SELECT cluster_db_plugin.chat_admin_system($1,'rates-write',$2::jsonb) AS v",
      [db02Id, JSON.stringify({ actionId: crypto.randomUUID(), revision: '1', rates: customDoc.rates })]
    )).rows[0].v;
    assert.equal(String(writeRes.revision), '2');

    assert.equal((await provisionDatabase(owner, plan)).version, 21);
    const current = (await owner.query("SELECT cluster_db_plugin.chat_admin_system($1,'rates','{}'::jsonb) AS v", [db02Id])).rows[0].v;
    assert.equal(String(current.revision), '2');
    assert.equal(current.rates[0].model, 'custom/internal-v1');

    // History and rates-at return both revision 1 and revision 2.
    const hist = (await owner.query("SELECT cluster_db_plugin.chat_admin_system($1,'rates-history','{}'::jsonb) AS v", [db02Id])).rows[0].v;
    assert.equal(hist.versions.length, 2);
    const past = (await owner.query("SELECT cluster_db_plugin.chat_admin_system($1,'rates-at',$2::jsonb) AS v", [db02Id, JSON.stringify({ at: '2026-12-28T00:00:00Z' })])).rows[0].v;
    assert.equal(String(past.revision), '1');
  } finally {
    await owner?.end().catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`).catch(() => {});
    await admin.query(`DROP ROLE IF EXISTS "${roleName}"`).catch(() => {});
    await admin.query(`DROP ROLE IF EXISTS "${ownerName}"`).catch(() => {});
    await admin.end().catch(() => {});
  }
});

test('never reprice a missing revision, future snapshot or another provider',()=>{
 const rateTable={revision:'10',effectiveAt:'2026-12-28T00:00:00Z',rates:[{provider:'openai',model:'shared',input:'1',output:'2'}]};
 const base={provider:'openai',modelId:'shared',requestedAt:'2026-12-29T00:00:00Z',rateTable};
 assert.equal(resolveModelRate({...base,rateRevision:'9'}),null);
 assert.equal(resolveModelRate({...base,requestedAt:'2026-12-27T00:00:00Z'}),null);
 assert.equal(resolveModelRate({...base,provider:'custom'}),null);
 assert.equal(resolveModelRate({...base,rateHistory:[{...rateTable,revision:'9'}]}).revision,'10');
 const old={...rateTable,revision:'9',effectiveAt:'2026-12-25T00:00:00Z'};
 assert.equal(resolveModelRate({...base,requestedAt:'2026-12-27T00:00:00Z',rateHistory:[old]}).revision,'9');
 const agg=aggregateMeteredUsage([['2026-12-27T00:00:00Z','shared',5,2,1]],{rateTable});
 assert.equal(agg.total.attoUsd,null);
 assert.equal(agg.total.unpricedTokens,7n);
});

test('additive cache read and write usage survives receipt aggregation',()=>{
 const rateTable={revision:'2',rates:[{model:'fixture',provider:'anthropic',input:'1',output:'2',cached_input:'0.1',cache_write:'2',special_rules:{cache_included_in_input:false}}]};
 const m=meterUsageRecord({provider:'anthropic',modelId:'fixture',rateTable,usage:{input_tokens:5,output_tokens:2,cache_read_input_tokens:3,cache_creation_input_tokens:4}});
 const agg=aggregateMeteredUsage([['2026-12-28T00:00:00Z','fixture',5,2,3,serializeMetering(m)]]);
 const csv=usageInvoiceRows([['2026-12-28T00:00:00Z','fixture',5,2,3,serializeMetering(m)]],[]);
 assert.match(csv[1],/,4,0.000008$/);
 assert.equal(agg.total.rawTokens,14n);
 assert.equal(agg.cached.attoUsd,8300000000000n);
 assert.equal(agg.total.attoUsd,17300000000000n);
});
