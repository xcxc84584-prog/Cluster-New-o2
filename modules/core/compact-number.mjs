// Display-only adaptive formatting (PR42-PR45):
// - Preserves exact legacy compactCandidates/bestCompact API for token counts.
// - Adds adaptive USD units (pico USD .. trillion USD) using exact BigInt attodollars.
// - Never shrinks font size to cram text; truncates cleanly with ellipsis instead.
// - Supports 2-line hybrid ONLY for layout:'card-two-line' (Usage modal 2x2 cards);
//   all other UI surfaces stay strictly single-line.
import { attoToExactUsdString } from './metering-engine.mjs';

const units = ['', 'thousand', 'million', 'billion', 'trillion', 'quadrillion'];

export const USD_UNITS = Object.freeze([
  { unit: 'pico USD', pow10: -12, scaleAtto: 1_000_000n },
  { unit: 'nano USD', pow10: -9, scaleAtto: 1_000_000_000n },
  { unit: 'micro USD', pow10: -6, scaleAtto: 1_000_000_000_000n },
  { unit: 'milli USD', pow10: -3, scaleAtto: 1_000_000_000_000_000n },
  { unit: 'USD', pow10: 0, scaleAtto: 1_000_000_000_000_000_000n },
  { unit: 'thousand USD', pow10: 3, scaleAtto: 1_000_000_000_000_000_000_000n },
  { unit: 'million USD', pow10: 6, scaleAtto: 1_000_000_000_000_000_000_000_000n },
  { unit: 'billion USD', pow10: 9, scaleAtto: 1_000_000_000_000_000_000_000_000_000n },
  { unit: 'trillion USD', pow10: 12, scaleAtto: 1_000_000_000_000_000_000_000_000_000_000n },
]);

const TINY_POSITIVE_ATTO = 5_000n; // 0.005 pico USD -> display '<0.01 pico USD', never '0 USD'.

function toBigIntOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return Number.isSafeInteger(value) ? BigInt(value) : null;
  }
  const s = String(value).trim();
  return /^-?\d+$/.test(s) ? BigInt(s) : null;
}

function formatScaledBigInt(rounded, digits, locale) {
  const neg = rounded < 0n;
  const abs = neg ? -rounded : rounded;
  const div = 10n ** BigInt(digits);
  const whole = abs / div;
  const fracRaw = digits > 0 ? (abs % div).toString().padStart(digits, '0').replace(/0+$/, '') : '';
  const wholeStr = whole.toLocaleString(locale);
  const decSep = (() => {
    try {
      return Intl.NumberFormat(locale).formatToParts(1.1).find(p => p.type === 'decimal')?.value || '.';
    } catch {
      return '.';
    }
  })();
  return (neg ? '-' : '') + wholeStr + (fracRaw ? decSep + fracRaw : '');
}

export function compactCandidates(value, locale = 'en') {
  if (!Number.isSafeInteger(value) || value < 0) return [{ number: '—', unit: '', error: 0n, level: 0 }];
  const n = BigInt(value), items = [];
  const fmt = (v, d = 0) => v.toLocaleString(locale, { maximumFractionDigits: d });
  for (let level = 0, scale = 1n; level < units.length && (level === 0 || scale <= n); level++, scale *= 1000n) {
    for (let digits = level === 0 ? 0 : 2; digits >= 0; digits--) {
      const mul = 10n ** BigInt(digits), rounded = (n * mul + scale / 2n) / scale;
      const error = rounded * scale - n * mul;
      items.push({ number: fmt(Number(rounded) / Number(mul), digits), unit: units[level], error: (error < 0n ? -error : error) * (100n / mul), level });
    }
  }
  return items.sort((a, b) => a.error < b.error ? -1 : a.error > b.error ? 1 : a.level - b.level);
}

export function bestCompact(value, locale, fits) {
  const candidates = compactCandidates(value, locale);
  return candidates.find(fits) || null;
}

