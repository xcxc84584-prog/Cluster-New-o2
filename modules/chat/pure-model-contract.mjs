// Pure-model request boundary; deliberately no Chat task, Profile or tools.
import {CHAT_POLICY, EXTENSION_POLICY} from '../core/ai-main-core.mjs';
import {validModelId} from '../core/ai-profile.mjs';

export const PURE_MODEL_POLICY=Object.freeze({
 timeoutMs:EXTENSION_POLICY.bridgeTimeoutMs-2000,
 maxInputBytes:Math.min(60*1024,EXTENSION_POLICY.maxBridgePayloadBytes),
 maxResponseBytes:EXTENSION_POLICY.maxBridgePayloadBytes,
 maxTextBytes:EXTENSION_POLICY.maxBridgePayloadBytes/4,
 maxOutputTokens:Math.min(4096,CHAT_POLICY.unverifiedOutputCap),
 maxMessages:32,
});
const encode=new TextEncoder();
const fail=code=>{throw Object.assign(Error(code),{code});};
const own=(value,allowed)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(k=>allowed.includes(k));
export const pureModelInputSchema={
 type:'object',required:['providerId','modelId','apiKey','messages'],
 properties:{
  providerId:{type:'string',enum:['openai']},
  modelId:{type:'string',minLength:1,maxLength:CHAT_POLICY.maxModelIdLength},
  apiKey:{type:'string',minLength:1,maxLength:CHAT_POLICY.maxKeyLength},
  messages:{type:'array',minItems:1,maxItems:PURE_MODEL_POLICY.maxMessages,items:{
   type:'object',required:['role','content'],additionalProperties:false,
   properties:{role:{type:'string',enum:['system','developer','user','assistant']},content:{type:'string',minLength:1,maxLength:PURE_MODEL_POLICY.maxInputBytes}},
  }},
  maxOutputTokens:{type:'integer',minimum:CHAT_POLICY.minOutputTokens,maximum:PURE_MODEL_POLICY.maxOutputTokens},
 },
 additionalProperties:false,
};
export const pureModelOutputSchema={
 type:'object',required:['providerId','modelId','responseModelId','text','status','finishReason','usage'],additionalProperties:false,
 properties:{
  providerId:{type:'string',enum:['openai']},modelId:{type:'string'},responseModelId:{type:['string','null']},
  text:{type:'string',maxLength:PURE_MODEL_POLICY.maxTextBytes},
  status:{type:'string',enum:['completed','incomplete']},
  finishReason:{type:['string','null']},
  usage:{type:'object',required:['input_tokens','output_tokens','cached_tokens','reasoning_tokens','total_tokens','response_bytes','exact','consistent'],additionalProperties:false,
   properties:{
    input_tokens:{type:['integer','null']},output_tokens:{type:['integer','null']},
    cached_tokens:{type:['integer','null']},reasoning_tokens:{type:['integer','null']},
    total_tokens:{type:['integer','null']},response_bytes:{type:'integer'},exact:{type:'boolean'},consistent:{type:'boolean'},
   }},
 },
};
export function validatePureModelRequest(payload){
 if(!own(payload,Object.keys(pureModelInputSchema.properties)))fail('MODEL_INVALID_REQUEST');
 if(payload.providerId!=='openai')fail('MODEL_PROVIDER_UNSUPPORTED');
 if(!validModelId(payload.modelId)||payload.modelId==='web'||payload.modelId==='none')fail('MODEL_INVALID_ID');
 if(typeof payload.apiKey!=='string'||!payload.apiKey.length)fail('API_KEY_REQUIRED');
 if(payload.apiKey.length>CHAT_POLICY.maxKeyLength||!/^[\x21-\x7e]+$/.test(payload.apiKey))fail('API_KEY_INVALID');
 if(!Array.isArray(payload.messages)||!payload.messages.length||payload.messages.length>PURE_MODEL_POLICY.maxMessages||
    payload.messages.some(message=>!own(message,['role','content'])||!['system','developer','user','assistant'].includes(message.role)||
      typeof message.content!=='string'||!message.content.length))fail('MODEL_INVALID_REQUEST');
 if(encode.encode(JSON.stringify(payload.messages)).length>PURE_MODEL_POLICY.maxInputBytes)fail('MODEL_INPUT_LIMIT');
 // A caller credential is authentication only, not a prompt or model ID.
 if(payload.apiKey.length>=16&&(payload.modelId.includes(payload.apiKey)||
    payload.messages.some(message=>message.content.includes(payload.apiKey))))fail('MODEL_CREDENTIAL_IN_INPUT');

 const maxOutputTokens=payload.maxOutputTokens??PURE_MODEL_POLICY.maxOutputTokens;
 if(!Number.isSafeInteger(maxOutputTokens)||maxOutputTokens<CHAT_POLICY.minOutputTokens||maxOutputTokens>PURE_MODEL_POLICY.maxOutputTokens)fail('MODEL_INVALID_REQUEST');
 return {providerId:'openai',modelId:payload.modelId,apiKey:payload.apiKey,messages:payload.messages.map(({role,content})=>({role,content})),maxOutputTokens};
}
