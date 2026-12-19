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

// Hold locks only for the current room; unrelated rooms and tabs can coexist.
const tryLock = (name, mode = 'exclusive') => new Promise((resolve, reject) => {
 let release;
 const held = new Promise(done => { release = done; });
 navigator.locks.request(name, { ifAvailable:true, mode }, async lock => {
  if (!lock) { resolve(null); return; }
  resolve(release);
  await held;
 }).catch(reject);
});
const fault = code => Object.assign(new Error(code), { code });

export async function openChatStore(actor) {
 // V15 used this same name exclusively for the entire actor. A shared guard
 // allows new tabs to coexist but prevents older builds from writing blindly.
 const guard = await tryLock('cluster-o2-chat-writer:' + actor, 'shared');
 if (!guard) throw fault('CHAT_CLOSE_OLD_TAB');
 const underMutation = fn => navigator.locks.request('cluster-o2-chat-mutation:' + actor, fn);
 const claims = new Map();
 const roomLock = id => 'cluster-o2-chat-room:' + JSON.stringify([actor, id]);
 let db, closed = false;
 const releaseRoom = id => { claims.get(id)?.(); claims.delete(id); };
 const close = () => {
  if (closed) return;
  closed = true;
  for (const id of claims.keys()) releaseRoom(id);
  db?.close();
  guard();
 };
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
  db.onversionchange = close;
  const keyId = actor + ':key', legacyId = actor + ':data', pointerId = actor + ':current', credentialId = actor + ':credentials';
  const get = (store, id) => request(db.transaction(store).objectStore(store).get(id));
  const write = (names, apply) => {
   const tx = db.transaction(names, 'readwrite');
   const done = committed(tx);
   try { apply(name => tx.objectStore(name)); } catch (e) { tx.abort(); return done.catch(() => { throw e; }); }
   return done;
  };
  const key = await underMutation(async () => {
   let value = await get('actors', keyId);
   if (!value) {
    value = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await write(['actors'], s => s('actors').put(value, keyId));
   }
   return value;
  });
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
  await underMutation(async () => {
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
  });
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
  const active = async () => unseal(pointerId, await get('actors', pointerId));
  const read = async id => unseal(context('room', id), await get('rooms', roomKey(id)));
  const modelPreferenceId = actor + ':model-preference';
  const initialCredentials = new Map();
  const readCredentials = async () => new Map(await unseal(credentialId, await get('actors', credentialId)) || []);
  return {
   active, read, summaries, close,
   release(id) { initialCredentials.delete(id); releaseRoom(id); },
   terms: async id => unseal(context('search', id), await get('search', roomKey(id))),
   async claim(id, { create = false } = {}) {
    if (typeof id !== 'string' || !id || closed) throw fault('INVALID_CHAT_ID');
    if (claims.has(id)) throw fault('CHAT_ALREADY_CLAIMED');
    const release = await tryLock(roomLock(id));
    if (!release) return null;
    try {
     const room = await read(id);
     if (closed || (create ? room !== null : room === null)) { release(); return null; }
     const preference = create ? await unseal(modelPreferenceId, await get('actors', modelPreferenceId)) : null;
     const credential = create ? preference?.credential : (await readCredentials()).get(id);
     if (closed) { release(); return null; }
     claims.set(id, release);
     if (create && typeof credential === 'string' && credential) initialCredentials.set(id, credential);
     return { room, credential:typeof credential === 'string' ? credential : null, modelPreference:preference?.bound ?? null };
    } catch (e) { release(); throw e; }
   },
   async save(room, { credential, rememberModel = false } = {}) {
    const lease = claims.get(room.id);
    if (!lease || closed) throw fault('CHAT_ROOM_NOT_OWNED');
    const entry = await prepare(room);
    return underMutation(async () => {
     if (claims.get(room.id) !== lease || closed) throw fault('CHAT_ROOM_NOT_OWNED');
     let sealedCredential;
     const effectiveCredential = credential === undefined ? initialCredentials.get(room.id) : credential;
     if (effectiveCredential !== undefined) {
      const values = await readCredentials();
      if (typeof effectiveCredential === 'string' && effectiveCredential) values.set(room.id, effectiveCredential);
      else if (effectiveCredential === null) values.delete(room.id);
      else throw fault('INVALID_CHAT_CREDENTIAL');
      sealedCredential = await seal(credentialId, [...values]);
     }
     const modelPreference = rememberModel ? await seal(modelPreferenceId, {
      bound:{model:room.bound.model,modelId:room.bound.modelId,replies:room.bound.replies},
      credential:effectiveCredential ?? null,
     }) : null;
     const pointer = await seal(pointerId, room.id);
     if (claims.get(room.id) !== lease || closed) throw fault('CHAT_ROOM_NOT_OWNED');
     await write(stores, s => {
      putRoom(s, entry);
      s('actors').put(pointer, pointerId);
      if (sealedCredential) s('actors').put(sealedCredential, credentialId);
      if (modelPreference) s('actors').put(modelPreference, modelPreferenceId);
     });
     initialCredentials.delete(room.id);
    });
   },
   async remove(ids) {
    const chosen = new Set(ids), leases = [];
    try {
     for (const id of chosen) {
      if (typeof id !== 'string' || !id || closed) throw fault('INVALID_CHAT_ID');
      if (claims.has(id)) continue;
      const release = await tryLock(roomLock(id));
      if (!release) throw fault('CHAT_ROOM_BUSY');
      leases.push(release);
     }
     await underMutation(async () => {
      if (closed) throw fault('CHAT_STORE_CLOSED');
      const [current, values] = await Promise.all([active(), readCredentials()]);
      for (const id of chosen) values.delete(id);
      const [pointer, credential] = await Promise.all([
       chosen.has(current) ? seal(pointerId, null) : null,
       seal(credentialId, [...values]),
      ]);
      // Release owned rooms before the actor write lock is returned, so any
      // queued save for a deleted room must fail its ownership check.
      await write(stores, s => {
       for (const id of chosen) for (const name of ['rooms', 'history', 'search']) s(name).delete(roomKey(id));
       if (pointer) s('actors').put(pointer, pointerId);
       s('actors').put(credential, credentialId);
      });
      for (const id of chosen) { initialCredentials.delete(id); releaseRoom(id); }
     });
    } finally { for (const release of leases) release(); }
   },
  };
 } catch (e) { close(); throw e; }
}