function tokenCandidatesBig(valueBig, locale = 'en') {
  if (valueBig === null || valueBig < 0n) return [{ number: '—', unit: '', text: '—', error: 0n, level: 0 }];
  if (valueBig <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return compactCandidates(Number(valueBig), locale).map(c => ({
      ...c,
      text: c.unit ? `${c.number} ${c.unit}` : c.number,
    }));
  }
  const items = [];
  for (let level = 0, scale = 1n; level < units.length && (level === 0 || scale <= valueBig); level++, scale *= 1000n) {
    for (let digits = level === 0 ? 0 : 2; digits >= 0; digits--) {
      const mul = 10n ** BigInt(digits);
      const rounded = (valueBig * mul + scale / 2n) / scale;
      const error = rounded * scale - valueBig * mul;
      const number = formatScaledBigInt(rounded, digits, locale);
      const unit = units[level];
      items.push({
        number,
        unit,
        text: unit ? `${number} ${unit}` : number,
        error: (error < 0n ? -error : error) * (100n / mul),
        level,
      });
    }
  }
  return items.sort((a, b) => a.error < b.error ? -1 : a.error > b.error ? 1 : a.level - b.level);
}

// Adaptive USD candidate list sorted by:
// 1. Smallest absolute error (scaled exact BigInt)
// 2. Prefer USD (level 4) over sub-USD (level < 4) on exact tie (e.g. 0.5 USD over 500 milli USD)
// 3. Lower unit tie-break (e.g. 1,000 USD over 1 thousand USD)
// 4. Shorter display string
export function usdCandidates(attoUsd, locale = 'en') {
  const raw = toBigIntOrNull(attoUsd);
  if (raw === null) return [{ number: '—', unit: '', text: '—', error: 0n, level: 0, tiny: false }];
  if (raw === 0n) return [{ number: '0', unit: 'USD', text: '0 USD', error: 0n, level: 4, tiny: false }];
  const neg = raw < 0n;
  const abs = neg ? -raw : raw;
  if (abs < TINY_POSITIVE_ATTO) {
    const number = neg ? '>-0.01' : '<0.01';
    return [{ number, unit: 'pico USD', text: `${number} pico USD`, error: abs, level: 0, tiny: true }];
  }
  const items = [];
  const seen = new Set();
  for (let level = 0; level < USD_UNITS.length; level++) {
    const { unit, scaleAtto } = USD_UNITS[level];
    if (level < 4) {
      // Sub-USD units: keep strictly < 1000 of this unit and >= 0.005 (except pico USD which starts at TINY_POSITIVE_ATTO).
      if (abs >= scaleAtto * 1000n) continue;
      if (level > 0 && abs * 200n < scaleAtto) continue;
    } else if (level === 4) {
      // USD unit: eligible whenever >= 0.005 USD.
      if (abs * 200n < scaleAtto) continue;
    } else {
      // Super-USD units: eligible whenever >= 1 of this unit (or top unit catch-all).
      if (level < USD_UNITS.length - 1 && abs < scaleAtto) continue;
    }
    for (let digits = 2; digits >= 0; digits--) {
      const mul = 10n ** BigInt(digits);
      const roundedAbs = (abs * mul + scaleAtto / 2n) / scaleAtto;
      if (roundedAbs === 0n) continue;
      if (level < 4 && roundedAbs >= 1000n * mul) continue;
      const errScaled = roundedAbs * scaleAtto - abs * mul;
      const error = (errScaled < 0n ? -errScaled : errScaled) * (100n / mul);
      const number = formatScaledBigInt(neg ? -roundedAbs : roundedAbs, digits, locale);
      const text = `${number} ${unit}`;
      if (seen.has(text)) continue;
      seen.add(text);
      items.push({ number, unit, text, error, level, tiny: false });
    }
  }
  if (!items.length) {
    // Fallback for extreme magnitudes beyond trillion USD.
    const top = USD_UNITS[USD_UNITS.length - 1];
    const roundedAbs = (abs + top.scaleAtto / 2n) / top.scaleAtto;
    const number = formatScaledBigInt(neg ? -roundedAbs : roundedAbs, 0, locale);
    items.push({ number, unit: top.unit, text: `${number} ${top.unit}`, error: 0n, level: USD_UNITS.length - 1, tiny: false });
  }
  return items.sort((a, b) => {
    if (a.error !== b.error) return a.error < b.error ? -1 : 1;
    if (a.level === 4 && b.level < 4) return -1;
    if (b.level === 4 && a.level < 4) return 1;
    if (a.level !== b.level) return a.level - b.level;
    return a.text.length - b.text.length;
  });
}

