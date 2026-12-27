import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {withAuditFixtureLock} from './audit-fixture.mjs';
import {LPS_POLICY} from '../../modules/core/ai-main-core.mjs';
import {
 createDeviceDto,
 createExecutionSignature,
 isDeviceExpired,
 isDeviceOnline,
 LPS_DEVICE_STATES,
 limitLpsOutput,
 summarizeOutputHashes,
 negotiateProtocolVersion,
 redactSensitive,
 validateDurationMinutes,
 validateLocalPort,
 validateRootId,
 verifyExecutionSignature,
} from '../../modules/lps/contracts.mjs';
import {
 exportLpsCommandCatalog,
 parseLpsExecutionArgs,
 resolveLpsExecutionPlan,
 validateExecutable,
 validateLpsRootSpec,
 validateWorkingDirectory,
} from '../../modules/lps/registry.mjs';
import {parse} from '../../modules/command-core/registry.mjs';
import {createCommandCore} from '../../modules/command-core/index.mjs';
import {createLpsCommandStore,migrateLpsStore} from '../../modules/lps/store.mjs';
import {createLpsConflictGuard} from '../../modules/lps/conflict-guard.mjs';
import {createLpsSessionManager,createOutputChannel,selectLpsDevice} from '../../modules/lps/runtime-lifecycle.mjs';
import {generateLpsSetupCmd,launcherFilename} from '../../modules/lps/launcher.mjs';
import {createLpsClient,createLpsGateway} from '../../modules/lps/gateway.mjs';
import {lpsRoute} from '../src/lps-api.mjs';
import {relayAuthorityStatus,relayCommandPlan} from '../src/lps-command-authority.mjs';
import {classifyExecutionError} from '../../modules/core/execution-contract.mjs';
import {lpsStore} from '../src/lps-store.mjs';
import {digest,SESSION} from '../src/google-oauth.mjs';
import {memoryLps} from '../../tests/fixtures/lps-memory.mjs';
import {activityIconPath,normalizeToolActivity,phaseLabel} from '../../modules/chat/tool-activity.mjs';

const __dirname=path.dirname(fileURLToPath(import.meta.url));
const rootDir=path.resolve(__dirname,'../..');
const errCode=code=>({code});
const memStorage=()=>{const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v)};};

function makeEnv(){
 return {O2_FLOW_KEY:'test-lps-flow-key-at-least-32-bytes-long'};
}

function makeDb({lpsImpl=memoryLps(),sessions=new Map(),audits=[]}={}){
 return {
  lps:lpsImpl,
  audits,
  session:async tokDigest=>sessions.get(tokDigest)||null,
  recordSystemEvent:async evt=>{audits.push(evt);return true;},
 };
}

async function postJson(url,body,{origin=new URL(url).origin,cookie='',bearer=''}={}){
 const headers={'Content-Type':'application/json'};
 if(origin!==null)headers.Origin=origin;
 if(cookie)headers.Cookie=cookie;
 if(bearer)headers.Authorization=`Bearer ${bearer}`;
 return new Request(url,{method:'POST',headers,body:JSON.stringify(body)});
}

async function verifyOwnerAuthorityWithoutEnvironment({db,base,cookieA,cookieB,deviceId,bearer}){
 const env=makeEnv();
 const post=async(body,cookie=cookieA,origin=base)=>lpsRoute(await postJson(base+'/api/v1/lps',body,{cookie,origin}),env,db);
 const claim=async()=>lpsRoute(await postJson(base+'/api/v1/lps/device/poll',{},{origin:null,bearer}),env,db);
 const code=async(r)=> (await r.json()).error?.code;
 const id='owner-authority';
 const definition={id,executable:'node',fixed_args:['-v'],arg_schema:{extra:{type:'string',positional:true}}};
 const grant={op:'authority.save',device_id:deviceId,definition,command_revision:1,permission:'AUTO',non_idempotent:true,expected_generation:null};
 const op=crypto.randomUUID();
 const run={op:'task.enqueue',device_id:deviceId,command_id:id,command_revision:1,operation_id:op,args:{}};
 assert.equal(await code(await post(run)),'LPS_AUTHORITY_UNCONFIGURED');
 assert.equal((await post(grant,'')).status,401);
 assert.equal((await post(grant,cookieA,'https://evil.test')).status,403);
 assert.equal((await post(grant,cookieB)).status,409);
 const saved=await (await post(grant)).json();
 assert.equal(saved.status,'OK',JSON.stringify(saved));
 assert.equal((await post(grant)).status,409);
 assert.equal((await post({op:'authority.get',device_id:deviceId,command_id:id},cookieB)).status,404);
 const sameActorLookup=(await (await post({op:'authority.lookup',command_id:id})).json()).output.entries;
 assert.equal(sameActorLookup.length,1);assert.equal(sameActorLookup[0].device_id,deviceId);
 assert.equal(sameActorLookup[0].definition.executable,'node');assert.equal('definition_cipher' in sameActorLookup[0],false);
 assert.deepEqual((await (await post({op:'authority.lookup',command_id:id},cookieB)).json()).output.entries,[]);
 const catalog=(await (await post({op:'authority.catalog'})).json()).output.entries;
 assert.ok(catalog.some(e=>e.command_id===id&&e.permission==='AUTO'&&!('definition' in e)&&!('definition_cipher' in e)));

 assert.equal(await code(await post({...run,executable:'malicious.exe'})),'LPS_PLAN_MISMATCH');
 assert.equal(await code(await post({...run,non_idempotent:false})),'LPS_PLAN_MISMATCH');
 const queued=await (await post(run)).json();
 assert.equal(queued.status,'OK',JSON.stringify(queued));
 assert.equal(queued.output.non_idempotent,true);
 assert.equal((await (await post(run)).json()).output.task_id,queued.output.task_id);
 assert.equal((await post({op:'authority.revoke',command_ids:[id]})).status,200);
 assert.equal((await (await claim()).json()).output,null);
 const rejected=await (await post({op:'task.poll',task_id:queued.output.task_id})).json();
 assert.equal(rejected.output.state,'FAILED');
 assert.equal(rejected.output.error_code,'LPS_COMMAND_DENIED');
 const current=(await (await post({op:'authority.get',device_id:deviceId,command_id:id})).json()).output;
 assert.equal(current.permission,'DENY');
 const revoked=(await (await post({op:'authority.lookup',command_id:id})).json()).output.entries;
 assert.equal(revoked[0].permission,'DENY');assert.equal('definition' in revoked[0],false);

 assert.equal((await post({...grant,expected_generation:saved.output.generation,permission:'QUERY'})).status,409);
 const qry=(await (await post({...grant,expected_generation:current.generation,permission:'QUERY'})).json()).output;
 assert.equal(qry.permission,'QUERY');
 const q={...run,operation_id:crypto.randomUUID(),args:{extra:'safe'}};
 assert.equal(await code(await post(q)),'LPS_PERMISSION_REQUIRED');
 assert.equal((await post({...q,op:'authority.approve'})).status,200);
 assert.equal(await code(await post({...q,args:{extra:'different'}})),'LPS_PERMISSION_REQUIRED');
 assert.equal(await code(await post({...q,operation_id:crypto.randomUUID()})),'LPS_PERMISSION_REQUIRED');
 assert.equal((await post(q)).status,200);
 const task=(await (await claim()).json()).output;
 assert.equal(task.command_id,id);
 assert.deepEqual(task.argv,['-v','safe']);
 assert.equal(task.non_idempotent,true);
 await lpsRoute(await postJson(base+'/api/v1/lps/device/event',{task_id:task.task_id,status:'COMPLETED',exit_code:0,stdout:'approved'},{origin:null,bearer}),env,db);
 const full=(await (await post({op:'full.set',device_ids:[deviceId],expected_generation:null})).json()).output;
 assert.ok(full?.generation);
 assert.deepEqual((await (await post({op:'full.status'},cookieB)).json()).output.device_ids,[]);
 const next={...q,operation_id:crypto.randomUUID(),full_generation:full.generation};
 const queuedFull=(await (await post(next)).json()).output;assert.ok(queuedFull?.task_id);
 assert.equal((await post({op:'full.set',device_ids:[],expected_generation:full.generation})).status,200);
 assert.equal((await (await claim()).json()).output,null);
 assert.equal((await (await post({op:'task.poll',task_id:queuedFull.task_id})).json()).output.error_code,'LPS_PERMISSION_REQUIRED');

}
test('LPS WPS parser preserves literal Windows JSON and reports invalid structured flags',async()=>{
 const fixed=['-NoProfile','-Command',"Get-ChildItem -LiteralPath 'D:\\' | Select-Object -First 5"];
 const text="wps direct system lps register --id d-root-first-five --executable powershell.exe --kind executable --fixed-args '"+JSON.stringify(fixed)+"'";
 const request=parse(text);
 assert.deepEqual(JSON.parse(request.args['fixed-args']),fixed);
 const store=createLpsCommandStore({storage:memStorage(),actorId:'fixture'});
 const gateway=createLpsGateway({store,actorId:'fixture'});
 const registered=await gateway('register',request.args);
 assert.deepEqual(registered.command.fixed_args,fixed);
 assert.equal(registered.next_command,'wps direct system lps execute --id d-root-first-five');
 await assert.rejects(gateway('register',{id:'bad','fixed-args':'not json'}),e=>e.code==='LPS_INVALID_COMMAND'&&e.diagnostic.invalid_fields[0]==='fixed-args');
 await assert.rejects(gateway('register',{id:'bad','fixed-args':'{}'}),e=>e.code==='LPS_INVALID_COMMAND'&&e.diagnostic.invalid_fields[0]==='fixed-args');
 assert.throws(()=>parse("wps system lps register --id bad --fixed-args '[{}'"),e=>e.code==='INVALID_ARGUMENT'&&e.diagnostic.invalid_fields[0]==='fixed-args');
});

