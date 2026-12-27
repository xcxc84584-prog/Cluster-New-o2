// The build bundles exact public extension source bytes as text, never executable
// markup. One same-origin request loads the complete same-release snapshot.
export function exportExtensionContracts(registry,{query='',locale='zh',clusterVersion}={}){
 return {...registry.exportContracts({query,includeInternal:false,includeReserved:true,locale}),cluster_version:clusterVersion};
}

const mimeFor=name=>({mjs:'text/javascript',css:'text/css',html:'text/html',json:'application/json'})[name.split('.').at(-1)]||'text/plain';
export async function developerGuideFiles(registry,options,{fetchSource=globalThis.fetch}={}){
 const response=await fetchSource(new URL('./developer-guide-sources.json',import.meta.url));
 if(!response.ok)throw Error('GUIDE_SOURCE_UNAVAILABLE');
 const snapshot=await response.json();
 if(snapshot.format!==1||snapshot.cluster_version!==options.clusterVersion||!Array.isArray(snapshot.files)||!snapshot.files.length)throw Error('GUIDE_SOURCE_INVALID');
 const names=new Set(['cluster-api-contracts.json']);
 const file=(name,blob)=>Object.freeze({name,size:blob.size,type:blob.type,blob});
 const sources=[];
 for(const entry of snapshot.files){
  if(!entry||typeof entry.name!=='string'||!/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/.test(entry.name)||names.has(entry.name)||typeof entry.content!=='string'||!Number.isSafeInteger(entry.size)||entry.size<0||!/^[a-f0-9]{64}$/.test(entry.sha256))throw Error('GUIDE_SOURCE_INVALID');
  names.add(entry.name);
  const blob=new Blob([entry.content],{type:mimeFor(entry.name)+';charset=utf-8'});
  const sha=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');
  if(blob.size!==entry.size||sha!==entry.sha256)throw Error('GUIDE_SOURCE_INVALID');
  sources.push(file(entry.name,blob));
 }
 const catalog=new Blob([JSON.stringify(exportExtensionContracts(registry,{...options,query:''}),null,2)+'\n'],{type:'application/json;charset=utf-8'});
 return Object.freeze([...sources,file('cluster-api-contracts.json',catalog)]);
}
