// Pure, zero-token progress and starlight-speed engine for Chat V18 (PRD 21-33, 36).
// Progress is strictly time-driven with Agent/tool milestone calibration and never issues AI calls.

export const PROGRESS_STATUS = Object.freeze({
 IDLE: 'IDLE',
 RUNNING: 'RUNNING',
 PAUSED: 'PAUSED',
 AWAITING_AUTH: 'AWAITING_AUTH',
 COMPLETED: 'COMPLETED',
 FAILED: 'FAILED',
 CANCELLED: 'CANCELLED',
});

export const STARLIGHT_POLICY = Object.freeze({
 K: 9.0,
 minPeriodSec: 1.2,
 maxPeriodSec: 8.0,
 defaultPeriodSec: 3.0,
 transitionMs: 400,
});

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const DEFAULT_BASE_VELOCITY = 3.0; // % per second -> T(3.0) = 9.0 / 3.0 = 3.0s

function normalizeSnapshot(raw, fallbackNow) {
 if (!raw || typeof raw !== 'object') {
  return {
   status: PROGRESS_STATUS.IDLE,
   p0: 0,
   v: 0,
   display: 0,
   anchorAt: fallbackNow,
   phase: 'IDLE',
   round: 0,
   toolIndex: 0,
   toolTotal: 0,
   updatedAt: fallbackNow,
  };
 }
 const status = Object.hasOwn(PROGRESS_STATUS, raw.status) ? raw.status : PROGRESS_STATUS.IDLE;
 const cap = status === PROGRESS_STATUS.COMPLETED ? 100 : 99;
 const display = Number.isFinite(raw.display) ? clamp(raw.display, 0, cap) : 0;
 const p0 = Number.isFinite(raw.p0) ? clamp(raw.p0, 0, cap) : display;
 const v = Number.isFinite(raw.v) && raw.v >= 0 ? raw.v : 0;
 const anchorAt = Number.isFinite(raw.anchorAt) ? raw.anchorAt : fallbackNow;
 return {
  status,
  p0,
  v,
  display,
  anchorAt,
  phase: typeof raw.phase === 'string' && raw.phase ? raw.phase : status,
  round: Number.isSafeInteger(raw.round) && raw.round >= 0 ? raw.round : 0,
  toolIndex: Number.isSafeInteger(raw.toolIndex) && raw.toolIndex >= 0 ? raw.toolIndex : 0,
  toolTotal: Number.isSafeInteger(raw.toolTotal) && raw.toolTotal >= 0 ? raw.toolTotal : 0,
  updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : fallbackNow,
 };
}

export function computeProgressAt(state, nowMs = Date.now()) {
 if (!state || typeof state !== 'object') return 0;
 if (state.status === PROGRESS_STATUS.COMPLETED) return 100;
 if (state.status === PROGRESS_STATUS.PAUSED || state.status === PROGRESS_STATUS.AWAITING_AUTH) {
  return clamp(Number.isFinite(state.display) ? state.display : (Number.isFinite(state.p0) ? state.p0 : 0), 0, 99);
 }
 if (state.status !== PROGRESS_STATUS.RUNNING) return 0;
 const dtSec = Math.max(0, (nowMs - (Number.isFinite(state.anchorAt) ? state.anchorAt : nowMs)) / 1000);
 const baseP0 = Number.isFinite(state.p0) ? state.p0 : 0;
 const prevDisplay = Number.isFinite(state.display) ? clamp(state.display, 0, 99) : 0;
 const speed = Number.isFinite(state.v) && state.v > 0 ? state.v : 0;
 if (speed === 0) return Math.max(prevDisplay, clamp(baseP0, 0, 99));
 // Smooth linear advance up to 85%, asymptotic easing toward hard 99% cap so
 // progress never stalls abruptly at 99% on normal runs or reaches 100% early.
 const linear = baseP0 + speed * dtSec;
 let projected;
 if (linear <= 85) {
  projected = linear;
 } else if (baseP0 >= 85) {
  const remain = Math.max(0, 99 - baseP0);
  projected = 99 - remain * Math.exp(-(speed * dtSec) / Math.max(1, remain));
 } else {
  const excess = linear - 85;
  projected = 85 + 14 * (1 - Math.exp(-excess / 14));
 }
 return Math.min(99, Math.max(prevDisplay, projected));
}

