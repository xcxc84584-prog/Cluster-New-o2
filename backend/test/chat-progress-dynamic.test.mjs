import test from 'node:test';
import assert from 'node:assert/strict';
import {PROGRESS_POLICY as CORE_POLICY} from '../../modules/core/ai-main-core.mjs';
import {profileSnapshot} from '../../modules/core/ai-profile.mjs';
import {createChatLinker} from '../../modules/chat/linker.mjs';
import {createBrowserCollabRunner} from '../../modules/collab/agent-executor.mjs';
import {
 PROGRESS_POLICY,
 PROGRESS_STATUS,
 PROGRESS_REASONS,
 computeWorkloadProgress,
 computeDisplayStateAt,
 computeStarlightSpeed,
 interpolateRate,
 shouldApplySnapshot,
 isProgressVisible,
 isStarlightActive,
 createProgressController,
} from '../../modules/chat/progress-engine.mjs';

const sse = events => new Response(
 events.map(e => 'data: ' + (typeof e === 'string' ? e : JSON.stringify(e)) + '\n\n').join(''),
 {headers: {'Content-Type': 'text/event-stream'}},
);

test('MainCore exports authoritative PROGRESS_POLICY reused by progress-engine', () => {
 assert.equal(PROGRESS_POLICY, CORE_POLICY);
 assert.equal(Object.isFrozen(PROGRESS_POLICY), true);
 assert.equal(PROGRESS_POLICY.schemaVersion, 2);
 assert.equal(PROGRESS_POLICY.retreatDurationMs, 600);
 assert.equal(PROGRESS_POLICY.mergeThresholdPct, 2.0);
 assert.equal(PROGRESS_POLICY.majorChangePct, 5.0);
 assert.equal(PROGRESS_POLICY.hardCapPct, 99);
});

test('T01: normal workload progression C/(C+R) advances cleanly and reaches 100 only on complete()', () => {
 let now = 1000;
 const ctrl = createProgressController(null, {now: () => now, taskId: 't01'});
 ctrl.start(now, {completedWork: 0, remainingWork: 40, initialProgress: 0});
 assert.equal(computeWorkloadProgress(0, 40), 0);
 ctrl.addWork({id: 'w1', weight: 10}, now);
 ctrl.addWork({id: 'w2', weight: 10}, now);
 ctrl.completeWork({id: 'w1'}, now);
 assert.ok(Math.abs(ctrl.target - (10 / 60) * 100) < 0.05);
 now += 280;
 const after1 = ctrl.tick(now);
 assert.ok(after1.progress > 15 && after1.progress < 20, `unexpected progress ${after1.progress}`);
 assert.ok(after1.progress < 100);
 ctrl.completeWork({id: 'w2'}, now);
 now += 280;
 const after2 = ctrl.tick(now);
 assert.ok(after2.progress > after1.progress);
 assert.ok(after2.progress <= 99);
 ctrl.complete(now);
 assert.equal(ctrl.display, 100);
 assert.equal(ctrl.status, PROGRESS_STATUS.COMPLETED);
});

