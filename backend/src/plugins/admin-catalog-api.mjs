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
  current=Object.freeze({readProviderMetrics,providers:createProviderRegistry({onError:audit}),parameters:createParameterRegistry({persistence:storage,onError:audit})});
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
const operations=Object.freeze({
 'provider-list':{run:async(catalog,_body,signal)=>{
  const observations=await providerObservations(catalog,signal);
  return {items:catalog.providers.listProviders().map(({services,...row})=>({
   ...providerSummary(row),services:services.map(service=>providerSummary(observedService(service,observations)))
  }))};
 }},
 'provider-detail':{run:async(catalog,body,signal)=>{
  const {providers}=catalog;
  const item=body.kind==='service'?providers.getService(body.id):body.kind==='provider'?providers.getProvider(body.id):null;
  if(!item||body.kind!=='service')return {item};
  return {item:observedService(item,await providerObservations(catalog,signal))};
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
