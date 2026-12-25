// Bounded, schema-only Imagine diagnostics shared by provider, gateway and log sinks.
export const safeMediaType=raw=>{
 if(typeof raw!=='string')return null;
 const essence=raw.split(';',1)[0].trim().toLowerCase();
 return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(essence)?essence.slice(0,64):null;
};
// Only public provider schema names can appear in diagnostics. Arbitrary
// provider object keys may themselves contain secrets; mask them at source.
const knownFields=new Set(['created','data','b64_json','encrypted_edit_state','revised_prompt','url','background','model','output_format','quality','safety_identifier','size','usage','svg_usage','input_tokens','output_tokens','total_tokens','reasoning_tokens','input_tokens_details','output_tokens_details','text_tokens','image_tokens','extra','_unknown']);
export const safeFieldName=name=>knownFields.has(name)?name:'_unknown';
export const safePath=raw=>{
 if(typeof raw!=='string'||!/^\$(?:(?:\.[A-Za-z0-9_-]+)|(?:\[\d+\]))*$/.test(raw)||raw.length>256)return '$';
 return raw.replace(/\.([A-Za-z0-9_-]+)/g,(_,name)=>'.'+safeFieldName(name)).slice(0,96);
};
export function sanitizeStreamDiagnostic(input){
 if(!input||typeof input!=='object'||Array.isArray(input))return null;
 const out={};
 if(typeof input.phase==='string'&&/^[A-Z0-9_]{1,48}$/.test(input.phase))out.phase=input.phase;
 const mt=safeMediaType(input.media_type);if(mt)out.media_type=mt;
 if(Number.isSafeInteger(input.http_status)&&input.http_status>=100&&input.http_status<=599)out.http_status=input.http_status;
 for(const k of ['bytes_read','meta_bytes','image_fields','declared_manifest_bytes','discarded_edit_state_bytes']){
  if(Number.isSafeInteger(input[k])&&input[k]>=0)out[k]=input[k];
 }
 if(typeof input.limit_field==='string')out.limit_field=safePath(input.limit_field);
 if(Array.isArray(input.field_summary)){
  out.field_summary=input.field_summary.slice(0,16).map(entry=>{
   if(!entry||typeof entry!=='object')return null;
   const type=/^(object|array|string|number|boolean|null|b64_string|discarded_string|unknown)$/.test(entry.type||'')?entry.type:'unknown';
   const bytes=Number.isSafeInteger(entry.bytes)&&entry.bytes>=0?entry.bytes:0;
   return {path:safePath(entry.path),type,bytes};
  }).filter(Boolean);
 }
 return Object.keys(out).length?out:null;
}
