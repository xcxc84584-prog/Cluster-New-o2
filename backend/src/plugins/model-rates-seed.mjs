// Verified official API model rates (USD per 1,000,000 tokens).
// Verified against official provider documentation on 2026-12-28.
// Never invent prices; missing models remain UNPRICED rather than $0.

export const OFFICIAL_RATE_SEED_VERSION = '2026-12-28-v1';
export const OFFICIAL_RATE_EFFECTIVE_AT = '2026-12-28T00:00:00Z';

const SRC = Object.freeze({
  openai: 'https://developers.openai.com/api/docs/pricing',
  anthropic: 'https://platform.claude.com/docs/en/about-claude/pricing',
  google: 'https://ai.google.dev/gemini-api/docs/pricing',
  deepseek: 'https://api-docs.deepseek.com/quick_start/pricing/',
  xai: 'https://docs.grok.com/developers/pricing',
});

const DS_PEAK = Object.freeze(['Mon-Fri 01:00-04:00', 'Mon-Fri 06:00-10:00']);

export const OFFICIAL_MODEL_RATES_SEED = Object.freeze([
  // OpenAI (13 models)
  { provider: 'openai', model: 'gpt-6.3-astra', input: '8', output: '40', cached_input: '0.4', cache_write: '10', effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.openai,
    long_context: { threshold_tokens: 272000, inclusive: false, input: '16', output: '60', cached_input: '0.8', cache_write: '20' },
    special_rules: { cache_write_12h: '20', long_cache_write_12h: '40' } },
  { provider: 'openai', model: 'gpt-6.2-sol', input: '2', output: '10', cached_input: '0.1', cache_write: '2.5', effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.openai,
    long_context: { threshold_tokens: 272000, inclusive: false, input: '4', output: '15', cached_input: '0.2', cache_write: '5' },
    special_rules: { cache_write_12h: '5', long_cache_write_12h: '10' } },
  { provider: 'openai', model: 'gpt-6.1-terra', input: '1', output: '5', cached_input: '0.05', cache_write: '1.25', effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.openai,
    long_context: { threshold_tokens: 272000, inclusive: false, input: '2', output: '7.5', cached_input: '0.1', cache_write: '2.5' },
    special_rules: { cache_write_12h: '2.5', long_cache_write_12h: '5' } },
  { provider: 'openai', model: 'gpt-6-luna', input: '0.1', output: '0.5', cached_input: '0.01', cache_write: '0.125', effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.openai,
    long_context: { threshold_tokens: 272000, inclusive: false, input: '0.2', output: '0.75', cached_input: '0.02', cache_write: '0.25' },
    special_rules: { cache_write_12h: '0.25', long_cache_write_12h: '0.5' } },
  { provider: 'openai', model: 'chat-latest', input: '5', output: '30', cached_input: '0.5', cache_write: null, effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.openai },
  { provider: 'openai', model: 'gpt-5', input: '1.25', output: '10', cached_input: '0.125', cache_write: null, effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.openai },
  { provider: 'openai', model: 'gpt-5-mini', input: '0.25', output: '2', cached_input: '0.025', cache_write: null, effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.openai },
  { provider: 'openai', model: 'gpt-4.1', input: '2', output: '8', cached_input: '0.5', cache_write: null, effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.openai },
  { provider: 'openai', model: 'gpt-4.1-mini', input: '0.4', output: '1.6', cached_input: '0.1', cache_write: null, effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.openai },
  { provider: 'openai', model: 'gpt-4o', input: '2.5', output: '10', cached_input: '1.25', cache_write: null, effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.openai },
  { provider: 'openai', model: 'gpt-4o-mini', input: '0.15', output: '0.6', cached_input: '0.075', cache_write: null, effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.openai },
  { provider: 'openai', model: 'gpt-image-2.6-sunburst', input: '5', output: '30', cached_input: '1.25', cache_write: null, effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.openai,
    special_rules: { image_input: '8', image_cached_input: '2', image_output: '30' } },
  { provider: 'openai', model: 'gpt-image-2.6-flare', input: '5', output: '30', cached_input: '1.25', cache_write: null, effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.openai,
    special_rules: { image_input: '8', image_cached_input: '2', image_output: '30' } },

  // Anthropic (10 models — cache tokens are additive, NOT included in input_tokens)
  { provider: 'anthropic', model: 'claude-fable-5-2', input: '8', output: '40', cached_input: '0.2', cache_write: '10', effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.anthropic,
    special_rules: { cache_write_1h: '16', cache_included_in_input: false } },
  { provider: 'anthropic', model: 'claude-opus-5-6', input: '4', output: '20', cached_input: '0.2', cache_write: '5', effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.anthropic,
    special_rules: { cache_write_1h: '8', cache_included_in_input: false } },
  { provider: 'anthropic', model: 'claude-opus-5-5', input: '4', output: '20', cached_input: '0.2', cache_write: '5', effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.anthropic,
    special_rules: { cache_write_1h: '8', cache_included_in_input: false } },
  { provider: 'anthropic', model: 'claude-sonnet-5-6', input: '2', output: '10', cached_input: '0.1', cache_write: '2.5', effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.anthropic,
    special_rules: { cache_write_1h: '4', cache_included_in_input: false } },
  { provider: 'anthropic', model: 'claude-sonnet-5-5', input: '2', output: '10', cached_input: '0.1', cache_write: '2.5', effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.anthropic,
    special_rules: { cache_write_1h: '4', cache_included_in_input: false } },
  { provider: 'anthropic', model: 'claude-sonnet-5', input: '2', output: '10', cached_input: '0.2', cache_write: '2.5', effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.anthropic,
    special_rules: { cache_write_1h: '4', cache_included_in_input: false } },
  { provider: 'anthropic', model: 'claude-haiku-5-5', input: '0.1', output: '0.5', cached_input: '0.01', cache_write: '0.125', effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.anthropic,
    long_context: { threshold_tokens: 100000, inclusive: false, input: '0.5', output: '2.5', cached_input: '0.05', cache_write: '0.625' },
    special_rules: { cache_write_1h: '0.2', long_cache_write_1h: '1', cache_included_in_input: false } },
  { provider: 'anthropic', model: 'claude-opus-4-6', input: '5', output: '25', cached_input: '0.5', cache_write: '6.25', effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.anthropic,
    special_rules: { cache_write_1h: '10', cache_included_in_input: false } },
  { provider: 'anthropic', model: 'claude-sonnet-4-6', input: '3', output: '15', cached_input: '0.3', cache_write: '3.75', effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.anthropic,
    special_rules: { cache_write_1h: '6', cache_included_in_input: false } },
  { provider: 'anthropic', model: 'claude-haiku-4-5-20251001', input: '1', output: '5', cached_input: '0.1', cache_write: '1.25', effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.anthropic,
    special_rules: { cache_write_1h: '2', cache_included_in_input: false } },

  // Google Gemini (6 models)
  { provider: 'google', model: 'gemini-4-carbon', input: '4', output: '20', cached_input: '0.2', cache_write: null, effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.google },
  { provider: 'google', model: 'gemini-4-neon', input: '3', output: '15', cached_input: '0.15', cache_write: null, effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.google },
  { provider: 'google', model: 'gemini-helium', input: '1.5', output: '7.5', cached_input: '0.075', cache_write: null, effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.google },
  { provider: 'google', model: 'gemini-4-hydrogen', input: '1.5', output: '7.5', cached_input: '0.075', cache_write: null, effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.google },
  { provider: 'google', model: 'gemini-3.8-flash', input: '0.75', output: '3.75', cached_input: '0.075', cache_write: null, effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.google,
    special_rules: { scheduled_change: { effective_at: '2027-01-01T00:00:00Z', input: '1.5', output: '7.5', cached_input: '0.15' } } },
  { provider: 'google', model: 'gemini-3.1-pro-preview', input: '2', output: '12', cached_input: '0.2', cache_write: null, effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.google,
    long_context: { threshold_tokens: 200000, inclusive: false, input: '4', output: '18', cached_input: null, cache_write: null } },

  // DeepSeek (2 models — peak/off-peak UTC windows)
  { provider: 'deepseek', model: 'deepseek-flash', input: '0.3', output: '1.2', cached_input: '0.006', cache_write: null, effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.deepseek,
    special_rules: { off_peak: { input: '0.15', output: '0.6', cached_input: '0.003', peak_utc_windows: DS_PEAK } } },
  { provider: 'deepseek', model: 'deepseek-v4-pro', input: '1.32', output: '3.96', cached_input: '0.044', cache_write: null, effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.deepseek,
    special_rules: { off_peak: { input: '0.66', output: '1.98', cached_input: '0.022', peak_utc_windows: DS_PEAK } } },

  // xAI / SpaceXSI Grok (4 models)
  { provider: 'xai', model: 'grok-4.7', input: '2', output: '6', cached_input: '0.5', cache_write: null, effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.xai,
    long_context: { threshold_tokens: 200000, inclusive: true, input: '4', output: '12', cached_input: '1', cache_write: null } },
  { provider: 'xai', model: 'grok-4.6', input: '2', output: '6', cached_input: '0.5', cache_write: null, effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.xai,
    long_context: { threshold_tokens: 200000, inclusive: true, input: '4', output: '12', cached_input: '1', cache_write: null } },
  { provider: 'xai', model: 'grok-4.5', input: '2', output: '6', cached_input: '0.3', cache_write: null, effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.xai,
    long_context: { threshold_tokens: 200000, inclusive: true, input: '4', output: '12', cached_input: '0.6', cache_write: null } },
  { provider: 'xai', model: 'grok-4.3', input: '1.25', output: '2.5', cached_input: '0.2', cache_write: null, effective_at: OFFICIAL_RATE_EFFECTIVE_AT, source: SRC.xai,
    long_context: { threshold_tokens: 200000, inclusive: true, input: '2.5', output: '5', cached_input: '0.4', cache_write: null } },
]);

export const OFFICIAL_MODEL_RATES_DOCUMENT = Object.freeze({
  currency: 'USD',
  unit_tokens: 1000000,
  revision: '0',
  seedVersion: OFFICIAL_RATE_SEED_VERSION,
  effectiveAt: OFFICIAL_RATE_EFFECTIVE_AT,
  source: 'official-seed',
  rates: OFFICIAL_MODEL_RATES_SEED,
});
