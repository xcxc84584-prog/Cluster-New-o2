// Actor- and room-scoped Chat domain service wrapping the local storage port.
// Exposes only bounded, safe projections to cross-module callers (Extension mAPI).
// Never exposes raw IndexedDB handles, credentials, or API keys (PRD 11, 13).

const safeErr = (code, message) => Object.assign(Error(message || code), { code });
const MAX_PAGE = 100;
const MAX_ATTACHMENT_CHUNK = 256 * 1024;
const SAFE_ID = /^[a-zA-Z0-9._:-]{1,128}$/;

function assertRoomId(roomId) {
  if (typeof roomId !== 'string' || !SAFE_ID.test(roomId)) throw safeErr('INVALID_ARGUMENT', 'Invalid roomId');
  return roomId;
}

function projectRoom(room) {
  if (!room || typeof room !== 'object') return null;
  return {
    id: room.id,
    name: typeof room.name === 'string' ? room.name : '',
    createdAt: room.createdAt ?? null,
    updatedAt: room.updatedAt ?? null,
    kind: room.kind || 'chat',
    messageCount: Array.isArray(room.messages) ? room.messages.length : (room.messageCount ?? null),
    hasActiveTask: Boolean(room.run?.state === 0 || (room.run?.remoteTaskId && !room.run?.remoteReplayComplete)),
  };
}

function projectMessage(msg) {
  if (!msg || typeof msg !== 'object') return null;
  return {
    id: msg.id ?? (Number.isSafeInteger(msg._seq) ? String(msg._seq) : null),
    seq: Number.isSafeInteger(msg._seq) ? msg._seq : null,
    role: msg.role || 'user',
    text: typeof msg.text === 'string' ? msg.text : '',
    createdAt: msg.createdAt ?? null,
    favorite: Boolean(msg.favorite),
    files: Array.isArray(msg.files)
      ? msg.files.map(f => ({ id: f.id, name: f.name || '', type: f.type || '', size: Number.isFinite(f.size) ? f.size : null, artifactId: f.artifactId ?? null }))
      : [],
  };
}

