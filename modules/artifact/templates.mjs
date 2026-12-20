// Account-local templates. The registry and each body are separate records so
// a lost body is detectable without losing its registered name/path.
import {artifactDigest,artifactError} from './markdown.mjs';
import {TEMPLATE_NODES,TEMPLATE_COMMANDS} from './registry.mjs';
const fail=artifactError, maxBytes=1_048_576, maxTemplates=96;
const idPattern=/^tpl_[a-f0-9]{32}$/;
const validName=s=>typeof s==='string'&&s===s.trim()&&s.length>0&&s.length<=100&&!/[\/\\\u0000-\u001f\u007f]/u.test(s);
const pathFor=id=>'indexeddb://pdf-templates/'+id+'/prompt.md';
export async function runTemplates(command,params,{templateStore,request,content,guard,now}){
 if(typeof templateStore?.run!=='function')throw fail('PDF_TEMPLATE_STORAGE_UNAVAILABLE');
 const action=command.action,mutating=['register-text','unregister','unregister-missing'].includes(action);
 if(mutating&&request.source!=='web')throw fail('PDF_TEMPLATE_USER_ONLY');
 if(params['template-id']&&!idPattern.test(params['template-id']))throw fail('ARTIFACT_INVALID_ARGUMENTS');
 return templateStore.run(async ({index,read,commit})=>{
  guard();if(index.schema!==1||!Array.isArray(index.templates))throw fail('PDF_TEMPLATE_STORAGE_SCHEMA');
  const items=index.templates;
  const find=()=>{const item=items.find(t=>t.id===params['template-id']);if(!item)throw fail('PDF_TEMPLATE_NOT_FOUND');return item};
  async function check(item){
   guard();const body=await read(item.id);guard();
   if(body===null||body===undefined)return {missing:[{path:item.file.path,file:'prompt.md',role:'prompt'}]};
   if(typeof body!=='string'||(await artifactDigest(body)).sha256!==item.file.sha256)throw fail('PDF_TEMPLATE_STORAGE_CORRUPTED');
   return {body,missing:[]};
  }
  if(action==='register-text'){
   if(!validName(params.name)||Object.hasOwn(params,'text')===(content!==undefined))throw fail('ARTIFACT_INVALID_ARGUMENTS');
   const value=params.text??content;
   if(!value.trim()||value.includes('\0')||/[\uD800-\uDFFF]/u.test(value))throw fail('PDF_TEMPLATE_INVALID_PROMPT');
   const digest=await artifactDigest(value);
   if(digest.size>maxBytes||items.length>=maxTemplates||items.reduce((n,t)=>n+t.file.size,0)+digest.size>16*maxBytes)throw fail('PDF_TEMPLATE_LIMIT');
   const id='tpl_'+crypto.randomUUID().replaceAll('-',''),item={id,name:params.name,created:now(),file:{role:'prompt',name:'prompt.md',source:'indexeddb',path:pathFor(id),...digest}};
   await commit({...index,templates:[...items,item]},{put:{id,value}},guard);return {template:item};
  }
  if(action==='list')return {templates:items};
  if(action==='inspect'||action==='use'){
   const item=find(),{body,missing}=await check(item);
   if(missing.length)return {template:item,missing,error:'PDF_TEMPLATE_PATH_MISSING'};
   return {template:item,missing:[],...(action==='use'?{content:body}:{})};
  }
  if(action==='unregister'){
   const item=find();await commit({...index,templates:items.filter(t=>t!==item)},{remove:[item.id]},guard);return {removed:[item.id]};
  }
  if(action==='unregister-missing'){
   const removed=[],missing=[];
   for(const item of items){const state=await check(item);if(state.missing.length){removed.push(item.id);missing.push(...state.missing)}}
   if(removed.length)await commit({...index,templates:items.filter(t=>!removed.includes(t.id))},{remove:removed},guard);
   return {removed,missing};
  }
  throw fail('ARTIFACT_UNKNOWN_COMMAND');
 },guard);
}
export const templateArtifactPlugin=Object.freeze({nodes:TEMPLATE_NODES,commands:TEMPLATE_COMMANDS,execute:runTemplates});