test('same-account browsers discover and execute one authorized physical device without copying authority',async()=>{
 const actor=crypto.randomUUID(),other=crypto.randomUUID(),tokA='Q'.repeat(43),tokA2='R'.repeat(43),tokB='S'.repeat(43);
 const env=makeEnv(),base='https://cluster.test';
 const db=makeDb({sessions:new Map([[await digest(tokA),{id:actor}],[await digest(tokA2),{id:actor}],[await digest(tokB),{id:other}]])});
 const cookie=tok=>SESSION+'='+tok;
 const route=async(body,tok=tokA)=>lpsRoute(await postJson(base+'/api/v1/lps',body,{cookie:cookie(tok)}),env,db);
 async function pair(port){
  const {output:p}=await (await route({op:'pairing.issue',duration_minutes:60,local_port:port,name:'fixture-'+port})).json();
  const bindTok='lps_bind_'+crypto.randomUUID().replaceAll('-','')+'f'.repeat(16);
  const {output:reg}=await (await lpsRoute(await postJson(base+'/api/v1/lps/device/register',{pairing_id:p.pairing_id,bootstrap_token:p.bootstrap_token,bind_token_digest:await digest(bindTok),local_port:port},{origin:null}),env,db)).json();
  const bound=await route({op:'pairing.complete',pairing_id:p.pairing_id,pairing_token:bindTok,local_port:port});assert.equal(bound.status,200);
  return reg;
 }
 const unapproved=await pair(8765),approved=await pair(8766);
 // Make the unapproved device preferable to the old least-busy selector.
 db.lps._forceTimestamps(approved.device_id,{lastSeenAt:new Date(Date.now()-1000).toISOString()});
 const submitted=[];
 function client(tok){
  return createLpsClient({origin:base,fetchImpl:async(url,init)=>{
   const body=JSON.parse(init.body);
   const response=await lpsRoute(new Request(url,{method:'POST',headers:{Origin:base,Cookie:cookie(tok),...init.headers},body:init.body}),env,db);
   if(body.op==='task.enqueue'&&response.ok){
    submitted.push(body);
    assert.equal(body.device_id,approved.device_id);
    const {output:claim}=await (await lpsRoute(await postJson(base+'/api/v1/lps/device/poll',{},{origin:null,bearer:approved.device_token}),env,db)).json();
    assert.ok(claim);assert.equal(claim.executable,'node');assert.deepEqual(claim.argv,['-v']);
    const done=await lpsRoute(await postJson(base+'/api/v1/lps/device/event',{task_id:claim.task_id,status:'COMPLETED',exit_code:0,stdout:'v-fixture'},{origin:null,bearer:approved.device_token}),env,db);
    assert.equal(done.status,200);
   }
   return response;
  }});
 }
 const local=createLpsCommandStore({storage:memStorage(),actorId:actor});
 local.register({id:'cross-device',name:'Cross device',executable:'node',fixedArgs:['-v']});
 local.setPermission('cross-device','AUTO');
 const denied=createLpsGateway({store:local,client:client(tokA),actorId:actor,approve:async()=> 'reject',pollIntervalMs:1});
 await assert.rejects(denied('execute',{id:'cross-device',device:approved.device_id}),{code:'COMMAND_DENIED'});
 assert.equal((await (await route({op:'authority.lookup',command_id:'cross-device'})).json()).output.entries.length,0);
 let enrollments=0;
 const first=createLpsGateway({store:local,client:client(tokA),actorId:actor,approve:async detail=>{
  assert.equal(detail.kind,'lps-authority-enroll');assert.equal(detail.request.args.device,approved.device_id);
  assert.equal(detail.request.args.permission,'AUTO');assert.deepEqual(detail.request.args.definition.fixed_args,['-v']);enrollments++;return 'once';
 },pollIntervalMs:1});
 assert.equal((await first('execute',{id:'cross-device',device:approved.device_id})).stdout,'v-fixture');
 assert.equal(enrollments,1);
 const fresh=createLpsCommandStore({storage:memStorage(),actorId:actor});
 const second=createLpsGateway({store:fresh,client:client(tokA2),actorId:actor,approve:async()=>{throw Error('AUTO must not repeat enrollment')},pollIntervalMs:1});
 const listed=await second('list');assert.equal(listed.commands[0].id,'cross-device');assert.equal(listed.commands[0].account_authorized,true);
 const inspected=await second('inspect',{id:'cross-device'});assert.equal(inspected.command.executable,'node');
 const result=await second('execute',{id:'cross-device'});
 assert.equal(result.device_id,approved.device_id);assert.equal(result.stdout,'v-fixture');assert.equal(submitted.length,2);
 await assert.rejects(second('execute',{id:'cross-device',device:unapproved.device_id}),{code:'LPS_AUTHORITY_UNCONFIGURED'});
 assert.equal(submitted.length,2);
 const initial=await second('full-status');assert.equal(initial.generation,null);
 const full=await client(tokA).setFullAuthority({deviceIds:[approved.device_id],expectedGeneration:null});
 assert.deepEqual((await client(tokA2).fullStatus()).device_ids,[approved.device_id]);
 assert.deepEqual((await client(tokB).fullStatus()).device_ids,[]);
 await assert.rejects(client(tokB).setFullAuthority({deviceIds:[approved.device_id],expectedGeneration:null}),{code:'LPS_COMMAND_VERSION_MISMATCH'});
 await assert.rejects(client(tokA2).setFullAuthority({deviceIds:[unapproved.device_id],expectedGeneration:null}),{code:'LPS_COMMAND_VERSION_MISMATCH'});
 const newSpec=await second('register',{id:'full-new',executable:'node','fixed-args':'["-v"]'});
 assert.equal(newSpec.command.permission,'QUERY');
 assert.equal((await second('execute',{id:'full-new'})).stdout,'v-fixture');
 assert.equal(submitted[2].full_generation,full.generation);
 assert.equal((await client(tokA).readAuthority({deviceId:approved.device_id,commandId:'full-new'})).permission,'QUERY');
 await assert.rejects(second('execute',{id:'full-new',device:unapproved.device_id}),{code:'LPS_AUTHORITY_UNCONFIGURED'});
 const third=createLpsGateway({store:createLpsCommandStore({storage:memStorage(),actorId:actor}),client:client(tokA),actorId:actor,approve:async()=>{throw Error('full should skip query')},pollIntervalMs:1});
 assert.equal((await third('execute',{id:'full-new'})).stdout,'v-fixture');
 // Disable from another authenticated browser; the durable command stays QUERY.
 await client(tokA2).setFullAuthority({deviceIds:[],expectedGeneration:full.generation});
 let prompted=0;const queryGateway=createLpsGateway({store:createLpsCommandStore({storage:memStorage(),actorId:actor}),client:client(tokA),actorId:actor,approve:async()=>{prompted++;return 'reject'},pollIntervalMs:1});
 await assert.rejects(queryGateway('execute',{id:'full-new'}),{code:'COMMAND_DENIED'});assert.equal(prompted,1);
 assert.equal(submitted.length,4);
 assert.deepEqual((await (await route({op:'authority.lookup',command_id:'cross-device'},tokB)).json()).output.entries,[]);
 const foreign=createLpsGateway({store:createLpsCommandStore({storage:memStorage(),actorId:other}),client:client(tokB),actorId:other});
 await assert.rejects(foreign('inspect',{id:'cross-device'}),{code:'LPS_COMMAND_NOT_FOUND'});
 assert.equal((await route({op:'authority.revoke',command_ids:['cross-device']})).status,200);
 await assert.rejects(second('execute',{id:'cross-device'}),{code:'LPS_COMMAND_DENIED'});
 assert.equal(submitted.length,4);
});

