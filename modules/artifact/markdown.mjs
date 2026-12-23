import {CHAT_POLICY} from '../core/ai-profile.mjs';
import {route,scan} from '../stream/core.mjs';
import {ARTIFACT_COMMANDS,ARTIFACT_NODES} from './registry.mjs';
export const MAX_MARKDOWN_BYTES=CHAT_POLICY.artifactFileBytes;
const MAX_DOCUMENTS=CHAT_POLICY.artifactDocuments, MAX_TOTAL_BYTES=CHAT_POLICY.artifactRoomBytes;
const enc=new TextEncoder();
export function artifactError(code){return Object.assign(new Error(code),{artifactCode:code});}
export async function artifactDigest(value){
 const bytes=enc.encode(value),hash=await crypto.subtle.digest('SHA-256',bytes);
 return {size:bytes.byteLength,sha256:Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('')};
}
async function draftDigest(text,guard,progress){
 const blob=new Blob([text]);
 if(route({size:blob.size})==='DIRECT')return artifactDigest(text);
 return {size:blob.size,sha256:await scan(blob,{verify:guard,progress})};
}
function validText(value,max=MAX_MARKDOWN_BYTES){
 if(typeof value!=='string')throw artifactError('ARTIFACT_CONTENT_REQUIRED');
 if(value.length>max||enc.encode(value).byteLength>max)throw artifactError('ARTIFACT_TOO_LARGE');
 if(value.includes('\0')||/[\uD800-\uDFFF]/u.test(value))throw artifactError('ARTIFACT_INVALID_MARKDOWN');
 return value;
}
function filename(value){
 const name=value?.normalize('NFC');
 if(!name||name!==name.trim()||name.length>128||!/\.md$/i.test(name)||name.length<4||name.startsWith('.')||name.includes('..')||/[\/\\<>:"|?*\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(name)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name))throw artifactError('ARTIFACT_INVALID_NAME');
 return name;
}
function budget(state,doc,max=MAX_TOTAL_BYTES){
 let total=0;
 for(const item of state.docs){
  const value=item.id===doc.id?doc:item;
  total+=value.draftSize+(value.commit?.size??0)+(value.rendered?.size??0)+(value.historyBytes??(value.history??[]).reduce((n,h)=>n+(h.size??0),0));
 }
 if(total>max)throw artifactError('ARTIFACT_ROOM_LIMIT');
}
function metadata(doc){return {id:doc.id,name:doc.name,state:doc.state,version:doc.commit?.version??0,size:doc.kind==='pdf'?(doc.rendered?.size??(['READY','EXPORTED','FAILED'].includes(doc.state)?doc.commit?.size:null)??doc.draftSize):doc.draftSize,sha256:doc.kind==='pdf'?(doc.rendered?.sha256??(['READY','EXPORTED','FAILED'].includes(doc.state)?doc.commit?.sha256:null)??doc.draftSha):doc.draftSha,committed_size:doc.commit?.size??null,committed_sha256:doc.commit?.sha256??null,draft_revision:doc.revision,...(doc.kind==='pdf'?{kind:'pdf',style:doc.style??'academic',format:doc.format??'markdown',engine:doc.rendered?.engine??doc.commit?.engine??null,source_size:doc.draftSize,source_sha256:doc.draftSha,pages:doc.rendered?.pages??doc.commit?.pages??null,rendered_size:doc.rendered?.size??doc.commit?.size??null,binary_storage:doc.rendered?.stream||doc.commit?.stream?'STREAM':null}: {})};}
async function execute({action},params,{state,content,request,exportAttachment,guard,now,progress}){
 const fileLimit=request.profileLimits?.artifactFileBytes??MAX_MARKDOWN_BYTES;
 const roomLimit=request.profileLimits?.artifactRoomBytes??MAX_TOTAL_BYTES;
 if(!fileLimit||!roomLimit)throw artifactError('ARTIFACT_PROFILE_DISABLED');
 if(action==='create'){
  if(state.docs.length>=MAX_DOCUMENTS)throw artifactError('ARTIFACT_ROOM_LIMIT');
  const digest=await artifactDigest('');
  const doc={id:'art_'+crypto.randomUUID().replaceAll('-',''),name:filename(params.name),state:'DRAFT',draft:'',draftSize:digest.size,draftSha:digest.sha256,revision:0,commit:null,validated:null,updated:now()};
  state.docs.push(doc);budget(state,doc,roomLimit);return {doc,dirty:true};
 }
 const i=state.docs.findIndex(doc=>doc.id===params.id&&(!doc.kind||doc.kind==='md'));
 if(i<0)throw artifactError('ARTIFACT_NOT_FOUND');
 const doc=state.docs[i];
 if(params['if-version']!==undefined&&Number(params['if-version'])!==(doc.commit?.version??0))throw artifactError('ARTIFACT_VERSION_CONFLICT');
 if(params['if-revision']!==undefined&&Number(params['if-revision'])!==doc.revision)throw artifactError('ARTIFACT_VERSION_CONFLICT');
 if(action==='read'){validText(doc.draft,fileLimit);return {doc,content:doc.draft};}
 if(action==='inspect')return {doc};
 if(action==='delete'){state.docs.splice(i,1);return {doc:{...doc,state:'DELETED'},dirty:true};}
 if(action==='write'||action==='append'){
  const draft=validText(action==='write'?content:doc.draft+content,fileLimit),digest=await draftDigest(draft,guard,progress);
  const next={...doc,draft,draftSize:digest.size,draftSha:digest.sha256,revision:doc.revision+1,state:'DRAFT',validated:null,updated:now()};
  budget(state,next,roomLimit);state.docs[i]=next;return {doc:next,dirty:true};
 }
 if(action==='validate'){
  validText(doc.draft,fileLimit);
  // Preserve original bytes; preview runs through the existing safe renderer.
  if(doc.state==='READY'||doc.state==='EXPORTED')return {doc};
  doc.state='VALIDATING';doc.validated=doc.draftSha;doc.updated=now();return {doc,dirty:true};
 }
 if(action==='commit'){
  validText(doc.draft,fileLimit);
  if((doc.state==='READY'||doc.state==='EXPORTED')&&doc.commit)return {doc};
  if(doc.state!=='VALIDATING'||doc.validated!==doc.draftSha)throw artifactError('ARTIFACT_VALIDATE_REQUIRED');
  const previous=doc.commit;
  if(!previous||previous.text!==doc.draft)doc.commit={text:doc.draft,size:doc.draftSize,sha256:doc.draftSha,version:(previous?.version??0)+1};
  budget(state,doc,roomLimit);doc.state='READY';doc.updated=now();return {doc,dirty:true};
 }
 if(action==='export'){
  validText(doc.draft,fileLimit);budget(state,doc,roomLimit);
  if(!doc.commit||doc.commit.sha256!==doc.draftSha||!['READY','EXPORTED','FAILED'].includes(doc.state))throw artifactError('ARTIFACT_COMMIT_REQUIRED');
  if(typeof exportAttachment!=='function')throw artifactError('ARTIFACT_EXPORT_UNAVAILABLE');
  guard();
  try{
   await exportAttachment({artifact_id:doc.id,name:doc.name,...doc.commit,request,guard});
  }catch{
   guard();
   doc.state='FAILED';doc.updated=now();
   return {doc,dirty:true,error:'ARTIFACT_EXPORT_FAILED'};
  }
  doc.state='EXPORTED';doc.updated=now();return {doc,dirty:true};
 }
 throw artifactError('ARTIFACT_UNKNOWN_COMMAND');
}
export const markdownArtifactPlugin=Object.freeze({commands:ARTIFACT_COMMANDS,nodes:ARTIFACT_NODES,execute});
export const artifactMetadata=metadata;
