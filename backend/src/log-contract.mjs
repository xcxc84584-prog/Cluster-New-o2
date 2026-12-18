/* Versioned event contract and Google auth transmitter. No arbitrary payloads. */
const PROJECT = 'cluster-new-o2';
const CHAIN = 'AUTH_GOOGLE_SIGN_IN';
const PROVIDER = 'google';
const DEFINITIONS = Object.freeze({
  SUCCESS: ['SUCCESS', 'INFO', null, 'Google sign-in completed.'],
  CANCELLED: ['CANCELLED', 'INFO', 'GOOGLE_CONSENT_CANCELLED','Google consent was cancelled.'],
  INVALID_RESPONSE: ['REJECTED', 'WARN', 'GOOGLE_RESPONSE_INVALID','Google returned an invalid authorization response.'],
  PROVIDER_REJECTED: ['REJECTED','WARN','GOOGLE_IDENTITY_REJECTED','Google identity could not be verified.'],
});

export function authEvents(flow, outcome, stage) {
  const definition = DEFINITIONS[outcome];
  if (!definition) throw new TypeError('Unsupported auth audit outcome');
  const [status,severity,error_code,message] = definition;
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
      duration_ms:Math.max(0,Math.round(stage.durationMs*1000)/1000)});
  }
  if (outcome==='CANCELLED') add('CANCEL',{span_id:callbackSpan,parent_span_id:flow.run,status,error_code,message});
  add('REQUEST_END',{category:'HTTP',span_id:callbackSpan,parent_span_id:flow.run,task_id:'google.callback',
    status,severity,error_code,message,attributes:{method:'GET',route:'/auth/google/callback',status_code:303,direction:'inbound'}});
  add('CHAIN_END',{category:'SECURITY',status,severity,error_code,message});
  return events;
}
