// Pure, zero-token dynamic workload progress and starlight-speed engine (PR-01 to PR-07).
// Upgrades the existing V18 engine in-place: supports workload-based acceleration,
// deceleration, smooth retreat on adopted scope expansion / rework, bounded predictive
// drift, event deduplication, monotonic revisions, and signed starlight sync.
import {PROGRESS_POLICY} from '../core/ai-main-core.mjs';

export {PROGRESS_POLICY};

export const PROGRESS_STATUS = Object.freeze({
 IDLE: 'IDLE',
 RUNNING: 'RUNNING',
 PAUSED: 'PAUSED',
 AWAITING_AUTH: 'AWAITING_AUTH',
 COMPLETED: 'COMPLETED',
 FAILED: 'FAILED',
 CANCELLED: 'CANCELLED',
});

export const PROGRESS_REASONS = Object.freeze({
 START: 'START',
 ROUND_START: 'ROUND_START',
 TOOLS_PLANNED: 'TOOLS_PLANNED',
 TOOL_START: 'TOOL_START',
 TOOL_PROGRESS: 'TOOL_PROGRESS',
 TOOL_COMPLETE: 'TOOL_COMPLETE',
 TOOL_FAILED: 'TOOL_FAILED',
 TOOL_DEFERRED: 'TOOL_DEFERRED',
 STREAM_DELTA: 'STREAM_DELTA',
 WAIT_STALL: 'WAIT_STALL',
 LIVE_QUEUED_UNADOPTED: 'LIVE_QUEUED_UNADOPTED',
 LIVE_ADOPTED: 'LIVE_ADOPTED',
 WORK_ADDED: 'WORK_ADDED',
 WORK_COMPLETED: 'WORK_COMPLETED',
 WORK_CANCELLED: 'WORK_CANCELLED',
 REWORK: 'REWORK',
 COLLAB_SYNC: 'COLLAB_SYNC',
 CALIBRATE: 'CALIBRATE',
 PAUSED: 'PAUSED',
 AWAITING_AUTH: 'AWAITING_AUTH',
 RESUMED: 'RESUMED',
 COMPLETED: 'COMPLETED',
 FAILED: 'FAILED',
 CANCELLED: 'CANCELLED',
});

export const STARLIGHT_POLICY = Object.freeze({
 K: PROGRESS_POLICY.starlightK,
 minPeriodSec: PROGRESS_POLICY.minPeriodSec,
 maxPeriodSec: PROGRESS_POLICY.maxPeriodSec,
 defaultPeriodSec: PROGRESS_POLICY.defaultPeriodSec,
 transitionMs: PROGRESS_POLICY.rateTransitionMs,
});

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const nonNeg = v => (Number.isFinite(v) && v > 0 ? v : 0);
const DEFAULT_BASE_VELOCITY = 3.0;

export function computeWorkloadProgress(completedWork, remainingWork) {
 const c = nonNeg(completedWork);
 const r = nonNeg(remainingWork);
 const total = c + r;
 if (total <= 0) return 0;
 return clamp((100 * c) / total, 0, PROGRESS_POLICY.hardCapPct);
}

function computePredictCap(targetProgress) {
 const target = clamp(Number.isFinite(targetProgress) ? targetProgress : 0, 0, PROGRESS_POLICY.hardCapPct);
 const room = Math.max(0, PROGRESS_POLICY.hardCapPct - target);
 return Math.min(
  PROGRESS_POLICY.hardCapPct,
  target + Math.min(PROGRESS_POLICY.maxUnverifiedAdvancePct, room * 0.45),
 );
}

function normalizeTransition(raw) {
 if (!raw || typeof raw !== 'object') return null;
 if (!Number.isFinite(raw.from) || !Number.isFinite(raw.to) || !Number.isFinite(raw.startAt) || !Number.isFinite(raw.durationMs) || raw.durationMs <= 0) {
  return null;
 }
 return {
  from: clamp(raw.from, 0, PROGRESS_POLICY.hardCapPct),
  to: clamp(raw.to, 0, PROGRESS_POLICY.hardCapPct),
  startAt: raw.startAt,
  durationMs: raw.durationMs,
  kind: raw.kind === 'RETREAT' ? 'RETREAT' : 'FORWARD',
 };
}

function normalizeUnits(raw) {
 const out = {};
 if (!raw || typeof raw !== 'object') return out;
 const entries = Object.entries(raw).slice(-PROGRESS_POLICY.weights.maxTrackedUnits);
 for (const [id, u] of entries) {
  if (!id || !u || typeof u !== 'object') continue;
  const weight = nonNeg(u.weight);
  const completed = clamp(nonNeg(u.completed), 0, weight || Infinity);
  out[id] = {
   id,
   kind: typeof u.kind === 'string' && u.kind ? u.kind.slice(0, 32) : 'work',
   weight,
   completed,
   state: typeof u.state === 'string' && u.state ? u.state.slice(0, 24) : 'QUEUED',
   parentId: typeof u.parentId === 'string' && u.parentId ? u.parentId : null,
   includesChildren: Boolean(u.includesChildren),
   unallocated: nonNeg(u.unallocated),
   version: Number.isSafeInteger(u.version) && u.version >= 0 ? u.version : 0,
  };
 }
 return out;
}

function normalizeSeen(raw) {
 if (!Array.isArray(raw)) return [];
 const unique = [];
 const seen = new Set();
 for (const item of raw) {
  if (typeof item !== 'string' || !item || seen.has(item)) continue;
  seen.add(item);
  unique.push(item);
 }
 return unique.slice(-PROGRESS_POLICY.maxDedupEntries);
}

function normalizeSnapshot(raw, fallbackNow) {
 if (!raw || typeof raw !== 'object') {
  return {
   schemaVersion: PROGRESS_POLICY.schemaVersion,
   status: PROGRESS_STATUS.IDLE,
   completedWork: 0,
   remainingWork: 0,
   targetProgress: 0,
   p0: 0,
   v: 0,
   display: 0,
   displayVelocity: 0,
   predictCap: 0,
   anchorAt: fallbackNow,
   transition: null,
   pendingTarget: null,
   revision: 0,
   units: {},
   seenEvents: [],
   phase: 'IDLE',
   round: 0,
   toolIndex: 0,
   toolTotal: 0,
   updatedAt: fallbackNow,
  };
 }
 const status = Object.hasOwn(PROGRESS_STATUS, raw.status) ? raw.status : PROGRESS_STATUS.IDLE;
 const cap = status === PROGRESS_STATUS.COMPLETED ? 100 : PROGRESS_POLICY.hardCapPct;
 const display = Number.isFinite(raw.display) ? clamp(raw.display, 0, cap) : 0;
 const p0 = Number.isFinite(raw.p0) ? clamp(raw.p0, 0, cap) : display;
 const completedWork = nonNeg(raw.completedWork);
 const remainingWork = nonNeg(raw.remainingWork);
 const targetProgress = Number.isFinite(raw.targetProgress)
  ? clamp(raw.targetProgress, 0, cap)
  : (completedWork + remainingWork > 0 ? computeWorkloadProgress(completedWork, remainingWork) : p0);
 const v = Number.isFinite(raw.v) && raw.v >= 0 ? raw.v : 0;
 const anchorAt = Number.isFinite(raw.anchorAt) ? raw.anchorAt : fallbackNow;
 const predictCap = status === PROGRESS_STATUS.COMPLETED
  ? 100
  : (Number.isFinite(raw.predictCap) ? clamp(raw.predictCap, Math.max(targetProgress, p0), PROGRESS_POLICY.hardCapPct) : computePredictCap(Math.max(targetProgress, p0)));
 return {
  schemaVersion: PROGRESS_POLICY.schemaVersion,
  status,
  completedWork,
  remainingWork,
  targetProgress,
  p0,
  v,
  display,
  displayVelocity: Number.isFinite(raw.displayVelocity) ? raw.displayVelocity : 0,
  predictCap,
  anchorAt,
  transition: status === PROGRESS_STATUS.RUNNING ? normalizeTransition(raw.transition) : null,
  pendingTarget: Number.isFinite(raw.pendingTarget) ? clamp(raw.pendingTarget, 0, PROGRESS_POLICY.hardCapPct) : null,
  revision: Number.isSafeInteger(raw.revision) && raw.revision >= 0 ? raw.revision : 0,
  units: normalizeUnits(raw.units),
  seenEvents: normalizeSeen(raw.seenEvents),
  phase: typeof raw.phase === 'string' && raw.phase ? raw.phase : status,
  round: Number.isSafeInteger(raw.round) && raw.round >= 0 ? raw.round : 0,
  toolIndex: Number.isSafeInteger(raw.toolIndex) && raw.toolIndex >= 0 ? raw.toolIndex : 0,
  toolTotal: Number.isSafeInteger(raw.toolTotal) && raw.toolTotal >= 0 ? raw.toolTotal : 0,
  updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : fallbackNow,
 };
}

