import {providerEvidenceFor,queryObservations} from '../observations.mjs';
import {createGoogleCloudRunRuntimeAdapter} from './ai-runtime-provider.mjs';
import {createParameterRegistry,createProviderRegistry} from './admin-catalogs.mjs';
import {databasePluginFor} from './database/index.mjs';
import {createDb02ChatRepository} from './chat-repository.mjs';
import {ensureChatAdminCatalogs} from './chat-admin-registration.mjs';
import {registerMainCoreCatalogs} from './admin-system-registration.mjs';

const catalogs=new WeakMap();
// System modules receive this port from trusted Worker code. No HTTP endpoint
// accepts definitions, registration identities, icon markup, or callbacks.
export function adminCatalogsFor(env,pluginFor=databasePluginFor){
 let current=catalogs.get(env);
 if(!current){
  const audit=event=>console.warn(JSON.stringify({event,source:'admin-catalogs'}));
  const storage={
   read:signal=>pluginFor(env).adminParameterStore({realtime:Boolean(signal)}).read(signal),
   write:(revision,values,signal)=>pluginFor(env).adminParameterStore({realtime:Boolean(signal)}).write(revision,values,signal)
  };
  const readProviderMetrics=env.CHAT_DB02_ENABLED==='1'
   ?signal=>createDb02ChatRepository(env,pluginFor,{realtime:Boolean(signal)}).listProviderMetrics(signal)
   :null;
  const evidence=providerEvidenceFor(env);
  const runtime=createGoogleCloudRunRuntimeAdapter(env);
  let probeStarted=-Infinity;
  let probing=false;
  const probeProvider=async signal=>{
   if(!runtime.capabilities().configured||probing)return;
   const now=Date.now();
   const live=evidence.summary('google.cloud_run_runtime');
   const health=evidence.summary('google.cloud_run_health','probe');
   if((live&&!live.stale&&live.successRate===1)||now-probeStarted<(health?.successRate===0?120000:60000))return;
   probing=true;probeStarted=now;
   const timeout=AbortSignal.timeout(health?.successRate>0?Math.min(8000,Math.max(1000,Math.ceil(health.p95Ms*3))):8000);
   try{await runtime.health(signal?AbortSignal.any([signal,timeout]):timeout);}finally{probing=false;}
  };
  current=Object.freeze({readProviderMetrics,evidence,probeProvider,observeDb00:()=>queryObservations(env).summary('DB00-01'),providers:createProviderRegistry({onError:audit}),parameters:createParameterRegistry({persistence:storage,onError:audit})});
  ensureChatAdminCatalogs(env,current);
  registerMainCoreCatalogs(env,current);
  catalogs.set(env,current);
 }
 return current;
}
const providerSummary=({metadata,problem,region,role,updatedAt,...row})=>row;
const parameterSummary=({metadata,defaultValue,validation,options,applyMode,modifiedAt,...row})=>row;
// Project persisted Chat counters as part of the authorized catalog read.
// Latency samples in the v14 rollup include zero placeholders for measurements
// that were absent, so this path only publishes its verified counters.
async function providerObservations({readProviderMetrics},signal){
 if(!readProviderMetrics)return new Map();
 try{
  const rows=await readProviderMetrics(signal);
  return new Map(rows.map(row=>[row.serviceId,row]));
 }catch(error){
  signal?.throwIfAborted();
  if(error.code!=='CHAT_STORAGE_UNAVAILABLE')throw error;
  return new Map();
 }
}
function observedService(service,observations){
 if(!service)return service;
 const row=observations.get(service.id);
 if(!row)return service;
 const total=Number(row.requests), errors=Number(row.errors);
 if(!Number.isSafeInteger(total)||!Number.isSafeInteger(errors)||total<=0||errors<0||errors>total)return service;
 if(!Number.isSafeInteger(row.windowStartedAt)||!Number.isSafeInteger(row.updatedAt)||row.windowStartedAt<0||row.updatedAt<row.windowStartedAt)return service;
 return {...service,updatedAt:row.updatedAt,metadata:{...service.metadata,observation:'persisted-counter-rollup',coverage:'observed-events-only',latencyCoverage:'unverified'},metrics:service.metrics.map(metric=>{
  const value=metric.id==='success_count'?total-errors:metric.id==='error_count'?errors:null;
  return value===null?metric:{...metric,value,updatedAt:row.updatedAt,from:row.windowStartedAt,to:row.updatedAt};
 })};
}
function projectService(service,catalog,observations){
 const row=service.id==='cluster.db00_neon'?catalog.observeDb00?.():catalog.evidence?.summary(service.id,service.id==='google.cloud_run_health'?'probe':'passive');
 if(!row)return observedService(service,observations);
 if(['UNCONFIGURED','DISABLED'].includes(service.status))return service;
 const stale=row.to-row.lastObservedAt>60000,errors=row.errors??row.sampleCount-(row.counts.success??0);
 const status=stale?'UNKNOWN':row.successRate===1?'HEALTHY':row.successRate>0?'DEGRADED':row.counts?'UNAVAILABLE':'UNKNOWN';
 const sampleFields={updatedAt:row.lastObservedAt,from:row.from,to:row.to};
 const outcomeMetrics=row.counts?[{id:'success_rate',name:localizedMetric('成功率','Success rate','Taux de réussite','成功率','Tasa de éxito','सफलता दर'),value:row.successRate,format:'percent',precision:1,...sampleFields},
  {id:'timeouts',name:localizedMetric('逾時次數','Timeouts','Délais expirés','タイムアウト','Tiempos de espera agotados','समय समाप्ति'),value:row.counts.timeout??0,precision:0,...sampleFields}]:[];
 return {...service,status,updatedAt:row.lastObservedAt,
  metadata:{...service.metadata,observation:row.source,scope:row.scope,stale,coverage:'observed-events-only',latency:'p95',...(row.byteMethod?{byteMethod:row.byteMethod}:{outcomes:row.counts})},
  metrics:[...service.metrics.map(metric=>({...metric,...sampleFields,
   value:({latency_ms:row.p95Ms,success_count:row.sampleCount-errors,error_count:errors})[metric.id]??metric.value})),...outcomeMetrics]};
}
const localizedMetric=(zh,en,fr,ja,es,hi)=>({'zh-TW':zh,en,fr,ja,es,hi});
const operations=Object.freeze({
 'provider-probe-intent':{run:async(catalog,body,signal)=>{
  if(Object.keys(body).length)throw Object.assign(Error(),{code:'CATALOG_INVALID'});
  await catalog.probeProvider?.(signal);
  const item=catalog.providers.getService('google.cloud_run_health');
  return {item:item?providerSummary(projectService(item,catalog,new Map())):null};
 }},
 'provider-list':{run:async(catalog,_body,signal)=>{
  const observations=await providerObservations(catalog,signal);
  return {items:catalog.providers.listProviders().map(({services,...row})=>({
   ...providerSummary(row),services:services.map(service=>providerSummary(projectService(service,catalog,observations)))
  }))};
 }},
 'provider-detail':{run:async(catalog,body,signal)=>{
  const {providers}=catalog;
  const item=body.kind==='service'?providers.getService(body.id):body.kind==='provider'?providers.getProvider(body.id):null;
  if(!item||body.kind!=='service')return {item};
  return {item:projectService(item,catalog,await providerObservations(catalog,signal))};
 }},
 'parameter-list':{run:async({parameters},_body,signal)=>{const result=await parameters.listParameters(signal);return {...result,items:result.items.map(parameterSummary)};}},
 'parameter-detail':{run:async({parameters},body,signal)=>({item:await parameters.getParameter(body.id,signal)})},
 'parameter-export':{audit:'PARAMETERS_EXPORT',run:({parameters},_body,signal)=>parameters.exportParameters(signal)},
 'parameter-reset-preview':{run:({parameters},_body,signal)=>parameters.previewReset(signal)},
 'parameter-import-preview':{run:({parameters},body,signal)=>parameters.validateImport(body.document,signal)},
 'parameter-set':{audit:'PARAMETERS_SET',write:true,run:({parameters},body,signal)=>parameters.setValue(body.item,body.revision,signal)},
 'parameter-reset':{audit:'PARAMETERS_RESET',write:true,run:({parameters},body,signal)=>parameters.resetParameter(body.id,body.revision,signal)},
 'parameter-reset-all':{audit:'PARAMETERS_RESET_ALL',write:true,run:({parameters},body,signal)=>parameters.resetAll(body.revision,signal)},
 'parameter-import':{audit:'PARAMETERS_IMPORT',write:true,run:({parameters},body,signal)=>parameters.importParameters(body.document,body.revision,signal)}
});
export const adminCatalogOperation=name=>Object.hasOwn(operations,name)?operations[name]:null;