test('T02 & T03: adopted live requirement retreats smoothly (80% -> 50%); unadopted never subtracts', () => {
 let now = 2000;
 const audits = [];
 const ctrl = createProgressController(null, {now: () => now, taskId: 't02', onCalibration: e => audits.push(e)});
 ctrl.start(now, {completedWork: 40, remainingWork: 10}); // 80%
 assert.equal(Math.round(ctrl.target), 80);

 // T03: unadopted follow-up only slows velocity, never adds R or lowers progress.
 const beforeQueue = ctrl.display;
 const rBeforeQueue = ctrl.remainingWork;
 ctrl.onLiveInjectionReceived(now);
 assert.equal(ctrl.remainingWork, rBeforeQueue);
 assert.ok(ctrl.display >= beforeQueue);
 assert.equal(ctrl.velocity, 1.0);

 // T02: Agent adopts requirement adding ΔR = 30 -> target = 40 / (40 + 40) = 50% over 600ms RETREAT.
 ctrl.onLiveRequirementAdopted({batchId: 'batch-adopt-1', addedWork: 30}, now);
 assert.equal(Math.round(ctrl.target), 50);
 now += 300; // midpoint of 600ms cubic ease-in-out
 const mid = ctrl.tick(now);
 assert.ok(mid.progress > 55 && mid.progress < 75, `expected smooth midpoint retreat, got ${mid.progress}`);
 assert.ok(mid.displayVelocity < 0, `expected negative velocity at midpoint, got ${mid.displayVelocity}`);
 assert.equal(mid.direction, -1);
 assert.equal(mid.speed.active, true);
 assert.ok(mid.speed.signedRate < 0);

 now += 300; // end of retreat
 const end = ctrl.tick(now);
 assert.ok(Math.abs(end.progress - 50) < 0.1, `expected 50% after 600ms, got ${end.progress}`);
 assert.ok(audits.some(a => a.reason === PROGRESS_REASONS.LIVE_ADOPTED && a.allowDecrease === true));

 // Duplicate batchId adoption must be ignored (no double subtraction).
 const revAfter = ctrl.revision;
 const remAfter = ctrl.remainingWork;
 ctrl.onLiveRequirementAdopted({batchId: 'batch-adopt-1', addedWork: 30}, now);
 assert.equal(ctrl.revision, revAfter);
 assert.equal(ctrl.remainingWork, remAfter);
});

test('T02 (estimated pre-work): live adoption scales down proportionally instead of dropping to 0%', () => {
 let now = 5000;
 const ctrl = createProgressController(null, {now: () => now});
 ctrl.start(now, {completedWork: 0, remainingWork: 10, initialProgress: 20});
 now += 1000;
 const before = ctrl.display;
 assert.ok(before >= 20);
 ctrl.onLiveRequirementAdopted({batchId: 'b-est', count: 1, addedWork: 10}, now);
 now += 600;
 const after = ctrl.tick(now).progress;
 assert.ok(after >= 4 && after < before, `expected proportional retreat >=4 and <${before}, got ${after}`);
});

test('T04: linker emits tools_planned, rework on REVIEW_REQUIRED/validate error, tool_deferred, and unknownOutcome', async () => {
 const events = [];
 const snapshot = profileSnapshot({
  taskId: crypto.randomUUID(), roomId: 'r-dyn', actorId: crypto.randomUUID(),
  modelId: 'fixture-model', modelMode: 'custom', profileLevel: 'L3',
 });
 let round = 0;
 const linker = createChatLinker({
  audit: () => true,
  request: async () => {
   round++;
   if (round === 1) {
    const c1 = {index: 0, id: 'call_ok', function: {name: 'wps', arguments: JSON.stringify({command: 'wps direct system status'})}};
    const c2 = {index: 1, id: 'call_val', function: {name: 'wps', arguments: JSON.stringify({command: 'wps direct validate doc'})}};
    return sse([
     {choices: [{delta: {tool_calls: [c1, c2]}, finish_reason: 'tool_calls'}], providerItems: []},
     {usage: {prompt_tokens: 10, completion_tokens: 5}, choices: []},
     '[DONE]',
    ]);
   }
   return sse([
    {choices: [{delta: {content: 'Repaired and done.'}, finish_reason: 'stop'}]},
    {usage: {prompt_tokens: 10, completion_tokens: 5}, choices: []},
    '[DONE]',
   ]);
  },
  tool: async command => {
   if (command.includes('validate')) return {status: 'ERROR', error: {code: 'PDF_REPAIR_REQUIRED'}};
   return {status: 'SUCCESS', result: {ok: true}};
  },
 });

 await linker.run({
  beforeToolRound: () => true,
  messages: [{role: 'user', text: 'Run and validate'}],
  config: {model: 'custom', modelId: 'fixture-model', key: 'k', profileLevel: 'L3'},
  snapshot,
  runId: snapshot.taskId,
  signal: new AbortController().signal,
  checkpoint: async () => {},
  emit: e => events.push(e),
  publish: async () => {},
  getOutput: () => 'Repaired and done.',
 });

 const prog = events.filter(e => e.type === 'progress');
 const planned = prog.find(e => e.event === 'tools_planned');
 assert.ok(planned && planned.calls.length === 2);
 const call1Start = prog.find(e => e.event === 'tool_start' && e.callId === 'call_ok');
 const call2End = prog.find(e => e.event === 'tool_end' && e.callId === 'call_val');
 assert.ok(call1Start);
 assert.equal(call2End.needsRework, true);

 // Drive controller directly with the emitted linker events and confirm rework retreats smoothly.
 let now = 10_000;
 const ctrl = createProgressController(null, {now: () => now});
 ctrl.start(now, {completedWork: 40, remainingWork: 10});
 ctrl.onToolsPlanned(planned.calls, now);
 now += 600;
 ctrl.tick(now);
 const beforeRework = ctrl.display;
 ctrl.onToolEnd(call2End, now);
 assert.ok(ctrl.target < beforeRework, `expected target ${ctrl.target} < ${beforeRework} on rework`);
 now += 300;
 assert.ok(ctrl.tick(now).displayVelocity < 0);
 // Immediate tool_start during retreat must NOT abort the 600ms retreat.
 ctrl.onToolStart({callId: 'call_fix', index: 0, total: 1}, now);
 now += 300;
 assert.ok(Math.abs(ctrl.tick(now).progress - ctrl.target) < 0.2);
});