export function bestUsdCompact(attoUsd, locale = 'en', fits = () => true) {
  return usdCandidates(attoUsd, locale).find(fits) || null;
}

function truncateToWidth(text, maxWidth, measure, suffix = '...') {
  if (!measure || !Number.isFinite(maxWidth)) return { text, truncated: false };
  if (measure(text) <= maxWidth) return { text, truncated: false };
  if (measure(suffix) > maxWidth) return { text: suffix, truncated: true };
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (measure(text.slice(0, mid).trimEnd() + suffix) <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return { text: text.slice(0, lo).trimEnd() + suffix, truncated: true };
}

function formatFullUsd(attoBig) {
  const exact = attoToExactUsdString(attoBig);
  return exact === null ? '—' : `${exact} USD`;
}

// Unified adaptive display helper for TOKEN and USD modes.
// layout:'card-two-line' is reserved strictly for Usage modal 2x2 cards.
// layout:'single-line' is enforced everywhere else (Chat/Agent/Collab/badges).
export function formatAdaptiveMeter({
  mode = 'TOKEN',
  attoUsd = null,
  unpricedTokens = 0n,
  rawTokens = 0n,
  pricingStatus = null,
  locale = 'en',
  maxWidth = Infinity,
  measure = null,
  layout = 'single-line',
} = {}) {
  const rawBig = toBigIntOrNull(rawTokens);
  const unpricedBig = toBigIntOrNull(unpricedTokens) ?? 0n;
  const attoBig = toBigIntOrNull(attoUsd);
  const mPrimary = measure ? (txt, parts = null) => measure(txt, 'primary', parts) : null;
  const mSecondary = measure ? (txt, parts = null) => measure(txt, 'secondary', parts) : null;
  const fitsPrimary = (txt, parts = null) => !mPrimary || !Number.isFinite(maxWidth) || mPrimary(txt, parts) <= maxWidth;
  const fitsSecondary = (txt, parts = null) => !mSecondary || !Number.isFinite(maxWidth) || mSecondary(txt, parts) <= maxWidth;

  if (mode !== 'USD') {
    if (rawBig === null) {
      return { mode: 'TOKEN', layout, lines: [{ text: '—', role: 'primary' }], text: '—', fullText: '—', truncated: false, hasPrimaryUsd: false, hasUnpricedTokens: false };
    }
    const fullText = `${rawBig.toLocaleString(locale)} Token`;
    const cands = tokenCandidatesBig(rawBig, locale);
    const chosen = cands.find(c => fitsPrimary(c.text, c));
    if (chosen) {
      return {
        mode: 'TOKEN', layout,
        lines: [{ text: chosen.text, number: chosen.number, unit: chosen.unit, role: 'primary' }],
        text: chosen.text, fullText, truncated: false, hasPrimaryUsd: false, hasUnpricedTokens: false,
      };
    }
    const cut = truncateToWidth(cands[cands.length - 1].text, maxWidth, mPrimary);
    return {
      mode: 'TOKEN', layout,
      lines: [{ text: cut.text, role: 'primary' }],
      text: cut.text, fullText, truncated: true, hasPrimaryUsd: false, hasUnpricedTokens: false,
    };
  }

  // USD mode: 4 explicit states
  const hasUsd = attoBig !== null && pricingStatus !== 'UNPRICED';
  const hasUnpriced = unpricedBig > 0n;
  if (!hasUsd && !hasUnpriced) {
    if (pricingStatus === 'PRICED' || rawBig === 0n) {
      const text = '0 USD';
      const parts = { number: '0', unit: 'USD' };
      const fit = fitsPrimary(text, parts);
      const cut = fit ? { text, truncated: false } : truncateToWidth(text, maxWidth, mPrimary);
      return { mode: 'USD', layout, lines: [{ text: cut.text, ...(fit ? parts : {}), role: 'primary' }], text: cut.text, fullText: text, truncated: cut.truncated, hasPrimaryUsd: true, hasUnpricedTokens: false };
    }
    return { mode: 'USD', layout, lines: [{ text: '—', role: 'primary' }], text: '—', fullText: '—', truncated: false, hasPrimaryUsd: false, hasUnpricedTokens: false };
  }

  const usdCands = hasUsd ? usdCandidates(attoBig, locale) : [];
  const tokCands = hasUnpriced ? tokenCandidatesBig(unpricedBig, locale).map(c => ({ ...c, text: `${c.number}${c.unit ? ' ' + c.unit : ''} Token`, tokenUnit: `${c.unit ? c.unit + ' ' : ''}Token` })) : [];
  const fullUsd = hasUsd ? formatFullUsd(attoBig) : '';
  const fullTok = hasUnpriced ? `${unpricedBig.toLocaleString(locale)} Token` : '';
  const fullText = hasUsd && hasUnpriced ? `${fullUsd} + ${fullTok}` : hasUsd ? fullUsd : fullTok;

  // Pure USD -> 1 line
  if (hasUsd && !hasUnpriced) {
    const chosen = usdCands.find(c => fitsPrimary(c.text, c));
    if (chosen) {
      return {
        mode: 'USD', layout,
        lines: [{ text: chosen.text, number: chosen.number, unit: chosen.unit, role: 'primary' }],
        text: chosen.text, fullText, truncated: false, hasPrimaryUsd: true, hasUnpricedTokens: false,
      };
    }
    const cut = truncateToWidth(usdCands[usdCands.length - 1].text, maxWidth, mPrimary);
    return { mode: 'USD', layout, lines: [{ text: cut.text, role: 'primary' }], text: cut.text, fullText, truncated: true, hasPrimaryUsd: true, hasUnpricedTokens: false };
  }

  // Pure unpriced Token -> 1 line
  if (!hasUsd && hasUnpriced) {
    const chosen = tokCands.find(c => fitsPrimary(c.text, { number: c.number, unit: c.tokenUnit }));
    if (chosen) {
      return {
        mode: 'USD', layout,
        lines: [{ text: chosen.text, number: chosen.number, unit: chosen.tokenUnit, role: 'primary' }],
        text: chosen.text, fullText, truncated: false, hasPrimaryUsd: false, hasUnpricedTokens: true,
      };
    }
    const cut = truncateToWidth(tokCands[tokCands.length - 1].text, maxWidth, mPrimary);
    return { mode: 'USD', layout, lines: [{ text: cut.text, role: 'primary' }], text: cut.text, fullText, truncated: true, hasPrimaryUsd: false, hasUnpricedTokens: true };
  }

  // Hybrid: USD + unpriced Token
  if (layout === 'card-two-line') {
    const uChosen = usdCands.find(c => fitsPrimary(c.text, c));
    const uLine = uChosen
      ? { text: uChosen.text, number: uChosen.number, unit: uChosen.unit, role: 'primary' }
      : { text: truncateToWidth(usdCands[usdCands.length - 1].text, maxWidth, mPrimary).text, role: 'primary' };
    const tChosen = tokCands.find(c => fitsSecondary(`+ ${c.text}`));
    const tLine = tChosen
      ? { text: `+ ${tChosen.text}`, number: `+ ${tChosen.number}`, unit: tChosen.tokenUnit, role: 'secondary' }
      : { text: truncateToWidth(`+ ${tokCands[tokCands.length - 1].text}`, maxWidth, mSecondary, '...').text, role: 'secondary' };
    const truncated = !uChosen || !tChosen;
    return {
      mode: 'USD', layout,
      lines: [uLine, tLine],
      text: `${uLine.text}\n${tLine.text}`,
      fullText, truncated, hasPrimaryUsd: true, hasUnpricedTokens: true,
    };
  }

  // Single-line hybrid everywhere outside Usage 2x2 cards.
  for (const u of usdCands) {
    for (const tk of tokCands) {
      const combined = `${u.text} + ${tk.text}`;
      if (fitsPrimary(combined)) {
        return { mode: 'USD', layout, lines: [{ text: combined, role: 'primary' }], text: combined, fullText, truncated: false, hasPrimaryUsd: true, hasUnpricedTokens: true };
      }
    }
  }
  // Truncate secondary '+ Token' gracefully while preserving the primary USD readout.
  for (const u of usdCands) {
    const shortHybrid = `${u.text} +...`;
    if (fitsPrimary(shortHybrid)) {
      return { mode: 'USD', layout, lines: [{ text: shortHybrid, role: 'primary' }], text: shortHybrid, fullText, truncated: true, hasPrimaryUsd: true, hasUnpricedTokens: true };
    }
  }
  const lastUsd = usdCands[usdCands.length - 1].text;
  const cut = truncateToWidth(`${lastUsd} +...`, maxWidth, mPrimary, '...');
  return { mode: 'USD', layout, lines: [{ text: cut.text, role: 'primary' }], text: cut.text, fullText, truncated: true, hasPrimaryUsd: true, hasUnpricedTokens: true };
}

let activeTip = null;
function showLongPressTip(target, text) {
  hideLongPressTip();
  if (!text || typeof document === 'undefined') return;
  const tip = document.createElement('div');
  tip.className = 'meter-exact-tip';
  tip.setAttribute('role', 'tooltip');
  tip.textContent = text;
  tip.style.cssText = 'position:fixed;z-index:9999;max-width:min(340px,calc(100vw - 24px));padding:6px 10px;border-radius:8px;font-size:12px;line-height:1.4;background:var(--ink,#222);color:var(--bg,#fff);box-shadow:0 6px 20px rgba(0,0,0,.22);overflow-wrap:anywhere;pointer-events:none';
  document.body.append(tip);
  const rect = target.getBoundingClientRect();
  const top = Math.max(8, rect.top - tip.offsetHeight - 8);
  const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - tip.offsetWidth - 8));
  tip.style.top = top + 'px';
  tip.style.left = left + 'px';
  activeTip = tip;
  setTimeout(() => { if (activeTip === tip) hideLongPressTip(); }, 3500);
}
function hideLongPressTip() {
  if (activeTip) { activeTip.remove(); activeTip = null; }
}
const boundLongPress = new WeakSet();
export function bindMeterLongPress(root) {
  if (!root || typeof root.addEventListener !== 'function' || boundLongPress.has(root)) return;
  boundLongPress.add(root);
  let timer = null;
  const clear = () => { if (timer !== null) { clearTimeout(timer); timer = null; } };
  root.addEventListener('pointerdown', (e) => {
    const el = e.target?.closest?.('[data-full-value],[data-compact-number],[data-meter-display]');
    if (!el) return;
    const text = el.dataset.fullValue || el.title;
    if (!text) return;
    clear();
    timer = setTimeout(() => showLongPressTip(el, text), 480);
  });
  root.addEventListener('pointerup', clear);
  root.addEventListener('pointercancel', clear);
  root.addEventListener('pointermove', clear);
  root.addEventListener('pointerleave', hideLongPressTip);
}