test('LPS_POLICY and contracts enforce duration, port/blocked ports, root ID, protocol, redaction, PENDING_BIND, and signatures',()=>{
 assert.equal(LPS_POLICY.defaultDurationMinutes,60);
 assert.equal(LPS_POLICY.minDurationMinutes,1);
 assert.equal(LPS_POLICY.maxDurationMinutes,1440);
 assert.ok(LPS_DEVICE_STATES.includes('PENDING_BIND'));
 assert.equal(validateDurationMinutes(1),1);
 assert.equal(validateDurationMinutes('1440'),1440);
 assert.throws(()=>validateDurationMinutes(0),errCode('LPS_INVALID_DURATION'));
 assert.throws(()=>validateDurationMinutes(1441),errCode('LPS_INVALID_DURATION'));
 assert.throws(()=>validateDurationMinutes(60.5),errCode('LPS_INVALID_DURATION'));
 assert.equal(validateLocalPort(8765),8765);
 assert.throws(()=>validateLocalPort(80),errCode('LPS_INVALID_PORT'));
 assert.throws(()=>validateLocalPort(70000),errCode('LPS_INVALID_PORT'));
 assert.throws(()=>validateLocalPort(6000),errCode('LPS_BLOCKED_PORT'));
 assert.throws(()=>validateLocalPort(5060),errCode('LPS_BLOCKED_PORT'));
 assert.equal(validateRootId('git_status-1'),'git_status-1');
 assert.throws(()=>validateRootId('Bad Name;rm'),errCode('LPS_INVALID_COMMAND_ID'));
 assert.equal(negotiateProtocolVersion('1.2'),'1.0');
 assert.throws(()=>negotiateProtocolVersion('2.0'),errCode('LPS_PROTOCOL_MISMATCH'));

 const redacted=redactSensitive({
  Authorization:'Bearer secret-token-123456',
  note:'leaked lps_pair_abcdef123456 lps_boot_111122223333 lps_bind_444455556666 lps_dev_777788889999 and sk-987654321',
  url:'https://example.test/x?token=mysecret&ok=1',
 });
 assert.equal(redacted.Authorization,'[REDACTED]');
 for(const leaked of ['abcdef123456','111122223333','444455556666','777788889999','mysecret','987654321']){
  assert.ok(!JSON.stringify(redacted).includes(leaked),`leaked ${leaked}`);
 }

 const now=Date.now();
 const pending=createDeviceDto({device_id:'dp',actor_id:'a',last_seen_at:new Date(now).toISOString(),bind_expires_at:new Date(now+60000).toISOString(),expires_at:new Date(now+120000).toISOString(),status:'PENDING_BIND'},now);
 assert.equal(pending.status,'PENDING_BIND');
 assert.equal(pending.bound,false);
 assert.equal(pending.online,false);
 assert.equal(isDeviceOnline(pending,now),false);

 const pendingExp=createDeviceDto({device_id:'dpx',actor_id:'a',bind_expires_at:new Date(now-1000).toISOString(),expires_at:new Date(now+120000).toISOString(),status:'PENDING_BIND'},now);
 assert.equal(pendingExp.status,'EXPIRED');
 assert.equal(pendingExp.bound,false);

 const online=createDeviceDto({device_id:'d1',actor_id:'a',bound_at:new Date(now).toISOString(),last_seen_at:new Date(now).toISOString(),expires_at:new Date(now+60000).toISOString(),status:'ONLINE'},now);
 assert.equal(online.status,'ONLINE');
 assert.equal(online.bound,true);
 assert.equal(isDeviceOnline(online,now),true);
 assert.equal(isDeviceExpired(online,now),false);
 const expired=createDeviceDto({device_id:'d2',actor_id:'a',bound_at:new Date(now).toISOString(),last_seen_at:new Date(now).toISOString(),expires_at:new Date(now-1000).toISOString(),status:'ONLINE'},now);
 assert.equal(expired.status,'EXPIRED');
 assert.equal(isDeviceExpired(expired,now),true);

 const sig=createExecutionSignature({task_id:'t1',session_id:'s1',device_id:'d1',actor_id:'a',command:'echo',status:'COMPLETED',exit_code:0});
 assert.equal(verifyExecutionSignature(sig),true);
 assert.throws(()=>verifyExecutionSignature({...sig,exit_code:1}),errCode('LPS_SIGNATURE_TAMPERED'));
});

test('LPS flat ROOT registry validates executable, schema, workdir allowlist, version, and builds pure argv',()=>{
 const spec=validateLpsRootSpec({
  id:'build_app',
  name:'Build App',
  description:'Run build',
  source_command:'wps file read',
  executable:'node',
  fixed_args:['--no-warnings'],
  arg_schema:{
   mode:{type:'string',flag:'--mode',required:true,enum:['dev','prod']},
   verbose:{type:'boolean',flag:'--verbose'},
   label:{type:'string',positional:true,pattern:'^[a-z0-9-]+$',maxLength:32},
  },
  default_working_directory:'C:\\work\\project',
  allowed_working_directories:['C:\\work'],
  timeout_sec:120,
 });
 assert.equal(spec.kind,'ROOT');
 assert.throws(()=>validateExecutable('cmd;whoami'),errCode('LPS_INVALID_EXECUTABLE'));
 assert.throws(()=>validateExecutable('..\\evil.exe'),errCode('LPS_INVALID_EXECUTABLE'));
 assert.throws(()=>validateLpsRootSpec({id:'bad',name:'a && b'}),errCode('LPS_SHELL_INJECTION_REJECTED'));
 assert.throws(()=>validateLpsRootSpec({id:'bad',name:'ok',source_command:'wps;whoami'}),errCode('LPS_INVALID_COMMAND'));
 assert.deepEqual({...parseLpsExecutionArgs('{"target":"dist","verbose":true,"flags":["--ci"]}')},{target:'dist',verbose:true,flags:['--ci']});
 assert.throws(()=>parseLpsExecutionArgs('{"nested":{"a":1}}'),errCode('LPS_INVALID_ARGUMENTS'));
 assert.throws(()=>parseLpsExecutionArgs('[1,2]'),errCode('LPS_INVALID_ARGUMENTS'));
 assert.equal(validateWorkingDirectory('C:\\work\\project'),'C:\\work\\project');
 assert.throws(()=>validateWorkingDirectory('C:\\work\\..\\secret'),errCode('LPS_INVALID_PATH'));
 assert.throws(()=>validateWorkingDirectory('C:\\work;whoami'),errCode('LPS_INVALID_PATH'));

 const plan=resolveLpsExecutionPlan({...spec,revision:2},{mode:'prod',verbose:true,label:'rel-1'},{expectedRevision:2});
 assert.equal(plan.executable,'node');
 assert.deepEqual([...plan.argv],['--no-warnings','--mode','prod','--verbose','rel-1']);
 assert.equal(plan.working_directory,'C:\\work\\project');
 assert.equal(plan.timeout_sec,120);

 // Reject missing executable, version mismatch, undeclared args, pattern fail, and outside working dir.
 assert.throws(()=>resolveLpsExecutionPlan({...spec,executable:null,revision:1},{}),errCode('LPS_COMMAND_NOT_EXECUTABLE'));
 assert.throws(()=>resolveLpsExecutionPlan({...spec,revision:2},{mode:'prod'},{expectedRevision:1}),errCode('LPS_COMMAND_VERSION_MISMATCH'));
 assert.throws(()=>resolveLpsExecutionPlan({...spec,revision:1},{mode:'prod',extra:'x'}),errCode('LPS_INVALID_ARGUMENTS'));
 assert.throws(()=>resolveLpsExecutionPlan({...spec,revision:1},{mode:'prod',label:'BAD;INJECT'}),errCode('LPS_INVALID_ARGUMENTS'));
 assert.throws(()=>resolveLpsExecutionPlan({...spec,revision:1},{mode:'prod'},{workingDirectory:'C:\\other'}),errCode('LPS_WORKING_DIR_DENIED'));

 const json=JSON.parse(exportLpsCommandCatalog([{...spec,permission:'QUERY',revision:2}],'en'));
 assert.equal(json.type,'lps-command-registry');
 assert.equal(json.commands[0].executable,'node');
});

