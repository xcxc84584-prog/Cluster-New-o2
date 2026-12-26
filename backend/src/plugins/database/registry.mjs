// The bootstrap registry is deployment-owned. No runtime mutation or secret disclosure.
export const expectedSchemaVersion=Object.freeze({DB01:3,DB02:4,DB03:1});
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function expectedIdentity(env,entry){
  const value=env['DATABASE_PLUGIN_ID_'+entry.id];
  if(typeof value!=='string'||!UUID.test(value))return null;
  const id=value.toLowerCase();
  if(['DB01','DB02','DB03'].some(c=>c!==entry.id&&String(env['DATABASE_PLUGIN_ID_'+c]||'').toLowerCase()===id))return null;
  return id;
}
export function matchesIdentity(row,entry,instance){
  return !!instance&&row?.cluster_id===entry.id&&row?.node_id===entry.nodeId&&
    row?.instance_id===instance&&row?.schema_version===expectedSchemaVersion[entry.id];
}
const DEFINITIONS = Object.freeze([
  Object.freeze({id:'DB01',role:'stateless',binding:'DATABASE_URL_2'}),
  Object.freeze({id:'DB02',role:'state-index',binding:'DATABASE_URL_3'}),
  Object.freeze({id:'DB03',role:'backup',binding:'DATABASE_URL_4'}),
]);

export function endpointIdentity(value) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'postgresql:' || !url.hostname.endsWith('.neon.tech') ||
        !url.username || !url.password || !url.pathname.slice(1) || url.hash ||
        (url.port && url.port !== '5432') ||
        (url.searchParams.has('sslmode') && !['require','verify-ca','verify-full'].includes(url.searchParams.get('sslmode')))) return null;
    // Reject the same logical endpoint/database even when roles or pooled URLs differ.
    return JSON.stringify([url.hostname.replace(/-pooler\./, '.'),decodeURIComponent(url.pathname.slice(1))]);
  } catch { return null; }
}

export function bootstrapRegistry(env) {
  const original = endpointIdentity(env.O2_DATABASE_URL);
  const identities = DEFINITIONS.map(d => endpointIdentity(env[d.binding]));
  const entries = DEFINITIONS.map((definition,index) => {
    const identity = identities[index];
    const configured = typeof env[definition.binding] === 'string' && !!env[definition.binding];
    const conflict = identity && (identity === original || identities.some((other,i)=>i!==index&&other===identity));
    const configuration = !configured?'missing':!identity?'invalid':conflict?'conflict':'configured';
    return Object.freeze({...definition, nodeId:definition.id+'-01', configuration});
  });
  return Object.freeze(entries);
}

export function publicNode(entry) {
  return {id:entry.nodeId, cluster:entry.id, role:entry.role, binding:entry.binding,
    lifecycle:'REGISTERED', configuration:entry.configuration, health:'unknown', schemaVerified:false};
}