test('T04b: linker emits tool_deferred on pause and unknownOutcome on UNKNOWN_OUTCOME error', async () => {
 const deferredEvents = [];
 const snap1 = profileSnapshot({taskId: crypto.randomUUID(), roomId: 'r-def', actorId: crypto.randomUUID(), modelId: 'm', modelMode: 'custom', profileLevel: 'L3'});
 const l1 = createChatLinker({
  audit: () => true,
  request: async () => sse([
   {choices: [{delta: {tool_calls: [
    {index: 0, id: 'd1', function: {name: 'wps', arguments: JSON.stringify({command: 'wps direct system status'})}},
    {index: 1, id: 'd2', function: {name: 'wps', arguments: JSON.stringify({command: 'wps direct mount list'})}},
   ]}, finish_reason: 'tool_calls'}], providerItems: []},
   {usage: {prompt_tokens: 5, completion_tokens: 5}, choices: []},
   '[DONE]',
  ]),
  tool: async () => ({status: 'SUCCESS', result: {}}),
 });
 const paused = await l1.run({
  beforeToolRound: () => true,
  messages: [{role: 'user', text: 'defer'}],
  config: {model: 'custom', modelId: 'm', key: 'k', profileLevel: 'L3'},
  snapshot: snap1, runId: snap1.taskId,
  signal: new AbortController().signal,
  isPauseRequested: () => true,
  checkpoint: async () => {},
  emit: e => deferredEvents.push(e),
  publish: async () => {},
  getOutput: () => '',
 });
 assert.equal(paused.paused, true);
 assert.ok(deferredEvents.some(e => e.type === 'progress' && e.event === 'tool_deferred' && e.callId === 'd2'));

 const unknownEvents = [];
 const snap2 = profileSnapshot({taskId: crypto.randomUUID(), roomId: 'r-unk', actorId: crypto.randomUUID(), modelId: 'm', modelMode: 'custom', profileLevel: 'L3'});
 const l2 = createChatLinker({
  audit: () => true,
  request: async () => sse([
   {choices: [{delta: {tool_calls: [
    {index: 0, id: 'u1', function: {name: 'wps', arguments: JSON.stringify({command: 'wps direct system status'})}},
   ]}, finish_reason: 'tool_calls'}], providerItems: []},
   {usage: {prompt_tokens: 5, completion_tokens: 5}, choices: []},
   '[DONE]',
  ]),
  tool: async () => ({status: 'ERROR', error: {code: 'UNKNOWN_OUTCOME'}}),
 });
 await assert.rejects(() => l2.run({
  beforeToolRound: () => true,
  messages: [{role: 'user', text: 'unknown'}],
  config: {model: 'custom', modelId: 'm', key: 'k', profileLevel: 'L3'},
  snapshot: snap2, runId: snap2.taskId,
  signal: new AbortController().signal,
  checkpoint: async () => {},
  emit: e => unknownEvents.push(e),
  publish: async () => {},
  getOutput: () => '',
 }));
 assert.ok(unknownEvents.some(e => e.type === 'progress' && e.event === 'tool_end' && e.callId === 'u1' && e.unknownOutcome === true));
});

