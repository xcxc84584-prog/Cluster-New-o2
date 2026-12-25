// Pure, serializable live-injection queue for active Chat Agent tasks (PRD 13-19, 38, 39).
// Holds no DOM, storage, or provider references; persistence remains owned by the room store.

export const LIVE_QUEUE_STATUS = Object.freeze({
 PENDING: 'PENDING',
 DELIVERED: 'DELIVERED',
 ACKNOWLEDGED: 'ACKNOWLEDGED',
 ADOPTED: 'ADOPTED',
 FAILED: 'FAILED',
});

const DEFAULT_MAX_ITEMS = 32;
const ALLOWED_NEXT = Object.freeze({
 PENDING: new Set(['DELIVERED', 'FAILED']),
 DELIVERED: new Set(['PENDING', 'ACKNOWLEDGED', 'ADOPTED', 'FAILED']),
 ACKNOWLEDGED: new Set(['ADOPTED', 'FAILED']),
 ADOPTED: new Set(),
 FAILED: new Set(),
});

const fail = code => Object.assign(Error(code), { code });
const cleanCode = code => {
 if (typeof code !== 'string') return 'LIVE_INJECTION_FAILED';
 const cleaned = code.replace(/[^A-Z0-9_]/g, '').slice(0, 64);
 return cleaned || 'LIVE_INJECTION_FAILED';
};

function cloneFileDescriptor(file) {
 if (!file || typeof file !== 'object') return null;
 const out = {};
 for (const key of ['_file', 'name', 'type', 'size', '_chunked', '_viewable', 'artifactId', 'artifactVersion', 'width', 'height', 'data']) {
  if (file[key] !== undefined) out[key] = file[key];
 }
 return out;
}

function normalizeItem(raw, { taskId, roomId }) {
 if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null;
 const status = Object.hasOwn(LIVE_QUEUE_STATUS, raw.status) ? raw.status : LIVE_QUEUE_STATUS.PENDING;
 return {
  id: raw.id,
  taskId: typeof raw.taskId === 'string' && raw.taskId ? raw.taskId : (taskId ?? null),
  roomId: typeof raw.roomId === 'string' && raw.roomId ? raw.roomId : (roomId ?? null),
  createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : new Date().toISOString(),
  text: typeof raw.text === 'string' ? raw.text : '',
  files: Array.isArray(raw.files) ? raw.files.map(cloneFileDescriptor).filter(Boolean) : [],
  messageSeq: Number.isSafeInteger(raw.messageSeq) ? raw.messageSeq : null,
  status,
  batchId: typeof raw.batchId === 'string' && raw.batchId ? raw.batchId : null,
  deliveredAt: typeof raw.deliveredAt === 'string' ? raw.deliveredAt : null,
  acknowledgedAt: typeof raw.acknowledgedAt === 'string' ? raw.acknowledgedAt : null,
  adoptedAt: typeof raw.adoptedAt === 'string' ? raw.adoptedAt : null,
  errorCode: typeof raw.errorCode === 'string' ? raw.errorCode : null,
  modelAttachments: Boolean(raw.modelAttachments),
 };
}

function sortByCreatedAt(items) {
 return items.slice().sort((a, b) => {
  const ta = Date.parse(a.createdAt), tb = Date.parse(b.createdAt);
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
 });
}

