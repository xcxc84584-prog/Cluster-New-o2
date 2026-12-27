// Use the exact manifest validator shipped with this application and the live
// public API catalogue. Treat source bytes as data, never as executable code.

export function exportExtensionContracts(registry,{query='',locale='zh',clusterVersion}={}){
 return {...registry.exportContracts({query,includeInternal:false,includeReserved:true,locale}),cluster_version:clusterVersion};
}

export async function developerGuideFiles(registry,options,{fetchSource=globalThis.fetch}={}){
 // Resolve against the deployed module, including a GitHub Pages base path.
 const response=await fetchSource(new URL('./manifest.mjs',import.meta.url));
 if(!response.ok)throw Error('GUIDE_MANIFEST_UNAVAILABLE');
 const source=new Blob([await response.arrayBuffer()],{type:'text/javascript;charset=utf-8'});
 if(!source.size)throw Error('GUIDE_MANIFEST_UNAVAILABLE');
 const catalog=new Blob([JSON.stringify(exportExtensionContracts(registry,{...options,query:''}),null,2)+'\n'],{type:'application/json;charset=utf-8'});
 const file=(name,blob)=>Object.freeze({name,size:blob.size,type:blob.type,blob});
 return Object.freeze([
  file('manifest.mjs',source),
  file('cluster-api-contracts.json',catalog),
 ]);
}
