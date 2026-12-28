// Shared persisted TOKEN/USD display state mAPI (PR41).
// Pure ESM: safe in Browser, iframes, Workers, and Node.js.
// Syncs across tabs and workspace/chat iframes via localStorage, BroadcastChannel, and postMessage.

export const METERING_UNITS = Object.freeze({
  TOKEN: 'TOKEN',
  USD: 'USD',
});

export const METERING_STORAGE_KEY = 'cluster.metering.unit';
export const METERING_RATES_STORAGE_KEY = 'cluster.metering.rates';
export const METERING_CHANNEL_NAME = 'cluster-o2:metering-unit';
export const METERING_MESSAGE_TYPE = 'cluster.metering.unit';

export function normalizeMeteringUnit(value) {
  return value === METERING_UNITS.USD ? METERING_UNITS.USD : METERING_UNITS.TOKEN;
}

const listeners = new Set();
let cachedUnit = null;
let initialized = false;
let channel = null;

function readStoredUnit() {
  try {
    if (typeof localStorage === 'undefined') return METERING_UNITS.TOKEN;
    return normalizeMeteringUnit(localStorage.getItem(METERING_STORAGE_KEY));
  } catch {
    return METERING_UNITS.TOKEN;
  }
}

function notify(unit) {
  for (const fn of listeners) {
    try { fn(unit); } catch { /* listener errors must not break sibling subscribers */ }
  }
}

function broadcastUnit(unit) {
  try {
    if (channel) channel.postMessage({ type: METERING_MESSAGE_TYPE, unit });
  } catch { /* ignore closed/unsupported channel */ }
  try {
    if (typeof window === 'undefined') return;
    const origin = window.location?.origin;
    if (!origin || origin === 'null') return;
    const payload = { type: METERING_MESSAGE_TYPE, unit };
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(payload, origin);
    }
    if (typeof document !== 'undefined') {
      for (const frame of document.querySelectorAll('iframe')) {
        try { frame.contentWindow?.postMessage(payload, origin); } catch { /* cross-origin iframe */ }
      }
    }
  } catch { /* ignore messaging failures */ }
}

function ensureSyncListeners() {
  if (initialized) return;
  initialized = true;
  if (typeof window === 'undefined') return;
  try {
    if (typeof BroadcastChannel === 'function') {
      channel = new BroadcastChannel(METERING_CHANNEL_NAME);
      channel.onmessage = (event) => {
        if (event?.data?.type !== METERING_MESSAGE_TYPE) return;
        const next = normalizeMeteringUnit(event.data.unit);
        if (next === cachedUnit) return;
        cachedUnit = next;
        notify(next);
      };
    }
  } catch { channel = null; }
  window.addEventListener('storage', (event) => {
    if (event.key !== METERING_STORAGE_KEY) return;
    const next = normalizeMeteringUnit(event.newValue);
    if (next === cachedUnit) return;
    cachedUnit = next;
    notify(next);
  });
  window.addEventListener('message', (event) => {
    const origin = window.location?.origin;
    if (!origin || origin === 'null' || event.origin !== origin) return;
    if (event?.data?.type !== METERING_MESSAGE_TYPE) return;
    const next = normalizeMeteringUnit(event.data.unit);
    if (next === cachedUnit) return;
    cachedUnit = next;
    try { localStorage.setItem(METERING_STORAGE_KEY, next); } catch { /* storage unavailable */ }
    notify(next);
  });
}

export function getMeteringUnit() {
  if (cachedUnit === null) cachedUnit = readStoredUnit();
  return cachedUnit;
}

export function setMeteringUnit(unit, { broadcast = true } = {}) {
  const next = normalizeMeteringUnit(unit);
  const changed = next !== getMeteringUnit();
  cachedUnit = next;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(METERING_STORAGE_KEY, next);
    }
  } catch { /* storage unavailable */ }
  if (changed) notify(next);
  if (broadcast && changed) broadcastUnit(next);
  return next;
}

export function toggleMeteringUnit() {
  return setMeteringUnit(getMeteringUnit() === METERING_UNITS.USD ? METERING_UNITS.TOKEN : METERING_UNITS.USD);
}

export function subscribeMeteringUnit(listener) {
  if (typeof listener !== 'function') return () => {};
  ensureSyncListeners();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function loadCachedRateTable({ maxAgeMs = 60_000 } = {}) {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(METERING_RATES_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.doc || !Array.isArray(parsed.doc.rates)) return null;
    const fresh = Number.isFinite(parsed.at) && (Date.now() - parsed.at) < maxAgeMs;
    return { doc: parsed.doc, fresh, at: parsed.at };
  } catch {
    return null;
  }
}

export function saveCachedRateTable(doc) {
  if (!doc || !Array.isArray(doc.rates)) return false;
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(METERING_RATES_STORAGE_KEY, JSON.stringify({ at: Date.now(), doc }));
    return true;
  } catch {
    return false;
  }
}
