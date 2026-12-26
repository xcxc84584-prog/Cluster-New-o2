const idPattern=/^[a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)*$/;
const states=new Set(['HEALTHY','DEGRADED','UNAVAILABLE','DISABLED','UNCONFIGURED','UNKNOWN']);
const types=new Set(['boolean','integer','float','string','enum','duration','array','object']);
const languages=['zh-TW','en','fr','ja','es','hi'];
const own=(value,key)=>Object.hasOwn(value,key);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const fail=(code,details)=>Object.assign(Error(code),{code,details});
const check=(ok,code='CATALOG_INVALID')=>{if(!ok)throw fail(code);};
const id=value=>{check(typeof value==='string'&&value.length<=96&&idPattern.test(value));return value;};
const copy=value=>structuredClone(value);
const bounded=(value,depth=0)=>{
 check(depth<=8);
 if(value===null||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value))return;
 if(typeof value==='string'){check(value.length<=4096);return;}
 if(Array.isArray(value)){check(value.length<=128);value.forEach(item=>bounded(item,depth+1));return;}
 check(object(value)&&Object.keys(value).length<=128);
 for(const [key,item] of Object.entries(value)){check(key.length<=128&&!['__proto__','prototype','constructor'].includes(key));bounded(item,depth+1);}
};
const equal=(a,b)=>a===b||Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>equal(v,b[i]))||
 object(a)&&object(b)&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>own(b,k)&&equal(a[k],b[k]));