test('command-core routes wps direct system lps (depth 5) with structured flags while keeping raw lps rejected',()=>{
 const parsed=parse('wps direct system lps register --id demo_cmd --name "Demo" --executable node --timeout-sec 45');
 assert.equal(parsed.action,'system.lps.register');
 assert.equal(parsed.args.id,'demo_cmd');
 assert.equal(parsed.args.executable,'node');
 assert.equal(parsed.args['timeout-sec'],'45');
 const ex=parse('wps direct system lps execute --id demo_cmd --command-revision 1');
 assert.equal(ex.args['command-revision'],'1');
 assert.equal(parse('wps direct system lps list').action,'system.lps.list');
 assert.equal(parse('wps system status').action,'system.status');
 assert.throws(()=>parse('lps file read'),errCode('UNKNOWN_COMMAND'));
});

test('LPS store migrates v0, protects duplicates, snapshots permissions independently, and checks revisions',()=>{
 const storage=memStorage();
 const migrated=migrateLpsStore([{id:'legacy_one',name:'Legacy',perm:'AUTO'},{id:'legacy_one',name:'Dup',perm:'DENY'}]);
 assert.equal(migrated.schema,1);
 assert.equal(migrated.commands.length,1);
 assert.equal(migrated.commands[0].permission,'AUTO');

 const storeA=createLpsCommandStore({storage,actorId:'actorA'});
 const storeB=createLpsCommandStore({storage,actorId:'actorB'});
 let wpsPerm='AUTO';
 const created=storeA.register({id:'sync_docs',name:'Sync Docs',sourceCommand:'wps file read',executable:'pwsh',fixedArgs:['-NoProfile'],resolveSourcePermission:()=>wpsPerm});
 assert.equal(created.permission,'AUTO');
 assert.equal(created.executable,'pwsh');
 assert.throws(()=>storeA.register({id:'sync_docs',name:'Overwrite',resolveSourcePermission:()=>'DENY'}),errCode('LPS_COMMAND_ALREADY_EXISTS'));
 wpsPerm='DENY';
 assert.equal(storeA.inspect('sync_docs').permission,'AUTO');
 assert.equal(storeB.list().length,0);
 assert.throws(()=>storeA.setPermission('sync_docs','QUERY',0),errCode('LPS_REVISION_CONFLICT'));
 storeA.setPermission('sync_docs','DENY');
 assert.equal(storeA.inspect('sync_docs').permission,'DENY');
 wpsPerm='QUERY';
 storeA.unregister('sync_docs');
 assert.equal(storeA.register({id:'sync_docs',name:'Sync Docs',sourceCommand:'wps file read',resolveSourcePermission:()=>wpsPerm}).permission,'QUERY');
 storeA.register({id:'second_cmd',name:'Second'});
 assert.equal(storeA.bulkDelete(['sync_docs','second_cmd']).deleted.length,2);
 assert.equal(storeA.list().length,0);
});

test('conflict guard allows parallel different targets and rejects same path or git branch conflicts',()=>{
 const guard=createLpsConflictGuard();
 guard.acquireWriteTarget({deviceId:'d1',sessionId:'s1',path:'C:\\repo\\a.txt',expectedVersion:'v1',currentVersion:'v1'});
 guard.acquireWriteTarget({deviceId:'d1',sessionId:'s2',path:'C:\\repo\\b.txt'});
 assert.throws(()=>guard.acquireWriteTarget({deviceId:'d1',sessionId:'s2',path:'C:/repo/a.txt'}),errCode('LPS_WRITE_TARGET_CONFLICT'));
 assert.throws(()=>guard.acquireWriteTarget({deviceId:'d1',sessionId:'s3',path:'C:\\repo\\c.txt',expectedVersion:'v1',currentVersion:'v2'}),errCode('LPS_VERSION_CONFLICT'));
 const wt1=guard.prepareGitWorktreePlan({deviceId:'d1',sessionId:'s1',repoPath:'C:\\repo',branch:'main'});
 assert.ok(wt1.worktreeDir.includes('.cluster-lps-worktrees/s1'));
 assert.throws(()=>guard.prepareGitWorktreePlan({deviceId:'d1',sessionId:'s2',repoPath:'C:\\repo',branch:'main'}),errCode('LPS_GIT_WORKTREE_CONFLICT'));
 guard.prepareGitWorktreePlan({deviceId:'d1',sessionId:'s2',repoPath:'C:\\repo',branch:'feat'});
 guard.releaseSession('s1');
 guard.acquireWriteTarget({deviceId:'d1',sessionId:'s2',path:'C:\\repo\\a.txt'});
 assert.equal(guard.activeStats().sessions,1);
});

test('runtime lifecycle rejects PENDING_BIND, runs concurrent sessions, handles clock-jump expiry and disconnect',async()=>{
 let now=1000000;
 assert.throws(()=>selectLpsDevice([{device_id:'pend',status:'PENDING_BIND',expires_at:new Date(now+60000).toISOString(),bind_expires_at:new Date(now+60000).toISOString()}],{nowMs:now}),errCode('LPS_DEVICE_NOT_BOUND'));
 assert.throws(()=>selectLpsDevice([{device_id:'pend',status:'PENDING_BIND',expires_at:new Date(now+60000).toISOString(),bind_expires_at:new Date(now+60000).toISOString()}],{deviceId:'pend',nowMs:now}),errCode('LPS_DEVICE_NOT_BOUND'));

 const terminated=[];
 const mgr=createLpsSessionManager({
  device:{device_id:'dev-1',started_at:new Date(now).toISOString(),expires_at:new Date(now+60000).toISOString(),status:'ONLINE'},
  maxSessions:2,
  now:()=>now,
  onChildTerminate:e=>terminated.push(e),
 });
 let finishB;
 const pA=mgr.startSession({taskId:'a',commandId:'cmd',run:({signal,output})=>new Promise((_,rej)=>{output.append('stdout','ok sk-secretvalue123');signal.addEventListener('abort',()=>rej(signal.reason));})});
 const pB=mgr.startSession({taskId:'b',commandId:'cmd',nonIdempotent:true,run:({signal})=>new Promise(res=>{finishB=()=>res({exit_code:0});signal.addEventListener('abort',()=>{});})});
 await assert.rejects(()=>mgr.startSession({taskId:'c',commandId:'cmd',run:async()=>({})}),errCode('LPS_DEVICE_CAPACITY_EXCEEDED'));
 assert.equal(mgr.cancelSession('a'),true);
 await assert.rejects(()=>pA,errCode('CANCELLED'));
 const disc=mgr.handleDisconnect('b');
 assert.equal(disc.status,'UNKNOWN_OUTCOME');
 assert.equal(disc.retry_safe,false);
 finishB?.();
 await pB.catch(()=>{});

 const out=createOutputChannel({maxBytes:12});
 out.append('stdout','1234567890abcdef');
 assert.equal(out.isTruncated(),true);
 assert.ok(out.bytes()<=12);

 const pD=mgr.startSession({taskId:'d',commandId:'cmd',run:({signal})=>new Promise((_,rej)=>signal.addEventListener('abort',()=>rej(signal.reason)))});
 now+=120000;
 assert.equal(mgr.checkExpiry(),true);
 await assert.rejects(()=>pD,errCode('LPS_DEVICE_EXPIRED'));
 assert.ok(terminated.some(x=>x.task_id==='d'&&x.reason==='LPS_DEVICE_EXPIRED'));

 const re=mgr.reconnect({durationMinutes:30});
 assert.equal(re.status,'ONLINE');
 mgr.stop();
 assert.throws(()=>selectLpsDevice([{device_id:'dev-1',status:'STOPPED',expires_at:new Date(now+60000).toISOString(),last_seen_at:new Date(now).toISOString()}],{nowMs:now}),errCode('LPS_DEVICE_OFFLINE'));
 mgr.unbind();
 assert.throws(()=>mgr.reconnect({durationMinutes:30}),errCode('LPS_DEVICE_REVOKED'));
});

