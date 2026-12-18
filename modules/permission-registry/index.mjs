// Configuration only: no access decision or file content operation.
export const OPERATIONS = Object.freeze(['R','W','X','D']);
const modes = new Set(['-','Q','A']);
const denied = Object.freeze({R:'-',W:'-',X:'-',D:'-'});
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
  if(typeof code !== 'string' || !/^R[-QA] W[-QA] X[-QA] D[-QA]$/.test(code) || code.length!==11)
    throw new TypeError('INVALID_PERMISSION_CODE');
  return normalizePolicy(Object.fromEntries(code.split(' ').map(v=>[v[0],v[1]])));
}
// Five-bit compatibility: A alone does not enable an operation.
export function decodeBits(bits) {
  if(typeof bits!=='string'||bits.length!==5||!/^[01]{5}$/.test(bits)) throw new TypeError('INVALID_PERMISSION_BITS');
  return normalizePolicy(Object.fromEntries(OPERATIONS.map((op,i)=>[op,bits[i]==='1'?(bits[4]==='1'?'A':'Q'):'-'])));
}
export function encodeBits(policy) {
  const p=normalizePolicy(policy);
  return Object.freeze(['Q','A'].map(mode=>OPERATIONS.map(op=>p[op]===mode?'1':'0').join('')+(mode==='A'?'1':'0')).filter(s=>s.slice(0,4)!=='0000'));
}
export function createPermissionRegistry({store, actorId}) {
  if(typeof actorId !== 'string' || !actorId.trim() || !store ||
     typeof store.get !== 'function' || typeof store.put !== 'function')
    throw new TypeError('INVALID_REGISTRY_CONTEXT');
  let active=true;
  const check=()=>{if(!active)throw new Error('REGISTRY_UNAVAILABLE');};
  const key=id=>{
    check();
    if(typeof id !== 'string' || !id.trim()) throw new TypeError('INVALID_RESOURCE_ID');
    return JSON.stringify([actorId,id]);
  };
  async function get(id) {
    const value=await store.get(key(id));
    check();
    return value == null ? denied : normalizePolicy(value);
  }
  async function set(id,policy) {
    const p=normalizePolicy(policy);
    await store.put(key(id),p);
    check();
    return p;
  }
  async function list() {
    check();
    if(typeof store.list!=='function')throw new Error('LIST_UNAVAILABLE');
    const rows=await store.list(actorId);
    check();
    return rows.map(({id,policy})=>Object.freeze({resource_id:id,policy:normalizePolicy(policy)}));
  }
  async function operation(id,op) {
    if(!OPERATIONS.includes(op)) throw new TypeError('INVALID_OPERATION');
    const p=await get(id);
    return Object.freeze({resource_id:id,permission:op+p[op],verified:false,executed:false});
  }
  return Object.freeze({get,set,list,operation,dispose(){active=false;}});
}
