// Task-scoped AES-GCM-256 credential envelope for detached background BYOK tasks (PRD 38).
// Binds ciphertext to (actorId, taskId) via AAD so cross-actor or cross-task replay fails closed.
// Plaintext API keys are NEVER persisted in DB02, Durable Object storage, logs, or events.

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const PREFIX = 'enc_v1:';
const keyCache = new Map();

const fail = (code) => Object.assign(Error(code), { code });

function toBase64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return btoa(out);
}

function fromBase64(b64) {
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function deriveKey(secret) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw fail('CREDENTIAL_ENCRYPTION_UNAVAILABLE');
  }
  let pending = keyCache.get(secret);
  if (!pending) {
    pending = globalThis.crypto.subtle
      .digest('SHA-256', encoder.encode('cluster-o2:chat-bg-cred:v1:' + secret))
      .then((raw) => globalThis.crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']));
    if (keyCache.size >= 8) keyCache.clear();
    keyCache.set(secret, pending);
  }
  return pending;
}

function makeAad(actorId, taskId) {
  if (typeof actorId !== 'string' || !actorId || typeof taskId !== 'string' || !taskId) {
    throw fail('CREDENTIAL_ENCRYPTION_INVALID');
  }
  return encoder.encode(JSON.stringify([actorId, taskId]));
}

export async function sealTaskCredential(env, apiKey, { actorId, taskId } = {}) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) {
    throw fail('INVALID_MODEL_OR_KEY');
  }
  const key = await deriveKey(env?.O2_FLOW_KEY);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const aad = makeAad(actorId, taskId);
  const cipher = new Uint8Array(
    await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, encoder.encode(apiKey)),
  );
  const combined = new Uint8Array(iv.length + cipher.length);
  combined.set(iv, 0);
  combined.set(cipher, iv.length);
  return PREFIX + toBase64(combined);
}

export async function openTaskCredential(env, sealed, { actorId, taskId } = {}) {
  if (typeof sealed !== 'string' || !sealed.startsWith(PREFIX)) {
    throw fail('CREDENTIAL_DECRYPT_FAILED');
  }
  const key = await deriveKey(env?.O2_FLOW_KEY);
  const aad = makeAad(actorId, taskId);
  let bytes;
  try {
    bytes = fromBase64(sealed.slice(PREFIX.length));
    if (bytes.length <= 12) throw Error('too short');
    const plain = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: aad },
      key,
      bytes.slice(12),
    );
    return decoder.decode(plain);
  } catch {
    throw fail('CREDENTIAL_DECRYPT_FAILED');
  }
}
