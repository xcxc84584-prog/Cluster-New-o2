// Multi-Linker factory (Standard 11 + Appendix L255).
// Linker is intentionally NOT a global singleton: a project may instantiate
// multiple independent Linkers (e.g., Chat Text Linker, MCP/WPS Text Linker,
// Collab Text Linker), each composing a specific subset of plugins, transpilers,
// and event chains while keeping plugins black-boxed.
import {createLocatedError,createLogTransmitter} from './text-security.mjs';

export function createTextPluginLinker({
 linkerId,
 version='1.3.0',
 plugins=new Map(),
 transpilers=new Map(),
 sink=()=>true,
 now=Date.now,
}={}){
 if(typeof linkerId!=='string'||!/^[A-Za-z0-9_.-]{1,64}$/.test(linkerId)){
  throw createLocatedError('LINKER_INVALID_ID','modules/artifact/text-linker.mjs:createTextPluginLinker','linkerId must match [A-Za-z0-9_.-]{1,64}');
 }
 const transmitter=createLogTransmitter({pluginId:`linker:${linkerId}`,sink,now});
 const pluginMap=new Map(plugins);
 const transpilerMap=new Map(transpilers);

 return Object.freeze({
  linkerId,
  version,
  registerPlugin(name,api){
   if(!name||!api||typeof api.run!=='function'){
    throw createLocatedError('LINKER_INVALID_PLUGIN','modules/artifact/text-linker.mjs:registerPlugin','Plugin API must expose a run() method');
   }
   pluginMap.set(name,api);
  },
  registerTranspiler(from,to,fn){
   if(typeof fn!=='function')throw createLocatedError('LINKER_INVALID_TRANSPILER','modules/artifact/text-linker.mjs:registerTranspiler','Transpiler must be a function');
   transpilerMap.set(`${from}->${to}`,fn);
  },
  listPlugins:()=>Object.freeze([...pluginMap.keys()]),
  hasPlugin:name=>pluginMap.has(name),
  /**
   * Run a sequenced cross-plugin Event Chain with independent chain_id / chain_run_id
   * and Standard 12 EC logging (CHAIN_START / TASK_START / TASK_END / CHAIN_END).
   */
  async executeChain({chainId,chainRunId=crypto.randomUUID(),steps=[],initialInput=null,actorId=null,signal=null}){
   const started=now();
   transmitter.emit({category:'EC',event_type:'CHAIN_START',task_id:'chain',chain_id:chainId,chain_run_id:chainRunId,actor_id:actorId,status:'STARTED',message:`Chain ${chainId} started`});
   let current=initialInput;
   const results=[];
   try{
    for(const step of steps){
     if(signal?.aborted){
      throw createLocatedError('ARTIFACT_CANCELLED','modules/artifact/text-linker.mjs:executeChain','Event chain cancelled by signal');
     }
     const plugin=pluginMap.get(step.plugin);
     if(!plugin){
      throw createLocatedError('LINKER_PLUGIN_MISSING','modules/artifact/text-linker.mjs:executeChain',`Missing plugin "${step.plugin}" in linker "${linkerId}"`);
     }
     const spanId='span_'+crypto.randomUUID().replaceAll('-','');
     const stepStart=now();
     transmitter.emit({category:'EC',event_type:'TASK_START',task_id:step.task||step.plugin,chain_id:chainId,chain_run_id:chainRunId,span_id:spanId,actor_id:actorId,status:'STARTED',message:`Step ${step.plugin} started`});
     let payload=current;
     if(step.transpile){
      const fn=transpilerMap.get(step.transpile);
      if(!fn)throw createLocatedError('LINKER_TRANSPILER_MISSING','modules/artifact/text-linker.mjs:executeChain',`Missing transpiler "${step.transpile}"`);
      payload=fn(payload);
     }
     const output=await plugin.run({input:payload,params:step.params||{},signal,chainId,chainRunId,spanId});
     results.push({plugin:step.plugin,task:step.task||null,output});
     current=output;
     transmitter.emit({category:'EC',event_type:'TASK_END',task_id:step.task||step.plugin,chain_id:chainId,chain_run_id:chainRunId,span_id:spanId,actor_id:actorId,status:'SUCCESS',duration_ms:Math.max(0,now()-stepStart),message:`Step ${step.plugin} completed`});
    }
    transmitter.emit({category:'EC',event_type:'CHAIN_END',task_id:'chain',chain_id:chainId,chain_run_id:chainRunId,actor_id:actorId,status:'SUCCESS',duration_ms:Math.max(0,now()-started),message:`Chain ${chainId} completed`});
    return Object.freeze({status:'SUCCESS',linker_id:linkerId,chain_id:chainId,chain_run_id:chainRunId,output:current,steps:Object.freeze(results)});
   }catch(err){
    const code=err?.artifactCode||err?.code||'LINKER_CHAIN_FAILED';
    const location=err?.location||'modules/artifact/text-linker.mjs:executeChain';
    transmitter.error(code,location,err?.message||code,{category:'EC',event_type:'CHAIN_END',task_id:'chain',chain_id:chainId,chain_run_id:chainRunId,actor_id:actorId,duration_ms:Math.max(0,now()-started)});
    return Object.freeze({status:'ERROR',linker_id:linkerId,chain_id:chainId,chain_run_id:chainRunId,error:Object.freeze({code,location,reason:err?.message||code})});
   }
  },
 });
}