test('T05: Collab subagents emit progress without parent/child double-count and handle UNKNOWN_OUTCOME', async () => {
 let now = 20_000;
 const ctrl = createProgressController(null, {now: () => now});
 ctrl.start(now, {completedWork: 0, remainingWork: 0, initialProgress: 0});
 // Parent claims weight 40 including children; children of 20 + 20 absorb overlap -> total R remains 40!
 ctrl.addWork({id: 'collab:tree1:parent', kind: 'collab', weight: 40, includesChildren: true, allowDecrease: false}, now);
 assert.equal(ctrl.remainingWork, 40);
 ctrl.onCollabTaskEvent({treeId: 'tree1', taskId: 'childA', parentTaskId: 'parent', state: 'QUEUED', work: 20, revision: 1}, now);
 ctrl.onCollabTaskEvent({treeId: 'tree1', taskId: 'childB', parentTaskId: 'parent', state: 'QUEUED', work: 20, revision: 1}, now);
 assert.equal(ctrl.remainingWork, 40, 'child work included in parent must not double-count');

 // Duplicate QUEUED event is ignored.
 ctrl.onCollabTaskEvent({treeId: 'tree1', taskId: 'childA', parentTaskId: 'parent', state: 'QUEUED', work: 20, revision: 1}, now);
 assert.equal(ctrl.remainingWork, 40);

 ctrl.onCollabTaskEvent({treeId: 'tree1', taskId: 'childA', parentTaskId: 'parent', state: 'SUCCEEDED', work: 20, revision: 3}, now);
 assert.equal(ctrl.completedWork, 20);
 assert.equal(ctrl.remainingWork, 20);
 assert.equal(Math.round(ctrl.target), 50);

 // UNKNOWN_OUTCOME neither increments C nor triggers fake rework decrease.
 const cBefore = ctrl.completedWork;
 const rBefore = ctrl.remainingWork;
 ctrl.onCollabTaskEvent({treeId: 'tree1', taskId: 'childB', parentTaskId: 'parent', state: 'UNKNOWN_OUTCOME', work: 20, revision: 3}, now);
 assert.equal(ctrl.completedWork, cBefore);
 assert.equal(ctrl.remainingWork, rBefore);

 // Verify agent-executor emits collabProgress events at inspect/start/complete.
 const collabEvents = [];
 const treeId = 'tree-emit';
 const actorId = crypto.randomUUID();
 let claimed = false, completeError = null;
 const runner = createBrowserCollabRunner({
  actorId,
  roomId: 'room-c',
  config: {model: 'custom', modelId: 'm', key: 'k', profileLevel: 'L3'},
  profileSnapshot,
  audit: () => true,
  onEvent: e => { if (e.type === 'collabProgress') collabEvents.push(e); },
  api: async payload => {
   if (payload.op === 'inspect') {
    return {tree: {id: treeId, mode: 'AUTONOMOUS', originRoomId: 'room-c', limits: {maxConcurrentAgents: 1}, tasks: [{id: 'sub1', state: 'QUEUED'}]}};
   }
   if (payload.op === 'claim') {
    if (claimed) throw Object.assign(Error('none'), {code: 'COLLAB_NO_READY_TASK'});
    claimed = true;
    return {scope: {treeId, taskId: 'sub1', agentId: 'a1', parentAgentId: null, modelRunId: crypto.randomUUID(), profileLevel: 'L3', prompt: 'run child', capabilities: [], fence: 1, generation: 1}, previous: null, context: null, heartbeatSeconds: 60};
   }
   if (payload.op === 'verify' || payload.op === 'renew') return {ok: true};
   if (payload.op === 'model') return sse([{choices: [{delta: {content: 'child ok'}, finish_reason: 'stop'}], providerItems: []}, {usage: {prompt_tokens: 4, completion_tokens: 4}, choices: []}, '[DONE]']);
   if (payload.op === 'complete') { completeError = payload.errorCode; return {ok: true, state: payload.outcome}; }
   return {};
  },
 });
 const runRes = await runner.run(treeId);
 assert.deepEqual(collabEvents.map(e => e.state), ['QUEUED', 'RUNNING', 'SUCCEEDED'], `outcomes=${JSON.stringify(runRes.outcomes)} err=${completeError}`);
});