test('launcher uses bootstrapToken only, waits for handoff file, deletes it, verifies SHA-256, and rejects unsafe origins/ports',()=>{
 const hash='a'.repeat(64);
 const cmd30=generateLpsSetupCmd({origin:'https://cluster.example.com',durationMinutes:30,pairingId:'11111111-1111-4111-8111-111111111111',bootstrapToken:'lps_boot_1234567890abcdef',runtimeSha256:hash});
 const cmd60=generateLpsSetupCmd({origin:'https://cluster.example.com',durationMinutes:60,pairingId:'11111111-1111-4111-8111-111111111111',bootstrapToken:'lps_boot_1234567890abcdef',runtimeSha256:hash});
 assert.notEqual(cmd30,cmd60);
 assert.equal(launcherFilename(30),'LPS-Setup-30min.cmd');
 assert.ok(cmd30.includes('\r\n'));
 assert.ok(cmd30.includes(hash));
 assert.ok(cmd30.includes('LPS_BOOTSTRAP_TOKEN=lps_boot_1234567890abcdef'));
 assert.ok(cmd30.includes('pair-ready-%LPS_PAIRING_ID%.json'));
 assert.ok(cmd30.includes('Remove-Item -LiteralPath $p -Force'));
 assert.ok(!cmd30.includes('lps_bind_'));
 assert.ok(!/schtasks|RunOnce|Start-Process.*-Verb\s+RunAs/i.test(cmd30));
 assert.throws(()=>generateLpsSetupCmd({origin:'http://evil.example.com',durationMinutes:30,pairingId:'11111111-1111-4111-8111-111111111111',bootstrapToken:'lps_boot_1234567890abcdef',runtimeSha256:hash}),errCode('LPS_INVALID_ORIGIN'));
 assert.throws(()=>generateLpsSetupCmd({origin:'https://cluster.example.com',durationMinutes:30,localPort:6000,pairingId:'11111111-1111-4111-8111-111111111111',bootstrapToken:'lps_boot_1234567890abcdef',runtimeSha256:hash}),errCode('LPS_BLOCKED_PORT'));
});