export function createChatService({
  store,
  actorId = '',
  audit = null,
  historyExport = null,
  historyImport = null,
} = {}) {
  const requireStore = () => {
    if (!store) throw safeErr('PROVIDER_UNAVAILABLE', 'Chat store unavailable');
    return store;
  };
  const emitAudit = (eventType, status, detail = {}) => {
    if (typeof audit === 'function') {
      try { audit({ plugin_id: 'chat-service', event_type: eventType, status, actor_id: actorId || null, ...detail }); } catch {}
    }
  };
  const readRoomRaw = async (roomId) => {
    const s = requireStore();
    const id = assertRoomId(roomId);
    const data = typeof s.get === 'function' ? await s.get(id) : (typeof s.read === 'function' ? await s.read(id) : null);
    if (!data) throw safeErr('NOT_FOUND', 'Chat room not found');
    return data.room ? data.room : data;
  };

  return Object.freeze({
    async listRooms({ limit = 50, offset = 0 } = {}) {
      const s = requireStore();
      const cap = Number.isInteger(limit) && limit > 0 ? Math.min(limit, MAX_PAGE) : 50;
      const start = Number.isInteger(offset) && offset >= 0 ? offset : 0;
      const all = typeof s.list === 'function' ? await s.list() : [];
      const rows = Array.isArray(all) ? all : [];
      return {
        items: rows.slice(start, start + cap).map(r => projectRoom(r.room || r)).filter(Boolean),
        total: rows.length,
        offset: start,
        limit: cap,
        hasMore: start + cap < rows.length,
      };
    },
    async readRoom({ roomId } = {}) {
      return { room: projectRoom(await readRoomRaw(roomId)) };
    },
    async createRoom({ name = '', kind = 'chat' } = {}) {
      const s = requireStore();
      if (typeof s.create !== 'function' && typeof s.put !== 'function' && typeof s.save !== 'function') {
        throw safeErr('API_NOT_IMPLEMENTED', 'Room creation not supported by store adapter');
      }
      const id = globalThis.crypto.randomUUID();
      const now = Date.now();
      const room = { id, name: String(name).slice(0, 128), kind: kind === 'mindmap' ? 'mindmap' : 'chat', createdAt: now, updatedAt: now, messages: [] };
      if (typeof s.create === 'function') await s.create(room);
      else if (typeof s.put === 'function') await s.put(id, room);
      else await s.save(room);
      emitAudit('CHAT_ROOM_CREATED', 'SUCCESS', { room_id: id });
      return { room: projectRoom(room) };
    },
    async updateRoom({ roomId, name } = {}) {
      const s = requireStore();
      const room = await readRoomRaw(roomId);
      if (typeof name === 'string') room.name = name.slice(0, 128);
      room.updatedAt = Date.now();
      if (typeof s.put === 'function') await s.put(room.id, room);
      else if (typeof s.save === 'function') await s.save(room);
      else throw safeErr('API_NOT_IMPLEMENTED', 'Room update not supported by store adapter');
      emitAudit('CHAT_ROOM_UPDATED', 'SUCCESS', { room_id: room.id });
      return { room: projectRoom(room) };
    },
    async deleteRoom({ roomId } = {}) {
      const s = requireStore();
      const id = assertRoomId(roomId);
      if (typeof s.remove !== 'function' && typeof s.delete !== 'function') {
        throw safeErr('API_NOT_IMPLEMENTED', 'Room deletion not supported by store adapter');
      }
      if (typeof s.remove === 'function') await s.remove(id);
      else await s.delete(id);
      emitAudit('CHAT_ROOM_DELETED', 'SUCCESS', { room_id: id });
      return { deleted: true, roomId: id };
    },
    async listMessages({ roomId, limit = 50, offset = 0 } = {}) {
      const room = await readRoomRaw(roomId);
      const msgs = Array.isArray(room.messages) ? room.messages : [];
      const cap = Number.isInteger(limit) && limit > 0 ? Math.min(limit, MAX_PAGE) : 50;
      const start = Number.isInteger(offset) && offset >= 0 ? offset : 0;
      return {
        roomId: room.id,
        items: msgs.slice(start, start + cap).map(projectMessage).filter(Boolean),
        total: msgs.length,
        offset: start,
        limit: cap,
        hasMore: start + cap < msgs.length,
      };
    },
    async readMessage({ roomId, messageId } = {}) {
      const room = await readRoomRaw(roomId);
      const msgs = Array.isArray(room.messages) ? room.messages : [];
      const target = messageId
        ? msgs.find(m => m.id === messageId || String(m._seq) === String(messageId))
        : msgs.at(-1);
      if (!target) return { roomId: room.id, message: null };
      return { roomId: room.id, message: projectMessage(target) };
    },
    async sendMessage({ roomId, text } = {}) {
      // Strictly stores a user message; does NOT trigger paid model execution.
      const s = requireStore();
      const room = await readRoomRaw(roomId);
      if (typeof text !== 'string' || !text.trim() || text.length > 32768) {
        throw safeErr('INVALID_ARGUMENT', 'Message text must be 1..32768 characters');
      }
      const msgs = Array.isArray(room.messages) ? room.messages : (room.messages = []);
      const seq = (msgs.at(-1)?._seq ?? msgs.length) + 1;
      const msg = { id: globalThis.crypto.randomUUID(), _seq: seq, role: 'user', text, createdAt: Date.now(), files: [] };
      msgs.push(msg);
      room.updatedAt = Date.now();
      if (typeof s.put === 'function') await s.put(room.id, room);
      else if (typeof s.save === 'function') await s.save(room);
      else throw safeErr('API_NOT_IMPLEMENTED', 'Message send not supported by store adapter');
      emitAudit('CHAT_MESSAGE_SENT', 'SUCCESS', { room_id: room.id, message_id: msg.id });
      return { roomId: room.id, message: projectMessage(msg) };
    },
    async updateMessage({ roomId, messageId, text, favorite } = {}) {
      const s = requireStore();
      const room = await readRoomRaw(roomId);
      const msgs = Array.isArray(room.messages) ? room.messages : [];
      const target = msgs.find(m => m.id === messageId || String(m._seq) === String(messageId));
      if (!target) throw safeErr('NOT_FOUND', 'Message not found');
      if (typeof text === 'string') {
        if (text.length > 32768) throw safeErr('INVALID_ARGUMENT', 'Message too large');
        target.text = text;
      }
      if (typeof favorite === 'boolean') target.favorite = favorite;
      room.updatedAt = Date.now();
      if (typeof s.put === 'function') await s.put(room.id, room);
      else if (typeof s.save === 'function') await s.save(room);
      else throw safeErr('API_NOT_IMPLEMENTED', 'Message update not supported by store adapter');
      emitAudit('CHAT_MESSAGE_UPDATED', 'SUCCESS', { room_id: room.id, message_id: target.id || String(target._seq) });
      return { roomId: room.id, message: projectMessage(target) };
    },
    async deleteMessage({ roomId, messageId } = {}) {
      const s = requireStore();
      const room = await readRoomRaw(roomId);
      const msgs = Array.isArray(room.messages) ? room.messages : [];
      const idx = msgs.findIndex(m => m.id === messageId || String(m._seq) === String(messageId));
      if (idx < 0) throw safeErr('NOT_FOUND', 'Message not found');
      msgs.splice(idx, 1);
      room.updatedAt = Date.now();
      if (typeof s.put === 'function') await s.put(room.id, room);
      else if (typeof s.save === 'function') await s.save(room);
      else throw safeErr('API_NOT_IMPLEMENTED', 'Message delete not supported by store adapter');
      emitAudit('CHAT_MESSAGE_DELETED', 'SUCCESS', { room_id: room.id, message_id: String(messageId) });
      return { deleted: true, roomId: room.id, messageId: String(messageId) };
    },
    async listAttachments({ roomId } = {}) {
      const room = await readRoomRaw(roomId);
      const items = [];
      for (const m of (room.messages || [])) {
        for (const f of (m.files || [])) {
          items.push({ id: f.id, name: f.name || '', type: f.type || '', size: Number.isFinite(f.size) ? f.size : null, messageId: m.id ?? String(m._seq ?? '') });
        }
      }
      return { roomId: room.id, items };
    },
    async readAttachment({ roomId, fileId, offset = 0, length = MAX_ATTACHMENT_CHUNK } = {}) {
      const s = requireStore();
      const id = assertRoomId(roomId);
      if (typeof s.file !== 'function') throw safeErr('API_NOT_IMPLEMENTED', 'Attachment read not supported');
      const full = await s.file(id, { id: fileId });
      if (!full) throw safeErr('NOT_FOUND', 'Attachment not found');
      const start = Number.isInteger(offset) && offset >= 0 ? offset : 0;
      const cap = Number.isInteger(length) && length > 0 ? Math.min(length, MAX_ATTACHMENT_CHUNK) : MAX_ATTACHMENT_CHUNK;
      const data = full instanceof Uint8Array
        ? full.slice(start, start + cap)
        : (full.data instanceof Uint8Array ? full.data.slice(start, start + cap) : null);
      return {
        roomId: id,
        fileId,
        name: full.name || '',
        type: full.type || '',
        totalBytes: full.size ?? (full instanceof Uint8Array ? full.byteLength : null),
        offset: start,
        length: data ? data.byteLength : 0,
        hasMore: data && full.size ? start + data.byteLength < full.size : false,
        chunkBase64: data ? (typeof Buffer !== 'undefined' ? Buffer.from(data).toString('base64') : btoa(String.fromCharCode(...data))) : null,
      };
    },
    async exportHistory(args = {}) {
      if (typeof historyExport !== 'function') throw safeErr('API_NOT_IMPLEMENTED', 'History export unavailable');
      return historyExport(args);
    },
    async importHistory(args = {}) {
      if (typeof historyImport !== 'function') throw safeErr('API_NOT_IMPLEMENTED', 'History import unavailable');
      return historyImport(args);
    },
  });
}
