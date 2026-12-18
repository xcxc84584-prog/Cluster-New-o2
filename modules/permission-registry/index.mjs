// Configuration only. Never grants access or touches file contents.
export const OPERATIONS = Object.freeze(['R','W','X','D']);
const modes = new Set(['-','Q','A']);
export function normalizePolicy(policy) {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy) ||
      Object.keys(policy).length !== 4 ||
      !OPERATIONS.every(op => Object.hasOwn(policy,op) && modes.has(policy[op]))) {
    throw new TypeError('INVALID_PERMISSION_POLICY');
  }
  return Object.freeze(Object.fromEntries(OPERATIONS.map(op=>[op,policy[op]])));
}
export function encodePolicy(policy) {
  const p=normalizePolicy(policy);
  return OPERATIONS.map(op=>op+p[op]).join(' ');
}
export function decodePolicy(code) {
  if(typeof code !== 'string' || !/^R[-QA] W[-QA] X[-QA] D[-QA]$/.test(code))
    throw new TypeError('INVALID_PERMISSION_CODE');
  return normalizePolicy(Object.fromEntries(code.split(' ').map(v=>[v[0],v[1]])));
}
export function createPermissionRegistry({store, actorId}) {
  if(typeof actorId !== 'string' || !actorId.trim() || !store ||
     typeof store.get !== 'function' || typeof store.put !== 'function')
    throw new TypeError('INVALID_REGISTRY_CONTEXT');
  const key = id => {
    if(typeof id !== 'string' || !id.trim()) throw new TypeError('INVALID_RESOURCE_ID');
    return JSON.stringify([actorId,id]);
  };
  async function get(id) {
    const value=await store.get(key(id));
    return value == null ? normalizePolicy({R:'-',W:'-',X:'-',D:'-'}) : normalizePolicy(value);
  }
  async function set(id,policy) {
    const p=normalizePolicy(policy);
    await store.put(key(id),p);
    return p;
  }
  async function operation(id,op) {
    if(!OPERATIONS.includes(op)) throw new TypeError('INVALID_OPERATION');
    const p=await get(id);
    return Object.freeze({resource_id:id,permission:op+p[op],verified:false,executed:false});
  }
  return Object.freeze({get,set,operation});
}