test('lps-api enforces two-step PENDING_BIND pairing, replay/port/expiry/cross-actor checks, cancelled sync, non-zero exit enforcement, and zero token leaks',async()=>{
 const env=makeEnv();
 const tokA='A'.repeat(43),tokB='B'.repeat(43);
 const actorA='11111111-1111-4111-8111-111111111111';
 const actorB='22222222-2222-4222-8222-222222222222';
 const sessions=new Map([
  [await digest(tokA),{id:actorA,kind:'google'}],
  [await digest(tokB),{id:actorB,kind:'google'}],
 ]);
 const mem=memoryLps();
 const db=makeDb({lpsImpl:mem,sessions});
 const cookieA=`${SESSION}=${tokA}`,cookieB=`${SESSION}=${tokB}`;
 const base='https://cluster.example.com';

 // Reject cross-origin CSRF.
 assert.equal((await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'device.list'},{origin:'https://evil.test',cookie:cookieA}),env,db)).status,403);

 // Issue bootstrap pairing for actor A.
 const {output:pairing}=await (await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'pairing.issue',duration_minutes:60,local_port:8765,name:'Work PC'},{cookie:cookieA}),env,db)).json();
 assert.ok(pairing.bootstrap_token.startsWith('lps_boot_'));

 // Runtime registers with bootstrap_token + CSPRNG bind_token digest -> MUST start in PENDING_BIND.
 const bindToken='lps_bind_'+'c'.repeat(48);
 const regRes=await lpsRoute(await postJson(`${base}/api/v1/lps/device/register`,{
  pairing_id:pairing.pairing_id,
  bootstrap_token:pairing.bootstrap_token,
  bind_token_digest:await digest(bindToken),
  local_port:8766,
  name:'Work PC',
  max_sessions:2,
 },{origin:null}),env,db);
 assert.equal(regRes.status,200);
 const {output:reg}=await regRes.json();
 assert.equal(reg.status,'PENDING_BIND');
 assert.ok(reg.device_token.startsWith('lps_dev_'));

 // Replaying bootstrap token fails.
 assert.equal((await lpsRoute(await postJson(`${base}/api/v1/lps/device/register`,{
  pairing_id:pairing.pairing_id,bootstrap_token:pairing.bootstrap_token,bind_token_digest:await digest('lps_bind_'+'d'.repeat(48)),local_port:8766,
 },{origin:null}),env,db)).status,401);

 // Heartbeat while PENDING_BIND must NEVER promote to ONLINE.
 const hbPending=await (await lpsRoute(await postJson(`${base}/api/v1/lps/device/heartbeat`,{active_sessions:0},{origin:null,bearer:reg.device_token}),env,db)).json();
 assert.equal(hbPending.output.status,'PENDING_BIND');
 assert.equal(hbPending.output.bound,false);

 // Missing deployment authority is a definitive rejection, before any task is stored.
 const noAuthority=await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.enqueue',device_id:reg.device_id,command_id:'cmd_one',command_revision:3,executable:'node',argv:['-v']},{cookie:cookieA}),env,db);
 assert.equal(noAuthority.status,409);
 assert.equal((await noAuthority.json()).error.code,'LPS_AUTHORITY_UNCONFIGURED');
 const trustedDefinition=(id,revision,fixed_args,timeout_sec,extra={})=>({actorId:actorA,deviceId:reg.device_id,revision,permission:'AUTO',nonIdempotent:false,definition:{id,executable:'node',fixed_args,timeout_sec,...extra}});
 env.LPS_RELAY_COMMANDS_JSON=JSON.stringify([
  trustedDefinition('pre_bind',1,['-v'],300),
  trustedDefinition('cmd_one',3,['-e','console.log(1)'],60,{arg_schema:{k:{type:'string'}}}),
  trustedDefinition('cmd_two',1,['-e','console.log(2)'],300),
  trustedDefinition('cmd_three',1,[],300),
 ]);
 // Enqueue & poll MUST fail/empty while PENDING_BIND.
 const preEnqueue=await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.enqueue',device_id:reg.device_id,command_id:'pre_bind',command_revision:1,executable:'node',argv:['-v']},{cookie:cookieA}),env,db);
 assert.equal(preEnqueue.status,409);
 assert.equal((await preEnqueue.json()).error.code,'LPS_DEVICE_NOT_BOUND');
 const prePoll=await (await lpsRoute(await postJson(`${base}/api/v1/lps/device/poll`,{},{origin:null,bearer:reg.device_token}),env,db)).json();
 assert.equal(prePoll.output,null);

 // Wrong actor, wrong token, wrong port all fail without binding.
 assert.equal((await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'pairing.complete',pairing_id:pairing.pairing_id,pairing_token:bindToken,local_port:8766},{cookie:cookieB}),env,db)).status,401);
 assert.equal((await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'pairing.complete',pairing_id:pairing.pairing_id,pairing_token:'lps_bind_'+'0'.repeat(48),local_port:8766},{cookie:cookieA}),env,db)).status,401);
 const portMismatch=await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'pairing.complete',pairing_id:pairing.pairing_id,pairing_token:bindToken,local_port:8765},{cookie:cookieA}),env,db);
 assert.equal(portMismatch.status,400);
 assert.equal((await portMismatch.json()).error.code,'LPS_PORT_MISMATCH');

 // Correct manual Port + Token confirms binding -> authoritative ONLINE.
 const confirmRes=await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'pairing.complete',pairing_id:pairing.pairing_id,pairing_token:bindToken,local_port:8766},{cookie:cookieA}),env,db);
 assert.equal(confirmRes.status,200);
 const confirmed=await confirmRes.json();
 assert.equal(confirmed.output.status,'ONLINE');
 assert.equal(confirmed.output.bound,true);

 // Replaying bind token fails with 409 LPS_PAIRING_ALREADY_USED.
 const replayBind=await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'pairing.complete',pairing_id:pairing.pairing_id,pairing_token:bindToken,local_port:8766},{cookie:cookieA}),env,db);
 assert.equal(replayBind.status,409);
 assert.equal((await replayBind.json()).error.code,'LPS_PAIRING_ALREADY_USED');

 // Enqueue 2 parallel tasks (allowed), 3rd hits max_sessions=2.
 const t1=await (await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.enqueue',device_id:reg.device_id,command_id:'cmd_one',command_revision:3,executable:'node',argv:['-e','console.log(1)'],args:{k:'secret-1'},timeout_sec:60},{cookie:cookieA}),env,db)).json();
 const t2=await (await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.enqueue',device_id:reg.device_id,command_id:'cmd_two',command_revision:1,executable:'node',argv:['-e','console.log(2)']},{cookie:cookieA}),env,db)).json();
 const t3=await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.enqueue',device_id:reg.device_id,command_id:'cmd_three',command_revision:1,executable:'node',argv:[]},{cookie:cookieA}),env,db);
 assert.equal(t1.output.command_revision,3);
 assert.equal(t2.status,'OK');
 assert.equal(t3.status,429);

 // Explicitly approved command still cannot be replaced by a caller-provided executable.
 const rejected=await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.enqueue',device_id:reg.device_id,command_id:'cmd_two',command_revision:1,executable:'unapproved.exe'},{cookie:cookieA}),env,db);
 assert.equal(rejected.status,409);
 assert.equal((await rejected.json()).error.code,'LPS_PLAN_MISMATCH');
 const replay=await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.enqueue',device_id:reg.device_id,operation_id:t2.output.operation_id,command_id:'cmd_two',command_revision:1},{cookie:cookieA}),env,db);
 assert.equal(replay.status,200);
 assert.equal((await replay.json()).output.task_id,t2.output.task_id);
 const collision=await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.enqueue',device_id:reg.device_id,operation_id:t2.output.operation_id,command_id:'cmd_three',command_revision:1},{cookie:cookieA}),env,db);
 assert.equal(collision.status,409);
 assert.equal((await collision.json()).error.code,'LPS_OPERATION_CONFLICT');

 // Cross-actor poll rejected.
 assert.equal((await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.poll',task_id:t1.output.task_id},{cookie:cookieB}),env,db)).status,404);

 // Daemon polls task 1 and verifies full structured payload decrypted.
 const polled=await (await lpsRoute(await postJson(`${base}/api/v1/lps/device/poll`,{},{origin:null,bearer:reg.device_token}),env,db)).json();
 assert.equal(polled.output.task_id,t1.output.task_id);
 assert.equal(polled.output.executable,'node');
 assert.deepEqual(polled.output.argv,['-e','console.log(1)']);
 assert.equal(polled.output.timeout_sec,60);

 // Server refuses COMPLETED with non-zero exit_code -> forces FAILED (LPS_NONZERO_EXIT).
 await lpsRoute(await postJson(`${base}/api/v1/lps/device/event`,{task_id:t1.output.task_id,status:'COMPLETED',exit_code:7,duration_ms:123,stdout:'bad Bearer supersecret999'},{origin:null,bearer:reg.device_token}),env,db);
 const t1Browser=await (await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.poll',task_id:t1.output.task_id},{cookie:cookieA}),env,db)).json();
 assert.equal(t1Browser.output.state,'FAILED');
 assert.equal(t1Browser.output.error_code,'LPS_NONZERO_EXIT');
 assert.equal(t1Browser.output.exit_code,7);
 assert.equal(t1Browser.output.duration_ms,123);
 assert.ok(!t1Browser.output.stdout.includes('supersecret999'));

 // Cancel task 2 and confirm heartbeat returns it in cancelled_task_ids.
 await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.cancel',task_id:t2.output.task_id},{cookie:cookieA}),env,db);
 const hbCancel=await (await lpsRoute(await postJson(`${base}/api/v1/lps/device/heartbeat`,{active_sessions:1,active_task_ids:[t2.output.task_id]},{origin:null,bearer:reg.device_token}),env,db)).json();
 assert.deepEqual(hbCancel.output.cancelled_task_ids,[t2.output.task_id]);

 // A later deployment policy change denies an already queued command before release.
 const queued=await (await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.enqueue',device_id:reg.device_id,command_id:'cmd_three',command_revision:1},{cookie:cookieA}),env,db)).json();
 assert.equal(queued.status,'OK');
 const revoked={...env,LPS_RELAY_COMMANDS_JSON:'[]'};
 const deniedClaim=await lpsRoute(await postJson(`${base}/api/v1/lps/device/poll`,{},{origin:null,bearer:reg.device_token}),revoked,db);
 assert.equal((await deniedClaim.json()).output,null);
 const deniedTask=await (await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.poll',task_id:queued.output.task_id},{cookie:cookieA}),env,db)).json();
 assert.equal(deniedTask.output.state,'FAILED');
 assert.equal(deniedTask.output.error_code,'LPS_COMMAND_DENIED');

 await verifyOwnerAuthorityWithoutEnvironment({db,base,cookieA,cookieB,deviceId:reg.device_id,bearer:reg.device_token});

 // Stop then age heartbeat >45s -> reconnect returns authoritative OFFLINE (never fabricated ONLINE).
 await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'device.stop',device_id:reg.device_id},{cookie:cookieA}),env,db);
 mem._forceTimestamps(reg.device_id,{lastSeenAt:new Date(Date.now()-60000).toISOString()});
 const recRes=await (await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'device.reconnect',device_id:reg.device_id,duration_minutes:30},{cookie:cookieA}),env,db)).json();
 assert.equal(recRes.output.status,'OFFLINE');

 // Expired bind token returns 410 LPS_PAIRING_EXPIRED.
 const {output:p2}=await (await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'pairing.issue',duration_minutes:60,local_port:8770},{cookie:cookieA}),env,db)).json();
 const bind2='lps_bind_'+'e'.repeat(48);
 const reg2=await (await lpsRoute(await postJson(`${base}/api/v1/lps/device/register`,{pairing_id:p2.pairing_id,bootstrap_token:p2.bootstrap_token,bind_token_digest:await digest(bind2),local_port:8770},{origin:null}),env,db)).json();
 mem._forceTimestamps(reg2.output.device_id,{bindExpiresAt:new Date(Date.now()-1000).toISOString()});
 const expRes=await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'pairing.complete',pairing_id:p2.pairing_id,pairing_token:bind2,local_port:8770},{cookie:cookieA}),env,db);
 assert.equal(expRes.status,410);
 assert.equal((await expRes.json()).error.code,'LPS_PAIRING_EXPIRED');

 // Unbind revokes bearer token permanently.
 assert.equal((await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'device.unbind',device_id:reg.device_id},{cookie:cookieA}),env,db)).status,200);
 assert.equal((await lpsRoute(await postJson(`${base}/api/v1/lps/device/poll`,{},{origin:null,bearer:reg.device_token}),env,db)).status,403);

 // Zero raw tokens in audit logs.
 const auditJson=JSON.stringify(db.audits);
 for(const tok of [pairing.bootstrap_token,bindToken,reg.device_token,p2.bootstrap_token,bind2,reg2.output.device_token]){
  assert.ok(!auditJson.includes(tok));
 }
});

