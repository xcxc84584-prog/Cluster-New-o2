import {PDF_QUALITY_POLICY,PDF_AUDIT_POLICY,PDF_VISION_POLICY} from '../core/ai-main-core.mjs';
import {CHAT_POLICY,resolveProfile} from '../core/ai-profile.mjs';
import {createCliRegistry} from './registry.mjs';
import {artifactError,artifactDigest,artifactMetadata,markdownArtifactPlugin,MAX_MARKDOWN_BYTES} from './markdown.mjs';
import {pdfArtifactPlugin,pdfUsage} from './pdf.mjs';
import {templateArtifactPlugin} from './templates.mjs';
import {referenceArtifactPlugin} from './references.mjs';
import {textArtifactPlugin,textMetadata} from './text.mjs';
export const artifactCliRegistry=createCliRegistry([markdownArtifactPlugin,pdfArtifactPlugin,templateArtifactPlugin,referenceArtifactPlugin,textArtifactPlugin]);
export const MAX_ARTIFACT_COMMAND_CHARS=1024;
// MCP calls are accepted only through the trusted browser host authorization.
const sources=new Set(['chat','web','mcp']);
const ident=/^[A-Za-z0-9_:.@-]{1,180}$/;
const policies=new Set(['ARTIFACT_DENIED','COMMAND_DENIED','COMMAND_REVOKED','COMMAND_DISABLED','SESSION_CLOSED','UNAUTHENTICATED','APPROVAL_DENIED','APPROVAL_CANCELLED','POLICY_CHANGED','AUDIT_UNAVAILABLE','CANCELLED','TIMEOUT','TASK_EXPIRED']);
const writes=new Set(['create','write','append','patch','validate','commit','export','delete','compose','render','repair']);
function tokens(input){
 if(typeof input!=='string'||!input.trim()||input.length>MAX_ARTIFACT_COMMAND_CHARS||/[\u0000-\u0008\u000a-\u001f\u007f]/u.test(input))throw artifactError('ARTIFACT_INVALID_COMMAND');
 const out=[];let i=0;
 while(i<input.length){
  if(/[ \t]/.test(input[i])){i++;continue;}
  const q=input[i]==='"'||input[i]==="'"?input[i++]:null;
  let value='';
  if(q){
   for(;i<input.length&&input[i]!==q;i++){
    if(input[i]==='\\'&&input[i+1]===q)i++;
    value+=input[i];
   }
   if(input[i++]!==q||(i<input.length&&!/[ \t]/.test(input[i])))throw artifactError('ARTIFACT_INVALID_COMMAND');
  }else{
   for(;i<input.length&&!/[ \t]/.test(input[i]);i++){
    if(/["'\\;|&<>]/.test(input[i]))throw artifactError('ARTIFACT_INVALID_COMMAND');
    value+=input[i];
   }
  }
  out.push({value,quoted:Boolean(q)});
  if(out.length>19)throw artifactError('ARTIFACT_INVALID_COMMAND');
 }
 return out;
}
export function parseArtifactCommand(input,registry=artifactCliRegistry){
 const t=tokens(input);
 const depth=['template','reference'].includes(t[2]?.value)?4:3;
 if(t.length<depth||t.slice(0,depth).some(x=>x.quoted||!/^[a-z][a-z0-9-]*$/.test(x.value)))throw artifactError('ARTIFACT_INVALID_COMMAND');
 const resolved=registry.resolve(t.slice(0,depth).map(x=>x.value).join('.'));
 if(!resolved)throw artifactError('ARTIFACT_UNKNOWN_COMMAND');
 const params=Object.create(null), allowed=new Set([...resolved.command.required,...resolved.command.optional]);
 for(let i=depth;i<t.length;i+=2){
  const arg=t[i],value=t[i+1],key=arg.value.slice(2);
  if(arg.quoted||!arg.value.startsWith('--')||!allowed.has(key)||!value||(!value.quoted&&value.value.startsWith('--'))||Object.hasOwn(params,key))throw artifactError('ARTIFACT_INVALID_ARGUMENTS');
  params[key]=value.value;
 }
 if(resolved.command.required.some(key=>!Object.hasOwn(params,key)))throw artifactError('ARTIFACT_INVALID_ARGUMENTS');
 if((Object.hasOwn(params,'id')&&!/^art_[0-9a-f]{32}$/.test(params.id))||
   (Object.hasOwn(params,'target')&&params.target!=='chat')||
   (Object.hasOwn(params,'content-ref')&&!/^content_[A-Za-z0-9_-]{1,64}$/.test(params['content-ref']))||
   ['if-version','if-revision'].some(k=>Object.hasOwn(params,k)&&!(/^(?:0|[1-9][0-9]{0,12})$/.test(params[k]))))throw artifactError('ARTIFACT_INVALID_ARGUMENTS');
 return {...resolved,params};
}
// Separate consent leaves for public references and account template reads.
export function mcpArtifactCatalog(command){
 if(command?.parts?.[1]!=='pdf')return null;
 if(command.parts[2]==='reference'&&['list','use'].includes(command.action))return 'reference';
 if(command.parts[2]==='template'&&['list','inspect','read-file','use','analyze'].includes(command.action))return 'template-read';
 return null;
}
function payload(ref,content){
 if(ref===undefined){if(content!==undefined)throw artifactError('ARTIFACT_UNEXPECTED_CONTENT');return undefined;}
 let value;
 if(ref==='content_inline'&&typeof content==='string')value=content;
 else if(content&&typeof content==='object'&&!Array.isArray(content)&&Object.keys(content).length===2&&Object.hasOwn(content,'ref')&&Object.hasOwn(content,'text')&&content.ref===ref&&typeof content.text==='string')value=content.text;
 else throw artifactError('ARTIFACT_CONTENT_REF_INVALID');
 if(value.length>MAX_MARKDOWN_BYTES||new TextEncoder().encode(value).byteLength>MAX_MARKDOWN_BYTES)throw artifactError('ARTIFACT_TOO_LARGE');
 return value;
}
function result(command,artifactId=null,artifact=null,error=null){
 return {status:error?'ERROR':'SUCCESS',command:command??null,artifact_id:artifactId,version:artifact?.version??null,size:artifact?.size??null,sha256:artifact?.sha256??null,error:error?{code:error}:null,...(artifact?{artifact}:{})};
}
export function createArtifactCli({store,authorize,audit,exportAttachment,actorId,roomId,registry=artifactCliRegistry,now=Date.now,renderPdf,reviewPdfPage,templateStore,templateMount,analyzeExample}){
 if(typeof store?.load!=='function'||typeof store?.save!=='function'||typeof authorize!=='function'||typeof actorId!=='string'||!actorId||typeof roomId!=='string'||!roomId)throw new TypeError('ARTIFACT_CONFIGURATION');
 let tail=Promise.resolve(),queued=0;
 const taskCalls=new Map();
 async function runOne(input){
  const started=now(),operationId='artifact-operation-'+crypto.randomUUID();
  const stages=new Set(),pdfEvents=Object.create(null);
  let route=null,ctx={actorId,roomId,operationId,artifactId:null,commandId:null,command:null,source:null,taskId:null,messageId:null,callId:null},answer,repairStarted=false,wasmBytes=null,qualityAudit=null;
  const observePdf=(event,measured)=>{
   if(!PDF_AUDIT_POLICY.events.includes(event))return;
   pdfEvents[event]=Math.min(PDF_AUDIT_POLICY.maxCounter,(pdfEvents[event]??0)+1);
   if(event==='PDF_COMPILE_END'&&Number.isSafeInteger(measured)&&measured>0&&measured<=2**32)wasmBytes=measured;
  };
  const progress=(phase,done,total)=>{
   if(PDF_AUDIT_POLICY.phases.includes(phase)){
    if(!stages.has(phase)&&route?.command.parts[1]==='pdf'){
     const event={TRANSFERRING:'PDF_STREAM_START',PDF_COMMITTED:'PDF_STREAM_COMMIT',PDF_REPAIR:'PDF_REPAIR_START'}[phase];
     if(event)observePdf(event);
     if(phase==='PDF_REPAIR')repairStarted=true;
    }
    stages.add(phase);
   }
   try{input.progress?.(phase,done,total)}catch{/* Presentation is not part of commit. */}
  };
  const measureQuality=quality=>{
   if(!quality||route?.command.parts[1]!=='pdf')return;
   const {completion,status,scope,totalPages}=quality;
   const n=value=>Number.isSafeInteger(value)&&value>=0&&value<=PDF_AUDIT_POLICY.maxCounter?value:undefined;
   qualityAudit=Object.fromEntries(Object.entries({
    pdf_quality_completion:PDF_AUDIT_POLICY.qualityCompletions.includes(completion)?completion:undefined,
    pdf_quality_status:PDF_AUDIT_POLICY.qualityStatuses.includes(status)?status:undefined,
    pdf_page_total:n(totalPages),pdf_text_pages:n(scope?.completedTextPages),
    pdf_raster_pages:n(scope?.completedRasterPages),pdf_raster_planned:n(scope?.plannedRasterPages)
   }).filter(([,value])=>value!==undefined));
  };
  const log=async(stage,code,artifactId)=>{try{
   const trace=ctx.taskId||operationId;
   const status=stage==='START'?'STARTED':code==='ARTIFACT_CANCELLED'?'CANCELLED':code==='PDF_REPAIR_RESULT_UNKNOWN'?'UNKNOWN_OUTCOME':code?'ERROR':'SUCCESS';
   return (await audit?.({operation_id:operationId,chain_id:ctx.source==='chat'?CHAT_POLICY.chainId:'ARTIFACT_V38',
    chain_run_id:trace,trace_id:trace,span_id:operationId,parent_span_id:ctx.taskId||null,command_id:ctx.commandId,actor_id:actorId,
    task_id:trace,plugin_id:'artifact',category:'EC',event_type:'ARTIFACT_'+stage,status,message:ctx.command||'Artifact dispatch',
    time:new Date(now()).toISOString(),duration_ms:Math.max(0,now()-started),error_code:code||null,
    attributes:{command:ctx.command,source:ctx.source,source_channel:ctx.source,artifact_id:artifactId,room_id:roomId,code,...(input.collabScope?{tree_id:input.collabScope.treeId,agent_id:input.collabScope.agentId,parent_agent_id:input.collabScope.parentAgentId,collab_task_id:input.collabScope.taskId}:{}),
     ...(stage==='END'&&stages.size?{phases:[...stages].join(',')}:{}),
     ...(stage==='END'&&Object.keys(pdfEvents).length?{pdf_events:Object.entries(pdfEvents).map(([event,count])=>event+':'+count).join(',')}:{}),
     ...(stage==='END'&&qualityAudit?qualityAudit:{}),
     ...(route?.command.chatOnly&&Number.isSafeInteger(ctx.page)?{pdf_review_page:ctx.page,pdf_review_revision:ctx.revision}:{}),
     ...(stage==='END'&&wasmBytes?{wasm_linear_bytes:wasmBytes}:{}),
     ...(stage==='END'&&Number.isSafeInteger(answer?.version)?{published_version:answer.version}:{}),
     location:stage==='END'&&answer?.error?.location?answer.error.location:'modules/artifact/cli.mjs:runOne'}}))!==false;
  }catch{return false;/* No document content or transport exception enters logs. */}};

  let began=false;
  try{
   if(!input||!sources.has(input.source)||(input.source==='mcp'?(!input.taskId||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.agentSession||'')):input.agentSession!=null))throw artifactError('ARTIFACT_INVALID_REQUEST');
   for(const key of ['taskId','messageId','callId'])if(input[key]!=null&&(typeof input[key]!=='string'||!ident.test(input[key])))throw artifactError('ARTIFACT_INVALID_REQUEST');
   ctx={...ctx,source:input.source,taskId:input.taskId??null,messageId:input.messageId??null,callId:input.callId??null,signal:input.signal,...(input.source==='mcp'?{agentSession:input.agentSession,mcpCatalog:input.mcpCatalog??null}:{})};
   route=parseArtifactCommand(input.command,registry);
   ctx={...ctx,commandId:route.command.id,command:route.command.path,artifactId:route.params.id??route.params['template-id']??null};
   if(ctx.source==='mcp'){
    const isCatalog=['template','reference'].includes(route.command.parts[2]);
    if(route.command.chatOnly||(isCatalog?(!ctx.mcpCatalog||mcpArtifactCatalog(route.command)!==ctx.mcpCatalog):ctx.mcpCatalog!==null))throw artifactError('COLLAB_MCP_ARTIFACT_UNSUPPORTED');
   }
   if(route.command.chatOnly){
    if(ctx.source!=='chat'||input.pdfVision!==true||!PDF_VISION_POLICY.levels.includes(input.profileLevel))throw artifactError('PDF_VISION_UNAVAILABLE');
    if(!/^[1-9][0-9]{0,3}$/.test(route.params.page))throw artifactError('ARTIFACT_INVALID_ARGUMENTS');
    ctx={...ctx,page:Number(route.params.page),revision:Number(route.params['if-revision'])};
   }
   began=true;if(!await log('START',null,ctx.artifactId))throw artifactError('AUDIT_UNAVAILABLE');
   const content=payload(route.params['content-ref'],input.content);
   // Profile is derived from the host's internal task level, never parsed from
   // CLI args or provider content. Manual web edits use the shared system hard caps.
   if(ctx.source==='chat'){
    try{const profile=resolveProfile(input.profileLevel);ctx={...ctx,profileLimits:profile.domains.storage,profileLevel:profile.level};}catch{throw artifactError('INVALID_AI_PROFILE')}
    if(!ctx.profileLimits.artifactFileBytes)throw artifactError('ARTIFACT_PROFILE_DISABLED');
   }
   if(input.signal?.aborted)throw artifactError('ARTIFACT_CANCELLED');
   let permission;
   try{permission=await authorize(Object.freeze(ctx));}catch(error){throw artifactError(policies.has(error?.code)?error.code:'ARTIFACT_DENIED');}
   const guard=()=>{
    if(input.signal?.aborted)throw artifactError('ARTIFACT_CANCELLED');
    if(permission===true)return;
    if(typeof permission==='function'){
     try{const allowed=permission();if(allowed===undefined||allowed===true)return;}catch(error){throw artifactError(policies.has(error?.code)?error.code:'ARTIFACT_DENIED');}
    }
    throw artifactError('ARTIFACT_DENIED');
   };
   await input.verifyScope?.();guard();
   if(['template','reference'].includes(route.command.parts[2])){
    const out=await route.execute(route.command,route.params,{templateStore,templateMount:ctx.source==='mcp'?undefined:templateMount,uploads:input.source==='web'?input.uploads:undefined,request:ctx,content,guard,now,analyzeExample,progress,observePdf});
    const {error,...data}=out;
    if(!error&&route.command.parts[2]==='template'&&route.command.action==='use')progress('PDF_TEMPLATE_LOADED');
    answer={...result(ctx.command,ctx.artifactId,null,error),...data,operation_id:operationId};return answer;
   }
   const scoped=typeof store.openScoped==='function'?await store.openScoped(route.params.id??null,guard,{action:route.command.action,params:route.params}):null;
   const saved=scoped?scoped.state:await store.load(guard);
   if(saved&&(saved.schema!==1||!Array.isArray(saved.docs)||!Array.isArray(saved.receipts)))throw artifactError('ARTIFACT_STORAGE_SCHEMA');
   const state=scoped?saved:saved?structuredClone(saved):{schema:1,docs:[],receipts:[]};
   const persist=async(changedId=null)=>{await input.verifyScope?.();guard();return scoped?scoped.save(state,guard,changedId):store.save(state,guard)};
   const task=ctx.taskId&&JSON.stringify([ctx.source,ctx.taskId,...(ctx.source==='mcp'?[ctx.agentSession]:[])]);
   const key=ctx.callId&&writes.has(route.command.action)?JSON.stringify([ctx.source,ctx.taskId,ctx.callId,...(ctx.source==='mcp'?[ctx.agentSession]:[])]):null;
   const fingerprint=key?(await artifactDigest(JSON.stringify([ctx.commandId,ctx.messageId,Object.entries(route.params).sort(([a],[b])=>a.localeCompare(b)),content??null]))).sha256:null;
   const prior=key&&state.receipts.find(x=>x.key===key);
   guard();
   if(prior){
    if(prior.fingerprint!==fingerprint)throw artifactError('ARTIFACT_REQUEST_CONFLICT');
    answer=prior.answer;return answer;
   }
   if(task&&ctx.source!=='web'){
    const count=taskCalls.get(task)??0;
    if(count>=CHAT_POLICY.maxArtifactCalls)throw artifactError('ARTIFACT_TOOL_LIMIT');
    taskCalls.set(task,count+1);
    if(taskCalls.size>CHAT_POLICY.artifactTaskCache)taskCalls.delete(taskCalls.keys().next().value);
   }
   // The trusted host binds taskId; it is never accepted from command arguments.
   // Legacy or manually created drafts have no AI owner. Published content stays
   // readable/exportable, but another task may not mutate its working copy.
   const owned=state.docs.find(d=>d.id===route.params.id);
   const edits= !['create','read','read-range','inspect','check','stream-read','export','review-page'].includes(route.command.action);
   if(ctx.source==='mcp'&&edits&&owned&&(owned.ownerMcpSession!==ctx.agentSession||owned.published))throw artifactError('ARTIFACT_TASK_OWNERSHIP_DENIED');
   if(ctx.source==='chat'&&edits&&owned&&(!ctx.taskId||owned.ownerTask!==ctx.taskId||owned.published))
    throw artifactError('ARTIFACT_TASK_OWNERSHIP_DENIED');
   if(ctx.source==='chat'&&route.command.action==='create'&&!ctx.taskId)
    throw artifactError('ARTIFACT_INVALID_REQUEST');
   const guardedRepair=ctx.source==='chat'&&route.command.path==='artifact pdf repair';
   if(guardedRepair){
    if(!task||!key)throw artifactError('ARTIFACT_INVALID_REQUEST');
    const current=state.docs.find(d=>d.kind==='pdf'&&d.id===route.params.id);
    if(!current)throw artifactError('ARTIFACT_NOT_FOUND');
    if(!current.rendered?.quality?.score||current.rendered.sourceSha!==current.draftSha)throw artifactError('PDF_REPAIR_NOT_REQUIRED');
    // Reserve before a potentially interrupted compile. Unknown results never
    // retry the same call for free, nor change the previous validated output.
    state.repairAttempts=(state.repairAttempts??[]).filter(x=>x.updated>now()-CHAT_POLICY.taskRetentionMs);
    const reservation=state.repairAttempts.find(x=>x.task===task);
    const count=reservation?.count??0;
    if(count>=PDF_QUALITY_POLICY.repairAttempts||(!reservation&&state.repairAttempts.length>=CHAT_POLICY.artifactTaskCache))throw artifactError('PDF_REPAIR_LIMIT');
    if(reservation)Object.assign(reservation,{count:count+1,updated:now()});
    else state.repairAttempts.push({task,count:1,updated:now()});
    state.receipts.push({key,fingerprint,answer:result(ctx.command,ctx.artifactId,null,'PDF_REPAIR_RESULT_UNKNOWN')});
    if(state.receipts.length>CHAT_POLICY.artifactReceipts)state.receipts.shift();
    guard();await persist();guard();
    progress('PDF_REPAIR',count+1,PDF_QUALITY_POLICY.repairAttempts);
   }
   const pdfAction=route.command.parts[1]==='pdf'?route.command.action:null;
   if(pdfAction==='commit')progress('PDF_COMMITTING');
   if(pdfAction==='export')progress('PDF_EXPORTING');
   const out=await route.execute(route.command,route.params,{state,content,request:ctx,exportAttachment,guard,now,progress,renderPdf,reviewPdfPage,observePdf,binaryStore:store.binary,binaryTextChunks:scoped?.binaryTextChunks===true});
   if(out.dirty&&out.doc){
    if(route.command.action==='create'){out.doc.ownerTask=ctx.source==='chat'?ctx.taskId:null;if(ctx.source==='mcp')out.doc.ownerMcpSession=ctx.agentSession;}
    else if(edits&&ctx.source==='web'){out.doc.ownerTask=null;delete out.doc.ownerMcpSession;}
    if(route.command.action==='export'&&!out.error)out.doc.published=true;
   }
   const baseArtifact=artifactMetadata(out.doc);
   const artifact=out.doc?.kind==='text'?{...baseArtifact,...textMetadata(out.doc)}:baseArtifact;
   answer=result(ctx.command,artifact.id,artifact,out.error);
   if(out.doc?.kind==='text'){
    answer.revision=out.doc.revision;
    if(answer.error&&out.doc.validation){
     const diagnostic=!out.doc.validation.integrity?.ok?out.doc.validation.integrity:out.doc.validation.version_availability;
     if(diagnostic?.error_code===answer.error.code){answer.error.location=diagnostic.location;answer.error.repair_hint=diagnostic.repair_hint;}
    }
   }
   if(out.content!==undefined)answer.content=out.content;
   if(out.quality){answer.quality={...out.quality};delete answer.quality.textFingerprint;measureQuality(out.quality);}
   if(out.range)answer.range=out.range;
   if(out.pdfReview)answer.pdfReview=out.pdfReview;
   answer.artifact_usage_bytes=state.docs.reduce((n,d)=>n+pdfUsage(d),0);
   answer.operation_id=operationId;
   if(guardedRepair){const reserved=state.receipts.find(x=>x.key===key);reserved.answer=answer;}
   else if(key&&!out.error){state.receipts.push({key,fingerprint,answer});if(state.receipts.length>CHAT_POLICY.artifactReceipts)state.receipts.splice(0,state.receipts.length-CHAT_POLICY.artifactReceipts);}
   guard();
   if(out.dirty||guardedRepair||key&&!out.error)await persist(out.dirty?out.doc?.id??null:null);
   if(!out.error){
    if(['write','append','compose'].includes(pdfAction))progress('PDF_SOURCE_SAVED');
    if(pdfAction==='commit'&&out.dirty)progress('PDF_COMMITTED');
    if(pdfAction==='export')progress('PDF_EXPORTED');
   }
   return answer;
  }catch(error){
   answer=result(ctx.command,ctx.artifactId,null,error?.artifactCode||(String(error?.code).startsWith('ARTIFACT_')?error.code:'ARTIFACT_STORAGE_FAILED'));if(error?.artifactCode==='PDF_TYPST_COMPILE_FAILED'&&typeof error.diagnostic==='string')answer.error.diagnostic=error.diagnostic.slice(0,512);if(typeof error?.location==='string')answer.error.location=error.location;if(typeof error?.repair_hint==='string')answer.error.repair_hint=error.repair_hint;return answer;
  }finally{
   if(repairStarted)observePdf('PDF_REPAIR_END');
   if(!began)await log('START',null,ctx.artifactId);
   await log('END',answer?.error?.code??null,answer?.artifact_id??ctx.artifactId);
  }
 }
 return Object.freeze({run(input){
  if(queued>=CHAT_POLICY.artifactQueue)return Promise.resolve(result(null,null,null,'ARTIFACT_BUSY'));
  queued++;
  const pending=tail.then(()=>typeof store.runExclusive==='function'?store.runExclusive(()=>runOne(input)):runOne(input)).finally(()=>{queued--;});
  tail=pending.catch(()=>{});
  return pending;
 }});
}