export function computeStarlightSpeed(velocity, {
 K = STARLIGHT_POLICY.K,
 minPeriodSec = STARLIGHT_POLICY.minPeriodSec,
 maxPeriodSec = STARLIGHT_POLICY.maxPeriodSec,
 defaultPeriodSec = STARLIGHT_POLICY.defaultPeriodSec,
} = {}) {
 if (!Number.isFinite(velocity) || velocity <= 0) {
  return { periodSec: null, playbackRate: 0, active: false };
 }
 const periodSec = clamp(K / velocity, minPeriodSec, maxPeriodSec);
 const playbackRate = defaultPeriodSec / periodSec;
 return { periodSec, playbackRate, active: true };
}

export function interpolateRate(fromRate, toRate, elapsedMs, durationMs = STARLIGHT_POLICY.transitionMs) {
 const a = Number.isFinite(fromRate) ? Math.max(0, fromRate) : 0;
 const b = Number.isFinite(toRate) ? Math.max(0, toRate) : 0;
 if (!Number.isFinite(durationMs) || durationMs <= 0 || elapsedMs >= durationMs) return b;
 if (elapsedMs <= 0) return a;
 const t = clamp(elapsedMs / durationMs, 0, 1);
 const eased = 1 - Math.pow(1 - t, 3);
 return a + (b - a) * eased;
}

export function isProgressVisible(status) {
 return status === PROGRESS_STATUS.RUNNING ||
  status === PROGRESS_STATUS.PAUSED ||
  status === PROGRESS_STATUS.AWAITING_AUTH ||
  status === PROGRESS_STATUS.COMPLETED;
}

export function isStarlightActive(status) {
 return status === PROGRESS_STATUS.RUNNING;
}