test('T06: deduplication, out-of-order rejection, and shouldApplySnapshot monotonic revisions', () => {
 let now = 30_000;
 const ctrl = createProgressController(null, {now: () => now});
 ctrl.start(now, {completedWork: 0, remainingWork: 20, initialProgress: 0});
 assert.equal(ctrl.addWork({id: 'u1', weight: 10, eventId: 'evt-1', revision: 2}, now).applied, true);
 assert.equal(ctrl.addWork({id: 'u2', weight: 10, eventId: 'evt-1', revision: 3}, now).applied, false, 'duplicate eventId ignored');
 assert.equal(ctrl.completeWork({id: 'u1', revision: 1}, now).applied, false, 'stale revision ignored');
 assert.equal(ctrl.completeWork({id: 'u1', revision: 2}, now).applied, true);

 const newer = ctrl.snapshot(now);
 const older = {...newer, revision: newer.revision - 1, display: 1};
 assert.equal(shouldApplySnapshot(newer, older), false);
 assert.equal(shouldApplySnapshot(older, newer), true);
 ctrl.restore(older, now);
 assert.equal(ctrl.revision, newer.revision, 'restore rejects stale snapshot');
});

test('T07: micro-change coalescing (<2%), major jump (>=5%), overlapping retreat, and reduced motion', () => {
 let now = 40_000;
 const ctrl = createProgressController(null, {now: () => now});
 ctrl.start(now, {completedWork: 50, remainingWork: 50}); // 50%
 // Tiny -1% drop (< 2%): coalesced, no transition spawned.
 ctrl.calibrate({completedWork: 49, remainingWork: 51, allowDecrease: true}, now);
 assert.equal(ctrl.snapshot(now).transition, null);
 // Second -1.5% drop makes cumulative delta 2.5% (>= 2%): triggers retreat.
 ctrl.calibrate({completedWork: 47.5, remainingWork: 52.5, allowDecrease: true}, now);
 assert.equal(ctrl.snapshot(now).transition?.kind, 'RETREAT');

 // Overlapping retreat mid-flight restarts from live display cleanly.
 now += 250;
 const midVal = ctrl.tick(now).progress;
 ctrl.calibrate({completedWork: 30, remainingWork: 70, allowDecrease: true}, now);
 const tr2 = ctrl.snapshot(now).transition;
 assert.equal(tr2?.kind, 'RETREAT');
 assert.ok(Math.abs(tr2.from - midVal) < 0.05);
 assert.equal(Math.round(tr2.to), 30);

 // Reduced motion snaps immediately without transition.
 ctrl.setReducedMotion(true);
 ctrl.calibrate({completedWork: 20, remainingWork: 80, allowDecrease: true}, now);
 assert.equal(ctrl.snapshot(now).transition, null);
 assert.equal(Math.round(ctrl.display), 20);
});

test('T08: signed starlight velocity sync, 85%+ slowdown, and smooth rate interpolation', () => {
 assert.deepEqual(computeStarlightSpeed(0), {periodSec: null, playbackRate: 0, signedRate: 0, direction: 0, active: false});
 const fwd = computeStarlightSpeed(6);
 assert.equal(fwd.direction, 1);
 assert.equal(fwd.periodSec, 1.5);
 assert.ok(fwd.signedRate > 0);
 const rev = computeStarlightSpeed(-6);
 assert.equal(rev.direction, -1);
 assert.equal(rev.periodSec, 1.5);
 assert.equal(rev.signedRate, -fwd.signedRate);
 assert.equal(computeStarlightSpeed(0.02).active, false);
 assert.ok(interpolateRate(1, -1, 200, 400) < 0, 'cubic ease-out crosses zero cleanly during 400ms transition');

 const lowState = computeDisplayStateAt({status: PROGRESS_STATUS.RUNNING, p0: 20, targetProgress: 20, v: 3, anchorAt: 0, predictCap: 34}, 100);
 const highState = computeDisplayStateAt({status: PROGRESS_STATUS.RUNNING, p0: 92, targetProgress: 92, v: 3, anchorAt: 0, predictCap: 98}, 100);
 assert.ok(highState.displayVelocity < lowState.displayVelocity, '85%+ region must slow down visibly');
});

