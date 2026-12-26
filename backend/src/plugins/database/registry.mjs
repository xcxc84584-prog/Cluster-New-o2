// The bootstrap registry is deployment-owned. No runtime mutation or secret disclosure.
const DEFINITIONS = Object.freeze([
  Object.freeze({id:'DB01',role:'stateless',binding:'DATABASE_URL_2'}),
  Object.freeze({id:'DB02',role:'state-index',binding:'DATABASE_URL_3'}),
  Object.freeze({id:'DB03',role:'backup',binding:'DATABASE_URL_4'}),
]);

function parse(value) {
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
  const original = parse(env.O2_DATABASE_URL);
  const identities = DEFINITIONS.map(d => parse(env[d.binding]));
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