test('LPS gateway resolves executable plan, integrates with command-core, isolates audits, and formats 6-language phases',async()=>{
 const storage=memStorage();
 const store=createLpsCommandStore({storage,actorId:'u1'});
 const audits=[];
 let taskSeq=0;
 let lastEnqueued=null;
 const client={
  listDevices:async()=>[{device_id:'d1',status:'ONLINE',bound:true,online:true,expired:false,revoked:false,active_sessions:0,max_sessions:2,expires_at:new Date(Date.now()+60000).toISOString(),last_seen_at:new Date().toISOString()}],
  enqueueTask:async req=>{lastEnqueued=req;return {task_id:'task-'+(++taskSeq),state:'QUEUED'};},
  pollTask:async({taskId})=>({task_id:taskId,state:'COMPLETED',exit_code:0,duration_ms:25,stdout:'ok',stderr:''}),
  cancelTask:async()=>({state:'CANCELLED'}),
 };
 const gw=createLpsGateway({store,client,conflictGuard:createLpsConflictGuard(),actorId:'u1',approve:async()=>'once',audit:e=>audits.push(e),pollIntervalMs:1});
 const core=createCommandCore({
  actorId:'u1',storage,
  engine:{execute:async()=>({})},
  lpsApi:gw,
  approve:async()=>'once',
  audit:e=>audits.push(e),
  locks:{request:async(_,__,fn)=>fn({})},
 });
 await core.execute(`wps direct system lps register --id hello_lps --name "Hello LPS" --executable node --fixed-args '["-e"]' --arg-schema '{"code":{"type":"string","positional":true,"required":true}}'`);
 const listed=await core.execute('wps direct system lps list');
 assert.equal(listed.result.commands.length,1);
 const ran=await core.execute(`wps direct system lps execute --id hello_lps --args '{"code":"console.log(1)"}'`);
 assert.equal(ran.status,'SUCCESS');
 assert.equal(ran.result.stdout,'ok');
 assert.equal(ran.result.duration_ms,25);
 assert.equal(lastEnqueued.executable,'node');
 assert.deepEqual(lastEnqueued.argv,['-e','console.log(1)']);
 assert.ok(verifyExecutionSignature(ran.result.signature));
 assert.ok(audits.some(e=>e.plugin_id==='lps'&&e.attributes?.source_channel==='LPS'&&e.event_type==='LPS_TASK_END'));

 assert.ok(activityIconPath('terminal').includes('M9 20h6'));
 for(const lang of ['zh','en','fr','ja','es','hi']){
  const label=phaseLabel('LPS_EXECUTING',lang);
  assert.ok(label.length>0);
  const desc=normalizeToolActivity({tool:'lps',action:'hello_lps',phase:'LPS_EXECUTING',state:'running'},lang);
  assert.equal(desc.label,label);
  assert.equal(desc.icon,'terminal');
 }
});

test('db/019_lps.sql + db/020_collab_lps_vnext.sql + lpsStore match memory fixture parity on real PostgreSQL when O2_TEST_PG_URL is configured',async t=>{
 const pgUrl=process.env.O2_TEST_PG_URL;
 if(!pgUrl){t.skip('O2_TEST_PG_URL not set');return;}
 const {default:pg}=await import('pg');
 const admin=new pg.Client({connectionString:pgUrl});
 const fixture='lps_ci_'+crypto.randomUUID().replaceAll('-','');
 await admin.connect();
 let pool=null,created=false;
 try{
  await admin.query('CREATE DATABASE '+fixture);
  created=true;
  const conn=new URL(pgUrl);
  conn.pathname='/'+fixture;
  pool=new pg.Pool({connectionString:conn.href});
  await withAuditFixtureLock(sql=>admin.query(sql),async()=>{
   const sql001=fs.readFileSync(path.join(rootDir,'db/001_google.sql'),'utf8');
   try{await pool.query(sql001);await pool.query(sql001);}catch(e){throw e;}
  });
  for(const f of ['016_collab_runtime.sql','018_collab_readonly_access.sql','019_lps.sql','020_collab_lps_vnext.sql','024_lps_command_authority.sql','025_lps_full_authority.sql']){
   const sql=fs.readFileSync(path.join(rootDir,'db',f),'utf8');
   // Apply twice to verify full idempotency including ALTER TABLE and CHECK constraint replacement.
   await pool.query(sql);
   await pool.query(sql);
  }
  const {rows}=await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='cluster_o2_lps' ORDER BY table_name");
  assert.deepEqual(rows.map(r=>r.table_name),['command_approvals','command_authorities','devices','full_authorities','pairings','tasks']);

  const store=lpsStore((q,params)=>pool.query(q,params).then(r=>r.rows));
  const actorA='aaaa1111-1111-4111-8111-111111111111';
  const actorB='bbbb2222-2222-4222-8222-222222222222';
  const env=makeEnv();
  const tokA='X'.repeat(43),tokB='Y'.repeat(43);
  const sessions=new Map([
   [await digest(tokA),{id:actorA,kind:'google'}],
   [await digest(tokB),{id:actorB,kind:'google'}],
  ]);
  const db=makeDb({lpsImpl:store,sessions});
  const base='https://cluster.example.com';
  const cookieA=`${SESSION}=${tokA}`,cookieB=`${SESSION}=${tokB}`;

  const {output:pairing}=await (await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'pairing.issue',duration_minutes:60,local_port:8765},{cookie:cookieA}),env,db)).json();
  const bindTok='lps_bind_'+'9'.repeat(48);
  const reg=await (await lpsRoute(await postJson(`${base}/api/v1/lps/device/register`,{pairing_id:pairing.pairing_id,bootstrap_token:pairing.bootstrap_token,bind_token_digest:await digest(bindTok),local_port:8765},{origin:null}),env,db)).json();
  assert.equal(reg.output.status,'PENDING_BIND');
  assert.equal((await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'pairing.complete',pairing_id:pairing.pairing_id,pairing_token:bindTok,local_port:8765},{cookie:cookieB}),env,db)).status,401);
  assert.equal((await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'pairing.complete',pairing_id:pairing.pairing_id,pairing_token:bindTok,local_port:9999},{cookie:cookieA}),env,db)).status,400);
  const okBind=await (await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'pairing.complete',pairing_id:pairing.pairing_id,pairing_token:bindTok,local_port:8765},{cookie:cookieA}),env,db)).json();
  assert.equal(okBind.output.status,'ONLINE');
  assert.equal((await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'pairing.complete',pairing_id:pairing.pairing_id,pairing_token:bindTok,local_port:8765},{cookie:cookieA}),env,db)).status,409);

  const definition={id:'pg_cmd',executable:'node',fixed_args:['-v']};
  env.LPS_RELAY_COMMANDS_JSON=JSON.stringify([
   {actorId:actorA,deviceId:reg.output.device_id,revision:2,permission:'AUTO',nonIdempotent:false,definition},
   {actorId:actorA,deviceId:reg.output.device_id,revision:1,permission:'AUTO',nonIdempotent:false,definition:{...definition,id:'pg_cancel'}},
   {actorId:actorB,deviceId:reg.output.device_id,revision:1,permission:'QUERY',nonIdempotent:false,definition},
  ]);
  // Single-SQL idempotent enqueueTaskChecked + combined heartbeat claim + trace/signature/dedup/conflict.
  const plan={op:'task.enqueue',device_id:reg.output.device_id,operation_id:'pg-op-1',
   trace_id:'pg-trace-1',agent_id:'pg-agent-1',command_id:'pg_cmd',command_revision:2,executable:'node',argv:['-v']};
  const enqueue=async body=>lpsRoute(await postJson(`${base}/api/v1/lps`,body,{cookie:cookieA}),env,db);
  const results=await Promise.all(Array.from({length:8},()=>enqueue(plan)));
  assert(results.every(r=>r.status===200));
  const receipts=await Promise.all(results.map(r=>r.json()));
  assert.equal(receipts.filter(r=>r.output.replayed!==true).length,1);
  const [enq]=receipts;
  assert(receipts.every(r=>r.output.task_id===enq.output.task_id&&!Object.hasOwn(r.output,'replay_cipher')));
  assert.equal(enq.output.command_revision,2);
  assert.equal((await pool.query('SELECT count(*)::int AS total FROM cluster_o2_lps.tasks WHERE operation_id=$1',[plan.operation_id])).rows[0].total,1);
  const conflict=await enqueue({...plan,command_id:'pg_cancel',command_revision:1});
  assert.equal(conflict.status,409);
  assert.equal((await conflict.json()).error.code,'LPS_OPERATION_CONFLICT');

  // Deployment-owned relay definitions use the same PostgreSQL task flow.
  const trusted=env;
  const secure=async(body,cookie=cookieA)=>lpsRoute(await postJson(`${base}/api/v1/lps`,body,{cookie}),trusted,db);
  assert.equal((await secure({op:'task.enqueue',device_id:plan.device_id,operation_id:plan.operation_id,command_id:plan.command_id,command_revision:2})).status,200);
  const mismatch=await secure({...plan,timeout_sec:100});
  assert.equal(mismatch.status,409);
  assert.equal((await mismatch.json()).error.code,'LPS_PLAN_MISMATCH');
  const scopeDenied=await secure({...plan,device_id:crypto.randomUUID()});
  assert.equal(scopeDenied.status,403);
  const query=await secure({...plan,command_revision:1},cookieB);
  assert.equal((await query.json()).error.code,'LPS_PERMISSION_REQUIRED');
  assert.equal((await pool.query('SELECT count(*)::int AS total FROM cluster_o2_lps.tasks')).rows[0].total,1);

  const hbClaim=await (await lpsRoute(await postJson(`${base}/api/v1/lps/device/heartbeat`,{active_sessions:0,active_task_ids:[],include_task:true},{origin:null,bearer:reg.output.device_token}),env,db)).json();
  assert.equal(hbClaim.output.task?.task_id,enq.output.task_id);
  assert.equal(hbClaim.output.task?.trace_id,'pg-trace-1');
  assert.equal(hbClaim.output.task?.agent_id,'pg-agent-1');

  const doneEvt=await (await lpsRoute(await postJson(`${base}/api/v1/lps/device/event`,{task_id:enq.output.task_id,session_id:'pg-s1',terminal_event_id:'pg-term-1',status:'COMPLETED',exit_code:0,duration_ms:11,stdout:'pg-ok',stderr:''},{origin:null,bearer:reg.output.device_token}),env,db)).json();
  assert.equal(doneEvt.status,'OK');
  assert.equal(doneEvt.output.deduplicated,false);
  assert.equal(verifyExecutionSignature(doneEvt.output.signature),true);

  const dupEvt=await (await lpsRoute(await postJson(`${base}/api/v1/lps/device/event`,{task_id:enq.output.task_id,session_id:'pg-s1',terminal_event_id:'pg-term-1',status:'COMPLETED',exit_code:0,duration_ms:11,stdout:'pg-ok',stderr:''},{origin:null,bearer:reg.output.device_token}),env,db)).json();
  assert.equal(dupEvt.status,'OK');
  assert.equal(dupEvt.output.deduplicated,true);
  assert.equal(dupEvt.output.signature.digest,doneEvt.output.signature.digest);

  const conflictRes=await lpsRoute(await postJson(`${base}/api/v1/lps/device/event`,{task_id:enq.output.task_id,session_id:'pg-s1',status:'FAILED',exit_code:2,error_code:'BAD'},{origin:null,bearer:reg.output.device_token}),env,db);
  assert.equal(conflictRes.status,409);
  assert.equal((await conflictRes.json()).error.code,'LPS_TERMINAL_CONFLICT');

  const byOp=await (await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.by_operation',device_id:reg.output.device_id,operation_id:'pg-op-1'},{cookie:cookieA}),env,db)).json();
  assert.equal(byOp.status,'OK');
  assert.equal(byOp.output.signature.digest,doneEvt.output.signature.digest);
  assert.equal(verifyExecutionSignature(byOp.output.signature),true);

  const enq2=await (await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.enqueue',device_id:reg.output.device_id,command_id:'pg_cancel',command_revision:1,executable:'node',argv:['-v']},{cookie:cookieA}),env,db)).json();
  await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.cancel',task_id:enq2.output.task_id},{cookie:cookieA}),env,db);
  const hb=await (await lpsRoute(await postJson(`${base}/api/v1/lps/device/heartbeat`,{active_sessions:0,active_task_ids:[enq2.output.task_id]},{origin:null,bearer:reg.output.device_token}),env,db)).json();
  assert.deepEqual(hb.output.cancelled_task_ids,[enq2.output.task_id]);

  await verifyOwnerAuthorityWithoutEnvironment({db,base,cookieA,cookieB,deviceId:reg.output.device_id,bearer:reg.output.device_token});
  await store.sweep();
 }finally{
  if(pool)await pool.end();
  if(created)await admin.query('DROP DATABASE IF EXISTS '+fixture).catch(()=>{});
  await admin.end();
 }
});


