import {commandFor,VERSION,fail} from './registry.mjs';
// Trusted composition only. Validation of the command contract, not the business policy.
export function createCommandLinker(engine){
 return Object.freeze({async invoke(request,context){
  const c=commandFor(request?.command);
  if(!c||request.api_version!==VERSION||request.engine!=='WPS'||request.mode!=='DIRECT'||request.action!==c.action||
    !request.args||Object.entries(request.args).some(([k,v])=>![...c.required,...c.optional].includes(k)||typeof v!=='string')||
    c.required.some(k=>!Object.hasOwn(request.args,k)))throw fail('INVALID_REQUEST');
  return engine.execute(request,context);
 }});
}
