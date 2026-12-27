import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultPluginRegistry} from '../../modules/plugin-core/registry.mjs';
import {COMMANDS,UI_COMMANDS,PLUGIN_COMMANDS,nodes,exportCommandCatalog,commandFor,parse,registerExtensionCommands,unregisterExtensionCommands} from '../../modules/command-core/registry.mjs';
import {createCommandCore} from '../../modules/command-core/index.mjs';
import {createWps} from '../../modules/wps/index.mjs';

function fixture(providers={},actorId='local-actor'){
 const values=new Map(),approvals=[],events=[];let decision='once',verified=true;
 const core=createCommandCore({actorId,storage:{getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v)},
  engine:createWps({permissions:{},mounts:{}}),pluginProviders:providers,verifyPluginSession:()=>verified,
  approve:async detail=>{approvals.push(detail);return decision;},audit:event=>{events.push(event);return true;},
  locks:{request:async(_name,_options,run)=>run({})}});
 return {core,approvals,events,decision:v=>{decision=v;},verified:v=>{verified=v;},run:(command,payload)=>core.execute(command,{owner:true,payload})};
}

test('all plugin registry commands, permissions and six locales share one UI/export source without entering WPS parser',async()=>{
 const expected=defaultPluginRegistry.commands;
 assert.equal(expected.length,22);
 assert.deepEqual(PLUGIN_COMMANDS.map(c=>c.commandId),expected.map(c=>c.id));
 for(const c of expected){
  const ui=UI_COMMANDS.filter(x=>x.id===c.path);
  assert.equal(ui.length,1);assert.ok(nodes.includes(c.path));assert.ok(nodes.includes(c.plugin));
  assert.equal(ui[0].operation,c.rwxd);assert.equal(ui[0].required,c.required);assert.equal(ui[0].optional,c.optional);
  assert.equal(ui[0].description,c.description);assert.equal(ui[0].sources,c.sources);
  assert.equal(ui[0].requiresConsent,c.requiresConsent);assert.equal(ui[0].capability,c.capability);assert.equal(ui[0].asyncPhase,c.asyncPhase);
  assert.equal(commandFor(c.path),undefined);assert.ok(!COMMANDS.includes(ui[0]));assert.throws(()=>parse(c.path));
  for(const locale of ['zh','en','fr','ja','es','hi']){
   const exported=exportCommandCatalog(locale);assert.ok(exported.includes('## '+c.path+'\n'+c.description[locale]));
   assert.ok(exported.includes(c.usage));
  }
 }
 const f=fixture(),list=await f.run('wps direct command list');assert.equal(list.status,'SUCCESS');
 assert.deepEqual(list.result.commands.filter(c=>c.plugin).map(c=>c.command),expected.map(c=>c.path));
 for(const c of list.result.commands.filter(c=>c.plugin)){assert.equal(c.mcpSupported,c.sources.mcp);assert.equal(c.policy,c.command);}
 f.core.dispose();
});

test('actual Command Core dispatches plugin commands through Gateway, preserves policy and explicit errors',async()=>{
 let searches=0;const f=fixture({search:async()=>{searches++;return {results:[]};}});
 const cmd='web search --query "example"';
 assert.equal((await f.run(cmd)).status,'SUCCESS');assert.equal(searches,1);
 assert.equal((await f.run('web model_server list')).status,'SUCCESS');
 assert.equal((await f.run('imagine inspect --source-ref unknown')).error_code,'IMAGINE_SOURCE_NOT_FOUND');
 await f.core.setRule('web','DENY');assert.equal((await f.run(cmd)).error_code,'COMMAND_DENIED');assert.equal(searches,1);
 await f.core.setRule('web','QUERY');f.decision('reject');
 assert.equal((await f.run(cmd)).error_code,'COMMAND_DENIED');assert.equal(searches,1);
 f.decision('once');assert.equal((await f.run(cmd)).status,'SUCCESS');assert.equal(searches,2);
 assert.equal(f.approvals.at(-1).request.source,'web');assert.equal(f.approvals.at(-1).onceOnly,true);
 await f.core.setRule('web','AUTO');await f.core.setRule('web http post','AUTO');
 assert.equal(f.core.effective('web http post'),'QUERY');
 assert.equal((await f.run('web http post --url https://example.com --body-ref missing')).error_code,'PLUGIN_PAYLOAD_REQUIRED');
 f.decision('reject');assert.equal((await f.run('web http post --url https://example.com --body-ref body',{body:{x:1}})).error_code,'COMMAND_DENIED');
 assert.equal(f.approvals.at(-1).operation,'W');
 f.verified(false);assert.equal((await f.run(cmd)).error_code,'SESSION_CLOSED');assert.equal(searches,2);
 f.core.dispose();
 const absent=fixture();
 assert.equal((await absent.run(cmd)).error_code,'WEB_SEARCH_PROVIDER_UNAVAILABLE');
 absent.core.dispose();
});