test('LPS result budget counts UTF-8 without returning partial characters',()=>{
 for(const value of ['é','漢','😀']){
  const bytes=new TextEncoder().encode(value).length;
  assert.deepEqual(limitLpsOutput('abc'+value,2+bytes),{text:'abc',truncated:true});
  assert.deepEqual(limitLpsOutput('abc'+value,3+bytes),{text:'abc'+value,truncated:false});
 }
 const summary=summarizeOutputHashes('😀','漢',{truncated:true});
 assert.equal(summary.stdout_bytes,4);
 assert.equal(summary.stderr_bytes,3);
 assert.equal(summary.truncated,true);
});

test('an observer disconnect returns the accepted LPS receipt without asking the daemon to cancel',async()=>{
 const controller=new AbortController();
 const store={
  inspect:()=>({id:'version',revision:1,permission:'AUTO',executable:'node',fixed_args:['-v']}),
  state:()=>({revision:1}),
 };
 let cancelled=0;
 const gateway=createLpsGateway({store,pollIntervalMs:1,client:{
  listDevices:async()=>[{device_id:'fixture',status:'ONLINE',expires_at:new Date(Date.now()+60000).toISOString(),last_seen_at:new Date().toISOString(),active_sessions:0,max_sessions:1}],
  enqueueTask:async()=>{
   controller.abort();
   return {task_id:'accepted-fixture',state:'QUEUED'};
  },
  cancelTask:async()=>{cancelled++;},
 }});
 await assert.rejects(gateway('execute',{id:'version','operation-id':'fixture-operation'},{signal:controller.signal}),
  error=>{
   assert.equal(error.code,'UNKNOWN_OUTCOME');
   assert.equal(error.recoveryAction,'RECONCILE_LPS_OPERATION');
   assert.equal(error.receipt?.taskId,'accepted-fixture');
   assert.equal(error.operationId,'fixture-operation');
   return true;
  });
 assert.equal(cancelled,0);
});


test('relay authority is fail-closed and definitive admission errors never retry',()=>{
 const actorId=crypto.randomUUID(),deviceId=crypto.randomUUID();
 assert.equal(relayAuthorityStatus({}),'UNCONFIGURED');
 assert.equal(relayAuthorityStatus({LPS_RELAY_COMMANDS_JSON:'{bad'}),'INVALID');
 const row={actorId,deviceId,revision:2,permission:'AUTO',nonIdempotent:true,definition:{id:'version',executable:'node',fixed_args:['-v']}};
 const env={LPS_RELAY_COMMANDS_JSON:JSON.stringify([row])};
 assert.equal(relayAuthorityStatus(env),'CONFIGURED');
 assert.throws(()=>relayCommandPlan(env,actorId,deviceId,'version',{command_revision:2,non_idempotent:false}),errCode('LPS_PLAN_MISMATCH'));
 assert.equal(relayCommandPlan(env,actorId,deviceId,'version',{command_revision:2}).non_idempotent,true);
 assert.throws(()=>relayCommandPlan(env,actorId,crypto.randomUUID(),'version',{command_revision:2}),errCode('LPS_COMMAND_DENIED'));
 for(const code of ['LPS_AUTHORITY_UNCONFIGURED','LPS_AUTHORITY_CONFIGURATION','LPS_AUTHORITY_UNAVAILABLE','LPS_COMMAND_DENIED','LPS_PERMISSION_REQUIRED','LPS_PLAN_MISMATCH','LPS_OPERATION_CONFLICT']){
  const status=classifyExecutionError(code);
  assert.equal(status.deterministic,true,code);
  assert.equal(status.retryable,false,code);
 }
});

test('a revoked local command during device selection never reaches relay admission',async()=>{
 let spec={id:'version',revision:1,permission:'AUTO',executable:'node',fixed_args:['-v']},submissions=0;
 const gateway=createLpsGateway({
  store:{inspect:()=>spec,state:()=>({revision:spec.revision})},
  client:{
   listDevices:async()=>{
    spec={...spec,revision:2,permission:'DENY'};
    return [{device_id:'fixture',status:'ONLINE',expires_at:new Date(Date.now()+60000).toISOString(),last_seen_at:new Date().toISOString(),active_sessions:0,max_sessions:1}];
   },
   enqueueTask:async()=>{submissions++;throw Error('unexpected');},
  }
 });
 await assert.rejects(gateway('execute',{id:'version'},{}),errCode('POLICY_CHANGED'));
 assert.equal(submissions,0);
});
