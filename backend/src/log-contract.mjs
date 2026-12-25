/* Versioned event contract and Google auth transmitter. No arbitrary payloads. */
const PROJECT = 'cluster-new-o2';
const CHAIN = 'AUTH_GOOGLE_SIGN_IN';
const PROVIDER = 'google';
const DEFINITIONS = Object.freeze({
  SUCCESS: ['SUCCESS', 'INFO', null, 'Google sign-in completed.'],
  CANCELLED: ['CANCELLED', 'INFO', 'GOOGLE_CONSENT_CANCELLED','Google consent was cancelled.'],
  INVALID_RESPONSE: ['REJECTED', 'WARN', 'GOOGLE_RESPONSE_INVALID','Google returned an invalid authorization response.'],
  PROVIDER_REJECTED: ['REJECTED','WARN','GOOGLE_IDENTITY_REJECTED','Google identity could not be verified.'],
  TOKEN_EXCHANGE_FAILED: ['REJECTED','WARN','GOOGLE_TOKEN_EXCHANGE_FAILED','Google authorization code exchange failed.'],
  ID_TOKEN_VERIFICATION_FAILED: ['REJECTED','WARN','GOOGLE_ID_TOKEN_VERIFICATION_FAILED','Google ID token verification failed.'],
});

const FAILURE_STAGES = Object.freeze({
  TOKEN_EXCHANGE_FAILED: 'token_exchange',
  ID_TOKEN_VERIFICATION_FAILED: 'id_token_verification',
});
const FAILURE_REASONS = Object.freeze({
  TOKEN_EXCHANGE_FAILED: new Set(['transport','timeout','invalid_client','invalid_grant',
    'unauthorized_client','invalid_request','server_error','temporarily_unavailable','http_rejected','invalid_response','redirect_blocked']),
  ID_TOKEN_VERIFICATION_FAILED: new Set(['missing_token','invalid_subject','nonce_mismatch',
    'audience_mismatch','authorized_party_mismatch','claim_invalid','token_expired',
    'signature_invalid','signing_key_unavailable','invalid_token','verification_error']),
});

function failureAttributes(outcome, reason) {
  if (!Object.hasOwn(FAILURE_STAGES,outcome)) return {};
  return {failure_stage:FAILURE_STAGES[outcome],
    ...(FAILURE_REASONS[outcome].has(reason)?{failure_reason:reason}:{})};
}

export function authEvents(flow, outcome, stage, reason) {
  const definition = DEFINITIONS[outcome];
  if (!definition) throw new TypeError('Unsupported auth audit outcome');
  const [status,severity,error_code,message] = definition;
  const diagnostics = failureAttributes(outcome,reason);
  const taskSpan = crypto.randomUUID();
  const callbackSpan = crypto.randomUUID();
  const finished = new Date().toISOString();
  const started = new Date(flow.started).toISOString();
  const events = [];
  const add = (event_type,fields) => {
    const {attributes={}, ...rest} = fields;
    events.push(Object.freeze({
      schema_version:1,event_id:crypto.randomUUID(),timestamp_utc:finished,event_type,
      severity:'INFO',category:'EC',project_id:PROJECT,plugin_id:'auth',task_id:'google.sign_in',
      chain_id:CHAIN,chain_run_id:flow.run,trace_id:flow.run,span_id:flow.run,
      parent_span_id:null,execution_id:flow.run,operation_id:flow.run,actor_id:null,session_id:null,
      status:'STARTED',error_code:null,message:'Google sign-in started.',duration_ms:null,
      ...rest,attributes:Object.freeze({provider:PROVIDER,sequence:events.length+1,...attributes})
    }));
  };
  add('CHAIN_START',{timestamp_utc:started});
  add('BRANCH',{span_id:callbackSpan,parent_span_id:flow.run,task_id:'google.callback',
    status:'RECEIVED',message:'OAuth callback matched the browser authorization flow.'});
  if (stage) {
    add('TASK_START',{timestamp_utc:stage.started,span_id:taskSpan,parent_span_id:callbackSpan,
      task_id:'google.verify_identity',message:'Google identity verification started.'});
    add('TASK_END',{span_id:taskSpan,parent_span_id:callbackSpan,task_id:'google.verify_identity',
      status,severity,error_code,message:status==='SUCCESS'?'Google identity verified.':message,
      duration_ms:Math.max(0,Math.round(stage.durationMs*1000)/1000),attributes:diagnostics});
  }
  if (outcome==='CANCELLED') add('CANCEL',{span_id:callbackSpan,parent_span_id:flow.run,status,error_code,message});
  add('REQUEST_END',{category:'HTTP',span_id:callbackSpan,parent_span_id:flow.run,task_id:'google.callback',
    status,severity,error_code,message,attributes:{method:'GET',route:'/auth/google/callback',status_code:303,direction:'inbound',...diagnostics}});
  add('CHAIN_END',{category:'SECURITY',status,severity,error_code,message,attributes:diagnostics});
  return events;
}

// Server-side only: callers supply verified actor IDs and fixed operation labels.
export function systemEnvelope(actor,event,status,{task=null,trace=null,chainId=null,plugin='agent',category='SECURITY',error=null,route=null,method=null,httpStatus=null,source='backend/src/agent.mjs',attachment=null,attributes=null}={}){
  const eventId=crypto.randomUUID();
  // Explicit server-only fields, no arbitrary request metadata or attachment content.
  const info=attachment&&Number.isSafeInteger(attachment.count)&&attachment.count>0?{attachment_count:attachment.count,attachment_types:['image','file'].filter(x=>attachment.types?.includes(x)).join(','),model_mode:['luna','sol','custom'].includes(attachment.mode)?attachment.mode:null,provider:'OpenAI',provider_request_dispatched:attachment.dispatched===true,room_id:/^[0-9a-f-]{36}$/i.test(attachment.room||'')?attachment.room:null}:{};
  const diag={};
  if(attributes&&typeof attributes==='object'&&!Array.isArray(attributes)){
    for(const k of ['reason_code','phase'])if(typeof attributes[k]==='string'&&/^[A-Z0-9_]{1,64}$/.test(attributes[k]))diag[k]=attributes[k];
    if(typeof attributes.media_type==='string'&&/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(attributes.media_type))diag.media_type=attributes.media_type.slice(0,64);
    for(const k of ['bytes_read','meta_bytes','image_fields','declared_manifest_bytes'])if(Number.isSafeInteger(attributes[k])&&attributes[k]>=0)diag[k]=attributes[k];
    if(typeof attributes.provider_request_submitted==='boolean')diag.provider_request_submitted=attributes.provider_request_submitted;
  }
  return {schema_version:1,project_id:PROJECT,plugin_id:plugin,task_id:event,event_id:eventId,timestamp_utc:new Date().toISOString(),actor_id:actor,
    event_type:event,operation_id:trace?eventId:task,chain_id:trace?chainId:null,chain_run_id:trace||task,trace_id:trace,span_id:trace?eventId:null,parent_span_id:trace,category,severity:status==='ERROR'?'ERROR':status==='DENIED'?'WARN':'INFO',status,error_code:error,message:event,attributes:{source,...(route?{route,method,status_code:httpStatus}:{} ),...info,...diag}};
}
export async function systemEvent(db,actor,event,status,detail={}){
  if(!db?.recordSystemEvent||!actor)return;
  try{await db.recordSystemEvent(systemEnvelope(actor,event,status,detail));}catch{console.error(JSON.stringify({event:'SYSTEM_AUDIT_WRITE_FAILED',operation:event,at:new Date().toISOString()}));}
}
