import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeSearchUsage,aggregateSearchUsage,usageInvoiceRows} from '../../modules/chat/usage-ledger.mjs';
import {createWebHandler} from '../../modules/web/engine.mjs';
import {createPluginGateway} from '../../modules/plugin-core/gateway.mjs';
import {createChatLinker} from '../../modules/chat/linker.mjs';

const row=(id,count,overrides={})=>({event_id:id,operation_id:id,task_id:'task-a',actor_id:'actor-a',session_id:null,
 timestamp_utc:'2026-12-18T16:00:00.000Z',provider:'openai',model:'gpt-4.1',logical_count:1,search_count:count,
 count_source:'OBSERVED_HTTP_SUBMISSIONS',status:'SUCCESS',retry_count:0,duration_ms:11,...overrides});

test('search accounting normalizes only approved scalar data, redacts arbitrary fields and rejects wrong actor',()=>{
 const good=normalizeSearchUsage(row('a',2,{query:'SECRET_QUERY',apiKey:'SECRET_KEY'}),'["google","actor-a"]');
 assert.equal(good.actor_id,'["google","actor-a"]');assert.equal(good.search_count,2);
 assert.ok(!JSON.stringify(good).includes('SECRET'));
 assert.equal(normalizeSearchUsage(row('a',2),'["google","actor-b"]'),null);
 assert.equal(normalizeSearchUsage(row('a',-1),'actor-a').search_count,null);
});

test('date aggregation deduplicates receipts, preserves unknown counts, retains original token bill',()=>{
 const a=row('a',2),b=row('b',null,{count_source:'UNRECORDED'}),c=row('c',1,{timestamp_utc:'2026-12-18T15:59:59.000Z'});
 const result=aggregateSearchUsage([a,a,b,c],{start:'2026-12-19',end:'2026-12-19'});
 assert.equal(result.count,2);assert.equal(result.unknown,1);assert.equal(result.rows.length,2);
 assert.equal(aggregateSearchUsage([]).count,null);
 assert.equal(aggregateSearchUsage([b]).count,null);
 assert.equal(aggregateSearchUsage([row('0',0)]).count,0);
 const invoice=usageInvoiceRows([['2026-12-18T00:00:00.000Z','model',11,5,2]],result.rows,{unrecorded:'Not recorded'});
 assert.match(invoice[0],/Network Search Count/);assert.ok(invoice.some(x=>x.includes('11,5,2,18.18%,API,,Not recorded')));
 assert.ok(invoice.some(x=>x.includes('NETWORK_SEARCH,openai,2,OBSERVED_HTTP_SUBMISSIONS')));
 assert.ok(invoice.some(x=>x.includes('NETWORK_SEARCH,openai,Not recorded,UNRECORDED')));
 assert.ok(!invoice.join('\n').match(/price|cost/i));
});

test('singleflight leader records upstream receipt once; follower records no new requests, and absent provider records preflight zero',async()=>{
 let calls=0;const seen=[];
 const handler=createWebHandler({searchProvider:async()=>{
  calls++;await new Promise(r=>setTimeout(r,20));return {results:[],network_search_usage:row('provider-event',2)};
 },onSearchUsage:x=>seen.push(x)});
 const gw=createPluginGateway({handlers:{web:handler.handle},authorize:async()=>true});
 await Promise.all([1,2].map(i=>gw.dispatch({source:'chat',actorId:'actor-a',taskId:'task-a',callId:'call-'+i,command:'web search --query x'})));
 assert.equal(calls,1);assert.equal(seen.length,2);
 assert.equal(seen.filter(x=>x.event_id==='provider-event').length,1);
 assert.equal(seen.find(x=>x.count_source==='SINGLEFLIGHT').search_count,0);
 assert.equal(aggregateSearchUsage(seen).count,2);
 const missing=createWebHandler({onSearchUsage:x=>seen.push(x)});
 const absent=createPluginGateway({handlers:{web:missing.handle},authorize:async()=>true});
 assert.equal((await absent.dispatch({source:'chat',actorId:'actor-a',command:'web search --query x'})).status,'ERROR');
 assert.equal(seen.at(-1).search_count,0);assert.equal(seen.at(-1).status,'ERROR');
});

test('SSE receipt before explicit terminal error is delivered to durable billing callback',async()=>{
 const seen=[];
 const linker=createChatLinker({request:async()=>new Response('data: '+JSON.stringify({networkSearchUsage:row('inline',3)})+'\n\ndata: {"error":{"code":"MODEL_PROVIDER_FAILED"}}\n\n'),tool:()=>assert.fail('no tool'),audit:()=>true});
 await assert.rejects(linker.run({messages:[{role:'user',text:'test'}],config:{model:'web',profileLevel:'L3'},signal:new AbortController().signal,runId:'r',emit:async e=>{if(e.type==='networkSearchUsage'){await Promise.resolve();seen.push(e.data)}},publish:()=>{},getOutput:()=>''}),{code:'MODEL_PROVIDER_FAILED'});
 assert.equal(seen.length,1);assert.equal(seen[0].search_count,3);
});
