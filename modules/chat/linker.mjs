import {CHAT_POLICY,PROFILE_ERRORS,resolveProfile,remainingMs,fault,byteSize,isByok} from "../core/ai-profile.mjs";
import {PDF_VISION_POLICY} from '../core/ai-main-core.mjs';
import {processInput} from './ai-io-processor/input.mjs';
import {prepareUserAttachmentContent,knownUnsupportedAttachmentModel} from './ai-io-processor/model-attachments.mjs';
import {processOutput} from './ai-io-processor/output.mjs';
import {requestModel} from './ai-chat-interface/task.mjs';
import {invokeWPSTool,describeCall,toolFailure,toolSignature,confirmedToolFailure} from './wps-linker.mjs';
import {createActivityThrottle,normalizeToolActivity} from './tool-activity.mjs';
import {sanitizeStreamDiagnostic} from '../imagine/stream-diagnostic.mjs';
import {sanitizeCollabBudgetDiagnostic} from '../core/execution-contract.mjs';
const clockNow=()=>globalThis.performance?.now?globalThis.performance.now():Date.now();
export function createChatLinker({request,tool,audit=()=>true}){
 return Object.freeze({async run({messages,config,signal:userSignal,runId,emit,publish,getOutput,artifact,plugin=null,snapshot=null,resume=null,checkpoint=async()=>{},beforeToolRound=()=>true,readAttachment=null,renewableScope=false,hasLiveInjection=()=>false,drainLiveInjection=async()=>null,onLiveInjectionState=()=>{},isPauseRequested=()=>false,onCollabSync=null,backgroundMode=false,onForegroundToolRequired=null}){
  const source='modules/chat/linker.mjs',started=clockNow(),seen=new Set(),repeats=new Map(),failedTools=new Map(),imageTaskFaults=new Map(),activityThrottle=createActivityThrottle();
  const limits=snapshot?.effectiveLimits||resolveProfile(config.profileLevel).limits;
  const timer=renewableScope?null:AbortSignal.timeout(snapshot?Math.max(1,remainingMs(snapshot)):limits.taskMs);
  const signal=timer?AbortSignal.any([userSignal,timer]):userSignal;
  const meter={rounds:0,confirmedRounds:0,unsubmittedRounds:0,unknownRounds:0,lastRoundUsageState:null,hasUnknownUsage:false,confirmedUsage:null,confirmedTotalTokens:null,tools:0,toolRetries:0,suppressedToolRetries:0,toolErrors:{},artifactCalls:0,inputTokens:null,outputTokens:null,cachedTokens:null,reasoningTokens:null,totalTokens:null,requestBytes:0,resultBytes:0,artifactBytes:null,queueWaitMs:null,...(resume?.meter||{})};
  // Only safe error codes/counters are logged; signatures stay in this run.
  const describe=c=>{try{return {descriptor:describeCall(c),error:null}}catch(error){return {descriptor:null,error}}};
  const signatureOf=(c,route)=>toolSignature(c,route.descriptor,route.error);
  const isRouted=c=>['wps','imagine_cli','web_cli'].includes(c.function?.name);
  // A different prompt cannot fix the originating room's missing key, quota,
  // or ambiguous paid request outcome. Preserve those faults for this task
  // even if the model changes command wrappers or tries another prompt.
  const imageBlockedCodes=new Set(['IMAGINE_PROVIDER_NOT_CONFIGURED','IMAGINE_AUTH_FAILED','IMAGINE_QUOTA_EXCEEDED','IMAGINE_BUDGET_EXCEEDED','IMAGINE_PROVIDER_TIMEOUT']);
  const PRE_SUBMIT_MODEL_ERRORS=new Set([
   'COLLAB_BUDGET_EXCEEDED','PARENT_PENDING_MODEL','DAILY_QUOTA_EXCEEDED','AI_TASK_BUSY','AI_REQUEST_BUSY',
   'MODEL_TOKEN_COUNT_UNSUPPORTED','MODEL_TOKEN_COUNT_INVALID_REQUEST','MODEL_TOKEN_COUNT_INVALID_RESPONSE',
   'MODEL_TOKEN_COUNT_INVALID_COUNT','MODEL_TOKEN_COUNT_UNAVAILABLE','API_KEY_INVALID','MODEL_ACCESS_DENIED',
   'MODEL_REDIRECT_BLOCKED','INVALID_MODEL_CAP','INVALID_MESSAGES','INVALID_REQUEST','INVALID_RESPONSE_ITEMS',
   'COLLAB_CHAT_RENEWAL_DENIED','COLLAB_MODEL_SEQUENCE_INVALID','COLLAB_CANCEL_REQUESTED','CHAT_FOREGROUND_REQUIRED',
   'CHAT_ATTACHMENT_FORMAT_UNSUPPORTED','CHAT_ATTACHMENT_BYTES_INVALID','CHAT_ATTACHMENT_LIMIT',
   'CHAT_ATTACHMENT_BYOK_REQUIRED','CHAT_MODEL_ATTACHMENT_UNSUPPORTED','CHAT_MODEL_ATTACHMENT_REJECTED',
   'CHAT_ATTACHMENT_MISSING','CHAT_ATTACHMENT_NO_MODEL_INPUT','AI_PROFILE_UPGRADE_REQUIRED',
   'AI_SNAPSHOT_MISMATCH','AI_REQUEST_SIZE_LIMIT','AI_HISTORY_LIMIT','AI_PROFILE_BUDGET_EXCEEDED','DUPLICATE_REQUEST',
  ]);
  const imageAction=d=>d?.plugin==='imagine'&&d.action==='generate';
  const catalogAction=d=>!d?.plugin&&d?.target==='wps direct command list';
  let catalogSeen=false;
  const seenCatalogQueries=new Map();
  const catalogQueryKey=d=>{
   try{const args=d?.parsedArgs||{};return JSON.stringify([args.root?.trim().toLowerCase()||'',args.query?.trim().toLowerCase()||'',args.offset??'',args.limit??'']);}catch{return d?.command||'command.list';}
  };
  const rememberImageFault=(d,r)=>{if(imageAction(d)&&(imageBlockedCodes.has(r?.error?.code||r?.error_code)||r?.error?.code==='IMAGINE_INVALID_RESPONSE'&&r.error.provider_request_submitted===true))imageTaskFaults.set('generate',r);};
  let reviewImage=null,pendingBatchId=null,pendingBatchAcked=false,pendingBatchCount=0;
  const pendingToolRound=resume?.status==='TOOL_READY';
  const receipts=resume?.receipts?.slice()||[];let operation=null,phase='STARTED';
  const checkpointState=async(status,extra={})=>{phase=status;return checkpoint({status,operation,receipts:receipts.slice(),meter:{...meter},...extra,elapsedMs:snapshot?Math.max(0,Date.now()-Date.parse(snapshot.createdAt)):Math.round(clockNow()-started)})};
  const safeEmit=event=>{try{emit(event);}catch{}};
  const markBatchState=(batchId,status,errorCode=null,count=null)=>{
   if(!batchId)return;
   try{onLiveInjectionState({batchId,status,...(errorCode?{errorCode}:{}),...(Number.isSafeInteger(count)&&count>0?{count}:{})});}catch{}
  };
  const usageKeys={inputTokens:'input',outputTokens:'output',cachedTokens:'cached',reasoningTokens:'reasoning',totalTokens:'total'};
  const addUsage=usage=>{
   meter.usageSamples=(meter.usageSamples||0)+1;
   meter.confirmedRounds=(meter.confirmedRounds||0)+1;
   meter.lastRoundUsageState='CONFIRMED';
   meter.unknownUsage={...meter.unknownUsage};
   const nextConfirmed={...(meter.confirmedUsage||{input:0,output:0,cached:0,reasoning:0,total:0})};
   for(const [key,field] of Object.entries(usageKeys)){
    const value=usage?.[field];
    if(!Number.isSafeInteger(value)||value<0){
     meter.unknownUsage[key]=true;
     if(meter.confirmedRounds<=1)meter[key]=null;
     if(field==='total'||field==='input'||field==='output')meter.hasUnknownUsage=true;
    }else{
     nextConfirmed[field]=(nextConfirmed[field]??0)+value;
     if(!meter.unknownUsage[key])meter[key]=(meter[key]??0)+value;
    }
   }
   meter.confirmedUsage=nextConfirmed;
   if(Number.isSafeInteger(nextConfirmed.total)&&nextConfirmed.total>=0)meter.confirmedTotalTokens=nextConfirmed.total;
  };
  const recordMissingUsage=roundError=>{
   const preSubmit=Boolean(roundError&&(roundError.diagnostic?.provider_request_submitted===false||PRE_SUBMIT_MODEL_ERRORS.has(roundError.code)));
   if(preSubmit){
    meter.unsubmittedRounds=(meter.unsubmittedRounds||0)+1;
    meter.lastRoundUsageState='NOT_SUBMITTED';
    return;
   }
   meter.unknownRounds=(meter.unknownRounds||0)+1;
   meter.lastRoundUsageState='UNKNOWN';
   meter.hasUnknownUsage=true;
   meter.unknownUsage={...meter.unknownUsage,inputTokens:true,outputTokens:true,totalTokens:true};
   if(!(meter.confirmedRounds>0)){
    meter.inputTokens=null;meter.outputTokens=null;meter.totalTokens=null;
   }
  };
  const log=(task,status,error=null,diagnostic=null)=>audit({plugin_id:'chat',task_id:task,chain_id:CHAT_POLICY.chainId,chain_run_id:runId,category:'EC',event_type:task==='chain'?(status==='STARTED'?'CHAIN_START':status==='CANCELLED'?'CANCEL':'CHAIN_END'):status==='STARTED'?'TASK_START':'TASK_END',status,error_code:error,message:task+' '+status,attributes:{source,profile_level:snapshot?.profileLevel||config.profileLevel,profile_version:snapshot?.profileVersion,effective_limits:limits,resource_usage:{...meter},...(diagnostic?{budget_diagnostic:sanitizeCollabBudgetDiagnostic(diagnostic)}:{})},duration_ms:Math.round(clockNow()-started)});
  try{
   const resumeInvalid=resume&&(
    !snapshot||
    !['ROUND_READY','TOOL_READY','PAUSED','WAITING_FOREGROUND'].includes(resume.status)||
    !Array.isArray(resume.history)||
    !Array.isArray(resume.contexts)||
    resume.contexts.length!==meter.rounds||
    meter.rounds>=limits.rounds||
    remainingMs(snapshot)<=0
   );
   if(resumeInvalid)throw fault(PROFILE_ERRORS.snapshot);
   const contexts=resume?structuredClone(resume.contexts):[];
   let history;
   const injectQueued=async reason=>{
    if(!hasLiveInjection())return false;
    const drained=await drainLiveInjection({historyBytes:byteSize(history)+byteSize(contexts),requestBytes:limits.requestBytes,reason});
    if(!drained?.userMessage)return false;
    history.push(drained.userMessage);
    pendingBatchId=drained.batchId??null;
    pendingBatchCount=drained.itemIds?.length??1;
    pendingBatchAcked=false;
    audit({plugin_id:'chat',task_id:'live.inject',chain_id:CHAT_POLICY.chainId,chain_run_id:runId,category:'EC',event_type:'CHAT_LIVE_INJECTED',status:'SUCCESS',message:'Queued live user follow-up injected into active task context.',attributes:{source,reason,batch_id:pendingBatchId,count:drained.itemIds?.length??1,collab_trees:drained.activeCollabTrees?.length??0}});
    safeEmit({type:'progress',event:'injection_drained',count:drained.itemIds?.length??1,batchId:pendingBatchId});
    if(onCollabSync&&Array.isArray(drained.activeCollabTrees)&&drained.activeCollabTrees.length){
     try{await onCollabSync({batchId:pendingBatchId,summary:drained.summary||'',activeCollabTrees:drained.activeCollabTrees});}catch{}
    }
    return true;
   };
   if(resume){
    history=structuredClone(resume.history);
    const prior=new Map();
    for(const m of (pendingToolRound?history.slice(0,-1):history)){
     for(const c of m.tool_calls||[]){
      seen.add(c.id);const route=isRouted(c)?describe(c):{},signature=signatureOf(c,route);repeats.set(signature,(repeats.get(signature)||0)+1);
      if(isRouted(c))prior.set(c.id,{signature,descriptor:route.descriptor});
     }
     if(m.role==='tool'&&prior.has(m.tool_call_id))try{const result=JSON.parse(m.content);const route=prior.get(m.tool_call_id);if(catalogAction(route.descriptor)&&result.status==='SUCCESS'){catalogSeen=true;if(result.result?.catalogRevision)seenCatalogQueries.set(catalogQueryKey(route.descriptor),result.result.catalogRevision);}if(confirmedToolFailure(result)){failedTools.set(route.signature,result);rememberImageFault(route.descriptor,result);}}catch{}
    }
    audit({plugin_id:'chat',task_id:'chain',chain_id:CHAT_POLICY.chainId,chain_run_id:runId,event_type:'RESUME',category:'EC',status:'STARTED',message:'Resuming a committed tool round.',attributes:{source,rounds:meter.rounds,resume_status:resume.status}});
    if(resume.status==='PAUSED')await injectQueued('RESUME_PAUSED');
   }else{
    log('chain','STARTED');await checkpointState('STARTED');log('input','STARTED');const input=await processInput(messages.filter(m=>m.quotaStopped!==true).slice(-limits.history),{runId});log('input','SUCCESS');
    const hasAttachments=input.some(m=>m.role==='user'&&m.modelAttachments===true&&m.files?.length);
    if(isByok(config.model)&&hasAttachments&&knownUnsupportedAttachmentModel(config.modelId))throw fault('CHAT_MODEL_ATTACHMENT_UNSUPPORTED');
    const attachments=isByok(config.model)&&hasAttachments?
     await prepareUserAttachmentContent(input,{readFile:readAttachment||(()=>{throw fault('CHAT_ATTACHMENT_MISSING')}),limit:limits.requestBytes,signal}):new Map();
    history=input.flatMap(m=>{
     const refs=m.role==='assistant'?(m.files||[]).filter(f=>/^art_[0-9a-f]{32}$/.test(f.artifactId||'')&&Number.isSafeInteger(f.artifactVersion))
      .slice(0,CHAT_POLICY.maxArtifactRefs).map(f=>({name:f.name,id:f.artifactId,version:f.artifactVersion})):[];
     const content=attachments.get(m)??((m.text||'')+(refs.length?'\n\n[Cluster Artifact attachment references] '+JSON.stringify(refs):''));
     // Historical attachments sent under local-only/shared Web mode must not
     // leak on later key binding. A textless local-only message is omitted.
     return typeof content==='string'&&!content.trim()?[]:[{role:m.role==='assistant'?'assistant':'user',content}];
    });
   }
   if(!history.length)throw fault('CHAT_ATTACHMENT_NO_MODEL_INPUT');
   for(let round=meter.rounds-Number(pendingToolRound);round<limits.rounds;round++){
    let supportsReview=false,calls;
    if(pendingToolRound&&round===resume.meter.rounds-1){
     if(!Number.isSafeInteger(meter.rounds)||meter.rounds<1||history.at(-1)?.role!=='assistant'||!Array.isArray(history.at(-1)?.tool_calls))throw fault(PROFILE_ERRORS.snapshot);
     calls=history.at(-1).tool_calls;
     supportsReview=resume.supportsReview===true;
    }else{
     signal.throwIfAborted();operation=null;meter.rounds++;await checkpointState('MODEL_PENDING');log('model','STARTED');
     safeEmit({type:'progress',event:'round_start',round:meter.rounds});
     // The old per-room setting is intentionally ignored. The tool still runs only
     // through the validated, actor-scoped WPS host and its permission/approval gates.
     const toolsAllowed=meter.tools<limits.tools&&round+1<limits.rounds;
     const modelSignal=AbortSignal.any([signal,AbortSignal.timeout(renewableScope?limits.modelMs:Math.min(limits.modelMs,snapshot?Math.max(1,remainingMs(snapshot)):limits.taskMs))]);
     const transient=reviewImage;reviewImage=null;
     const response=await requestModel(async(body,sig)=>{
      const next=transient?{...body,pdfReviewImage:transient}:body;
      meter.requestBytes+=byteSize(JSON.stringify({...next,actorId:snapshot?.actorId||''}));return request(next,sig);
     },config,history,toolsAllowed,modelSignal,contexts,snapshot,round+1,plugin?{imagine:true,web:true}:null);
     let roundUsage=null,roundOutputLimit=null,roundError=null;const modelStarted=clockNow();
     try{for await(const e of response.events){if(pendingBatchId&&!pendingBatchAcked){pendingBatchAcked=true;markBatchState(pendingBatchId,'ACKNOWLEDGED');}if(e.pdfVisionAvailable===true)supportsReview=true;const {part,usage,metering,model,snapshot:confirmed,requestOutputLimit,nativeWebSearch,networkSearchUsage}=response.consume(e);if(networkSearchUsage)await emit({type:'networkSearchUsage',data:networkSearchUsage});if(requestOutputLimit!==null)roundOutputLimit=requestOutputLimit;if(confirmed)emit({type:'snapshot',snapshot:confirmed});if(part)emit({type:'delta',text:part});if(nativeWebSearch){if(Number.isSafeInteger(nativeWebSearch.web_search_calls)&&nativeWebSearch.web_search_calls>0)meter.nativeWebSearchCalls=(meter.nativeWebSearchCalls||0)+nativeWebSearch.web_search_calls;emit({type:'nativeWebSearch',data:nativeWebSearch});}if(usage){roundUsage=usage;emit({type:'usage',usage,model,round:meter.rounds,...(metering?{metering}:{})});audit({plugin_id:'ai-chat-interface',task_id:'provider.usage',chain_run_id:runId,category:'PERF',event_type:'MODEL_USAGE',status:'SUCCESS',message:'Provider usage received.',duration_ms:Math.round(clockNow()-modelStarted),attributes:{source:'modules/chat/ai-chat-interface/task.mjs',unit:'ms',sample_count:1,measurement:'model_stream',request_output_token_limit:roundOutputLimit,input_tokens:usage.input,output_tokens:usage.output,cached_tokens:usage.cached,reasoning_tokens:usage.reasoning,total_tokens:usage.total,...(metering?{pricing_status:metering.pricingStatus,total_cost_usd:metering.totalCostUsd}:{})}})}}
     }catch(err){roundError=err;throw err;}finally{if(roundUsage)addUsage(roundUsage);else recordMissingUsage(roundError);}
     const result=response.result();
     if(pendingBatchId){const adopted=pendingBatchId,count=pendingBatchCount||1;pendingBatchId=null;pendingBatchCount=0;pendingBatchAcked=false;markBatchState(adopted,'ADOPTED',null,count);}
     log('model','SUCCESS');await checkpointState('MODEL_COMPLETE');
     if(result.finish!=='tool_calls'){
      if(!['stop','length'].includes(result.finish))throw Object.assign(Error('MODEL_INCOMPLETE'),{code:'MODEL_INCOMPLETE'});
      await publish();await processOutput(getOutput(),{runId});log('output','SUCCESS');await checkpointState('COMPLETE');log('chain','SUCCESS');return {completedWithPendingLiveQueue:Boolean(hasLiveInjection())};
     }
     if(!toolsAllowed)throw fault(PROFILE_ERRORS.tools);
     calls=result.calls;
     contexts.push(result.providerItems||[]);history.push({role:'assistant',content:result.text||null,tool_calls:calls});
    }
    if(!calls.length||calls.length>limits.tools-meter.tools||round+1>=limits.rounds)throw fault(PROFILE_ERRORS.tools);
    signal.throwIfAborted();
    // No command has been admitted. Persist the confirmed provider response
    // before exiting, so resuming never repeats the billed provider round.
    if(!beforeToolRound()){
     await checkpointState('TOOL_READY',{history:structuredClone(history),contexts:structuredClone(contexts),supportsReview});
     log('checkpoint','SUCCESS');
     return {paused:true};
    }
    if(backgroundMode){
     const fgRequired=calls.filter(c=>['wps','lps','vli','mcp','artifact_cli','imagine_cli'].includes(c.function?.name)||!plugin);
     if(fgRequired.length){
      const pendingCalls=fgRequired.map(c=>({id:c.id,name:c.function?.name||'tool'}));
      await checkpointState('WAITING_FOREGROUND',{history:structuredClone(history),contexts:structuredClone(contexts),supportsReview,pendingCalls});
      safeEmit({type:'progress',event:'waiting_foreground',calls:pendingCalls});
      if(typeof onForegroundToolRequired==='function'){try{await onForegroundToolRequired({runId,calls:pendingCalls});}catch{}}
      return {paused:true,waitingForeground:true,reason:'WAITING_FOREGROUND',pendingCalls};
     }
    }
    safeEmit({type:'progress',event:'tools_planned',round:meter.rounds,calls:calls.map(c=>({id:c.id,op:c.function?.name||'tool'}))});
    let pausedDuringTools=false;
    for(let callIndex=0;callIndex<calls.length;callIndex++){
     const call=calls[callIndex];
     signal.throwIfAborted();if(!call.id||seen.has(call.id))throw Object.assign(Error('DUPLICATE_TOOL_CALL'),{code:'DUPLICATE_TOOL_CALL'});seen.add(call.id);
     const route=isRouted(call)?describe(call):{},signature=signatureOf(call,route);
     const count=(repeats.get(signature)||0)+1;repeats.set(signature,count);
     if(count>1)meter.toolRetries++;
     if(count>CHAT_POLICY.maxRepeatedTool)throw fault(PROFILE_ERRORS.loop);
     const failure=isRouted(call)?failedTools.get(signature)||(imageAction(route.descriptor)?imageTaskFaults.get('generate'):null):null;
     const cached=failure?{status:failure.status,error:failure.error,...(failure.diagnostic?{diagnostic:failure.diagnostic}:{}),...(failure.error_code?{error_code:failure.error_code}:{}),retry_suppressed:true}:null;
     if(cached){
      meter.suppressedToolRetries++;
      if(imageAction(route.descriptor)&&imageTaskFaults.has('generate')){
       meter.suppressedImageRetries=(meter.suppressedImageRetries||0)+1;
       if(meter.suppressedImageRetries>=CHAT_POLICY.maxRepeatedTool)throw fault(PROFILE_ERRORS.loop);
      }
     }
     meter.tools++;operation={id:call.id,kind:call.function?.name,status:'PENDING'};
     safeEmit({type:'progress',event:'tool_start',callId:call.id,index:callIndex,total:calls.length,op:route.descriptor?.op||call.function?.name||'TOOL'});
     await checkpointState('TOOL_PENDING');
     let result;
     if(call.function?.name==='artifact_cli'){
      const started=clockNow(),id=call.id;
      let args;try{args=JSON.parse(call.function.arguments)}catch{}
       const match=typeof args?.command==='string'?args.command.match(/^artifact (md|pdf|text) (create|read-range|read|inspect|write|append|patch|validate|commit|export|delete|compose|render|repair|check|review-page|template)\b/):null;
       const action=match?.[2];
       const op=({read:'READ','read-range':'READ',inspect:'SEARCH',write:'UPDATE',append:'UPDATE',patch:'UPDATE',create:'WRITE',delete:'DELETE'})[action]||'USE';
       const emitArtifact=data=>emit({type:'tool',id,op,target:action?match[1].toUpperCase()+' · '+action:'artifact_cli',data});
      emitArtifact({state:'running'});
      if(!artifact || ++meter.artifactCalls>CHAT_POLICY.maxArtifactCalls)result={status:'ERROR',error:{code:artifact?'ARTIFACT_CALL_LIMIT':'ARTIFACT_UNAVAILABLE'}};
      else if(!args||typeof args!=='object'||Array.isArray(args)||typeof args.command!=='string'||
       Object.keys(args).some(k=>k!=='command'&&k!=='content')||!(args.content==null||typeof args.content==='string'))
       result={status:'ERROR',error:{code:'INVALID_ARGUMENT'}};
      else if(action==='review-page'&&(!supportsReview||reviewImage||(meter.pdfReviewRequests??0)>=PDF_VISION_POLICY.maxReviewsPerTask))
       result={status:'ERROR',error:{code:'PDF_VISION_UNAVAILABLE'}};
      else {
       if(action==='review-page')meter.pdfReviewRequests=(meter.pdfReviewRequests??0)+1;
       result=await artifact({pdfVision:action==='review-page'&&supportsReview,progress:(phase,done,total)=>emitArtifact({state:'running',intermediate:true,phase,done,total}),command:args.command,content:args.content??undefined,callId:id,taskId:runId,source:'chat',signal,profileLevel:snapshot?.profileLevel||config.profileLevel||undefined});
       if(result.pdfReview){
        const {pdfReview,...rest}=result;
        result=rest;
        const candidate={...pdfReview,callId:id};
        if(rest.status==='SUCCESS'&&byteSize(candidate)+byteSize(history)+byteSize(contexts)+4096<=limits.requestBytes){
         reviewImage=candidate;
         result.pdf_review={page:pdfReview.page,revision:pdfReview.revision,scope:'SINGLE_PAGE',status:'NOT_RUN_WITHOUT_IMAGE'};
        }else result={...rest,status:'ERROR',error:{code:'PDF_VISION_REQUEST_LIMIT'}};
       }
      }
      const cancelled=result.error?.code==='ARTIFACT_CANCELLED'||signal?.aborted;
      emitArtifact({intermediate:false,...(cancelled&&match?.[1]==='pdf'?{phase:'PDF_CANCELLED',done:undefined,total:undefined}:{}),state:cancelled?'stopped':result.status==='SUCCESS'?'done':'error',status:result.status,error:result.error?.code,durationMs:Math.round(clockNow()-started)});
     }else if(route.descriptor?.plugin||route.error?.plugin||call.function?.name==='imagine_cli'||call.function?.name==='web_cli'){
      const started=clockNow(),id=call.id,d=route.descriptor;
      const pluginName=d?.plugin||route.error?.plugin||(call.function.name==='imagine_cli'?'imagine':'web'),action=d?.action||'run';
      const op=d?.op||'USE';
      const emitPlugin=data=>{
       const desc=normalizeToolActivity({tool:pluginName,action,...data});
       if(activityThrottle.shouldEmit(id,desc.state))emit({type:'tool',id,op,target:pluginName.toUpperCase()+' · '+action,data:{...data,...desc}});
      };
      if(route.error)result=toolFailure(route.error,{plugin:pluginName});
      else if(cached)result=cached;
      else if(!plugin)result=toolFailure({code:'PLUGIN_UNAVAILABLE'},d);
      else{
       if(imageAction(d))meter.imagineToolAttempts=(meter.imagineToolAttempts||0)+1;
       emitPlugin({state:'running',phase:pluginName==='imagine'?'VALIDATING_INPUT':'RESOLVING_PROVIDER'});
       try{
        if(log('plugin','STARTED')===false)throw Object.assign(Error('AUDIT_UNAVAILABLE'),{code:'AUDIT_UNAVAILABLE'});
        result=await plugin({source:'chat',command:d.command,payload:d.payload,taskId:runId,callId:id,signal,onProgress:evt=>emitPlugin({state:'running',intermediate:true,...evt})});
        if(!result||typeof result.status!=='string')result=toolFailure({code:'PLUGIN_UNAVAILABLE'},d);
        else if(result.status!=='SUCCESS'){
         const errCode=result.error?.code||result.error_code||(typeof result.error==='string'?result.error:'PLUGIN_EXECUTION_FAILED');
         const error=toolFailure({
          code:errCode,...(pluginName==='imagine'?{stage:result.error?.stage,location:result.error?.location,provider:result.error?.provider,model:result.error?.model,reason_code:result.error?.reason_code,provider_request_submitted:result.error?.provider_request_submitted,...(sanitizeStreamDiagnostic(result.error)||{})}:{}),
          ...(Array.isArray(result.error?.missing)?{missing:result.error.missing}:{}),
         },d);
         const safeHint=typeof (result.error?.hint||result.error?.repair_hint)==='string'?String(result.error.hint||result.error.repair_hint).slice(0,200):null;
         if(safeHint&&!error.error.hint)error.error.hint=safeHint;
         result={...result,summary:null,error:error.error,error_code:error.error.code};
        }
       }catch(e){result=toolFailure({code:signal.aborted?'PLUGIN_CANCELLED':e?.code||'PLUGIN_UNAVAILABLE'},d);}
      }
      if(imageAction(d)&&!cached){
       const u=result?.usage;
       if(Number.isSafeInteger(u?.provider_calls)&&u.provider_calls>=0)meter.imagineConfirmedProviderCalls=(meter.imagineConfirmedProviderCalls||0)+u.provider_calls;
       if(Number.isSafeInteger(u?.tokens)&&u.tokens>=0)meter.imagineReportedTokens=(meter.imagineReportedTokens||0)+u.tokens;
       else meter.imagineUnreportedUsage=(meter.imagineUnreportedUsage||0)+1;
       if(Number.isFinite(u?.preflight_ms)&&u.preflight_ms>=0){meter.imaginePreflightSamples=(meter.imaginePreflightSamples||0)+1;meter.imaginePreflightMs=(meter.imaginePreflightMs||0)+u.preflight_ms;}
       if(result?.error?.stage==='PREFLIGHT'||result?.error?.stage==='PROVIDER_RESOLUTION')meter.imaginePreflightFailures=(meter.imaginePreflightFailures||0)+1;
      }
      const cancelled=result?.error?.code==='PLUGIN_CANCELLED'||signal?.aborted;
      emitPlugin({intermediate:false,state:cancelled?'stopped':result?.status==='SUCCESS'?'done':'error',phase:result?.phase||'DONE',status:result?.status||'ERROR',summary:result?.summary??null,error:result?.error?.code??result?.error_code??null,durationMs:Math.round(clockNow()-started)});
      log('plugin',result?.status||'ERROR',result?.error?.code??result?.error_code??null);
     }else if(catalogAction(route.descriptor)&&catalogSeen&&imageTaskFaults.size){
      // The previously authorized catalog already exists in this task's context.
      // A repeat cannot configure a missing personal provider. Do not re-fetch it
      // or return a cached permission snapshot; simply explain the skipped read.
      meter.suppressedCatalogReads=(meter.suppressedCatalogReads||0)+1;
      result={status:'ERROR',error:'COMMAND_CATALOG_ALREADY_SEEN',diagnostic:{code:'COMMAND_CATALOG_ALREADY_SEEN',retryable:false,hint:'The command catalog is already in this task context. Resolve the image provider error rather than listing commands again.'}};
      emit({type:'tool',id:call.id,op:route.descriptor.op,target:route.descriptor.target,data:{state:'error',status:'ERROR',error:result.error,intermediate:false}});
     }else if(catalogAction(route.descriptor)&&seenCatalogQueries.has(catalogQueryKey(route.descriptor))){
      const rev=seenCatalogQueries.get(catalogQueryKey(route.descriptor));
      meter.suppressedCatalogReads=(meter.suppressedCatalogReads||0)+1;
      result={status:'SUCCESS',unchanged:true,catalogRevision:rev,hint:'Catalog slice already present in task context; query specific --root/--query/--offset if needed.'};
      emit({type:'tool',id:call.id,op:route.descriptor.op,target:route.descriptor.target,data:{state:'done',status:'SUCCESS',intermediate:false}});
     }else result=await invokeWPSTool(call,async(command,signal,onProgress)=>{if(log('wps','STARTED')===false)throw Error('AUDIT_UNAVAILABLE');return tool(command,signal,onProgress)},event=>{emit(event);if(event.data?.state!=='running')audit({plugin_id:'chat-wps-linker',task_id:'wps.invoke',chain_id:CHAT_POLICY.chainId,chain_run_id:runId,operation_id:event.data.operationId||null,category:'EC',event_type:'WPS_TOOL_END',status:event.data.status||'ERROR',error_code:event.data.error||null,message:'WPS tool completed.',duration_ms:event.data.durationMs,attributes:{source:'modules/chat/wps-linker.mjs',operation:event.op,...(route.descriptor?{command:route.descriptor.target}:{}),...(route.error?.diagnostic?.reason_code?{reason_code:route.error.diagnostic.reason_code}:{})}})},signal,{...route,cached});
     if(catalogAction(route.descriptor)&&result?.status==='SUCCESS'){
      catalogSeen=true;
      const rev=result?.result?.catalogRevision??result?.catalogRevision??'default';
      if(!result?.unchanged)seenCatalogQueries.set(catalogQueryKey(route.descriptor),rev);
     }
     if(result?.status==='ERROR'||result?.status==='DENIED'){
      const code=result?.error?.code||result?.error_code||result?.error;
      const key=typeof code==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(code)?code:'TOOL_ERROR';
      meter.toolErrors={...meter.toolErrors,[key]:(meter.toolErrors?.[key]||0)+1};
      if(isRouted(call)&&confirmedToolFailure(result)){failedTools.set(signature,result);rememberImageFault(route.descriptor,result);}
     }
     // A large local Artifact can be valid but its complete text may not fit
     // into the next bounded provider request. Do not claim a truncated read.
     let encoded=JSON.stringify(result);
     if(typeof result?.content==='string'&&byteSize(encoded)+byteSize(history)+byteSize(contexts)>limits.requestBytes){
      const {content,...metadata}=result;
      result={...metadata,status:'ERROR',error:{code:'ARTIFACT_RESULT_LIMIT'},execution_status:result.status};
      encoded=JSON.stringify(result);
     }
     meter.resultBytes+=byteSize(encoded);
     if(result?.artifact_usage_bytes!=null)meter.artifactBytes=result.artifact_usage_bytes;
     const unknown=[result?.status,result?.error,result?.error?.code].some(v=>typeof v==='string'&&v.includes('UNKNOWN_OUTCOME'));
     operation={...operation,status:unknown?'PENDING':'RECEIPT',receipt:result?.status||'ERROR',operationId:result?.id||result?.operation_id||null};
     if(unknown)throw fault(PROFILE_ERRORS.unknown);
     receipts.push(operation);
     await checkpointState('TOOL_COMPLETE');
     history.push({role:'tool',tool_call_id:call.id,content:encoded});
     const needsRework=Boolean(result?.review_required||result?.quality?.status==='REVIEW_REQUIRED'||result?.result?.status==='REVIEW_REQUIRED'||result?.error?.code==='PDF_REPAIR_REQUIRED'||(result?.status==='ERROR'&&/\b(validate|check|verify)\b/i.test(call.function?.arguments||'')));
     safeEmit({type:'progress',event:'tool_end',callId:call.id,index:callIndex,total:calls.length,ok:result?.status==='SUCCESS',needsRework,unknownOutcome:false});
      // A scoped Collab await receipt releases the parent lease. Never let the
      // suspended model continue to issue tools in the same turn.
      if(route.descriptor?.target==='wps collab agent await'&&result?.status==='SUCCESS'&&result.result?.collabWait===true&&Array.isArray(result.result.waitFor)&&result.result.waitFor.length){
       await checkpointState('COLLAB_WAITING',{history:structuredClone(history),contexts:structuredClone(contexts)});
       return {paused:true,waitFor:result.result.waitFor};
      }
     const wantsPause=isPauseRequested();
     const wantsInject=!wantsPause&&hasLiveInjection();
     if(wantsPause||wantsInject){
      pausedDuringTools=wantsPause;
      const deferCode=wantsPause?'TOOL_DEFERRED_FOR_PAUSE':'TOOL_DEFERRED_FOR_LIVE_INJECTION';
      for(let j=callIndex+1;j<calls.length;j++){
       const deferred=calls[j];
       if(!deferred?.id)continue;
       seen.add(deferred.id);
       const deferredPayload={status:'DEFERRED',code:deferCode,retryable:true};
       safeEmit({type:'tool',id:deferred.id,op:'USE',target:deferred.function?.name||'tool',data:{state:'stopped',status:'DEFERRED',error:deferCode,intermediate:false}});
       safeEmit({type:'progress',event:'tool_deferred',callId:deferred.id,reason:deferCode});
       audit({plugin_id:'chat',task_id:'tool.defer',chain_id:CHAT_POLICY.chainId,chain_run_id:runId,category:'EC',event_type:'CHAT_TOOL_DEFERRED',status:'INFO',message:'Unstarted tool deferred at safe barrier.',attributes:{source,tool_call_id:deferred.id,reason:deferCode}});
       history.push({role:'tool',tool_call_id:deferred.id,content:JSON.stringify(deferredPayload)});
      }
      break;
     }
    }
    if(pausedDuringTools||isPauseRequested()){
     await checkpointState('PAUSED',{history:structuredClone(history),contexts:structuredClone(contexts)});
     safeEmit({type:'paused',reason:'USER_PAUSED'});
     audit({plugin_id:'chat',task_id:'checkpoint',chain_id:CHAT_POLICY.chainId,chain_run_id:runId,category:'EC',event_type:'CHAT_TASK_PAUSED',status:'SUCCESS',message:'Task cooperatively paused at tool boundary.',attributes:{source,rounds:meter.rounds,tools:meter.tools}});
     return {paused:true,reason:'USER_PAUSED'};
    }
    if(hasLiveInjection())await injectQueued('AFTER_TOOL_BARRIER');
    // Only this boundary is resumable. History and provider continuation are
    // temporarily sealed by the existing actor-scoped room store, never logged.
    // A crash after MODEL_PENDING or TOOL_PENDING remains indeterminate.
    await checkpointState('ROUND_READY',{history:structuredClone(history),contexts:structuredClone(contexts)});
    audit({plugin_id:'chat',task_id:'checkpoint',chain_id:CHAT_POLICY.chainId,chain_run_id:runId,category:'EC',event_type:'CHECKPOINT',status:'SUCCESS',message:'Completed round checkpoint committed.',attributes:{source,rounds:meter.rounds,tools:meter.tools}});
   }
   throw Object.assign(Error('TOOL_ROUND_LIMIT'),{code:'TOOL_ROUND_LIMIT'});
  }catch(e){
   const error=timer?.aborted&&!userSignal.aborted?fault(PROFILE_ERRORS.deadline):e;
   const code=typeof error.code==='string'?error.code:error.name==='TimeoutError'?PROFILE_ERRORS.deadline:error.name==='AbortError'?'CANCELLED':'CHAT_FAILED';
   if(code===PROFILE_ERRORS.unknown&&operation?.id)safeEmit({type:'progress',event:'tool_end',callId:operation.id,ok:false,unknownOutcome:true});
   if(pendingBatchId){const failed=pendingBatchId;pendingBatchId=null;pendingBatchCount=0;pendingBatchAcked=false;markBatchState(failed,'FAILED',code);}
   const KNOWN_MODEL_FAILURES=new Set([
    'API_KEY_INVALID','MODEL_ACCESS_DENIED','MODEL_ENDPOINT_UNSUPPORTED','MODEL_REDIRECT_BLOCKED',
    'MODEL_TOKEN_COUNT_UNSUPPORTED','MODEL_TOKEN_COUNT_INVALID_REQUEST','MODEL_TOKEN_COUNT_INVALID_RESPONSE',
    'MODEL_TOKEN_COUNT_INVALID_COUNT','MODEL_TOKEN_COUNT_UNAVAILABLE','MODEL_RATE_LIMITED',
    'MODEL_OUTPUT_LIMIT_REACHED','MODEL_INCOMPLETE','MODEL_PROVIDER_FAILED','MODEL_RESPONSE_INVALID',
    'PROVIDER_REJECTED','PROVIDER_UNAVAILABLE','WEB_MODEL_UNAVAILABLE','DAILY_QUOTA_EXCEEDED',
    'COLLAB_BUDGET_EXCEEDED','PARENT_PENDING_MODEL','AI_TASK_BUSY','AI_REQUEST_BUSY','COLLAB_CHAT_RENEWAL_DENIED','COLLAB_CANCEL_REQUESTED',
    'INVALID_MODEL_CAP','INVALID_MESSAGES','INVALID_REQUEST','INVALID_RESPONSE_ITEMS',
    'TOOLS_DISABLED','CHAT_ATTACHMENT_FORMAT_UNSUPPORTED','CHAT_ATTACHMENT_BYTES_INVALID','CHAT_ATTACHMENT_LIMIT','CHAT_ATTACHMENT_BYOK_REQUIRED','CHAT_MODEL_ATTACHMENT_UNSUPPORTED','CHAT_MODEL_ATTACHMENT_REJECTED','CHAT_ATTACHMENT_MISSING','CHAT_ATTACHMENT_NO_MODEL_INPUT',PROFILE_ERRORS.tools,PROFILE_ERRORS.budget,PROFILE_ERRORS.loop,PROFILE_ERRORS.request,
    PROFILE_ERRORS.history,
   ]);
   const cancelled=userSignal.aborted||code==='COLLAB_CANCEL_REQUESTED';
   const status=cancelled?'CANCELLED':KNOWN_MODEL_FAILURES.has(code)?'FAILED':(operation?.status==='PENDING'||phase==='MODEL_PENDING')?'UNKNOWN_OUTCOME':'FAILED';
   log('chain',cancelled?'CANCELLED':'ERROR',code,['COLLAB_BUDGET_EXCEEDED','PARENT_PENDING_MODEL','AI_TASK_BUSY','AI_REQUEST_BUSY'].includes(code)?error.diagnostic:null);
   try{emit({type:'error',code,status,diagnostic:error.diagnostic??null});}catch{}
   // The Worker explicitly rejected or settled a quota-limited / known-failed round.
   // There is no active provider call to recover or tool continuation to replay.
   try{await checkpointState(status,{error:code,...(error.diagnostic?{diagnostic:error.diagnostic}:{})});}catch{}
   throw error;
  }
 }});
}
