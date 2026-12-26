// Deterministic Node.js 22 micro-benchmark for Chat × AI PRD 50 components.
// Reports measured values from the local VM only — never fabricated production SLA numbers.

import { performance } from 'node:perf_hooks';
import { createSseEventDecoder } from '../modules/chat/ai-transport.mjs';
import { sliceTaskEvents, createTaskEvent } from '../modules/chat/ai-task-contract.mjs';
import { normalizeAiError, redactDiagnostic } from '../modules/chat/ai-error-contract.mjs';

const enc = new TextEncoder();

function percentile(sorted, p) {
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx] * 1000) / 1000;
}

// 1. SSE Decoder throughput over 10,000 chunked UTF-8 frames.
const FRAME_COUNT = 10000;
const frame = enc.encode('data: {"choices":[{"delta":{"content":"你好 Cluster 🚀"}}]}\n\n');
const sseStart = performance.now();
const dec = createSseEventDecoder();
let decoded = 0;
for (let i = 0; i < FRAME_COUNT; i++) {
  decoded += dec.push(frame.subarray(0, 19)).length;
  decoded += dec.push(frame.subarray(19)).length;
}
dec.push(enc.encode('data: [DONE]\n\n'));
const sseMs = performance.now() - sseStart;
const totalBytes = FRAME_COUNT * frame.byteLength;

// 2. Batched vs unbatched event flush write amplification.
const DELTA_COUNT = 400;
const flushSim = (batchSize) => {
  let dbWrites = 0;
  let buf = [];
  const t0 = performance.now();
  for (let i = 0; i < DELTA_COUNT; i++) {
    buf.push({ type: 'delta', payload: { text: 'x' } });
    if (buf.length >= batchSize) { dbWrites++; buf = []; }
  }
  if (buf.length) dbWrites++;
  return { dbWrites, ms: Math.round((performance.now() - t0) * 1000) / 1000 };
};
const unbatched = flushSim(1);
const batched = flushSim(8);

// 3. Cursor replay P50/P95 latency over 5,000 events.
const history = Array.from({ length: 5000 }, (_, i) => createTaskEvent({ taskId: 'bench-task', seq: i + 1, type: 'delta', payload: { text: 'tok' } }));
const replaySamples = [];
for (let i = 0; i < 200; i++) {
  const afterSeq = (i * 23) % 4900;
  const t0 = performance.now();
  sliceTaskEvents(history, afterSeq, 100);
  replaySamples.push(performance.now() - t0);
}
replaySamples.sort((a, b) => a - b);

// 4. Error normalize + redaction throughput & heap delta over 5,000 calls.
const heapBefore = process.memoryUsage().heapUsed;
const errStart = performance.now();
for (let i = 0; i < 5000; i++) {
  const cleaned = redactDiagnostic('Error Bearer tok_abc1234567890123 postgresql://u:p@ep.neon.tech/db');
  normalizeAiError('MODEL_RATE_LIMITED', { diagnostic: cleaned });
}
const errMs = performance.now() - errStart;
const heapAfter = process.memoryUsage().heapUsed;

console.log(JSON.stringify({
  runtime: `node ${process.version}`,
  platform: `${process.platform}-${process.arch}`,
  sseDecode: {
    frames: decoded,
    bytes: totalBytes,
    elapsedMs: Math.round(sseMs * 100) / 100,
    eventsPerSec: Math.round(decoded / (sseMs / 1000)),
    mbPerSec: Math.round((totalBytes / (1024 * 1024)) / (sseMs / 1000) * 100) / 100,
  },
  eventFlushBatching: {
    totalEvents: DELTA_COUNT,
    unbatchedWrites: unbatched.dbWrites,
    batchedWrites: batched.dbWrites,
    writeReductionFactor: Math.round((unbatched.dbWrites / batched.dbWrites) * 100) / 100,
  },
  cursorReplay: {
    historyEvents: history.length,
    samples: replaySamples.length,
    p50Ms: percentile(replaySamples, 50),
    p95Ms: percentile(replaySamples, 95),
  },
  errorNormalizeAndRedact: {
    calls: 5000,
    elapsedMs: Math.round(errMs * 100) / 100,
    opsPerSec: Math.round(5000 / (errMs / 1000)),
    heapDeltaBytes: heapAfter - heapBefore,
  },
}, null, 2));
