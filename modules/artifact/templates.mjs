// Account-local, multi-file templates. A separate index survives loss of individual
// IndexedDB bodies; mounted examples remain references, never implicit copies.
import {artifactDigest,artifactError} from './markdown.mjs';
import {TEMPLATE_NODES,TEMPLATE_COMMANDS} from './registry.mjs';
import {encode,digest} from '../stream/core.mjs';
import {PDF_TEMPLATE_POLICY as policy} from '../core/ai-main-core.mjs';
const fail=artifactError,{maxPrompt,maxFile,maxTotal,maxTemplates,maxFiles,chunkBytes}=policy;
const featureCache=new Map();let cacheBytes=0;
function featureHit(key){
 const record=featureCache.get(key);if(!record)return null;
 featureCache.delete(key);featureCache.set(key,record);return JSON.parse(record.value);
}
function featurePut(key,features){
 const value=JSON.stringify(features);if(!value)return;
 const bytes=new TextEncoder().encode(key+value).byteLength;if(bytes>policy.featureCacheBytes)return;
 if(featureCache.has(key)){cacheBytes-=featureCache.get(key).bytes;featureCache.delete(key)}
 while(featureCache.size&&(featureCache.size>=policy.featureCacheEntries||cacheBytes+bytes>policy.featureCacheBytes)){
  const oldest=featureCache.keys().next().value;cacheBytes-=featureCache.get(oldest).bytes;featureCache.delete(oldest);
 }
 featureCache.set(key,{value,bytes});cacheBytes+=bytes;
}
const idPattern=/^tpl_[a-f0-9]{32}$/, filePattern=/^tf_[a-f0-9]{32}$/;
const validName=s=>typeof s==='string'&&s===s.trim()&&s.length>0&&s.length<=128&&!/[\/\\\u0000-\u001f\u007f]/u.test(s);
const newId=prefix=>prefix+crypto.randomUUID().replaceAll('-','');
const filesOf=item=>item.files??[{...item.file,id:item.id}];
const bodyId=(item,file)=>file.id??item.id;
const pathFor=(id,name='prompt.md',fid)=>'indexeddb://pdf-templates/'+id+'/'+(fid?fid+'/':'')+encodeURIComponent(name);
const promptText=s=>{if(typeof s!=='string'||!s.trim()||s.includes('\0')||/[\uD800-\uDFFF]/u.test(s)||new TextEncoder().encode(s).length>maxPrompt)throw fail('PDF_TEMPLATE_INVALID_PROMPT');return s};
const decode=b64=>Uint8Array.from(atob(b64),c=>c.charCodeAt(0));
const inspectMount=async(tool,file,guard)=>{
 if(typeof tool!=='function')throw fail('PDF_TEMPLATE_MOUNT_UNAVAILABLE');
 const args=' --resource '+JSON.stringify(file.resource)+(file.relativePath?' --path '+JSON.stringify(file.relativePath):'');
 guard();const r=await tool('wps direct file inspect'+args);guard();
 if(r?.status!=='SUCCESS'){
  if(r?.error==='FILE_NOT_FOUND')return null;
  if(r?.error==='MOUNT_LOST'){
   const mounts=await tool('wps direct mount list');guard();
   if(mounts?.status==='SUCCESS'&&Array.isArray(mounts.result?.mounts)&&!mounts.result.mounts.some(m=>(m.id??m.resource_id)===file.resource))return null;
  }
  throw fail(r?.error||'PDF_TEMPLATE_MOUNT_UNAVAILABLE');
 }
 return r.result;
};
async function readMount(tool,file,info,offset,length,guard,verifyAfter=true){
 const args=' --resource '+JSON.stringify(file.resource)+(file.relativePath?' --path '+JSON.stringify(file.relativePath):'');
 guard();let r=await tool('wps stream read'+args+' --offset '+offset+' --length '+length);guard();
 if(r?.status!=='SUCCESS')throw fail(r?.error||'PDF_TEMPLATE_MOUNT_UNAVAILABLE');
 const bytes=decode(r.result.data);if(bytes.length!==length||digest(bytes)!==r.result.sha256)throw fail('PDF_TEMPLATE_FILE_CORRUPTED');
 if(verifyAfter){const latest=await inspectMount(tool,file,guard);if(!latest||latest.version!==info.version||latest.bytes!==info.bytes)throw fail('PDF_TEMPLATE_FILE_CHANGED')}return bytes;
}
function missingFile(file){return {path:file.path,file:file.name,role:file.role}}
export async function runTemplates(command,params,{templateStore,request,content,uploads,templateMount,guard,now,analyzeExample,progress,observePdf}){
 if(typeof templateStore?.run!=='function')throw fail('PDF_TEMPLATE_STORAGE_UNAVAILABLE');
 const action=command.action,mutating=['register-text','register-upload','register-mount','unregister','unregister-missing'].includes(action);
 if(mutating&&request.source!=='web')throw fail('PDF_TEMPLATE_USER_ONLY');
 if(params['template-id']&&!idPattern.test(params['template-id']))throw fail('ARTIFACT_INVALID_ARGUMENTS');
 const tool=command=>templateMount(command,request.signal);
 return templateStore.run(async ({index,read,commit})=>{
  guard();if(index.schema!==1||!Array.isArray(index.templates))throw fail('PDF_TEMPLATE_STORAGE_SCHEMA');
  const items=index.templates,find=()=>{const item=items.find(t=>t.id===params['template-id']);if(!item)throw fail('PDF_TEMPLATE_NOT_FOUND');return item};
  async function checkFile(item,file,needBody=false){
   guard();
   if(file.source==='mount'){
    const info=await inspectMount(typeof templateMount==='function'?tool:null,file,guard);
    if(!info)return {missing:[missingFile(file)]};
    if(!Number.isSafeInteger(info.bytes)||info.bytes<0||info.bytes>maxFile||!/^[0-9a-f]{64}$/.test(info.version))throw fail('PDF_TEMPLATE_LIMIT');
    return {info,missing:[]};
   }
   const body=await read(bodyId(item,file));guard();
   if(body===null||body===undefined)return {missing:[missingFile(file)]};
   let bytes;
   if(typeof body==='string')bytes=new TextEncoder().encode(body);
   else if(body?.encoding==='base64'&&typeof body.data==='string')bytes=decode(body.data);
   else throw fail('PDF_TEMPLATE_STORAGE_CORRUPTED');
   if(bytes.length!==file.size||digest(bytes)!==file.sha256)throw fail('PDF_TEMPLATE_STORAGE_CORRUPTED');
   return {missing:[],...(needBody?{bytes}:{})};
  }
  if(action.startsWith('register-')){
   const existing=params['template-id']?find():null;
   if((!existing&&!validName(params.name))||(existing&&params.name!==undefined))throw fail('ARTIFACT_INVALID_ARGUMENTS');
   const id=existing?.id??newId('tpl_'),files=[],puts=[];
   if(action==='register-text'){
    if(Object.hasOwn(params,'text')===(content!==undefined))throw fail('ARTIFACT_INVALID_ARGUMENTS');
    const value=promptText(params.text??content),meta=await artifactDigest(value),fid=existing?newId('tf_'):id;
    files.push({id:fid,role:'prompt',name:'prompt.md',source:'indexeddb',path:pathFor(id,'prompt.md',existing?fid:null),...meta});puts.push({id:fid,value});
   }else if(action==='register-upload'){
    if(!Array.isArray(uploads)||!uploads.length||uploads.length>maxFiles)throw fail('PDF_TEMPLATE_UPLOAD_REQUIRED');
    if(!['auto','example','prompt'].includes(params.role??'auto'))throw fail('ARTIFACT_INVALID_ARGUMENTS');
    for(const upload of uploads){
     guard();if(!(upload instanceof Blob)||!validName(upload.name)||upload.size>maxFile)throw fail('PDF_TEMPLATE_LIMIT');
     const role=params.role==='prompt'||(params.role??'auto')==='auto'&&upload.name.toLowerCase()==='prompt.md'?'prompt':'example';
     if(role==='prompt'&&(!/\.md$/i.test(upload.name)||upload.size>maxPrompt))throw fail('PDF_TEMPLATE_INVALID_PROMPT');
     const bytes=new Uint8Array(await upload.arrayBuffer());if(role==='prompt')promptText(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
     const fid=newId('tf_');files.push({id:fid,role,name:upload.name,source:'indexeddb',path:pathFor(id,upload.name,fid),size:bytes.length,sha256:digest(bytes)});
     puts.push({id:fid,value:{encoding:'base64',data:encode(bytes)}});
    }
   }else if(action==='register-mount'){
    if(!params.resource||!['prompt','example'].includes(params.role)||params.path!==undefined&&params.path.split('/').some(v=>!validName(v)||v==='.'||v==='..'))throw fail('ARTIFACT_INVALID_ARGUMENTS');
    let name=params.path?.split('/').at(-1);
    if(!name){
     if(typeof templateMount!=='function')throw fail('PDF_TEMPLATE_MOUNT_UNAVAILABLE');
     const listed=await tool('wps direct mount list');guard();
     if(listed?.status!=='SUCCESS')throw fail(listed?.error||'PDF_TEMPLATE_MOUNT_UNAVAILABLE');
     const mount=listed.result?.mounts?.find(m=>m.id===params.resource);
     if(!mount)return {missing:[{path:'mount://'+encodeURIComponent(params.resource),file:null,role:params.role}],error:'PDF_TEMPLATE_PATH_MISSING'};
     if(mount.kind!=='file'||!validName(mount.name))throw fail('ARTIFACT_INVALID_ARGUMENTS');
     name=mount.name;
    }
    const fid=newId('tf_'),file={id:fid,name,role:params.role,source:'mount',resource:params.resource,relativePath:params.path??null,path:'mount://'+encodeURIComponent(params.resource)+'/'+(params.path??name).split('/').map(encodeURIComponent).join('/')};
    if(file.role==='prompt'&&!/\.md$/i.test(file.name))throw fail('PDF_TEMPLATE_INVALID_PROMPT');
    const info=await inspectMount(typeof templateMount==='function'?tool:null,file,guard);
    if(!info)return {missing:[missingFile(file)],error:'PDF_TEMPLATE_PATH_MISSING'};
    if(!Number.isSafeInteger(info.bytes)||info.bytes<0||info.bytes>maxFile||file.role==='prompt'&&info.bytes>maxPrompt)throw fail('PDF_TEMPLATE_LIMIT');
    files.push({...file,size:info.bytes,sha256:info.version});
   }else throw fail('ARTIFACT_UNKNOWN_COMMAND');
   const all=[...(existing?filesOf(existing):[]),...files],extra=files.reduce((n,f)=>n+(f.source==='indexeddb'?f.size:0),0);
   if(all.length>maxFiles||(!existing&&items.length>=maxTemplates)||items.reduce((n,t)=>n+filesOf(t).reduce((m,f)=>m+(f.source==='indexeddb'?f.size:0),0),0)+extra>maxTotal)throw fail('PDF_TEMPLATE_LIMIT');
   const item={id,name:existing?.name??params.name,created:existing?.created??now(),files:all,file:all[0]};
   await commit({...index,templates:[...items.filter(t=>t.id!==id),item]},{puts},guard);return {template:item};
  }
  if(action==='list')return {templates:items};
  if(['inspect','use','read-file','analyze'].includes(action)){
   const item=find(),files=filesOf(item),missing=[],states=[];
   for(const file of files){const state=await checkFile(item,file,(action==='use'||action==='analyze')||action==='read-file'&&file.id===params['file-id']);states.push(state);missing.push(...state.missing)}
   if(missing.length)return {template:item,missing,error:'PDF_TEMPLATE_PATH_MISSING'};
   if(action==='inspect')return {template:item,missing:[]};
   async function readBytes(file,state,offset,length,verifyAfter=true){return file.source==='mount'?readMount(tool,file,state.info,offset,length,guard,verifyAfter):state.bytes.subarray(offset,offset+length)}
   if(action==='read-file'){
    const i=files.findIndex(f=>f.id===params['file-id']);if(i<0)throw fail('PDF_TEMPLATE_FILE_NOT_FOUND');
    const file=files[i],state=states[i],size=state.info?.bytes??file.size,offset=Number(params.offset??0),length=Number(params.length??Math.min(chunkBytes,size-offset));
    if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||offset<0||length<0||length>chunkBytes||offset+length>size)throw fail('ARTIFACT_INVALID_ARGUMENTS');
    const bytes=length?await readBytes(file,state,offset,length):new Uint8Array();
    return {template:item,file,encoding:'base64',content:encode(bytes),offset,size,next:offset+length<size?offset+length:null};
   }
   const analyses=[];
   if(typeof analyzeExample==='function')for(let i=0;i<files.length;i++){
    const file=files[i],state=states[i];if(file.role!=='example')continue;
    const sha256=state.info?.version??file.sha256;
    const cacheKey=request.actorId?JSON.stringify([request.actorId,sha256,policy.analyzerVersion,policy.analysisConfig,file.name.toLowerCase().split('.').at(-1)]):null;
    const cached=cacheKey?featureHit(cacheKey):null;
    if(cached){guard();observePdf?.('PDF_TEMPLATE_CACHE_HIT');analyses.push({fileId:file.id,name:file.name,sha256,features:cached});continue}
    if(cacheKey)observePdf?.('PDF_TEMPLATE_CACHE_MISS');
    let parts=state.bytes;
    if(file.source==='mount'){
     const size=state.info.bytes;parts=new Uint8Array(size);
     for(let offset=0;offset<size;offset+=chunkBytes){guard();parts.set(await readBytes(file,state,offset,Math.min(chunkBytes,size-offset),false),offset)}
     const latest=await inspectMount(tool,file,guard);
     if(!latest||latest.version!==sha256||latest.bytes!==size||digest(parts)!==sha256)throw fail('PDF_TEMPLATE_FILE_CHANGED');
    }
    try{const features=await analyzeExample({bytes:parts,name:file.name,guard,signal:request.signal,progress});guard();if(cacheKey)featurePut(cacheKey,features);analyses.push({fileId:file.id,name:file.name,sha256,features})}
    catch(e){guard();analyses.push({fileId:file.id,name:file.name,sha256,error:e?.artifactCode??'PDF_EXAMPLE_ANALYSIS_FAILED'})}
   }
   if(action==='analyze')return {template:item,analyses,missing:[]};
   const prompts=[];
   for(let i=0;i<files.length;i++){const file=files[i],state=states[i];if(file.role!=='prompt')continue;const size=state.info?.bytes??file.size;if(size>maxPrompt||size<1)throw fail('PDF_TEMPLATE_INVALID_PROMPT');const bytes=await readBytes(file,state,0,size);prompts.push(promptText(new TextDecoder('utf-8',{fatal:true}).decode(bytes)))}
   const text=prompts.join('\n\n---\n\n');if(new TextEncoder().encode(text).length>maxPrompt)throw fail('PDF_TEMPLATE_LIMIT');
   return {template:item,missing:[],content:text,analyses,examples:files.filter(f=>f.role==='example')};
  }
  if(action==='unregister'){
   const item=find();await commit({...index,templates:items.filter(t=>t.id!==item.id)},{remove:filesOf(item).filter(f=>f.source==='indexeddb').map(f=>bodyId(item,f))},guard);return {removed:[item.id]};
  }
  if(action==='unregister-missing'){
   const removed=[],missing=[],remove=[];
   for(const item of items){let lost=[];for(const file of filesOf(item))lost.push(...(await checkFile(item,file)).missing);if(lost.length){removed.push(item.id);missing.push(...lost);remove.push(...filesOf(item).filter(f=>f.source==='indexeddb').map(f=>bodyId(item,f)))}}
   if(removed.length)await commit({...index,templates:items.filter(t=>!removed.includes(t.id))},{remove},guard);
   return {removed,missing};
  }
  throw fail('ARTIFACT_UNKNOWN_COMMAND');
 },guard);
}
export const templateArtifactPlugin=Object.freeze({nodes:TEMPLATE_NODES,commands:TEMPLATE_COMMANDS,execute:runTemplates});