export function shouldApplySnapshot(currentSnap, incomingSnap) {
 if (!incomingSnap || typeof incomingSnap !== 'object') return false;
 if (!currentSnap || typeof currentSnap !== 'object') return true;
 const curRev = Number.isSafeInteger(currentSnap.revision) ? currentSnap.revision : -1;
 const incRev = Number.isSafeInteger(incomingSnap.revision) ? incomingSnap.revision : -1;
 if (incRev >= 0 && curRev >= 0) {
  if (incRev < curRev) return false;
  if (incRev > curRev) return true;
 }
 const curAt = Number.isFinite(currentSnap.updatedAt) ? currentSnap.updatedAt : -Infinity;
 const incAt = Number.isFinite(incomingSnap.updatedAt) ? incomingSnap.updatedAt : -Infinity;
 return incAt >= curAt;
}

export function computeStarlightSpeed(displayVelocity, {
 K = PROGRESS_POLICY.starlightK,
 minPeriodSec = PROGRESS_POLICY.minPeriodSec,
 maxPeriodSec = PROGRESS_POLICY.maxPeriodSec,
 defaultPeriodSec = PROGRESS_POLICY.defaultPeriodSec,
 minDisplayVelocity = PROGRESS_POLICY.minDisplayVelocity,
} = {}) {
 if (!Number.isFinite(displayVelocity) || Math.abs(displayVelocity) < minDisplayVelocity) {
  return { periodSec: null, playbackRate: 0, signedRate: 0, direction: 0, active: false };
 }
 const direction = displayVelocity > 0 ? 1 : -1;
 const periodSec = clamp(K / Math.abs(displayVelocity), minPeriodSec, maxPeriodSec);
 const playbackRate = defaultPeriodSec / periodSec;
 return {
  periodSec,
  playbackRate,
  signedRate: direction * playbackRate,
  direction,
  active: true,
 };
}

export function interpolateRate(fromRate, toRate, elapsedMs, durationMs = PROGRESS_POLICY.rateTransitionMs) {
 const a = Number.isFinite(fromRate) ? fromRate : 0;
 const b = Number.isFinite(toRate) ? toRate : 0;
 if (!Number.isFinite(durationMs) || durationMs <= 0 || elapsedMs >= durationMs) return b;
 if (elapsedMs <= 0) return a;
 const t = clamp(elapsedMs / durationMs, 0, 1);
 const eased = 1 - Math.pow(1 - t, 3);
 return a + (b - a) * eased;
}

export function computeDisplayStateAt(state, nowMs = Date.now()) {
 if (!state || typeof state !== 'object') {
  return {
   status: PROGRESS_STATUS.IDLE,
   progress: 0,
   displayVelocity: 0,
   direction: 0,
   targetProgress: 0,
   completedWork: 0,
   remainingWork: 0,
   phase: 'IDLE',
   speed: computeStarlightSpeed(0),
  };
 }
 const c = nonNeg(state.completedWork);
 const r = nonNeg(state.remainingWork);
 const target = Number.isFinite(state.targetProgress) ? clamp(state.targetProgress, 0, state.status === PROGRESS_STATUS.COMPLETED ? 100 : PROGRESS_POLICY.hardCapPct) : 0;
 const phase = typeof state.phase === 'string' && state.phase ? state.phase : state.status;

 if (state.status === PROGRESS_STATUS.COMPLETED) {
  return {
   status: state.status,
   progress: 100,
   displayVelocity: 0,
   direction: 0,
   targetProgress: 100,
   completedWork: c,
   remainingWork: 0,
   phase,
   speed: computeStarlightSpeed(0),
  };
 }
 if (state.status === PROGRESS_STATUS.PAUSED || state.status === PROGRESS_STATUS.AWAITING_AUTH) {
  const frozen = clamp(Number.isFinite(state.display) ? state.display : (Number.isFinite(state.p0) ? state.p0 : 0), 0, PROGRESS_POLICY.hardCapPct);
  return {
   status: state.status,
   progress: frozen,
   displayVelocity: 0,
   direction: 0,
   targetProgress: target,
   completedWork: c,
   remainingWork: r,
   phase,
   speed: computeStarlightSpeed(0),
  };
 }
 if (state.status !== PROGRESS_STATUS.RUNNING) {
  return {
   status: state.status,
   progress: 0,
   displayVelocity: 0,
   direction: 0,
   targetProgress: 0,
   completedWork: c,
   remainingWork: r,
   phase,
   speed: computeStarlightSpeed(0),
  };
 }

 let glideP0 = Number.isFinite(state.p0) ? clamp(state.p0, 0, PROGRESS_POLICY.hardCapPct) : 0;
 let glideAnchorAt = Number.isFinite(state.anchorAt) ? state.anchorAt : nowMs;
 const tr = state.transition;
 if (tr && Number.isFinite(tr.durationMs) && tr.durationMs > 0) {
  const elapsedMs = nowMs - tr.startAt;
  const u = clamp(elapsedMs / tr.durationMs, 0, 1);
  if (u < 1) {
   const isRetreat = tr.kind === 'RETREAT';
   const ease = isRetreat
    ? (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2)
    : (1 - Math.pow(1 - u, 3));
   const dEase = isRetreat
    ? (u < 0.5 ? 12 * u * u : 3 * Math.pow(-2 * u + 2, 2))
    : (3 * Math.pow(1 - u, 2));
   const progress = clamp(tr.from + (tr.to - tr.from) * ease, 0, PROGRESS_POLICY.hardCapPct);
   const displayVelocity = ((tr.to - tr.from) / (tr.durationMs / 1000)) * dEase;
   const speed = computeStarlightSpeed(displayVelocity);
   return {
    status: state.status,
    progress,
    displayVelocity,
    direction: speed.direction,
    targetProgress: target,
    completedWork: c,
    remainingWork: r,
    phase,
    speed,
   };
  }
  glideP0 = clamp(tr.to, 0, PROGRESS_POLICY.hardCapPct);
  glideAnchorAt = tr.startAt + tr.durationMs;
 }

 const dtSec = Math.max(0, (nowMs - glideAnchorAt) / 1000);
 const cap = Number.isFinite(state.predictCap)
  ? clamp(state.predictCap, glideP0, PROGRESS_POLICY.hardCapPct)
  : computePredictCap(Math.max(target, glideP0));
 const headroom = Math.max(0, cap - glideP0);
 const highThreshold = PROGRESS_POLICY.asymptoteThresholdPct;
 const highFactor = glideP0 >= highThreshold
  ? Math.max(0.15, (PROGRESS_POLICY.hardCapPct - glideP0) / Math.max(1, PROGRESS_POLICY.hardCapPct - highThreshold))
  : 1;
 const v0 = Math.max(0, Number.isFinite(state.v) ? state.v : 0) * highFactor;

 let progress = glideP0;
 let displayVelocity = 0;
 if (headroom > 0.001 && v0 > 0) {
  const k = v0 / Math.max(0.5, headroom);
  const exp = Math.exp(-k * dtSec);
  progress = Math.min(PROGRESS_POLICY.hardCapPct, glideP0 + headroom * (1 - exp));
  displayVelocity = v0 * exp;
 }
 const speed = computeStarlightSpeed(displayVelocity);
 return {
  status: state.status,
  progress,
  displayVelocity,
  direction: speed.direction,
  targetProgress: target,
  completedWork: c,
  remainingWork: r,
  phase,
  speed,
 };
}

