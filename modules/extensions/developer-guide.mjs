// Both attachments are generated from the running release, not a stored copy
// of an older API catalogue or installer schema.
import {EXTENSION_POLICY} from '../core/ai-main-core.mjs';
import {validateExtensionManifest} from './manifest.mjs';

export function exportExtensionContracts(registry,{query='',locale='zh',clusterVersion}={}){
 return {...registry.exportContracts({query,includeInternal:false,includeReserved:true,locale}),cluster_version:clusterVersion};
}

export function exampleManifest(clusterVersion){
 const manifest={
  schema_version:EXTENSION_POLICY.schemaVersion,
  id:'example-module',
  name:{zh:'範例模組',en:'Example module',fr:'Module exemple',ja:'サンプルモジュール',es:'Módulo de ejemplo',hi:'उदाहरण मॉड्यूल'},
  version:'1.0.0',
  description:'Example extension; include the referenced entry and handler files in your package.',
  author:'Your name',
  icon:'modules',
  min_cluster_version:clusterVersion,
  permissions:['extension.self.info'],
  dependencies:{},
  capabilities:{
   sidebar:{title:'Example module',icon:'modules',entry:'index.html'},
   cli:[{action:'hello',handler:'cli.mjs',description:'Example command',required:[],optional:['name'],rwxd:'X',requiresConsent:false}],
   services:[{name:'example.ping',handler:'service.mjs',description:'Example service',inputSchema:{type:'object'},outputSchema:{type:'object'},timeoutMs:EXTENSION_POLICY.bridgeTimeoutMs}],
  },
 };
 // Fail closed if the installed validator no longer accepts the template.
 validateExtensionManifest(manifest,new Map(['index.html','cli.mjs','service.mjs'].map(path=>[path,true])));
 return manifest;
}

export function developerGuideFiles(registry,options){
 const make=(name,value)=>{
  const blob=new Blob([JSON.stringify(value,null,2)+'\n'],{type:'application/json;charset=utf-8'});
  return Object.freeze({name,size:blob.size,type:blob.type,blob});
 };
 return Object.freeze([
  make('manifest.json',exampleManifest(options.clusterVersion)),
  make('cluster-api-contracts.json',exportExtensionContracts(registry,{...options,query:''})),
 ]);
}