export function createProgressController(initialSnapshot = null, { now = () => Date.now() } = {}) {
 let state = normalizeSnapshot(initialSnapshot, now());
 let lastDeltaEmitAt = 0;

 const commit = (nowMs, nextVelocity = state.v, nextPhase = state.phase, { progress = null, allowDecrease = false, status = state.status } = {}) => {
  const current = computeProgressAt(state, nowMs);
  let nextDisplay = current;
  if (Number.isFinite(progress)) {
   const target = status === PROGRESS_STATUS.COMPLETED ? clamp(progress, 0, 100) : clamp(progress, 0, 99);
   nextDisplay = allowDecrease ? target : Math.max(current, target);
  }
  state = {
   ...state,
   status,
   p0: nextDisplay,
   display: nextDisplay,
   v: status === PROGRESS_STATUS.RUNNING ? Math.max(0, Number.isFinite(nextVelocity) ? nextVelocity : 0) : 0,
   anchorAt: nowMs,
   phase: nextPhase,
   updatedAt: nowMs,
  };
  return state;
 };

 return Object.freeze({
  get status() { return state.status; },
  get velocity() { return state.status === PROGRESS_STATUS.RUNNING ? state.v : 0; },
  get display() { return computeProgressAt(state, now()); },
  start(nowMs = now()) {
   lastDeltaEmitAt = nowMs;
   state = {
    status: PROGRESS_STATUS.RUNNING,
    p0: 8,
    v: DEFAULT_BASE_VELOCITY,
    display: 8,
    anchorAt: nowMs,
    phase: 'MODEL_PENDING',
    round: 1,
    toolIndex: 0,
    toolTotal: 0,
    updatedAt: nowMs,
   };
   return this.snapshot(nowMs);
  },
  onRoundStart(round = 1, nowMs = now()) {
   if (state.status !== PROGRESS_STATUS.RUNNING) return this.snapshot(nowMs);
   const r = Math.max(1, Number.isSafeInteger(round) ? round : state.round + 1);
   const targetFloor = r === 1 ? 8 : Math.min(82, 22 + (r - 1) * 14);
   const velocity = r === 1 ? DEFAULT_BASE_VELOCITY : Math.max(1.8, 3.6 - (r - 1) * 0.25);
   state.round = r;
   state.toolIndex = 0;
   state.toolTotal = 0;
   commit(nowMs, velocity, 'MODEL_PENDING', { progress: Math.max(computeProgressAt(state, nowMs), targetFloor) });
   return this.snapshot(nowMs);
  },
  onToolStart({ index = 0, total = 1 } = {}, nowMs = now()) {
   if (state.status !== PROGRESS_STATUS.RUNNING) return this.snapshot(nowMs);
   const safeTotal = Math.max(1, Number.isSafeInteger(total) ? total : 1);
   const safeIdx = clamp(Number.isSafeInteger(index) ? index : 0, 0, safeTotal - 1);
   state.toolIndex = safeIdx;
   state.toolTotal = safeTotal;
   const spanBase = Math.min(72, 24 + Math.max(0, state.round - 1) * 12);
   const stepTarget = Math.min(90, spanBase + (safeIdx / safeTotal) * 24);
   commit(nowMs, 4.2, 'TOOL_RUNNING', { progress: Math.max(computeProgressAt(state, nowMs), stepTarget) });
   return this.snapshot(nowMs);
  },
  onToolProgress({ done = 0, total = 0 } = {}, nowMs = now()) {
   if (state.status !== PROGRESS_STATUS.RUNNING || !Number.isFinite(done) || !Number.isFinite(total) || total <= 0) {
    return this.snapshot(nowMs);
   }
   const ratio = clamp(done / total, 0, 1);
   const current = computeProgressAt(state, nowMs);
   const nudged = Math.min(95, current + ratio * 2.5);
   commit(nowMs, 4.8, 'TOOL_RUNNING', { progress: nudged });
   return this.snapshot(nowMs);
  },
  onToolEnd({ ok = true } = {}, nowMs = now()) {
   if (state.status !== PROGRESS_STATUS.RUNNING) return this.snapshot(nowMs);
   const current = computeProgressAt(state, nowMs);
   const bonus = ok ? 5 : 1.5;
   commit(nowMs, ok ? 3.8 : 1.8, ok ? 'TOOL_DONE' : 'TOOL_ERROR', { progress: Math.min(95, current + bonus) });
   return this.snapshot(nowMs);
  },
  onStreamDelta(chars = 1, nowMs = now()) {
   if (state.status !== PROGRESS_STATUS.RUNNING) return this.snapshot(nowMs);
   if (nowMs - lastDeltaEmitAt < 180) return this.snapshot(nowMs);
   lastDeltaEmitAt = nowMs;
   const boost = clamp(3.2 + Math.min(3.5, Math.max(0, chars) * 0.04), 3.0, 6.8);
   const current = computeProgressAt(state, nowMs);
   commit(nowMs, boost, 'STREAMING', { progress: Math.min(98, Math.max(current, 26)) });
   return this.snapshot(nowMs);
  },
  onLiveInjectionReceived(nowMs = now()) {
   if (state.status !== PROGRESS_STATUS.RUNNING) return this.snapshot(nowMs);
   // PRD 25: Never naively subtract progress when a follow-up arrives.
   // Slow smoothly while the Agent finishes the current step and evaluates new scope.
   const current = computeProgressAt(state, nowMs);
   commit(nowMs, 1.3, 'INJECTION_EVAL', { progress: current, allowDecrease: false });
   return this.snapshot(nowMs);
  },
  calibrate({ progress = null, velocity = null, phase = null, allowDecrease = false } = {}, nowMs = now()) {
   if (state.status !== PROGRESS_STATUS.RUNNING && state.status !== PROGRESS_STATUS.PAUSED) {
    return this.snapshot(nowMs);
   }
   const nextV = Number.isFinite(velocity) && velocity >= 0 ? velocity : state.v;
   const nextPhase = typeof phase === 'string' && phase ? phase : state.phase;
   commit(nowMs, nextV, nextPhase, { progress, allowDecrease });
   return this.snapshot(nowMs);
  },
  pause(nowMs = now()) {
   if (state.status !== PROGRESS_STATUS.RUNNING && state.status !== PROGRESS_STATUS.AWAITING_AUTH) {
    return this.snapshot(nowMs);
   }
   commit(nowMs, 0, 'PAUSED', { status: PROGRESS_STATUS.PAUSED });
   return this.snapshot(nowMs);
  },
  awaitAuth(nowMs = now()) {
   if (state.status !== PROGRESS_STATUS.RUNNING && state.status !== PROGRESS_STATUS.PAUSED) {
    return this.snapshot(nowMs);
   }
   commit(nowMs, 0, 'AWAITING_AUTH', { status: PROGRESS_STATUS.AWAITING_AUTH });
   return this.snapshot(nowMs);
  },
  resume(nowMs = now()) {
   if (state.status !== PROGRESS_STATUS.PAUSED && state.status !== PROGRESS_STATUS.AWAITING_AUTH) {
    return this.snapshot(nowMs);
   }
   const frozen = clamp(state.display, 0, 99);
   state = {
    ...state,
    status: PROGRESS_STATUS.RUNNING,
    p0: frozen,
    display: frozen,
    v: DEFAULT_BASE_VELOCITY,
    anchorAt: nowMs,
    phase: 'RESUMING',
    updatedAt: nowMs,
   };
   return this.snapshot(nowMs);
  },
  complete(nowMs = now()) {
   state = {
    ...state,
    status: PROGRESS_STATUS.COMPLETED,
    p0: 100,
    display: 100,
    v: 0,
    anchorAt: nowMs,
    phase: 'COMPLETED',
    updatedAt: nowMs,
   };
   return this.snapshot(nowMs);
  },
  fail(nowMs = now()) {
   const current = computeProgressAt(state, nowMs);
   state = {
    ...state,
    status: PROGRESS_STATUS.FAILED,
    p0: current,
    display: current,
    v: 0,
    anchorAt: nowMs,
    phase: 'FAILED',
    updatedAt: nowMs,
   };
   return this.snapshot(nowMs);
  },
  cancel(nowMs = now()) {
   const current = computeProgressAt(state, nowMs);
   state = {
    ...state,
    status: PROGRESS_STATUS.CANCELLED,
    p0: current,
    display: current,
    v: 0,
    anchorAt: nowMs,
    phase: 'CANCELLED',
    updatedAt: nowMs,
   };
   return this.snapshot(nowMs);
  },
  tick(nowMs = now()) {
   const value = computeProgressAt(state, nowMs);
   if (state.status === PROGRESS_STATUS.RUNNING) state.display = value;
   return {
    status: state.status,
    progress: value,
    velocity: this.velocity,
    phase: state.phase,
    speed: computeStarlightSpeed(this.velocity),
   };
  },
  snapshot(nowMs = now()) {
   const display = computeProgressAt(state, nowMs);
   return {
    status: state.status,
    p0: state.status === PROGRESS_STATUS.COMPLETED ? 100 : (state.status === PROGRESS_STATUS.RUNNING ? display : state.p0),
    v: state.status === PROGRESS_STATUS.RUNNING ? state.v : 0,
    display,
    anchorAt: state.status === PROGRESS_STATUS.RUNNING ? nowMs : state.anchorAt,
    phase: state.phase,
    round: state.round,
    toolIndex: state.toolIndex,
    toolTotal: state.toolTotal,
    updatedAt: nowMs,
   };
  },
  restore(raw, nowMs = now()) {
   state = normalizeSnapshot(raw, nowMs);
   return this.snapshot(nowMs);
  },
 });
}