export function computeProgressAt(state, nowMs = Date.now()) {
 return computeDisplayStateAt(state, nowMs).progress;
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

export function createProgressController(initialSnapshot = null, {
 now = () => Date.now(),
 taskId = null,
 reducedMotion = false,
 onCalibration = null,
} = {}) {
 let state = normalizeSnapshot(initialSnapshot, now());
 let lastDeltaEmitAt = 0;
 let isReduced = Boolean(reducedMotion);
 const seenSet = new Set(state.seenEvents);

 const recordEventId = eventId => {
  if (typeof eventId !== 'string' || !eventId) return true;
  if (seenSet.has(eventId)) return false;
  seenSet.add(eventId);
  state.seenEvents.push(eventId);
  while (state.seenEvents.length > PROGRESS_POLICY.maxDedupEntries) {
   const dropped = state.seenEvents.shift();
   seenSet.delete(dropped);
  }
  return true;
 };

 const emitCalibration = (reason, before, after, allowDecrease) => {
  if (typeof onCalibration !== 'function') return;
  try {
   onCalibration({
    taskId,
    reason,
    before: Number(before.toFixed(2)),
    after: Number(after.toFixed(2)),
    target: Number(state.targetProgress.toFixed(2)),
    completedWork: Number(state.completedWork.toFixed(2)),
    remainingWork: Number(state.remainingWork.toFixed(2)),
    revision: state.revision,
    allowDecrease: Boolean(allowDecrease),
   });
  } catch {}
 };

 const pruneUnitsIfNeeded = () => {
  const keys = Object.keys(state.units);
  if (keys.length <= PROGRESS_POLICY.weights.maxTrackedUnits) return;
  const removable = keys.filter(k => ['COMPLETED', 'CANCELLED'].includes(state.units[k]?.state));
  for (const k of removable) {
   delete state.units[k];
   if (Object.keys(state.units).length <= PROGRESS_POLICY.weights.maxTrackedUnits) return;
  }
 };

 const ensureRunningVelocity = nowMs => {
  const live = computeDisplayStateAt(state, nowMs);
  return live;
 };

 const applyTarget = (nextTarget, {
  allowDecrease = false,
  velocity = state.v,
  phase = state.phase,
  reason = PROGRESS_REASONS.CALIBRATE,
  forceImmediate = false,
  status = state.status,
  nowMs = now(),
 } = {}) => {
  const live = ensureRunningVelocity(nowMs);
  const cur = live.progress;
  const cap = status === PROGRESS_STATUS.COMPLETED ? 100 : PROGRESS_POLICY.hardCapPct;
  const clampedTarget = clamp(Number.isFinite(nextTarget) ? nextTarget : cur, 0, cap);
  const safeV = status === PROGRESS_STATUS.RUNNING ? Math.max(0, Number.isFinite(velocity) ? velocity : state.v) : 0;
  let nextTransition = null;
  let nextP0 = cur;
  let nextDisplay = cur;
  let nextAnchorAt = nowMs;
  let nextPending = state.pendingTarget;
  let nextPredictCap = status === PROGRESS_STATUS.COMPLETED ? 100 : computePredictCap(clampedTarget);

  const activeRetreat = state.transition?.kind === 'RETREAT' && nowMs < state.transition.startAt + state.transition.durationMs;
  if (status === PROGRESS_STATUS.COMPLETED) {
   nextP0 = 100;
   nextDisplay = 100;
   nextPending = null;
  } else if (clampedTarget < cur - 0.001) {
   if (!allowDecrease) {
    if (activeRetreat) {
     nextPending = null;
     const remMs = Math.max(200, (state.transition.startAt + state.transition.durationMs) - nowMs);
     if (isReduced) {
      nextP0 = clampedTarget;
      nextDisplay = clampedTarget;
      nextPredictCap = computePredictCap(clampedTarget);
     } else {
      nextTransition = { from: cur, to: clampedTarget, startAt: nowMs, durationMs: remMs, kind: 'RETREAT' };
      nextPredictCap = computePredictCap(clampedTarget);
     }
    } else {
     nextP0 = cur;
     nextDisplay = cur;
     nextPredictCap = Math.max(cur, nextPredictCap);
    }
   } else {
    const delta = cur - clampedTarget;
    const isMajor = delta >= PROGRESS_POLICY.majorChangePct;
    const coalesced = !forceImmediate && !isMajor && delta < PROGRESS_POLICY.mergeThresholdPct;
    if (coalesced) {
     nextPending = clampedTarget;
     if (cur - nextPending < PROGRESS_POLICY.mergeThresholdPct) {
      nextP0 = cur;
      nextDisplay = cur;
      nextPredictCap = Math.max(cur, computePredictCap(nextPending));
     } else {
      const targetNow = nextPending;
      nextPending = null;
      if (isReduced) {
       nextP0 = targetNow;
       nextDisplay = targetNow;
       nextPredictCap = computePredictCap(targetNow);
      } else {
       nextTransition = { from: cur, to: targetNow, startAt: nowMs, durationMs: PROGRESS_POLICY.retreatDurationMs, kind: 'RETREAT' };
       nextPredictCap = computePredictCap(targetNow);
      }
     }
    } else {
     nextPending = null;
     if (isReduced) {
      nextP0 = clampedTarget;
      nextDisplay = clampedTarget;
      nextPredictCap = computePredictCap(clampedTarget);
     } else {
      nextTransition = { from: cur, to: clampedTarget, startAt: nowMs, durationMs: PROGRESS_POLICY.retreatDurationMs, kind: 'RETREAT' };
      nextPredictCap = computePredictCap(clampedTarget);
     }
    }
   }
  } else if (clampedTarget > cur + 0.001) {
   nextPending = null;
   const delta = clampedTarget - cur;
   if (delta >= PROGRESS_POLICY.mergeThresholdPct || forceImmediate) {
    if (isReduced) {
     nextP0 = clampedTarget;
     nextDisplay = clampedTarget;
    } else {
     nextTransition = { from: cur, to: clampedTarget, startAt: nowMs, durationMs: PROGRESS_POLICY.forwardDurationMs, kind: 'FORWARD' };
    }
   } else {
    nextP0 = cur;
    nextDisplay = cur;
   }
   nextPredictCap = Math.max(clampedTarget, computePredictCap(clampedTarget));
  } else {
   nextPending = null;
   nextPredictCap = Math.max(cur, computePredictCap(clampedTarget));
  }

  state.status = status;
  state.targetProgress = (allowDecrease || activeRetreat || status === PROGRESS_STATUS.COMPLETED) ? clampedTarget : Math.max(state.targetProgress, clampedTarget);
  state.p0 = nextP0;
  state.display = nextDisplay;
  state.displayVelocity = nextTransition ? ((nextTransition.to - nextTransition.from) / (nextTransition.durationMs / 1000)) : live.displayVelocity;
  state.v = safeV;
  state.anchorAt = nextAnchorAt;
  state.transition = nextTransition;
  state.pendingTarget = nextPending;
  state.predictCap = nextPredictCap;
  state.phase = phase;
  state.revision += 1;
  state.updatedAt = nowMs;

  if (Math.abs(clampedTarget - cur) >= 0.05 || reason === PROGRESS_REASONS.LIVE_ADOPTED || reason === PROGRESS_REASONS.REWORK) {
   emitCalibration(reason, cur, clampedTarget, allowDecrease);
  }
  return state;
 };

 const recalibrateFromWorkload = (reason, { allowDecrease = false, velocity = state.v, phase = state.phase, forceImmediate = false, nowMs = now() } = {}) => {
  const target = computeWorkloadProgress(state.completedWork, state.remainingWork);
  applyTarget(target, { allowDecrease, velocity, phase, reason, forceImmediate, nowMs });
 };

 const addWorkUnit = ({
  id = null,
  kind = 'work',
  weight = PROGRESS_POLICY.weights.toolDefault,
  parentUnitId = null,
  includesChildren = false,
  eventId = null,
  revision = null,
  reason = PROGRESS_REASONS.WORK_ADDED,
  allowDecrease = true,
  velocity = state.v,
  phase = state.phase,
  nowMs = now(),
 } = {}) => {
  if (state.status !== PROGRESS_STATUS.RUNNING && state.status !== PROGRESS_STATUS.PAUSED) {
   return { applied: false, snapshot: thisSnapshot(nowMs) };
  }
  const safeWeight = nonNeg(weight);
  if (safeWeight <= 0) return { applied: false, snapshot: thisSnapshot(nowMs) };
  if (eventId && !recordEventId(eventId)) return { applied: false, snapshot: thisSnapshot(nowMs) };

  if (id && state.units[id]) {
   const existing = state.units[id];
   if (Number.isSafeInteger(revision) && revision <= existing.version) {
    return { applied: false, snapshot: thisSnapshot(nowMs) };
   }
   return { applied: false, snapshot: thisSnapshot(nowMs) };
  }

  let deltaR = safeWeight;
  if (parentUnitId && state.units[parentUnitId]?.includesChildren && state.units[parentUnitId].unallocated > 0) {
   const parent = state.units[parentUnitId];
   const overlap = Math.min(parent.unallocated, safeWeight);
   parent.unallocated -= overlap;
   deltaR = Math.max(0, safeWeight - overlap);
  }
  if (id) {
   pruneUnitsIfNeeded();
   state.units[id] = {
    id,
    kind,
    weight: safeWeight,
    completed: 0,
    state: 'QUEUED',
    parentId: parentUnitId || null,
    includesChildren: Boolean(includesChildren),
    unallocated: includesChildren ? safeWeight : 0,
    version: Number.isSafeInteger(revision) ? revision : 1,
   };
  }
  if (deltaR > 0) {
   state.remainingWork += deltaR;
   const activeRetreat = state.transition?.kind === 'RETREAT' && nowMs < state.transition.startAt + state.transition.durationMs;
   if (activeRetreat && !allowDecrease) {
    const cur = computeDisplayStateAt(state, nowMs).progress;
    const nextTarget = state.completedWork > 0 ? computeWorkloadProgress(state.completedWork, state.remainingWork) : state.targetProgress;
    const remMs = Math.max(200, (state.transition.startAt + state.transition.durationMs) - nowMs);
    state.targetProgress = nextTarget;
    if (nextTarget < cur - 0.001 && !isReduced) {
     state.transition = { from: cur, to: nextTarget, startAt: nowMs, durationMs: remMs, kind: 'RETREAT' };
     state.predictCap = computePredictCap(nextTarget);
    } else if (nextTarget < cur - 0.001 && isReduced) {
     state.transition = null; state.p0 = nextTarget; state.display = nextTarget; state.predictCap = computePredictCap(nextTarget);
    }
    state.v = Math.max(0, Number.isFinite(velocity) ? velocity : state.v);
    state.phase = phase;
    state.revision += 1;
    state.updatedAt = nowMs;
   } else {
    recalibrateFromWorkload(reason, { allowDecrease, velocity, phase, nowMs });
   }
  }
  return { applied: deltaR > 0 || Boolean(id), deltaR, snapshot: thisSnapshot(nowMs) };
 };

 const completeWorkUnit = ({
  id = null,
  amount = null,
  eventId = null,
  revision = null,
  reason = PROGRESS_REASONS.WORK_COMPLETED,
  velocity = state.v,
  phase = state.phase,
  nowMs = now(),
 } = {}) => {
  if (state.status !== PROGRESS_STATUS.RUNNING && state.status !== PROGRESS_STATUS.PAUSED) {
   return { applied: false, snapshot: thisSnapshot(nowMs) };
  }
  if (eventId && !recordEventId(eventId)) return { applied: false, snapshot: thisSnapshot(nowMs) };

  let delta = 0;
  if (id && state.units[id]) {
   const u = state.units[id];
   if (Number.isSafeInteger(revision) && revision < u.version) return { applied: false, snapshot: thisSnapshot(nowMs) };
   if (u.state === 'COMPLETED' || u.state === 'CANCELLED') return { applied: false, snapshot: thisSnapshot(nowMs) };
   const left = Math.max(0, u.weight - u.completed);
   delta = Number.isFinite(amount) ? Math.min(left, nonNeg(amount)) : left;
   u.completed += delta;
   if (u.completed >= u.weight - 1e-6) u.state = 'COMPLETED';
   if (Number.isSafeInteger(revision)) u.version = revision;
   else u.version += 1;
  } else if (Number.isFinite(amount) && amount > 0) {
   delta = Math.min(state.remainingWork, nonNeg(amount));
  }
  if (delta <= 0) return { applied: false, snapshot: thisSnapshot(nowMs) };

  state.completedWork += delta;
  state.remainingWork = Math.max(0, state.remainingWork - delta);
  recalibrateFromWorkload(reason, { allowDecrease: false, velocity, phase, nowMs });
  return { applied: true, delta, snapshot: thisSnapshot(nowMs) };
 };

 const cancelWorkUnit = ({
  id = null,
  amount = null,
  eventId = null,
  revision = null,
  reason = PROGRESS_REASONS.WORK_CANCELLED,
  nowMs = now(),
 } = {}) => {
  if (state.status !== PROGRESS_STATUS.RUNNING && state.status !== PROGRESS_STATUS.PAUSED) {
   return { applied: false, snapshot: thisSnapshot(nowMs) };
  }
  if (eventId && !recordEventId(eventId)) return { applied: false, snapshot: thisSnapshot(nowMs) };

  let removeR = 0;
  if (id && state.units[id]) {
   const u = state.units[id];
   if (Number.isSafeInteger(revision) && revision < u.version) return { applied: false, snapshot: thisSnapshot(nowMs) };
   if (u.state === 'CANCELLED') return { applied: false, snapshot: thisSnapshot(nowMs) };
   removeR = Math.max(0, u.weight - u.completed);
   u.state = 'CANCELLED';
   u.unallocated = 0;
   if (Number.isSafeInteger(revision)) u.version = revision;
   else u.version += 1;
  } else if (Number.isFinite(amount) && amount > 0) {
   removeR = Math.min(state.remainingWork, nonNeg(amount));
  }
  if (removeR <= 0) return { applied: false, snapshot: thisSnapshot(nowMs) };
  state.remainingWork = Math.max(0, state.remainingWork - removeR);
  if (state.completedWork + state.remainingWork > 0) {
   recalibrateFromWorkload(reason, { allowDecrease: false, nowMs });
  }
  return { applied: true, removedR: removeR, snapshot: thisSnapshot(nowMs) };
 };

 const recordReworkUnit = ({
  id = null,
  invalidated = null,
  addedWork = PROGRESS_POLICY.weights.reworkDefault,
  eventId = null,
  revision = null,
  reason = PROGRESS_REASONS.REWORK,
  velocity = 2.0,
  phase = 'REWORK',
  nowMs = now(),
 } = {}) => {
  if (state.status !== PROGRESS_STATUS.RUNNING && state.status !== PROGRESS_STATUS.PAUSED) {
   return { applied: false, snapshot: thisSnapshot(nowMs) };
  }
  if (eventId && !recordEventId(eventId)) return { applied: false, snapshot: thisSnapshot(nowMs) };

  let revokeC = 0;
  if (id && state.units[id]) {
   const u = state.units[id];
   if (Number.isSafeInteger(revision) && revision < u.version) return { applied: false, snapshot: thisSnapshot(nowMs) };
   revokeC = Math.min(state.completedWork, Number.isFinite(invalidated) ? nonNeg(invalidated) : u.completed);
   u.completed = Math.max(0, u.completed - revokeC);
   u.state = 'REWORK';
   if (Number.isSafeInteger(revision)) u.version = revision;
   else u.version += 1;
  } else if (Number.isFinite(invalidated) && invalidated > 0) {
   revokeC = Math.min(state.completedWork, nonNeg(invalidated));
  }
  const extraR = nonNeg(addedWork);
  if (revokeC <= 0 && extraR <= 0) return { applied: false, snapshot: thisSnapshot(nowMs) };

  state.completedWork = Math.max(0, state.completedWork - revokeC);
  state.remainingWork += revokeC + extraR;
  recalibrateFromWorkload(reason, { allowDecrease: true, velocity, phase, forceImmediate: true, nowMs });
  return { applied: true, revokedC: revokeC, addedR: extraR, snapshot: thisSnapshot(nowMs) };
 };

 function thisSnapshot(nowMs = now()) {
  const live = computeDisplayStateAt(state, nowMs);
  return {
   schemaVersion: PROGRESS_POLICY.schemaVersion,
   status: state.status,
   completedWork: state.completedWork,
   remainingWork: state.remainingWork,
   targetProgress: state.targetProgress,
   p0: state.status === PROGRESS_STATUS.COMPLETED ? 100 : (state.status === PROGRESS_STATUS.RUNNING && !state.transition ? live.progress : state.p0),
   v: state.status === PROGRESS_STATUS.RUNNING ? state.v : 0,
   display: live.progress,
   displayVelocity: live.displayVelocity,
   predictCap: state.predictCap,
   anchorAt: state.status === PROGRESS_STATUS.RUNNING && !state.transition ? nowMs : state.anchorAt,
   transition: state.status === PROGRESS_STATUS.RUNNING && state.transition ? { ...state.transition } : null,
   pendingTarget: state.pendingTarget,
   revision: state.revision,
   units: structuredClone(state.units),
   seenEvents: state.seenEvents.slice(),
   phase: state.phase,
   round: state.round,
   toolIndex: state.toolIndex,
   toolTotal: state.toolTotal,
   updatedAt: nowMs,
  };
 }

  const updateVelocityOnly = (velocity, phase, nowMs) => {
   const tr = state.transition;
   if (tr && nowMs < tr.startAt + tr.durationMs) {
    state.v = Math.max(0, Number.isFinite(velocity) ? velocity : state.v);
    state.phase = phase;
    state.revision += 1;
    state.updatedAt = nowMs;
    return;
   }
   const cur = computeDisplayStateAt(state, nowMs).progress;
   applyTarget(cur, { allowDecrease: false, velocity, phase, reason: PROGRESS_REASONS.WAIT_STALL, nowMs });
  };

  return Object.freeze({
   get status() { return state.status; },
   get velocity() { return state.status === PROGRESS_STATUS.RUNNING ? state.v : 0; },
   get displayVelocity() { return computeDisplayStateAt(state, now()).displayVelocity; },
   get display() { return computeDisplayStateAt(state, now()).progress; },
   get target() { return state.targetProgress; },
   get completedWork() { return state.completedWork; },
   get remainingWork() { return state.remainingWork; },
   get revision() { return state.revision; },
   setReducedMotion(flag) { isReduced = Boolean(flag); },
   start(nowMs = now(), { completedWork = 0, remainingWork = PROGRESS_POLICY.weights.initialTask, initialProgress = 8 } = {}) {
    lastDeltaEmitAt = nowMs;
    seenSet.clear();
    const c = nonNeg(completedWork);
    const r = nonNeg(remainingWork);
    const startDisplay = c > 0 ? computeWorkloadProgress(c, r) : clamp(initialProgress, 0, PROGRESS_POLICY.hardCapPct);
    state = {
     schemaVersion: PROGRESS_POLICY.schemaVersion,
     status: PROGRESS_STATUS.RUNNING,
     completedWork: c,
     remainingWork: r,
     targetProgress: startDisplay,
     p0: startDisplay,
     v: DEFAULT_BASE_VELOCITY,
     display: startDisplay,
     displayVelocity: DEFAULT_BASE_VELOCITY,
     predictCap: computePredictCap(startDisplay),
     anchorAt: nowMs,
     transition: null,
     pendingTarget: null,
     revision: 1,
     units: {},
     seenEvents: [],
     phase: 'MODEL_PENDING',
     round: 1,
     toolIndex: 0,
     toolTotal: 0,
     updatedAt: nowMs,
    };
    emitCalibration(PROGRESS_REASONS.START, 0, startDisplay, false);
    return thisSnapshot(nowMs);
   },
   addWork(spec, nowMs = now()) { return addWorkUnit({ ...spec, nowMs }); },
   completeWork(spec, nowMs = now()) { return completeWorkUnit({ ...spec, nowMs }); },
   cancelWork(spec, nowMs = now()) { return cancelWorkUnit({ ...spec, nowMs }); },
   recordRework(spec, nowMs = now()) { return recordReworkUnit({ ...spec, nowMs }); },
   onRoundStart(round = 1, nowMs = now()) {
    if (state.status !== PROGRESS_STATUS.RUNNING) return thisSnapshot(nowMs);
    const r = Math.max(1, Number.isSafeInteger(round) ? round : state.round + 1);
    state.round = r;
    state.toolIndex = 0;
    state.toolTotal = 0;
    if (r === 1) {
     const cur = computeDisplayStateAt(state, nowMs).progress;
     applyTarget(Math.max(cur, 8), { allowDecrease: false, velocity: DEFAULT_BASE_VELOCITY, phase: 'MODEL_PENDING', reason: PROGRESS_REASONS.ROUND_START, nowMs });
    } else {
     addWorkUnit({
      id: 'round:' + r,
      kind: 'round',
      weight: PROGRESS_POLICY.weights.modelRound,
      eventId: 'round-start:' + r,
      allowDecrease: false,
      velocity: Math.max(1.6, 3.2 - (r - 1) * 0.2),
      phase: 'MODEL_PENDING',
      reason: PROGRESS_REASONS.ROUND_START,
      nowMs,
     });
    }
    return thisSnapshot(nowMs);
   },
   onToolsPlanned(calls = [], nowMs = now()) {
    if (state.status !== PROGRESS_STATUS.RUNNING || !Array.isArray(calls) || !calls.length) return thisSnapshot(nowMs);
    let added = 0;
    for (let i = 0; i < calls.length; i++) {
     const call = calls[i];
     const id = 'tool:' + (call?.id || `r${state.round}:${i}`);
     if (state.units[id]) continue;
     pruneUnitsIfNeeded();
     state.units[id] = {
      id,
      kind: 'tool',
      weight: PROGRESS_POLICY.weights.toolDefault,
      completed: 0,
      state: 'QUEUED',
      parentId: null,
      includesChildren: false,
      unallocated: 0,
      version: 1,
     };
     added += PROGRESS_POLICY.weights.toolDefault;
    }
    if (added > 0) {
     // Only expand R above current explicit workload; allow gentle retreat only when real C>0 exists.
     state.remainingWork += added;
     if (state.completedWork > 0) {
      recalibrateFromWorkload(PROGRESS_REASONS.TOOLS_PLANNED, { allowDecrease: true, velocity: 3.0, phase: 'TOOL_PLANNED', nowMs });
     } else {
      state.revision += 1;
      state.updatedAt = nowMs;
     }
    }
    return thisSnapshot(nowMs);
   },
   onToolStart({ callId = null, index = 0, total = 1, weight = PROGRESS_POLICY.weights.toolDefault } = {}, nowMs = now()) {
    if (state.status !== PROGRESS_STATUS.RUNNING) return thisSnapshot(nowMs);
    const safeTotal = Math.max(1, Number.isSafeInteger(total) ? total : 1);
    const safeIdx = clamp(Number.isSafeInteger(index) ? index : 0, 0, safeTotal - 1);
    state.toolIndex = safeIdx;
    state.toolTotal = safeTotal;
    const id = 'tool:' + (callId || `r${state.round}:${safeIdx}`);
    const activeRetreat = state.transition?.kind === 'RETREAT' && nowMs < state.transition.startAt + state.transition.durationMs;
    if (!state.units[id]) {
     if (activeRetreat) {
      const safeW = nonNeg(weight);
      pruneUnitsIfNeeded();
      state.units[id] = { id, kind: 'tool', weight: safeW, completed: 0, state: 'RUNNING', parentId: null, includesChildren: false, unallocated: 0, version: 1 };
      state.remainingWork += safeW;
      const cur = computeDisplayStateAt(state, nowMs).progress;
      const nextTarget = state.completedWork > 0 ? computeWorkloadProgress(state.completedWork, state.remainingWork) : state.targetProgress;
      const remMs = Math.max(200, (state.transition.startAt + state.transition.durationMs) - nowMs);
      state.targetProgress = nextTarget;
      if (nextTarget < cur - 0.001 && !isReduced) {
       state.transition = { from: cur, to: nextTarget, startAt: nowMs, durationMs: remMs, kind: 'RETREAT' };
       state.predictCap = computePredictCap(nextTarget);
      } else if (nextTarget < cur - 0.001 && isReduced) {
       state.transition = null; state.p0 = nextTarget; state.display = nextTarget; state.predictCap = computePredictCap(nextTarget);
      }
      state.v = 3.6; state.phase = 'TOOL_RUNNING'; state.revision += 1; state.updatedAt = nowMs;
      return thisSnapshot(nowMs);
     }
     addWorkUnit({ id, kind: 'tool', weight, allowDecrease: false, velocity: 3.6, phase: 'TOOL_RUNNING', reason: PROGRESS_REASONS.TOOL_START, nowMs });
    } else {
     state.units[id].state = 'RUNNING';
     if (activeRetreat) {
      updateVelocityOnly(3.6, 'TOOL_RUNNING', nowMs);
      return thisSnapshot(nowMs);
     }
    }
    if (activeRetreat) {
     updateVelocityOnly(3.6, 'TOOL_RUNNING', nowMs);
     return thisSnapshot(nowMs);
    }
    const live = computeDisplayStateAt(state, nowMs);
    applyTarget(live.progress, { allowDecrease: false, velocity: 3.6, phase: 'TOOL_RUNNING', reason: PROGRESS_REASONS.TOOL_START, nowMs });
    return thisSnapshot(nowMs);
   },
   onToolProgress({ callId = null, done = 0, total = 0 } = {}, nowMs = now()) {
    if (state.status !== PROGRESS_STATUS.RUNNING || !Number.isFinite(done) || !Number.isFinite(total) || total <= 0) {
     return thisSnapshot(nowMs);
    }
    const ratio = clamp(done / total, 0, 1);
    const id = callId ? 'tool:' + callId : null;
    if (id && state.units[id] && state.units[id].state !== 'COMPLETED' && state.units[id].state !== 'CANCELLED') {
     const u = state.units[id];
     const desiredCompleted = u.weight * Math.min(0.85, ratio * 0.85);
     if (desiredCompleted > u.completed) {
      completeWorkUnit({ id, amount: desiredCompleted - u.completed, velocity: 4.0, phase: 'TOOL_RUNNING', reason: PROGRESS_REASONS.TOOL_PROGRESS, nowMs });
     }
     return thisSnapshot(nowMs);
    }
    const cur = computeDisplayStateAt(state, nowMs).progress;
    const nextCap = Math.min(PROGRESS_POLICY.hardCapPct, Math.max(state.predictCap, cur + 3));
    state.predictCap = nextCap;
    if (state.transition?.kind === 'RETREAT' && nowMs < state.transition.startAt + state.transition.durationMs) {
     updateVelocityOnly(3.8, 'TOOL_RUNNING', nowMs);
     return thisSnapshot(nowMs);
    }
    applyTarget(cur, { allowDecrease: false, velocity: 3.8, phase: 'TOOL_RUNNING', reason: PROGRESS_REASONS.TOOL_PROGRESS, nowMs });
    return thisSnapshot(nowMs);
   },
   onToolEnd({ callId = null, index = 0, ok = true, needsRework = false, unknownOutcome = false } = {}, nowMs = now()) {
    if (state.status !== PROGRESS_STATUS.RUNNING) return thisSnapshot(nowMs);
    const id = 'tool:' + (callId || `r${state.round}:${index}`);
    if (unknownOutcome) {
     // Unknown outcome: neither credit success nor trigger fake rework.
     updateVelocityOnly(0.4, 'UNKNOWN_OUTCOME', nowMs);
     return thisSnapshot(nowMs);
    }
    if (needsRework) {
     recordReworkUnit({ id, addedWork: PROGRESS_POLICY.weights.reworkDefault, eventId: 'rework:' + id + ':' + (state.units[id]?.version ?? 0), nowMs });
     return thisSnapshot(nowMs);
    }
    if (ok) {
     if (!state.units[id]) {
      addWorkUnit({ id, kind: 'tool', weight: PROGRESS_POLICY.weights.toolDefault, allowDecrease: false, nowMs });
     }
     completeWorkUnit({ id, eventId: 'tool-done:' + id, velocity: 3.4, phase: 'TOOL_DONE', reason: PROGRESS_REASONS.TOOL_COMPLETE, nowMs });
    } else {
     updateVelocityOnly(1.5, 'TOOL_ERROR', nowMs);
    }
    return thisSnapshot(nowMs);
   },
   onToolDeferred({ callId = null, reason = 'TOOL_DEFERRED' } = {}, nowMs = now()) {
    if ((state.status !== PROGRESS_STATUS.RUNNING && state.status !== PROGRESS_STATUS.PAUSED) || !callId) return thisSnapshot(nowMs);
    cancelWorkUnit({ id: 'tool:' + callId, eventId: 'tool-defer:' + callId, reason: PROGRESS_REASONS.TOOL_DEFERRED, nowMs });
    state.phase = reason;
    return thisSnapshot(nowMs);
   },
   onStreamDelta(chars = 1, nowMs = now()) {
    if (state.status !== PROGRESS_STATUS.RUNNING) return thisSnapshot(nowMs);
    if (nowMs - lastDeltaEmitAt < 180) return thisSnapshot(nowMs);
    lastDeltaEmitAt = nowMs;
    // Stream text updates velocity & bounded glide headroom only; never adds fake completed work to C.
    const boost = clamp(2.8 + Math.min(3.2, Math.max(0, chars) * 0.04), 2.5, 6.0);
    if (state.transition?.kind === 'RETREAT' && nowMs < state.transition.startAt + state.transition.durationMs) {
     state.v = boost;
     state.phase = 'STREAMING';
     state.updatedAt = nowMs;
     return thisSnapshot(nowMs);
    }
    const live = computeDisplayStateAt(state, nowMs);
    state.p0 = live.progress;
    state.display = live.progress;
    state.v = boost;
    state.anchorAt = nowMs;
    state.phase = 'STREAMING';
    state.predictCap = Math.min(PROGRESS_POLICY.hardCapPct, Math.max(state.predictCap, computePredictCap(Math.max(state.targetProgress, live.progress))));
    state.updatedAt = nowMs;
    return thisSnapshot(nowMs);
   },
   onWaitStall(nowMs = now()) {
    if (state.status !== PROGRESS_STATUS.RUNNING) return thisSnapshot(nowMs);
    updateVelocityOnly(0.4, 'WAITING', nowMs);
    return thisSnapshot(nowMs);
   },
   onLiveInjectionReceived(nowMs = now()) {
    if (state.status !== PROGRESS_STATUS.RUNNING) return thisSnapshot(nowMs);
    // Unadopted message: slow gently ONLY. Never add R or subtract progress before Agent adopts it!
    if (state.transition?.kind === 'RETREAT' && nowMs < state.transition.startAt + state.transition.durationMs) {
     updateVelocityOnly(1.0, 'INJECTION_EVAL', nowMs);
     return thisSnapshot(nowMs);
    }
    const cur = computeDisplayStateAt(state, nowMs).progress;
    applyTarget(cur, { allowDecrease: false, velocity: 1.0, phase: 'INJECTION_EVAL', reason: PROGRESS_REASONS.LIVE_QUEUED_UNADOPTED, nowMs });
    return thisSnapshot(nowMs);
   },
  onLiveRequirementAdopted({ eventId = null, batchId = null, count = 1, addedWork = null, revision = null } = {}, nowMs = now()) {
   if (state.status !== PROGRESS_STATUS.RUNNING && state.status !== PROGRESS_STATUS.PAUSED) return thisSnapshot(nowMs);
   const dedupKey = eventId || (batchId ? 'live-adopt:' + batchId : null);
   if (dedupKey && !recordEventId(dedupKey)) return thisSnapshot(nowMs);
   const safeCount = Math.max(1, Number.isSafeInteger(count) ? count : 1);
   const deltaR = Number.isFinite(addedWork) && addedWork > 0 ? addedWork : safeCount * PROGRESS_POLICY.weights.liveAdoption;
   const live = computeDisplayStateAt(state, nowMs);

   if (state.completedWork > 0) {
    state.remainingWork += deltaR;
    const target = computeWorkloadProgress(state.completedWork, state.remainingWork);
    applyTarget(target, { allowDecrease: true, velocity: 2.2, phase: 'PLANNING', reason: PROGRESS_REASONS.LIVE_ADOPTED, forceImmediate: true, nowMs });
   } else {
    // Only time-estimated progress so far: scale displayed estimate down proportionally instead of dropping to 0%.
    const baseR = Math.max(PROGRESS_POLICY.weights.initialTask, state.remainingWork || PROGRESS_POLICY.weights.initialTask);
    state.remainingWork = baseR + deltaR;
    const scaled = Math.max(4, live.progress * (baseR / (baseR + deltaR)));
    applyTarget(scaled, { allowDecrease: true, velocity: 2.2, phase: 'PLANNING', reason: PROGRESS_REASONS.LIVE_ADOPTED, forceImmediate: true, nowMs });
   }
   if (Number.isSafeInteger(revision) && revision > state.revision) state.revision = revision;
   return thisSnapshot(nowMs);
  },
  onCollabTaskEvent({
   eventId = null,
   treeId = 'default',
   taskId: subTaskId = null,
   operationId = null,
   parentTaskId = null,
   state: taskState = 'QUEUED',
   work = PROGRESS_POLICY.weights.collabSubtask,
   completedWork: unitDone = null,
   revision = null,
  } = {}, nowMs = now()) {
   if ((state.status !== PROGRESS_STATUS.RUNNING && state.status !== PROGRESS_STATUS.PAUSED) || !subTaskId) {
    return thisSnapshot(nowMs);
   }
   const dedup = eventId || `collab:${treeId}:${subTaskId}:${operationId || ''}:${taskState}:${revision ?? ''}`;
   if (!recordEventId(dedup)) return thisSnapshot(nowMs);
   const id = `collab:${treeId}:${subTaskId}`;
   const parentUnitId = parentTaskId ? `collab:${treeId}:${parentTaskId}` : null;
   const existing = state.units[id];
   if (existing && Number.isSafeInteger(revision) && revision < existing.version) {
    return thisSnapshot(nowMs);
   }
   const normState = String(taskState || 'QUEUED').toUpperCase();
   if (normState === 'QUEUED' || normState === 'ADDED' || normState === 'PENDING') {
    addWorkUnit({ id, kind: 'collab', weight: work, parentUnitId, revision, reason: PROGRESS_REASONS.COLLAB_SYNC, nowMs });
   } else if (normState === 'RUNNING' || normState === 'ACTIVE') {
    if (!existing) addWorkUnit({ id, kind: 'collab', weight: work, parentUnitId, revision, reason: PROGRESS_REASONS.COLLAB_SYNC, nowMs });
    if (state.units[id]) {
     state.units[id].state = 'RUNNING';
     if (Number.isSafeInteger(revision)) state.units[id].version = revision;
     if (Number.isFinite(unitDone) && unitDone > state.units[id].completed) {
      completeWorkUnit({ id, amount: unitDone - state.units[id].completed, revision, reason: PROGRESS_REASONS.COLLAB_SYNC, nowMs });
     }
    }
   } else if (normState === 'PAUSED' || normState === 'WAITING' || normState === 'AWAITING_AUTH') {
    if (state.units[id]) state.units[id].state = 'PAUSED';
    const cur = computeDisplayStateAt(state, nowMs).progress;
    applyTarget(cur, { allowDecrease: false, velocity: 0.4, phase: 'COLLAB_WAITING', reason: PROGRESS_REASONS.COLLAB_SYNC, nowMs });
   } else if (normState === 'SUCCEEDED' || normState === 'COMPLETED' || normState === 'COMPLETE') {
    if (!existing) addWorkUnit({ id, kind: 'collab', weight: work, parentUnitId, revision, reason: PROGRESS_REASONS.COLLAB_SYNC, nowMs });
    completeWorkUnit({ id, revision, reason: PROGRESS_REASONS.COLLAB_SYNC, nowMs });
   } else if (normState === 'CANCELLED') {
    cancelWorkUnit({ id, revision, reason: PROGRESS_REASONS.COLLAB_SYNC, nowMs });
   } else if (normState === 'FAILED' || normState === 'REWORK') {
    if (!existing) addWorkUnit({ id, kind: 'collab', weight: work, parentUnitId, revision, reason: PROGRESS_REASONS.COLLAB_SYNC, nowMs });
    recordReworkUnit({ id, addedWork: PROGRESS_POLICY.weights.reworkDefault, revision, reason: PROGRESS_REASONS.REWORK, nowMs });
   } else if (normState === 'UNKNOWN_OUTCOME' || normState === 'RECONCILIATION_REQUIRED') {
    // Unknown outcome: never treat as success or failure.
    if (state.units[id]) state.units[id].state = 'UNKNOWN_OUTCOME';
    const cur = computeDisplayStateAt(state, nowMs).progress;
    applyTarget(cur, { allowDecrease: false, velocity: 0.2, phase: 'UNKNOWN_OUTCOME', reason: PROGRESS_REASONS.COLLAB_SYNC, nowMs });
   }
   return thisSnapshot(nowMs);
  },
  calibrate({
   progress = null,
   velocity = null,
   phase = null,
   allowDecrease = false,
   reason = PROGRESS_REASONS.CALIBRATE,
   forceImmediate = false,
   completedWork = null,
   remainingWork = null,
   revision = null,
   eventId = null,
  } = {}, nowMs = now()) {
   if (state.status !== PROGRESS_STATUS.RUNNING && state.status !== PROGRESS_STATUS.PAUSED) {
    return thisSnapshot(nowMs);
   }
   if (eventId && !recordEventId(eventId)) return thisSnapshot(nowMs);
   if (Number.isSafeInteger(revision) && revision < state.revision) return thisSnapshot(nowMs);

   const nextV = Number.isFinite(velocity) && velocity >= 0 ? velocity : state.v;
   const nextPhase = typeof phase === 'string' && phase ? phase : state.phase;
   let target = progress;
   if (Number.isFinite(completedWork) || Number.isFinite(remainingWork)) {
    if (Number.isFinite(completedWork)) state.completedWork = nonNeg(completedWork);
    if (Number.isFinite(remainingWork)) state.remainingWork = nonNeg(remainingWork);
    target = computeWorkloadProgress(state.completedWork, state.remainingWork);
   }
   applyTarget(target, { allowDecrease, velocity: nextV, phase: nextPhase, reason, forceImmediate, nowMs });
   return thisSnapshot(nowMs);
  },
  pause(nowMs = now()) {
   if (state.status !== PROGRESS_STATUS.RUNNING && state.status !== PROGRESS_STATUS.AWAITING_AUTH) {
    return thisSnapshot(nowMs);
   }
   const frozen = computeDisplayStateAt(state, nowMs).progress;
   state = {
    ...state,
    status: PROGRESS_STATUS.PAUSED,
    p0: frozen,
    display: frozen,
    displayVelocity: 0,
    v: 0,
    anchorAt: nowMs,
    transition: null,
    phase: 'PAUSED',
    revision: state.revision + 1,
    updatedAt: nowMs,
   };
   emitCalibration(PROGRESS_REASONS.PAUSED, frozen, frozen, false);
   return thisSnapshot(nowMs);
  },
  awaitAuth(nowMs = now()) {
   if (state.status !== PROGRESS_STATUS.RUNNING && state.status !== PROGRESS_STATUS.PAUSED) {
    return thisSnapshot(nowMs);
   }
   const frozen = computeDisplayStateAt(state, nowMs).progress;
   state = {
    ...state,
    status: PROGRESS_STATUS.AWAITING_AUTH,
    p0: frozen,
    display: frozen,
    displayVelocity: 0,
    v: 0,
    anchorAt: nowMs,
    transition: null,
    phase: 'AWAITING_AUTH',
    revision: state.revision + 1,
    updatedAt: nowMs,
   };
   emitCalibration(PROGRESS_REASONS.AWAITING_AUTH, frozen, frozen, false);
   return thisSnapshot(nowMs);
  },
  resume(nowMs = now()) {
   if (state.status !== PROGRESS_STATUS.PAUSED && state.status !== PROGRESS_STATUS.AWAITING_AUTH) {
    return thisSnapshot(nowMs);
   }
   const frozen = clamp(state.display, 0, PROGRESS_POLICY.hardCapPct);
   state = {
    ...state,
    status: PROGRESS_STATUS.RUNNING,
    p0: frozen,
    display: frozen,
    displayVelocity: DEFAULT_BASE_VELOCITY,
    v: DEFAULT_BASE_VELOCITY,
    predictCap: Math.max(frozen, computePredictCap(Math.max(state.targetProgress, frozen))),
    anchorAt: nowMs,
    transition: null,
    phase: 'RESUMING',
    revision: state.revision + 1,
    updatedAt: nowMs,
   };
   emitCalibration(PROGRESS_REASONS.RESUMED, frozen, frozen, false);
   return thisSnapshot(nowMs);
  },
  complete(nowMs = now()) {
   const before = computeDisplayStateAt(state, nowMs).progress;
   state = {
    ...state,
    status: PROGRESS_STATUS.COMPLETED,
    targetProgress: 100,
    remainingWork: 0,
    p0: 100,
    display: 100,
    displayVelocity: 0,
    v: 0,
    predictCap: 100,
    anchorAt: nowMs,
    transition: null,
    pendingTarget: null,
    phase: 'COMPLETED',
    revision: state.revision + 1,
    updatedAt: nowMs,
   };
   emitCalibration(PROGRESS_REASONS.COMPLETED, before, 100, false);
   return thisSnapshot(nowMs);
  },
  fail(nowMs = now()) {
   const current = computeDisplayStateAt(state, nowMs).progress;
   state = {
    ...state,
    status: PROGRESS_STATUS.FAILED,
    p0: current,
    display: current,
    displayVelocity: 0,
    v: 0,
    anchorAt: nowMs,
    transition: null,
    phase: 'FAILED',
    revision: state.revision + 1,
    updatedAt: nowMs,
   };
   emitCalibration(PROGRESS_REASONS.FAILED, current, current, false);
   return thisSnapshot(nowMs);
  },
  cancel(nowMs = now()) {
   const current = computeDisplayStateAt(state, nowMs).progress;
   state = {
    ...state,
    status: PROGRESS_STATUS.CANCELLED,
    p0: current,
    display: current,
    displayVelocity: 0,
    v: 0,
    anchorAt: nowMs,
    transition: null,
    phase: 'CANCELLED',
    revision: state.revision + 1,
    updatedAt: nowMs,
   };
   emitCalibration(PROGRESS_REASONS.CANCELLED, current, current, false);
   return thisSnapshot(nowMs);
  },
  tick(nowMs = now()) {
   const live = computeDisplayStateAt(state, nowMs);
   if (state.status === PROGRESS_STATUS.RUNNING) {
    state.display = live.progress;
    state.displayVelocity = live.displayVelocity;
    if (state.transition && nowMs >= state.transition.startAt + state.transition.durationMs) {
     state.p0 = state.transition.to;
     state.anchorAt = state.transition.startAt + state.transition.durationMs;
     state.transition = null;
    }
   }
   return live;
  },
  snapshot(nowMs = now()) {
   return thisSnapshot(nowMs);
  },
  restore(raw, nowMs = now(), { force = false } = {}) {
   if (!force && !shouldApplySnapshot(thisSnapshot(nowMs), raw)) return thisSnapshot(nowMs);
   state = normalizeSnapshot(raw, nowMs);
   seenSet.clear();
   for (const id of state.seenEvents) seenSet.add(id);
   return thisSnapshot(nowMs);
  },
 });
}