test('MCP must be claimed, cannot obtain implicit room references; live policy guard revokes Chat authorization',async()=>{
 const f=fixture({search:async()=>({results:[]})}),cmd='web search --query example';
 const remote={agentSession:crypto.randomUUID(),remoteTask:crypto.randomUUID(),verifyRemote:async()=>true,remoteBudgetMs:60000};
 assert.equal((await f.core.execute(cmd,{agentSession:remote.agentSession})).error,'SESSION_CLOSED');
 assert.equal((await f.core.execute(cmd,remote)).status,'SUCCESS');
 assert.equal((await f.core.execute('imagine inspect --source-ref private',{...remote,remoteTask:crypto.randomUUID()})).error,'PLUGIN_MCP_UNAVAILABLE');
 const ctx={actorId:'local-actor',commandId:'web.search',source:'chat',roomId:'room-a',resourceKey:'room',taskId:'task-a',operationId:'op-a'};
 const guard=await f.core.authorizePlugin(ctx,{verify:()=>true});assert.equal(guard(),true);
 await f.core.setRule('web search','DENY');assert.throws(guard,{code:'POLICY_CHANGED'});
 await assert.rejects(f.core.authorizePlugin({...ctx,actorId:'another'},{verify:()=>true}),{code:'PLUGIN_PERMISSION_DENIED'});
 await assert.rejects(f.core.authorizePlugin({...ctx,roomId:null},{verify:()=>true}),{code:'PLUGIN_PERMISSION_DENIED'});
 f.core.dispose();
});

test('catalog filters and pagination reuse existing registered commands; full export unchanged',async()=>{
 const f=fixture();
 const first=await f.run('wps direct command list --root imagine --limit 3 --offset 0');
 assert.equal(first.status,'SUCCESS');assert.equal(first.result.total,7);assert.equal(first.result.commands.length,3);assert.equal(first.result.nextOffset,3);
 const next=await f.run('wps direct command list --root imagine --limit 3 --offset 3');
 assert.equal(next.status,'SUCCESS');assert.ok(next.result.commands.every(c=>c.command.startsWith('imagine ')));
 assert.equal(new Set([...first.result.commands,...next.result.commands].map(c=>c.command)).size,6);
 const found=await f.run('wps direct command list --root web --query "Model Server"');
 assert.equal(found.status,'SUCCESS');assert.ok(found.result.commands.length>0);assert.ok(found.result.commands.every(c=>c.command.startsWith('web ')));
 assert.equal((await f.run('wps direct command list --limit 101')).error,'INVALID_ARGUMENT');
 f.core.dispose();
});

test('extension aliases share policy, discovery and a content-sensitive catalog revision',async()=>{
 const moduleId='catalog-fixture',f=fixture();
 try{
  registerExtensionCommands(moduleId,[{action:'read',required:['id'],rwxd:'R',requiresConsent:true,description:{en:'Read metadata'}}]);
  const alias='wps extension catalog-fixture read --id x';
  assert.deepEqual(parse(alias),parse('ext catalog-fixture read --id x'));
  const first=await f.run('wps direct command list --root "wps extension" --query "metadata"');
  assert.equal(first.status,'SUCCESS');
  assert.equal(first.result.total,1);
  const row=first.result.commands[0];
  assert.equal(row.command,'ext catalog-fixture read');
  assert.equal(row.displayPath,'wps extension catalog-fixture read');
  assert.equal(row.mcpSupported,false);
  assert.equal(row.requiresConsent,true);
  assert.ok(exportCommandCatalog('zh').includes('## wps extension catalog-fixture read'));
  await f.core.setRule('wps extension catalog-fixture read','DENY');
  assert.equal(f.core.effective('ext catalog-fixture read'),'DENY');
  const baseline=await f.run('wps direct command list --root "wps extension"');
  registerExtensionCommands(moduleId,[{action:'read',required:['path'],rwxd:'R',requiresConsent:true}]);
  const changed=await f.run('wps direct command list --root "wps extension"');
  assert.equal(changed.result.total,baseline.result.total);
  assert.notEqual(changed.result.catalogRevision,baseline.result.catalogRevision);
 }finally{f.core.dispose();unregisterExtensionCommands(moduleId);}
});
