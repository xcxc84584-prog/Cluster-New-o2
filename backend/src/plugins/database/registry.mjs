// The bootstrap registry is deployment-owned. No runtime mutation or secret disclosure.
export const expectedSchemaVersion=Object.freeze({DB01:5,DB02:19,DB03:5});
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CANDIDATE=/^(DB0[123])-(0[2-9]|[1-9][0-9])$/;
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

export function candidateDefinition(nodeId){
 const match=typeof nodeId==='string'&&CANDIDATE.exec(nodeId);
 if(!match)return null;
 const definition=DEFINITIONS.find(entry=>entry.id===match[1]);
 return {...definition,nodeId,binding:`${definition.binding}_NODE_${match[2]}`,identityBinding:`DATABASE_PLUGIN_ID_${match[1]}_NODE_${match[2]}`};
}

export function candidateConfiguration(env,entry){
 const connection=env[entry.binding],endpoint=endpointIdentity(connection);
 const id=typeof env[entry.identityBinding]==='string'&&UUID.test(env[entry.identityBinding])?env[entry.identityBinding].toLowerCase():null;
 const known=Object.keys(env);
 const original=endpointIdentity(env.O2_DATABASE_URL);
 if(!endpoint||!original||!id||endpoint===original)return null;
 if(known.some(key=>key!==entry.binding&&/^DATABASE_URL_[234](?:_NODE_[0-9]{2})?$/.test(key)&&endpointIdentity(env[key])===endpoint)||
    known.some(key=>key!==entry.identityBinding&&/^DATABASE_PLUGIN_ID_DB0[123](?:_NODE_[0-9]{2})?$/.test(key)&&String(env[key]).toLowerCase()===id))return null;
 return {connection,id};
}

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

// Management projection only. DB00 does not enter bootstrapRegistry, the
// provisioner or any DB01/02/03 control and data plane router.
export function legacyManagementNode(env){
 const binding='O2_DATABASE_URL',value=env[binding];
 return Object.freeze({
  id:'DB00',nodeId:'DB00-01',binding,role:'stateful',
  configuration:!value?'missing':endpointIdentity(value)?'configured':'invalid',legacy:true,
 });
}
export function publicNode(entry) {
  return {id:entry.nodeId, cluster:entry.id, role:entry.role, binding:entry.binding,
    lifecycle:'REGISTERED', configuration:entry.configuration, health:'unknown', schemaVerified:false};
}
