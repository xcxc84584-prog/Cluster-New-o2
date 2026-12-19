// Actor-scoped encrypted IndexedDB. Only opaque room IDs and sort timestamps
// are outside encryption; transcripts, attachment names, and search text are not.
const request = r => new Promise((resolve, reject) => {
 r.onsuccess = () => resolve(r.result);
 r.onerror = () => reject(r.error);
});
const committed = t => new Promise((resolve, reject) => {
 t.oncomplete = resolve;
 t.onabort = () => reject(t.error || Error('CHAT_TRANSACTION_ABORTED'));
});
const stores = ['actors', 'rooms', 'history', 'search'];
const enc = new TextEncoder(), dec = new TextDecoder();
const text = value => String(value ?? '');
function describe(room) {
 const messages = room.messages || [], draft = text(room.draft), pending = room.pending || [];
 const title = room.customName || messages.find(m => m.role === 'user' && text(m.text).trim())?.text.trim().split('\n')[0]
  || messages[0]?.files?.[0]?.name || draft || pending[0]?.name || '';
 const fields = [room.customName, draft, ...pending.map(f => f.name)];
 for (const m of messages) { fields.push(m.text); for (const f of m.files || []) fields.push(f.name); }
 return { summary: { id: room.id, title: title.slice(0, 300), time: room.time },
  visible: Boolean(messages.length || room.customName || draft || pending.length),
  fields: fields.filter(Boolean).map(v => text(v).toLowerCase()) };
}

export async function openChatStore(actor) {
 let release;
 const held = new Promise(resolve => { release = resolve; });
 const acquired = await new Promise((resolve, reject) => {
  navigator.locks.request('cluster-o2-chat-writer:' + actor, { ifAvailable: true }, async lock => {
   resolve(Boolean(lock)); if (lock) await held;
  }).catch(reject);
 });
 if (!acquired) throw Error('CHAT_OPEN_IN_ANOTHER_TAB');
 let db;
 try {
  const r = indexedDB.open('cluster-o2-chat-v1', 2);
  let abandoned = false;
  r.onupgradeneeded = ev => {
   if (abandoned) { r.transaction.abort(); return; }
   if (!ev.oldVersion) r.result.createObjectStore('actors');
   r.result.createObjectStore('rooms');
   r.result.createObjectStore('history').createIndex('recent', 'order', { unique: true });
   r.result.createObjectStore('search');
  };
  db = await new Promise((resolve, reject) => {
   r.onblocked = () => { abandoned = true; reject(Error('CHAT_CLOSE_OLD_TAB')); };
   r.onerror = () => reject(r.error);
   r.onsuccess = () => { if (abandoned) r.result.close(); else resolve(r.result); };
  });
  db.onversionchange = () => db.close();
  const keyId = actor + ':key', legacyId = actor + ':data', pointerId = actor + ':current', credentialId = actor + ':credentials';
  const get = (store, id) => request(db.transaction(store).objectStore(store).get(id));
  const write = (names, apply) => {
   const tx = db.transaction(names, 'readwrite');
   const done = committed(tx);
   try { apply(name => tx.objectStore(name)); } catch (e) { tx.abort(); return done.catch(() => { throw e; }); }
   return done;
  };
  let key = await get('actors', keyId);
  if (!key) {
   key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
   await write(['actors'], s => s('actors').put(key, keyId));
  }
  const seal = async (id, value) => {
   const iv = crypto.getRandomValues(new Uint8Array(12));
   const data = await crypto.subtle.encrypt({ name:'AES-GCM', iv, additionalData:enc.encode(id) }, key, enc.encode(JSON.stringify(value)));
   return { iv, data };
  };
  const unseal = async (id, record) => {
   if (!record) return null;
   const bytes = await crypto.subtle.decrypt({ name:'AES-GCM', iv:record.iv, additionalData:enc.encode(id) }, key, record.data);
   return JSON.parse(dec.decode(bytes));
  };
  const roomKey = id => [actor, id];
  const context = (kind, id) => JSON.stringify([kind, actor, id]);
  const prepare = async room => {
   if (typeof room.id !== 'string' || !room.id) throw Error('INVALID_CHAT_ID');
   const { summary, visible, fields } = describe(room);
   const [body, note, terms] = await Promise.all([
    seal(context('room', room.id), room),
    visible ? seal(context('history', room.id), summary) : null,
    visible ? seal(context('search', room.id), fields) : null,
   ]);
   return { id:room.id, body, note, terms, order:[actor, Date.parse(room.time) || 0, room.id] };
  };
  const putRoom = (s, entry) => {
   const id = roomKey(entry.id);
   s('rooms').put(entry.body, id);
   if (entry.note) {
    s('history').put({ ...entry.note, order:entry.order }, id);
    s('search').put(entry.terms, id);
   } else {
    s('history').delete(id);
    s('search').delete(id);
   }
  };
  const legacy = await unseal(legacyId, await get('actors', legacyId));
  if (legacy) {
   // V14 encrypted all rooms in one record. Decode it once, then atomically
   // install the split records and remove the superseded snapshot.
   if (!Array.isArray(legacy.chats)) throw Error('INVALID_LEGACY_CHAT_STORE');
   const entries = [];
   for (const room of legacy.chats) entries.push(await prepare(room));
   const pointer = await seal(pointerId, legacy.chatId || null);
   await write(stores, s => {
    for (const entry of entries) putRoom(s, entry);
    s('actors').put(pointer, pointerId);
    s('actors').delete(legacyId);
   });
  }
  const summaries = async (after, max = 6) => {
   const range = IDBKeyRange.bound([actor], after || [actor, []], true, true);
   const index = db.transaction('history').objectStore('history').index('recent');
   const rows = await new Promise((resolve, reject) => {
    const found = [], r = index.openCursor(range, 'prev');
    r.onerror = () => reject(r.error);
    r.onsuccess = () => {
     const cursor = r.result;
     if (!cursor) { resolve(found); return; }
     found.push(cursor.value);
     if (found.length >= max) resolve(found); else cursor.continue();
    };
   });
   return Promise.all(rows.map(async row => ({
    ...await unseal(context('history', row.order[2]), row), cursor:row.order,
   })));
  };
  return {
   active: async () => unseal(pointerId, await get('actors', pointerId)),
   read: async id => unseal(context('room', id), await get('rooms', roomKey(id))),
   summaries,
   terms: async id => unseal(context('search', id), await get('search', roomKey(id))),
   async save(room) {
    const [entry, pointer] = await Promise.all([prepare(room), seal(pointerId, room.id)]);
    return write(stores, s => { putRoom(s, entry); s('actors').put(pointer, pointerId); });
   },
   async remove(ids, activeId, credentials) {
    const [pointer, credential] = await Promise.all([seal(pointerId, activeId), seal(credentialId, credentials)]);
    return write(stores, s => {
     for (const id of ids) for (const name of ['rooms', 'history', 'search']) s(name).delete(roomKey(id));
     s('actors').put(pointer, pointerId);
     s('actors').put(credential, credentialId);
    });
   },
   loadCredentials: async () => unseal(credentialId, await get('actors', credentialId)),
   async saveCredentials(values) {
    const record = await seal(credentialId, values);
    return write(['actors'], s => s('actors').put(record, credentialId));
   },
   close() { db.close(); release(); },
  };
 } catch (e) { db?.close(); release(); throw e; }
}