function label(value,required=false){
 if(value===undefined&&!required)return;
 const valid=s=>typeof s==='string'&&s.trim()&&s.length<=1024;
 check(valid(value)||object(value)&&Object.keys(value).length>0&&Object.entries(value).every(([key,text])=>languages.includes(key)&&valid(text)));
 return copy(value);
}
export function normalizeCatalogIcon(value){
 if(value==null)return null;
 check(object(value),'CATALOG_ICON_INVALID');
 if(value.kind==='system'){
  check(['provider','service','parameter','category','database','backup','ai','auth'].includes(value.name),'CATALOG_ICON_INVALID');
  return {kind:value.kind,name:value.name};
 }
 if(value.kind==='asset'){
  check(value.path==='/assets/favicon.svg','CATALOG_ICON_INVALID');
  return {kind:value.kind,path:value.path};
 }
 // Accept structured paths, never executable SVG markup, references, styles or URLs.
 check(value.kind==='svg'&&Array.isArray(value.paths)&&value.paths.length>0&&value.paths.length<=8,'CATALOG_ICON_INVALID');
 return {kind:'svg',paths:value.paths.map(path=>{
  check(typeof path?.d==='string'&&path.d.length<=512&&/^[Mm][MmZzLlHhVvCcSsQqTtAaEe0-9.,+\-\s]+$/.test(path.d),'CATALOG_ICON_INVALID');
  check(path.fill===undefined||path.fill==='none'||path.fill==='currentColor'||/^#[a-fA-F0-9]{6}$/.test(path.fill),'CATALOG_ICON_INVALID');
  return {d:path.d,fill:path.fill??'currentColor'};
 })};
}
function changeBus(onError){
 const listeners=new Set();
 return {subscribe(listener){check(typeof listener==='function');listeners.add(listener);return ()=>listeners.delete(listener);},
  notify(event){for(const fn of listeners)try{fn(copy(event));}catch{onError?.('CATALOG_SUBSCRIBER_ERROR');}}};
}
function metrics(items=[]){
 check(Array.isArray(items)&&items.length<=32);
 const seen=new Set();
 return items.map(m=>{
  const key=id(m.id);check(!seen.has(key));seen.add(key);
  check(m.value==null||typeof m.value==='number'&&Number.isFinite(m.value));
  check(m.format===undefined||['number','percent'].includes(m.format));
  check(m.precision===undefined||Number.isInteger(m.precision)&&m.precision>=0&&m.precision<=6);
  check([m.updatedAt,m.from,m.to].every(v=>v===undefined||Number.isSafeInteger(v)&&v>=0));
  check(m.from===undefined||m.to===undefined||m.from<=m.to);
  return {id:key,name:label(m.name,true),value:m.value??null,unit:label(m.unit),format:m.format??'number',
   precision:m.precision??2,updatedAt:m.updatedAt,from:m.from,to:m.to,order:Number.isSafeInteger(m.order)?m.order:0};
 }).sort((a,b)=>a.order-b.order||a.id.localeCompare(b.id));
}
function providerData(input){
 const status=input.status??'UNKNOWN';check(states.has(status));
 const metadata=input.metadata??{};bounded(metadata);check(object(metadata));
 return {name:label(input.name,true),description:label(input.description),responsibility:label(input.responsibility),
  category:label(input.category),region:label(input.region),role:label(input.role),problem:label(input.problem),
  status,metrics:metrics(input.metrics),icon:normalizeCatalogIcon(input.icon),metadata:copy(metadata),
  updatedAt:Number.isSafeInteger(input.updatedAt)?input.updatedAt:undefined};
}
export function createProviderRegistry({onError}={}){
 const providers=new Map(),services=new Map(),modules=new Set(),bus=changeBus(onError);
 const collection=kind=>{check(kind==='provider'||kind==='service');return kind==='service'?services:providers;};
 const owned=(records,module,key)=>{const row=records.get(id(key));check(row?.moduleId===module,'CATALOG_OWNER');return row;};
 const register=(records,module,input,parent)=>{
  try{
   const key=id(input.id);check(!records.has(key),'CATALOG_DUPLICATE');check(records.size<256,'CATALOG_LIMIT');
   if(parent!==undefined)check(providers.has(parent),'CATALOG_PARENT');
   records.set(key,{...providerData(input),id:key,moduleId:module,providerId:parent});bus.notify({id:key,kind:'registered'});
  }catch(error){onError?.('PROVIDER_REGISTRATION_FAILED');throw error;}
 };
 const update=(records,module,key,patch)=>{
  const row=owned(records,module,key);
  records.set(key,{...providerData({...row,...patch}),id:row.id,moduleId:module,providerId:row.providerId});
  bus.notify({id:key,kind:'updated'});
 };
 const remove=(records,module,key)=>{
  owned(records,module,key);
  check(records!==providers||![...services.values()].some(s=>s.providerId===key),'CATALOG_PARENT_IN_USE');
  records.delete(key);bus.notify({id:key,kind:'removed'});
 };
 const detail=row=>row?copy(row):null;
 return Object.freeze({
  forModule(moduleId){
   const module=id(moduleId);check(!modules.has(module),'CATALOG_DUPLICATE');modules.add(module);
   return Object.freeze({
    registerProvider:input=>register(providers,module,input),registerService:(parent,input)=>register(services,module,input,id(parent)),
    unregisterProvider:key=>remove(providers,module,key),unregisterService:key=>remove(services,module,key),
    updateProvider:(key,patch)=>update(providers,module,key,patch),updateService:(key,patch)=>update(services,module,key,patch),
    updateStatus:(kind,key,status)=>update(collection(kind),module,key,{status}),
    updateMetrics:(kind,key,items)=>update(collection(kind),module,key,{metrics:items}),
    updateIcon:(kind,key,icon)=>update(collection(kind),module,key,{icon})
   });
  },
  listProviders(){return [...providers.values()].map(p=>({...detail(p),services:[...services.values()].filter(s=>s.providerId===p.id).map(detail)}));},
  getProvider:key=>detail(providers.get(key)),getService:key=>detail(services.get(key)),subscribe:bus.subscribe
 });
}

function validate(def,value){
 bounded(value);
 const t=def.type,r=def.validation;
 const isNumber=typeof value==='number'&&Number.isFinite(value);
 check(({boolean:typeof value==='boolean',integer:Number.isSafeInteger(value),float:isNumber,
  duration:Number.isSafeInteger(value)&&value>=0,string:typeof value==='string',enum:def.options.some(v=>equal(v,value)),
  array:Array.isArray(value),object:object(value)})[t],'PARAMETER_TYPE');
 if(isNumber)check((r.min===undefined||value>=r.min)&&(r.max===undefined||value<=r.max),'PARAMETER_RANGE');
 if(typeof value==='string'||Array.isArray(value))check((r.minLength===undefined||value.length>=r.minLength)&&
  (r.maxLength===undefined||value.length<=r.maxLength),'PARAMETER_RANGE');
 return copy(value);
}
export function createParameterRegistry({persistence,onError,now=Date.now}={}){
 const definitions=new Map(),categories=new Map(),rules=new Map(),modules=new Set(),bus=changeBus(onError);
 let generation=0;
 function definition(module,input){
  const key=id(input.id),categoryId=input.categoryId===undefined?undefined:id(input.categoryId);
  check(types.has(input.type),'PARAMETER_TYPE');check(!categoryId||categories.get(categoryId)?.moduleId===module,'CATALOG_CATEGORY');
  const sensitive=input.sensitive===true,validation=input.validation??{},options=input.options??[],metadata=input.metadata??{};
  check(object(validation)&&Object.keys(validation).every(k=>['min','max','minLength','maxLength'].includes(k)&&
   typeof validation[k]==='number'&&Number.isFinite(validation[k])&&(!k.endsWith('Length')||Number.isSafeInteger(validation[k])&&validation[k]>=0)));
  check((validation.min??-Infinity)<=(validation.max??Infinity)&&(validation.minLength??0)<=(validation.maxLength??Infinity));
  check(Array.isArray(options)&&options.length<=64&&(input.type!=='enum'||options.length>0));
  bounded(options);bounded(metadata);check(object(metadata));
  const d={id:key,moduleId:module,categoryId,name:label(input.name,true),remark:label(input.remark),description:label(input.description),
   unit:label(input.unit),applyMode:label(input.applyMode),icon:normalizeCatalogIcon(input.icon),type:input.type,mutable:input.mutable===true&&!sensitive,
   sensitive,exportable:!sensitive&&input.exportable===true,validation:copy(validation),options:copy(options),metadata:copy(metadata)};
  d.currentValue=validate(d,input.currentValue);
  if(own(input,'defaultValue'))d.defaultValue=validate(d,input.defaultValue);
  return d;
 }
 const requireDef=key=>{const found=definitions.get(id(key));check(found,'PARAMETER_UNKNOWN');return found;};
 async function snapshot(signal){
  const registration=generation;
  const persisted=[...definitions.values()].some(item=>item.mutable)&&persistence?await persistence.read(signal):{revision:'0',values:{}};
  check(registration===generation,'PARAMETER_CONFLICT');
  check(persisted&&typeof persisted.revision==='string'&&object(persisted.values),'PARAMETER_STORAGE');
  const entries=new Map();
  for(const d of definitions.values()){
   const stored=own(persisted.values,d.id)?persisted.values[d.id]:null;
   let value=d.currentValue,modifiedAt=null;
   if(stored?.moduleId===d.moduleId&&stored.type===d.type&&d.mutable){value=validate(d,stored.value);modifiedAt=stored.modifiedAt;}
   entries.set(d.id,{...d,currentValue:value,modifiedAt});
  }
  return {revision:persisted.revision,persisted:persisted.values,entries,registration};
 }
 function expose(d){
  const row=copy(d);
  if(row.sensitive){delete row.currentValue;delete row.defaultValue;delete row.options;delete row.metadata;}
  return row;
 }
 function evaluate(state,items){
  const issues=[],changes=new Map(),seen=new Set();
  for(const [index,item] of items.entries()){
   try{
    check(object(item)&&typeof item.id==='string','PARAMETER_ITEM_INVALID');
    const d=state.entries.get(item.id);check(d,'PARAMETER_UNKNOWN');
    check(!seen.has(d.id),'PARAMETER_DUPLICATE');seen.add(d.id);
    check(d.mutable,'PARAMETER_READ_ONLY');
    check(item.type===d.type,'PARAMETER_TYPE');
    changes.set(d.id,validate(d,item.value));
   }catch(error){issues.push({index,code:error.code||'PARAMETER_ITEM_INVALID'});}
  }
  if(!issues.length){
   const values=new Map([...state.entries].map(([key,v])=>[key,changes.has(key)?changes.get(key):v.currentValue]));
   for(const [module,rule] of rules){
    const get=key=>{const d=state.entries.get(key);return d?.moduleId===module?copy(values.get(key)):undefined;};
    try{if(rule(get)!==true)issues.push({code:'PARAMETER_INCOMPATIBLE',module});}catch{issues.push({code:'PARAMETER_INCOMPATIBLE',module});}
   }
  }
  return {issues,changes};
 }
 function unpack(document){
  check(object(document)&&document.version===1&&Array.isArray(document.items)&&document.items.length<=256,'PARAMETER_FORMAT');return document.items;
 }
 function resetItems(state,key){
  const targets=key===undefined?[...state.entries.values()]:[state.entries.get(key)];
  if(key!==undefined)check(targets[0]?.mutable&&own(targets[0],'defaultValue'),'PARAMETER_READ_ONLY');
  return targets.filter(d=>d.mutable&&own(d,'defaultValue')).map(d=>({id:d.id,type:d.type,value:d.defaultValue}));
 }
 async function commit(state,items,expected,signal){
  check(typeof expected==='string'&&expected===state.revision&&state.registration===generation,'PARAMETER_CONFLICT');
  const {issues,changes}=evaluate(state,items);
  if(issues.length)throw fail('PARAMETER_VALIDATION',issues);
  if(!changes.size)return {revision:state.revision,count:0};
  check(persistence,'PARAMETER_STORAGE');
  const values=Object.create(null);
  for(const [key,row] of Object.entries(state.persisted))values[key]=row;
  const modifiedAt=now();
  for(const [key,value] of changes){const d=state.entries.get(key);check(!own(values,key)||values[key].moduleId===d.moduleId,'PARAMETER_CONFLICT');values[key]={moduleId:d.moduleId,type:d.type,value,modifiedAt};}
  check(new TextEncoder().encode(JSON.stringify(values)).length<=240000,'CATALOG_LIMIT');
  const revision=await persistence.write(expected,values,signal);
  check(typeof revision==='string','PARAMETER_CONFLICT');
  bus.notify({kind:'values',ids:[...changes.keys()],revision});
  return {revision,count:changes.size};
 }
 return Object.freeze({
  forModule(moduleId){
   const module=id(moduleId);check(!modules.has(module),'CATALOG_DUPLICATE');modules.add(module);
   const owned=key=>{const d=requireDef(key);check(d.moduleId===module,'CATALOG_OWNER');return d;};
   const registerParameters=items=>{
    try{
     check(Array.isArray(items)&&definitions.size+items.length<=256,'CATALOG_LIMIT');
     const incoming=new Map();
     for(const input of items){const d=definition(module,input);check(!definitions.has(d.id)&&!categories.has(d.id)&&!incoming.has(d.id),'CATALOG_DUPLICATE');incoming.set(d.id,d);}
     for(const [key,d] of incoming)definitions.set(key,d);
     generation++;bus.notify({kind:'registered',ids:[...incoming.keys()]});
    }catch(error){onError?.('PARAMETER_REGISTRATION_FAILED');throw error;}
   };
   return Object.freeze({
    registerCategory(input){const key=id(input.id);check(!categories.has(key)&&!definitions.has(key),'CATALOG_DUPLICATE');check(categories.size<128,'CATALOG_LIMIT');
     categories.set(key,{id:key,moduleId:module,name:label(input.name,true),icon:normalizeCatalogIcon(input.icon)});generation++;bus.notify({kind:'category',id:key});},
    registerParameter:input=>registerParameters([input]),registerParameters,
    unregisterCategory(key){check(categories.get(key)?.moduleId===module,'CATALOG_OWNER');
     check(![...definitions.values()].some(d=>d.categoryId===key),'CATALOG_PARENT_IN_USE');categories.delete(key);generation++;bus.notify({kind:'removed',id:key});},
    unregisterParameter(key){owned(key);definitions.delete(key);generation++;bus.notify({kind:'removed',id:key});},
    updateMetadata(key,patch){const d=owned(key);const next={...d};for(const k of ['name','remark','description','unit','applyMode'])if(own(patch,k))next[k]=label(patch[k],k==='name');
     if(own(patch,'metadata')){check(object(patch.metadata));bounded(patch.metadata);next.metadata=copy(patch.metadata);}
     definitions.set(key,next);generation++;bus.notify({kind:'updated',id:key});},
    updateIcon(key,icon){if(categories.has(key)){const row=categories.get(key);check(row.moduleId===module,'CATALOG_OWNER');categories.set(key,{...row,icon:normalizeCatalogIcon(icon)});}
     else definitions.set(key,{...owned(key),icon:normalizeCatalogIcon(icon)});generation++;bus.notify({kind:'updated',id:key});},
    registerCompatibility(rule){check(typeof rule==='function'&&!rules.has(module),'CATALOG_DUPLICATE');rules.set(module,rule);generation++;},
    async getValue(key,signal){owned(key);return copy((await snapshot(signal)).entries.get(key)?.currentValue);}
   });
  },
  subscribe:bus.subscribe,
  async listParameters(signal){const s=await snapshot(signal);return {revision:s.revision,categories:[...categories.values()].map(copy),items:[...s.entries.values()].map(expose)};},
  async getParameter(key,signal){return expose((await snapshot(signal)).entries.get(requireDef(key).id));},
  validateValue:(key,value)=>{const d=requireDef(key);check(!d.sensitive,'PARAMETER_READ_ONLY');return validate(d,value);},
  async setValue(item,revision,signal){return commit(await snapshot(signal),[item],revision,signal);},
  async resetParameter(key,revision,signal){const s=await snapshot(signal);return commit(s,resetItems(s,id(key)),revision,signal);},
  async previewReset(signal){const s=await snapshot(signal),items=resetItems(s);return {revision:s.revision,count:items.length,skipped:s.entries.size-items.length};},
  async resetAll(revision,signal){const s=await snapshot(signal);return commit(s,resetItems(s),revision,signal);},
  async exportParameters(signal){const s=await snapshot(signal);const result={version:1,exportedAt:new Date(now()).toISOString(),
   items:[...s.entries.values()].filter(d=>d.mutable&&d.exportable).map(d=>({id:d.id,type:d.type,value:copy(d.currentValue)}))};
   check(new TextEncoder().encode(JSON.stringify(result)).length<=240000,'CATALOG_LIMIT');return result;},
  async validateImport(document,signal){const s=await snapshot(signal),items=unpack(document),{issues}=evaluate(s,items);return {revision:s.revision,count:items.length,issues};},
  async importParameters(document,revision,signal){return commit(await snapshot(signal),unpack(document),revision,signal);}
 });
}
