// PDF lifecycle: source is text, render and commit are separately authenticated bytes.
// Production hosts stage authenticated binary chunks outside the JSON manifest.
import {CHAT_POLICY,RENDER_POLICY} from '../core/ai-main-core.mjs';
import {artifactError,artifactDigest} from './markdown.mjs';
import {assessPdfRepair,PDF_QUALITY_SCHEMA} from './pdf-quality.mjs';
import {PDF_STYLES} from './pdf-compose.mjs';
import {PDF_NODES,PDF_COMMANDS} from './registry.mjs';
import {encode,scan,digest as byteDigest} from '../stream/core.mjs';
const enc=new TextEncoder();
export const pdfUsage=d=>d.draftSize+(d.commit?.size??0)+(d.rendered?.size??0)+(d.historyBytes??(d.history??[]).reduce((n,h)=>n+(h.size??0),0));
function assertBudget(state,next,limit){if(state.docs.reduce((sum,d)=>sum+pdfUsage(d.id===next.id?next:d),0)>limit)throw artifactError('ARTIFACT_ROOM_LIMIT')}
function source(s,limit){if(typeof s!=='string'||s.includes('\0')||/[\uD800-\uDFFF]/u.test(s))throw artifactError('ARTIFACT_INVALID_MARKDOWN');if(enc.encode(s).length>limit)throw artifactError('ARTIFACT_TOO_LARGE');return s}
const fileName=s=>{if(typeof s!=='string'||s!==s.trim()||s.length>128||!/^.+\.pdf$/i.test(s)||s.startsWith('.')||s.includes('..')||/[\\/<>:"|?*\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(s)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(s))throw artifactError('ARTIFACT_INVALID_NAME');return s.normalize('NFC')};
async function execute({action},p,{state,content,request,exportAttachment,guard,now,progress,renderPdf,reviewPdfPage,binaryStore,observePdf}){
 const limit=request.profileLimits?.artifactFileBytes??CHAT_POLICY.artifactFileBytes, room=request.profileLimits?.artifactRoomBytes??CHAT_POLICY.artifactRoomBytes;
 if(!limit||!room)throw artifactError('ARTIFACT_PROFILE_DISABLED');
 if(action==='create'){
  if(state.docs.length>=CHAT_POLICY.artifactDocuments)throw artifactError('ARTIFACT_ROOM_LIMIT');
  const style=p.style??'academic';if(!Object.hasOwn(PDF_STYLES,style))throw artifactError('PDF_STYLE_INVALID');
  const format=p.format??'markdown';if(!['markdown','typst'].includes(format))throw artifactError('PDF_SOURCE_FORMAT_INVALID');
  let d=await artifactDigest(''),doc={kind:'pdf',style,format,id:'art_'+crypto.randomUUID().replaceAll('-',''),name:fileName(p.name),state:'DRAFT',draft:'',draftSize:0,draftSha:d.sha256,revision:0,commit:null,rendered:null,updated:now()};state.docs.push(doc);return {doc,dirty:true};
 }
 const i=state.docs.findIndex(d=>d.kind==='pdf'&&d.id===p.id);if(i<0)throw artifactError('ARTIFACT_NOT_FOUND');const doc=state.docs[i];
 if(p['if-version']!==undefined&&Number(p['if-version'])!==(doc.commit?.version??0)||p['if-revision']!==undefined&&Number(p['if-revision'])!==doc.revision)throw artifactError('ARTIFACT_VERSION_CONFLICT');
 if(action==='read')return {doc,content:source(doc.draft,limit)};
 if(action==='inspect'||action==='check')return {doc,quality:doc.rendered?.quality??(doc.commit?.sourceSha===doc.draftSha?doc.commit?.quality:null)};
 if(action==='review-page'){
  const page=Number(p.page),render=doc.rendered;
  if(request.source!=='chat'||!request.taskId||render?.taskId!==request.taskId||render.sourceSha!==doc.draftSha||render.quality?.completion!=='FINISHED')
   throw artifactError('PDF_VISION_REVISION_UNAVAILABLE');
  if(!Number.isInteger(page)||page<1||page>render.pages||!render.stream||typeof reviewPdfPage!=='function')
   throw artifactError('PDF_VISION_PAGE_UNAVAILABLE');
  guard();progress?.('PDF_REVIEW_RENDERING');const jpeg=await reviewPdfPage({size:render.size,page,signal:request.signal,guard,read:(start,end)=>binaryStore.read(render,start,end-start,guard)});
  guard();observePdf?.('PDF_REVIEW_PAGE_READY');progress?.('PDF_REVIEW_PAGE_READY');
  return {doc,pdfReview:{artifactId:doc.id,revision:doc.revision,page,jpeg}};
 }
 if(action==='stream-read'){
  if(!doc.commit)throw artifactError('ARTIFACT_COMMIT_REQUIRED');
  const {size}=doc.commit,offset=Number(p.offset),length=Number(p.length);
  if(!/^\d+$/.test(p.offset)||!/^\d+$/.test(p.length)||!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||length<1||length>65536||offset<0||offset+length>size)throw artifactError('ARTIFACT_INVALID_ARGUMENTS');
  const bytes=doc.commit.stream?await binaryStore.read(doc.commit,offset,length,guard):Uint8Array.from(atob(doc.commit.data),c=>c.charCodeAt(0)).subarray(offset,offset+length);
  guard();return {doc,content:encode(bytes),range:{encoding:'base64',offset,length,total:size,sha256:byteDigest(bytes),next:offset+length<size?offset+length:null}};
 }
 if(action==='delete'){state.docs.splice(i,1);return {doc:{...doc,state:'DELETED'},dirty:true}}
 if(['write','compose','append'].includes(action)){
  const draft=source(action==='append'?doc.draft+content:content,limit),digest=await artifactDigest(draft);
  const next={...doc,draft,draftSize:digest.size,draftSha:digest.sha256,revision:doc.revision+1,state:'DRAFT',rendered:null,updated:now()};assertBudget(state,next,room);state.docs[i]=next;return {doc:next,dirty:true};
 }
 if(['validate','render','repair'].includes(action)){
  const repair=action==='repair',baseline=doc.rendered?.quality;
  if(repair&&(!baseline||doc.rendered.sourceSha!==doc.draftSha||!baseline.score))throw artifactError('PDF_REPAIR_NOT_REQUIRED');
  if(repair&&baseline.schema!==PDF_QUALITY_SCHEMA)return {doc,error:'PDF_REPAIR_EVIDENCE_INSUFFICIENT',quality:baseline};
  const draft=source(repair?content:doc.draft,limit);
  if(!repair&&doc.commit?.sourceSha===doc.draftSha&&['READY','EXPORTED'].includes(doc.state))return {doc,quality:doc.commit.quality};
  if(typeof renderPdf!=='function')throw artifactError('PDF_RENDER_UNAVAILABLE');
  let rendered;try{rendered=await renderPdf({text:draft,name:doc.name,style:doc.style??'academic',format:doc.format??'markdown',signal:request.signal,progress,guard,observePdf,maxBytes:limit,level:repair?(baseline.level==='REFERENCE'?undefined:baseline.level):request.profileLevel})}catch(e){
   guard();
   if(e?.artifactCode==='PDF_ANALYSIS_TIMEOUT')return {doc,error:'PDF_ANALYSIS_TIMEOUT',quality:e.quality};
   throw Object.assign(artifactError(e?.artifactCode||'PDF_RENDER_FAILED'),{diagnostic:e?.diagnostic});
  }
  guard();const bytes=rendered?.bytes,pages=rendered?.pages;
  if(!(bytes instanceof Uint8Array)||bytes.length<16||new TextDecoder().decode(bytes.subarray(0,5))!=='%PDF-'||!Number.isInteger(pages)||pages<1||pages>RENDER_POLICY.pdfMaxPages)throw artifactError('PDF_INVALID_OUTPUT');
  if(bytes.length>limit)throw artifactError('ARTIFACT_TOO_LARGE');
  if(rendered.quality?.completion==='INCOMPLETE')return {doc,error:'PDF_ANALYSIS_INCOMPLETE',quality:rendered.quality};
  if(repair){const error=assessPdfRepair(baseline,rendered.quality);if(error)return {doc,error,quality:rendered.quality??baseline};}
  const blob=new Blob([bytes],{type:'application/pdf'});
  const meta=repair?await artifactDigest(draft):{size:doc.draftSize,sha256:doc.draftSha};
  const output={size:bytes.length,pages,taskId:request.source==='chat'?request.taskId:null,engine:rendered.engine??'typst-wasm',sourceSha:meta.sha256,quality:rendered.quality?{...rendered.quality,documentRevision:doc.revision+(repair?1:0),documentVersion:(doc.commit?.version??0)+1}:null};
  const next={...doc,draft,draftSize:meta.size,draftSha:meta.sha256,revision:doc.revision+(repair?1:0),rendered:output,state:'VALIDATING',updated:now()};assertBudget(state,next,room);
  if(binaryStore?.stageVerified)Object.assign(output,await binaryStore.stageVerified(blob,guard,progress,undefined,doc.id+':'+meta.sha256));
  else{output.sha256=await scan(blob,{verify:guard,progress});if(binaryStore)output.stream=await binaryStore.stage(blob,output.sha256,guard,progress);else output.data=encode(bytes);} // legacy/in-memory adapter compatibility
  state.docs[i]=next;return {doc:next,dirty:true,quality:output.quality};
 }
 if(action==='commit'){
  if(doc.commit?.sourceSha===doc.draftSha&&['READY','EXPORTED'].includes(doc.state))return {doc};
  if(doc.state!=='VALIDATING'||doc.rendered?.sourceSha!==doc.draftSha)throw artifactError('ARTIFACT_VALIDATE_REQUIRED');
  if(doc.rendered.size>limit)throw artifactError('ARTIFACT_TOO_LARGE');
  const next={...doc,commit:{...doc.rendered,version:(doc.commit?.version??0)+1},rendered:null,state:'READY',updated:now()};
  assertBudget(state,next,room);state.docs[i]=next;return {doc:next,dirty:true};
 }
 if(action==='export'){
  if(!doc.commit||doc.commit.sourceSha!==doc.draftSha||!['READY','EXPORTED','FAILED'].includes(doc.state))throw artifactError('ARTIFACT_COMMIT_REQUIRED');
  if(doc.commit.size>limit)throw artifactError('ARTIFACT_TOO_LARGE');assertBudget(state,doc,room);
  if(typeof exportAttachment!=='function')throw artifactError('ARTIFACT_EXPORT_UNAVAILABLE');
  guard();try{const blob=doc.commit.stream?await binaryStore.open(doc.commit,guard,progress):undefined;await exportAttachment({artifact_id:doc.id,name:doc.name,kind:'pdf',...doc.commit,blob,request,guard})}catch{guard();doc.state='FAILED';doc.updated=now();return {doc,dirty:true,error:'ARTIFACT_EXPORT_FAILED'}}
  doc.state='EXPORTED';doc.updated=now();return {doc,dirty:true};
 }
 throw artifactError('ARTIFACT_UNKNOWN_COMMAND');
}
export const pdfArtifactPlugin=Object.freeze({nodes:PDF_NODES,commands:PDF_COMMANDS,execute});