export function fitCompact(root) {
  if (typeof document === 'undefined' || !root) return;
  bindMeterLongPress(root);
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
  if (!ctx) return;
  const locale = document.documentElement.lang || 'en';

  // Legacy token-only compact values (NO font shrink).
  for (const el of root.querySelectorAll('[data-compact-number]')) {
    const value = Number(el.dataset.compactNumber);
    const style = getComputedStyle(el), font = parseFloat(style.fontSize);
    const measure = (item) => {
      ctx.font = style.fontWeight + ' ' + font + 'px ' + style.fontFamily;
      const w = ctx.measureText(item.number).width;
      ctx.font = '400 ' + (font * 0.68) + 'px ' + style.fontFamily;
      return w + (item.unit ? 4 + ctx.measureText(item.unit).width : 0);
    };
    if (!el.clientWidth) continue;
    const choice = bestCompact(value, locale, item => measure(item) <= el.clientWidth);
    const full = Number.isSafeInteger(value) ? value.toLocaleString(locale) : '—';
    el.title = full;
    el.dataset.fullValue = full;
    el.setAttribute('aria-label', full);
    el.replaceChildren();
    const span = document.createElement('span');
    span.textContent = choice?.number ?? '…';
    el.append(span);
    if (choice?.unit) {
      const unit = document.createElement('small');
      unit.textContent = choice.unit;
      unit.style.fontSize = (font * 0.68) + 'px';
      el.append(unit);
    }
  }

  // Adaptive TOKEN/USD displays (NO font shrink).
  for (const el of root.querySelectorAll('[data-meter-display]')) {
    if (!el.clientWidth) continue;
    const style = getComputedStyle(el);
    const primaryFont = parseFloat(style.fontSize) || 14;
    const secondaryFont = parseFloat(el.dataset.secondarySize || '') || Math.max(11, Math.round(primaryFont * 0.56));
    const measure = (txt, role, parts = null) => {
      const fSize = role === 'secondary' ? secondaryFont : primaryFont;
      const fWeight = role === 'secondary' ? '500' : style.fontWeight;
      if (role !== 'secondary' && parts?.number && parts?.unit) {
        ctx.font = fWeight + ' ' + fSize + 'px ' + style.fontFamily;
        const numW = ctx.measureText(parts.number).width;
        ctx.font = '400 ' + (fSize * 0.66) + 'px ' + style.fontFamily;
        return numW + 4 + ctx.measureText(parts.unit).width;
      }
      ctx.font = fWeight + ' ' + fSize + 'px ' + style.fontFamily;
      return ctx.measureText(txt).width;
    };
    const result = formatAdaptiveMeter({
      mode: el.dataset.meterMode || 'TOKEN',
      attoUsd: el.dataset.meterAtto === '' ? null : el.dataset.meterAtto,
      unpricedTokens: el.dataset.meterUnpriced || '0',
      rawTokens: el.dataset.meterRaw === '' ? null : el.dataset.meterRaw,
      pricingStatus: el.dataset.meterStatus || null,
      locale,
      maxWidth: el.clientWidth,
      measure,
      layout: el.dataset.meterLayout || 'single-line',
    });
    el.title = result.fullText;
    el.dataset.fullValue = result.fullText;
    el.setAttribute('aria-label', result.fullText);
    el.dataset.meterLines = String(result.lines.length);
    el.replaceChildren();
    for (const line of result.lines) {
      const row = document.createElement('span');
      row.className = line.role === 'secondary' ? 'meter-line-secondary' : 'meter-line-primary';
      if (line.role === 'secondary') {
        row.textContent = line.text;
      } else if (line.number && line.unit) {
        const num = document.createElement('span');
        num.textContent = line.number;
        const unit = document.createElement('small');
        unit.textContent = line.unit;
        row.append(num, unit);
      } else {
        row.textContent = line.text;
      }
      el.append(row);
    }
  }
}

export function observeCompact(root) {
  const observer = new ResizeObserver(() => fitCompact(root));
  observer.observe(root);
  return { refresh: () => fitCompact(root), dispose: () => observer.disconnect() };
}
