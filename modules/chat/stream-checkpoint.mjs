import {CHAT_POLICY} from '../core/ai-profile.mjs';
// Streaming text can be recovered from a periodic checkpoint. Other mutations
// (tool execution, accounting, completion) still use the room writer directly.
export function createStreamCheckpoint({
 delay = CHAT_POLICY.streamCheckpointMs, setTimer = setTimeout, clearTimer = clearTimeout, onError = () => {},
} = {}) {
 let pending = null, timer = null, inflight = null, closed = false;

 function cancel() {
  pending = null;
  if (timer !== null) { clearTimer(timer); timer = null; }
 }

 function arm() {
  if (closed || !pending || timer !== null || inflight) return;
  timer = setTimer(() => { timer = null; flush(); }, delay);
 }

 function flush() {
  if (closed || !pending) return inflight;
  // Call synchronously: the caller may be about to release the room/actor.
  const save = pending;
  cancel();
  let result;
  try { result = save(); } catch (error) { onError(error); return inflight; }
  const operation = Promise.resolve(result);
  inflight = operation;
  const done = () => {
   if (inflight !== operation) return;
   inflight = null;
   arm();
  };
  void operation.then(done, error => { try { onError(error); } finally { done(); } });
  return operation;
 }

 return {
  defer(save) {
   if (closed) return;
   pending = save;
   arm();
  },
  // A full snapshot already includes all pending text; don't queue it twice.
  cancel, flush,
  close() {
   if (closed) return inflight;
   const finalWrite = flush();
   closed = true;
   cancel();
   return finalWrite;
  },
 };
}
