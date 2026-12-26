import {createParameterRegistry,createProviderRegistry} from './admin-catalogs.mjs';
import {databasePluginFor} from './database/index.mjs';
import {ensureChatAdminCatalogs} from './chat-admin-registration.mjs';

const catalogs=new WeakMap();
// System modules receive this port from trusted Worker code. No HTTP endpoint
// accepts definitions, registration identities, icon markup, or callbacks.
export function adminCatalogsFor(env,pluginFor=databasePluginFor){
 let current=catalogs.get(env);
 if(!current){
  const audit=event=>console.warn(JSON.stringify({event,source:'admin-catalogs'}));
  const storage={
   read:signal=>pluginFor(env).adminParameterStore().read(signal),
   write:(revision,values,signal)=>pluginFor(env).adminParameterStore().write(revision,values,signal)
  };
  current=Object.freeze({providers:createProviderRegistry({onError:audit}),parameters:createParameterRegistry({persistence:storage,onError:audit})});
  ensureChatAdminCatalogs(env,current);
  catalogs.set(env,current);
 }
 return current;
}
const providerSummary=({metadata,problem,region,role,updatedAt,...row})=>row;
const parameterSummary=({metadata,defaultValue,validation,options,applyMode,modifiedAt,...row})=>row;
const operations=Object.freeze({
 'provider-list':{run:({providers})=>({items:providers.listProviders().map(({services,...row})=>({...providerSummary(row),services:services.map(providerSummary)}))})},
 'provider-detail':{run:({providers},body)=>({item:body.kind==='service'?providers.getService(body.id):body.kind==='provider'?providers.getProvider(body.id):null})},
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