export function createLiveQueue(initialItems = [], { taskId = null, roomId = null, maxItems = DEFAULT_MAX_ITEMS } = {}) {
 if (!Number.isSafeInteger(maxItems) || maxItems < 1) throw fail('LIVE_QUEUE_LIMIT_INVALID');
 const items = [];
 const byId = new Map();
 if (Array.isArray(initialItems)) {
  for (const raw of initialItems) {
   const item = normalizeItem(raw, { taskId, roomId });
   if (!item || byId.has(item.id)) continue;
   items.push(item);
   byId.set(item.id, item);
  }
 }

 const transition = (item, next, now, extra = {}) => {
  if (!ALLOWED_NEXT[item.status]?.has(next)) return false;
  item.status = next;
  if (next === LIVE_QUEUE_STATUS.PENDING) {
   item.batchId = null;
   item.deliveredAt = null;
   item.errorCode = null;
  } else if (next === LIVE_QUEUE_STATUS.DELIVERED) {
   item.batchId = extra.batchId ?? item.batchId;
   item.deliveredAt = now;
   item.errorCode = null;
  } else if (next === LIVE_QUEUE_STATUS.ACKNOWLEDGED) {
   item.acknowledgedAt = now;
  } else if (next === LIVE_QUEUE_STATUS.ADOPTED) {
   if (!item.acknowledgedAt) item.acknowledgedAt = now;
   item.adoptedAt = now;
  } else if (next === LIVE_QUEUE_STATUS.FAILED) {
   item.errorCode = cleanCode(extra.errorCode);
  }
  return true;
 };

 const selectTargets = idsOrBatchId => {
  if (Array.isArray(idsOrBatchId)) {
   const wanted = new Set(idsOrBatchId);
   return items.filter(it => wanted.has(it.id));
  }
  if (typeof idsOrBatchId === 'string' && idsOrBatchId) {
   return items.filter(it => it.batchId === idsOrBatchId || it.id === idsOrBatchId);
  }
  return items.filter(it => it.status === LIVE_QUEUE_STATUS.PENDING || it.status === LIVE_QUEUE_STATUS.DELIVERED);
 };

 return Object.freeze({
  get size() { return items.length; },
  enqueue({ id = crypto.randomUUID(), text = '', files = [], messageSeq = null, modelAttachments = false, createdAt = new Date().toISOString() } = {}) {
   const safeText = typeof text === 'string' ? text : '';
   const safeFiles = Array.isArray(files) ? files.map(cloneFileDescriptor).filter(Boolean) : [];
   if (!safeText.trim() && !safeFiles.length) throw fail('LIVE_QUEUE_EMPTY');
   if (typeof id !== 'string' || !id) throw fail('LIVE_QUEUE_ID_INVALID');
   if (byId.has(id)) throw fail('LIVE_QUEUE_DUPLICATE');
   const activeCount = items.filter(it => it.status !== LIVE_QUEUE_STATUS.ADOPTED && it.status !== LIVE_QUEUE_STATUS.FAILED).length;
   if (activeCount >= maxItems) throw fail('LIVE_QUEUE_LIMIT');
   const item = {
    id,
    taskId,
    roomId,
    createdAt: typeof createdAt === 'string' && createdAt ? createdAt : new Date().toISOString(),
    text: safeText,
    files: safeFiles,
    messageSeq: Number.isSafeInteger(messageSeq) ? messageSeq : null,
    status: LIVE_QUEUE_STATUS.PENDING,
    batchId: null,
    deliveredAt: null,
    acknowledgedAt: null,
    adoptedAt: null,
    errorCode: null,
    modelAttachments: Boolean(modelAttachments),
   };
   items.push(item);
   byId.set(id, item);
   return structuredClone(item);
  },
  remove(id) {
   const idx = items.findIndex(it => it.id === id);
   if (idx === -1) return false;
   if (items[idx].status !== LIVE_QUEUE_STATUS.PENDING) return false;
   const [removed] = items.splice(idx, 1);
   byId.delete(removed.id);
   return true;
  },
  hasPending() {
   return items.some(it => it.status === LIVE_QUEUE_STATUS.PENDING);
  },
  pendingCount() {
   return items.reduce((n, it) => n + (it.status === LIVE_QUEUE_STATUS.PENDING ? 1 : 0), 0);
  },
  get(id) {
   const item = byId.get(id);
   return item ? structuredClone(item) : null;
  },
  drainPending({ batchId = crypto.randomUUID(), now = new Date().toISOString() } = {}) {
   const pending = sortByCreatedAt(items.filter(it => it.status === LIVE_QUEUE_STATUS.PENDING));
   if (!pending.length) return null;
   for (const item of pending) transition(item, LIVE_QUEUE_STATUS.DELIVERED, now, { batchId });
   return { batchId, items: pending.map(it => structuredClone(it)) };
  },
  requeueBatch(batchId) {
   if (typeof batchId !== 'string' || !batchId) return 0;
   let count = 0;
   for (const item of items) {
    if (item.batchId === batchId && item.status === LIVE_QUEUE_STATUS.DELIVERED) {
     if (transition(item, LIVE_QUEUE_STATUS.PENDING, null)) count++;
    }
   }
   return count;
  },
  markAcknowledged(batchId, now = new Date().toISOString()) {
   if (typeof batchId !== 'string' || !batchId) return [];
   const updated = [];
   for (const item of items) {
    if (item.batchId === batchId && transition(item, LIVE_QUEUE_STATUS.ACKNOWLEDGED, now)) {
     updated.push(item.id);
    }
   }
   return updated;
  },
  markAdopted(batchId, now = new Date().toISOString()) {
   if (typeof batchId !== 'string' || !batchId) return [];
   const updated = [];
   for (const item of items) {
    if (item.batchId === batchId && transition(item, LIVE_QUEUE_STATUS.ADOPTED, now)) {
     updated.push(item.id);
    }
   }
   return updated;
  },
  markFailed(idsOrBatchId, errorCode = 'LIVE_INJECTION_FAILED', now = new Date().toISOString()) {
   const updated = [];
   for (const item of selectTargets(idsOrBatchId)) {
    if (transition(item, LIVE_QUEUE_STATUS.FAILED, now, { errorCode })) {
     updated.push(item.id);
    }
   }
   return updated;
  },
  snapshot() {
   return items.map(it => structuredClone(it));
  },
 });
}

export function buildInjectedUserTurn(items, { activeCollabTrees = [], attachmentParts = [] } = {}) {
 if (!Array.isArray(items) || !items.length) throw fail('LIVE_QUEUE_EMPTY');
 const ordered = sortByCreatedAt(items);
 const lines = [`[Live user follow-up during active task — ${ordered.length} message(s)]`];
 ordered.forEach((item, index) => {
  const prefix = ordered.length > 1 ? `${index + 1}. ` : '';
  const body = String(item.text || '').trim();
  const fileNote = item.files?.length ? ` [Attached ${item.files.length} file(s)]` : '';
  if (body) lines.push(`${prefix}${body}${fileNote}`);
  else if (fileNote) lines.push(`${prefix}(attachment follow-up)${fileNote}`);
 });
 const trees = Array.isArray(activeCollabTrees)
  ? activeCollabTrees.filter(t => typeof t === 'string' && t.trim()).slice(0, 8)
  : [];
 if (trees.length) {
  lines.push(`[Active Collab trees: ${trees.join(', ')} — if requirements changed, coordinate affected subagents via authorized wps collab commands without bypassing permissions or fencing.]`);
 }
 const text = lines.join('\n');
 const safeParts = Array.isArray(attachmentParts) ? attachmentParts.filter(Boolean) : [];
 if (safeParts.length) {
  return {
   role: 'user',
   content: [{ type: 'input_text', text }, ...safeParts],
   _liveBatch: true,
  };
 }
 return { role: 'user', content: text, _liveBatch: true };
}