test('T09–T13 & T15: long stall cap, pause/awaitAuth freeze, snapshot reload, fail/cancel hide, and zero-sensitive logs', () => {
 let now = 50_000;
 const logs = [];
 const ctrl = createProgressController(null, {now: () => now, taskId: 'secret-task', onCalibration: e => logs.push(e)});
 ctrl.start(now); // 8%
 now += 600_000; // 10 minutes with zero work evidence
 assert.ok(ctrl.display <= 22.1 && ctrl.display < 99, `stall crept too far: ${ctrl.display}`);

 const frozen = ctrl.display;
 ctrl.pause(now);
 assert.equal(isProgressVisible(ctrl.status), true);
 assert.equal(isStarlightActive(ctrl.status), false);
 now += 120_000;
 assert.equal(ctrl.display, frozen);
 const restored = createProgressController(ctrl.snapshot(now), {now: () => now + 60_000});
 assert.equal(restored.display, frozen);
 restored.awaitAuth(now);
 assert.equal(isStarlightActive(restored.status), false);
 restored.resume(now);
 assert.equal(isStarlightActive(restored.status), true);
 restored.fail(now);
 assert.equal(isProgressVisible(restored.status), false);
 restored.cancel(now);
 assert.equal(isProgressVisible(restored.status), false);
 assert.equal(ctrl.status, PROGRESS_STATUS.PAUSED);

 // Calibration audit payload contains only safe numeric/enum metadata.
 for (const entry of logs) {
  const keys = Object.keys(entry).sort();
  assert.deepEqual(keys, ['after', 'allowDecrease', 'before', 'completedWork', 'reason', 'remainingWork', 'revision', 'target', 'taskId']);
 }
});

test('T07b: completeWork and onStreamDelta during active RETREAT preserve retreat and predictCap', () => {
 let now = 60_000;
 const ctrl = createProgressController(null, {now: () => now});
 ctrl.start(now, {completedWork: 80, remainingWork: 20}); // 80%
 ctrl.addWork({id: 'extra-1', weight: 10}, now);
 // Trigger major retreat: add R=60 -> 80 / 170 = 47.06% over 600ms.
 ctrl.onLiveRequirementAdopted({batchId: 'b-retreat-keep', addedWork: 60}, now);
 const capAfterRetreat = ctrl.snapshot(now).predictCap;
 assert.equal(ctrl.snapshot(now).transition?.kind, 'RETREAT');

 // Mid-retreat stream delta must NOT abort the retreat or inflate predictCap.
 now += 200;
 ctrl.onStreamDelta(50, now);
 const snapAfterDelta = ctrl.snapshot(now);
 assert.equal(snapAfterDelta.transition?.kind, 'RETREAT');
 assert.equal(snapAfterDelta.predictCap, capAfterRetreat);

 // Mid-retreat completeWork whose new target (90 / 170 = 52.94%) is STILL below cur (~72%) must keep retreating smoothly.
 const curMid = ctrl.tick(now).progress;
 assert.ok(curMid > 55);
 ctrl.completeWork({id: 'extra-1'}, now);
 const snapAfterComplete = ctrl.snapshot(now);
 assert.equal(snapAfterComplete.transition?.kind, 'RETREAT');
 assert.ok(Math.abs(snapAfterComplete.transition.to - (90 / 170) * 100) < 0.05);
 assert.ok(Math.abs(snapAfterComplete.targetProgress - (90 / 170) * 100) < 0.05);

 // After remaining duration completes, display settles at the updated target (~52.94%).
 now += 450;
 const settled = ctrl.tick(now).progress;
 assert.ok(Math.abs(settled - (90 / 170) * 100) < 0.25, `expected ~52.94%, got ${settled}`);
});
