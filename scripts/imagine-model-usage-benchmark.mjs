// Local benchmark, no external requests, no API keys. Provider/network and
// hosted Worker/Neon CPU/compute are explicitly not measured by this script.
import {performance} from 'node:perf_hooks';
import {parsePluginCommand,createPluginGateway} from '../modules/plugin-core/gateway.mjs';
import {describeCall} from '../modules/chat/wps-linker.mjs';
import {resolveNativeWebSearchConfig} from '../modules/web/native-search.mjs';
import {createStructuredLogEvent} from '../modules/artifact/text-security.mjs';
import {createModelServerStore} from '../modules/web/providers.mjs';

const cases=[];
const image=await import('../modules/imagine/adapter.mjs');
const billing=await import('../modules/chat/usage-ledger.mjs');
const percentile=(arr,p)=>arr[Math.max(0,Math.ceil(arr.length*p)-1)];
async function bench(name,n,fn) {
 for(let i=0;i<100;i++)await fn(i);
 global.gc?.();const heap0=process.memoryUsage().heapUsed;
 const cpu0=process.cpuUsage(),t0=performance.now(),samples=[];
 for(let i=0;i<n;i++){const t=performance.now();await fn(i);samples.push((performance.now()-t)*1000)}
 const elapsed=performance.now()-t0,cpu=process.cpuUsage(cpu0),heap1=process.memoryUsage().heapUsed;
 samples.sort((a,b)=>a-b);
 cases.push({name,n,requests_per_second:Math.round(n*1000/elapsed),p50_us:percentile(samples,.50),p95_us:percentile(samples,.95),p99_us:percentile(samples,.99),cpu_us_per_request:(cpu.user+cpu.system)/n,heap_delta_bytes:heap1-heap0});
}
const command='imagine generate --prompt "嘗試生成一張星空圖片" --format png';
const call={id:'fixture',function:{name:'imagine_cli',arguments:JSON.stringify({command,payload:null})}};
const gateway=createPluginGateway({authorize:()=>true,handlers:{imagine:async()=>({status:'SUCCESS',result_ref:'fixture'})}});
const store=createModelServerStore();
await bench('parser',6000,()=>parsePluginCommand(command));
await bench('router',6000,()=>describeCall(call));
await bench('gateway_mock_authorized',1000,i=>gateway.dispatch({source:'chat',actorId:'bench-actor',roomId:'room',taskId:'task-'+i,command}));
await bench('modelserver_config_local',3000,()=>store.inspect('bench-actor','openai-web-search'));
await bench('native_web_preflight_local',3000,()=>resolveNativeWebSearchConfig({mode:'system',agentConfig:{provider:'openai',protocol:'openai_responses',model:'gpt-4.1'},apiKey:'fixture'}));
await bench('structured_log',3000,i=>createStructuredLogEvent({plugin_id:'imagine',task_id:'generate',category:'PERF',event_type:'TASK_END',status:'SUCCESS',duration_ms:1,attributes:{source:'benchmark',count:i,api_key:'fixture-secret'}}));
if(typeof image.preflightModelServerImage==='function')await bench('imagine_preflight_local',6000,()=>image.preflightModelServerImage({agentMode:'custom',key:'fixture',prompt:'starry sky',size:'1024x1024',format:'png',count:1}));
if(typeof billing.normalizeSearchUsage==='function'&&typeof billing.aggregateSearchUsage==='function'){
 const rows=Array.from({length:1000},(_,i)=>({event_id:'event-'+i,operation_id:'op-'+i,task_id:'task-'+i,actor_id:'bench-actor',timestamp_utc:'2026-12-23T00:00:00.000Z',provider:'openai',model:'gpt-4.1',search_count:1,count_source:'PROVIDER_REPORTED',status:'SUCCESS',retry_count:0}));
 const normalized=rows.map(row=>billing.normalizeSearchUsage(row,'bench-actor')).filter(Boolean);
 if(normalized.length!==rows.length)throw Error('benchmark search fixture not admitted');
 await bench('usage_counter_1000',500,()=>billing.aggregateSearchUsage(normalized,{}));
 if(typeof billing.usageInvoiceRows==='function')await bench('billing_aggregation_1000',200,()=>billing.usageInvoiceRows([],normalized));
}
console.log(JSON.stringify({environment:{node:process.version,arch:process.arch,scope:'LOCAL_NODE_FIXTURE',memory:'heap delta, may be negative because of GC; not peak Worker memory'},cases},null,2));
