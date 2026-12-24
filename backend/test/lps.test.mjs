import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {LPS_POLICY} from '../../modules/core/ai-main-core.mjs';
import {
 createDeviceDto,
 createExecutionSignature,
 isDeviceExpired,
 isDeviceOnline,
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
 validateLpsRootSpec,
 validateWorkingDirectory,
} from '../../modules/lps/registry.mjs';
import {parse} from '../../modules/command-core/registry.mjs';
import {createCommandCore} from '../../modules/command-core/index.mjs';
import {createLpsCommandStore,migrateLpsStore} from '../../modules/lps/store.mjs';
import {createLpsConflictGuard} from '../../modules/lps/conflict-guard.mjs';
import {createLpsSessionManager,createOutputChannel,selectLpsDevice} from '../../modules/lps/runtime-lifecycle.mjs';
import {generateLpsSetupCmd,launcherFilename} from '../../modules/lps/launcher.mjs';
import {createLpsGateway} from '../../modules/lps/gateway.mjs';
import {lpsRoute} from '../src/lps-api.mjs';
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

function makeDb({sessions=new Map(),audits=[]}={}){
 const lps=memoryLps();
 return {
  lps,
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
 const req=new Request(url,{method:'POST',headers,body:JSON.stringify(body)});
 return req;
}

test('LPS_POLICY and contracts enforce duration, port, root ID, protocol, redaction, and signatures',()=>{
 assert.equal(LPS_POLICY.defaultDurationMinutes,60);
 assert.equal(LPS_POLICY.minDurationMinutes,1);
 assert.equal(LPS_POLICY.maxDurationMinutes,1440);
 assert.equal(validateDurationMinutes(1),1);
 assert.equal(validateDurationMinutes('1440'),1440);
 assert.throws(()=>validateDurationMinutes(0),errCode('LPS_INVALID_DURATION'));
 assert.throws(()=>validateDurationMinutes(1441),errCode('LPS_INVALID_DURATION'));
 assert.throws(()=>validateDurationMinutes(60.5),errCode('LPS_INVALID_DURATION'));
 assert.equal(validateLocalPort(8765),8765);
 assert.throws(()=>validateLocalPort(80),errCode('LPS_INVALID_PORT'));
 assert.throws(()=>validateLocalPort(70000),errCode('LPS_INVALID_PORT'));
 assert.equal(validateRootId('git_status-1'),'git_status-1');
 assert.throws(()=>validateRootId('Bad Name;rm'),errCode('LPS_INVALID_COMMAND_ID'));
 assert.equal(negotiateProtocolVersion('1.2'),'1.0');
 assert.throws(()=>negotiateProtocolVersion('2.0'),errCode('LPS_PROTOCOL_MISMATCH'));

 const redacted=redactSensitive({
  Authorization:'Bearer secret-token-123456',
  note:'leaked lps_pair_abcdef123456 and sk-987654321',
  url:'https://example.test/x?token=mysecret&ok=1',
 });
 assert.equal(redacted.Authorization,'[REDACTED]');
 assert.ok(!JSON.stringify(redacted).includes('abcdef123456'));
 assert.ok(!JSON.stringify(redacted).includes('mysecret'));
 assert.ok(!JSON.stringify(redacted).includes('987654321'));

 const now=Date.now();
 const online=createDeviceDto({device_id:'d1',actor_id:'a',last_seen_at:new Date(now).toISOString(),expires_at:new Date(now+60000).toISOString(),status:'ONLINE'},now);
 assert.equal(online.status,'ONLINE');
 assert.equal(isDeviceOnline(online,now),true);
 assert.equal(isDeviceExpired(online,now),false);
 const expired=createDeviceDto({device_id:'d2',actor_id:'a',last_seen_at:new Date(now).toISOString(),expires_at:new Date(now-1000).toISOString(),status:'ONLINE'},now);
 assert.equal(expired.status,'EXPIRED');
 assert.equal(isDeviceExpired(expired,now),true);

 const sig=createExecutionSignature({task_id:'t1',session_id:'s1',device_id:'d1',actor_id:'a',command:'echo',status:'COMPLETED',exit_code:0});
 assert.equal(verifyExecutionSignature(sig),true);
 assert.throws(()=>verifyExecutionSignature({...sig,exit_code:1}),errCode('LPS_SIGNATURE_TAMPERED'));
});

test('LPS flat ROOT registry rejects shell injection, nested args, and traversal',()=>{
 const spec=validateLpsRootSpec({id:'build_app',name:'Build App',description:'Run build',source_command:'wps file read'});
 assert.equal(spec.kind,'ROOT');
 assert.throws(()=>validateLpsRootSpec({id:'bad',name:'a && b'}),errCode('LPS_SHELL_INJECTION_REJECTED'));
 assert.throws(()=>validateLpsRootSpec({id:'bad',name:'ok',source_command:'wps;whoami'}),errCode('LPS_INVALID_COMMAND'));
 assert.deepEqual({...parseLpsExecutionArgs('{"target":"dist","verbose":true,"flags":["--ci"]}')},{target:'dist',verbose:true,flags:['--ci']});
 assert.throws(()=>parseLpsExecutionArgs('{"nested":{"a":1}}'),errCode('LPS_INVALID_ARGUMENTS'));
 assert.throws(()=>parseLpsExecutionArgs('[1,2]'),errCode('LPS_INVALID_ARGUMENTS'));
 assert.equal(validateWorkingDirectory('C:\\work\\project'),'C:\\work\\project');
 assert.throws(()=>validateWorkingDirectory('C:\\work\\..\\secret'),errCode('LPS_INVALID_PATH'));
 assert.throws(()=>validateWorkingDirectory('C:\\work;whoami'),errCode('LPS_INVALID_PATH'));
 const json=JSON.parse(exportLpsCommandCatalog([{...spec,permission:'QUERY',revision:1}],'en'));
 assert.equal(json.type,'lps-command-registry');
 assert.equal(json.commands.length,1);
});

test('command-core routes wps direct system lps (depth 5) while keeping raw lps rejected',()=>{
 const parsed=parse('wps direct system lps register --id demo_cmd --name "Demo"');
 assert.equal(parsed.action,'system.lps.register');
 assert.equal(parsed.args.id,'demo_cmd');
 assert.equal(parsed.args.name,'Demo');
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
 const created=storeA.register({id:'sync_docs',name:'Sync Docs',sourceCommand:'wps file read',resolveSourcePermission:()=>wpsPerm});
 assert.equal(created.permission,'AUTO');
 assert.throws(()=>storeA.register({id:'sync_docs',name:'Overwrite',resolveSourcePermission:()=>'DENY'}),errCode('LPS_COMMAND_ALREADY_EXISTS'));
 // Changing WPS permission later does NOT mutate LPS snapshot.
 wpsPerm='DENY';
 assert.equal(storeA.inspect('sync_docs').permission,'AUTO');
 // Changing LPS permission does not collide with actorB.
 assert.equal(storeB.list().length,0);
 assert.throws(()=>storeA.setPermission('sync_docs','QUERY',0),errCode('LPS_REVISION_CONFLICT'));
 storeA.setPermission('sync_docs','DENY');
 assert.equal(storeA.inspect('sync_docs').permission,'DENY');
 // Unregister + re-register takes a fresh snapshot from source command.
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

test('runtime lifecycle runs concurrent sessions, cancels independently, handles clock-jump expiry and disconnect',async()=>{
 let now=1000000;
 const terminated=[];
 const mgr=createLpsSessionManager({
  device:{device_id:'dev-1',started_at:new Date(now).toISOString(),expires_at:new Date(now+60000).toISOString(),status:'ONLINE'},
  maxSessions:2,
  now:()=>now,
  onChildTerminate:e=>terminated.push(e),
 });
 let finishA,finishB;
 const pA=mgr.startSession({taskId:'a',commandId:'cmd',run:({signal,output})=>new Promise((res,rej)=>{output.append('stdout','ok sk-secretvalue123');finishA=()=>res({exit_code:0});signal.addEventListener('abort',()=>rej(signal.reason));})});
 const pB=mgr.startSession({taskId:'b',commandId:'cmd',nonIdempotent:true,run:({signal})=>new Promise(res=>{finishB=()=>res({exit_code:0});signal.addEventListener('abort',()=>{});})});
 await assert.rejects(()=>mgr.startSession({taskId:'c',commandId:'cmd',run:async()=>({})}),errCode('LPS_DEVICE_CAPACITY_EXCEEDED'));
 assert.equal(mgr.cancelSession('a'),true);
 await assert.rejects(()=>pA,errCode('CANCELLED'));
 // Sibling session remains alive until disconnect.
 const disc=mgr.handleDisconnect('b');
 assert.equal(disc.status,'UNKNOWN_OUTCOME');
 assert.equal(disc.retry_safe,false);
 finishB?.();
 await pB.catch(()=>{});

 // Bounded output channel redacts & truncates safely.
 const out=createOutputChannel({maxBytes:12});
 out.append('stdout','1234567890abcdef');
 assert.equal(out.isTruncated(),true);
 assert.ok(out.bytes()<=12);

 // Clock-jump expiry (sleep/hibernate) terminates running sessions cleanly.
 const pD=mgr.startSession({taskId:'d',commandId:'cmd',run:({signal})=>new Promise((_,rej)=>signal.addEventListener('abort',()=>rej(signal.reason)))});
 now+=120000;
 assert.equal(mgr.checkExpiry(),true);
 await assert.rejects(()=>pD,errCode('LPS_DEVICE_EXPIRED'));
 assert.ok(terminated.some(x=>x.task_id==='d'&&x.reason==='LPS_DEVICE_EXPIRED'));

 // Stop -> reconnect -> unbind.
 const re=mgr.reconnect({durationMinutes:30});
 assert.equal(re.status,'ONLINE');
 mgr.stop();
 assert.throws(()=>selectLpsDevice([{device_id:'dev-1',status:'STOPPED',expires_at:new Date(now+60000).toISOString(),last_seen_at:new Date(now).toISOString()}],{nowMs:now}),errCode('LPS_DEVICE_OFFLINE'));
 mgr.unbind();
 assert.throws(()=>mgr.reconnect({durationMinutes:30}),errCode('LPS_DEVICE_REVOKED'));
});

test('launcher embeds pinned SHA-256, CRLF, duration, no UAC or auto-start, and rejects unsafe origins',()=>{
 const hash='a'.repeat(64);
 const cmd30=generateLpsSetupCmd({origin:'https://cluster.example.com',durationMinutes:30,pairingId:'11111111-1111-4111-8111-111111111111',pairingToken:'lps_pair_1234567890',runtimeSha256:hash});
 const cmd60=generateLpsSetupCmd({origin:'https://cluster.example.com',durationMinutes:60,pairingId:'11111111-1111-4111-8111-111111111111',pairingToken:'lps_pair_1234567890',runtimeSha256:hash});
 assert.notEqual(cmd30,cmd60);
 assert.equal(launcherFilename(30),'LPS-Setup-30min.cmd');
 assert.ok(cmd30.includes('\r\n'));
 assert.ok(cmd30.includes(hash));
 assert.ok(!/schtasks|RunOnce|Start-Process.*-Verb\s+RunAs/i.test(cmd30));
 assert.throws(()=>generateLpsSetupCmd({origin:'http://evil.example.com',durationMinutes:30,pairingId:'11111111-1111-4111-8111-111111111111',pairingToken:'lps_pair_1234567890',runtimeSha256:hash}),errCode('LPS_INVALID_ORIGIN'));
});

test('lps-api enforces CSRF, single-use pairing ownership, multi-session enqueue, daemon polling, unbind, and zero raw token leaks',async()=>{
 const env=makeEnv();
 const tokA='A'.repeat(43),tokB='B'.repeat(43);
 const sessions=new Map([
  [await digest(tokA),{id:'actor-a',kind:'google'}],
  [await digest(tokB),{id:'actor-b',kind:'google'}],
 ]);
 const db=makeDb({sessions});
 const cookieA=`${SESSION}=${tokA}`,cookieB=`${SESSION}=${tokB}`;
 const base='https://cluster.example.com';

 // Reject missing/cross-origin CSRF header.
 const csrfRes=await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'device.list'},{origin:'https://evil.test',cookie:cookieA}),env,db);
 assert.equal(csrfRes.status,403);

 // Issue pairing for actor A.
 const issueRes=await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'pairing.issue',duration_minutes:60,local_port:8765,name:'Work PC'},{cookie:cookieA}),env,db);
 assert.equal(issueRes.status,200);
 const {output:pairing}=await issueRes.json();
 assert.ok(pairing.pairing_token.startsWith('lps_pair_'));

 // Wrong actor cannot consume actor A's pairing token.
 const stealRes=await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'pairing.complete',pairing_token:pairing.pairing_token,local_port:8765},{cookie:cookieB}),env,db);
 assert.equal(stealRes.status,401);

 // Daemon registers with outbound HTTPS pairing token.
 const regRes=await lpsRoute(await postJson(`${base}/api/v1/lps/device/register`,{pairing_token:pairing.pairing_token,local_port:8765,name:'Work PC',max_sessions:2},{origin:null}),env,db);
 assert.equal(regRes.status,200);
 const {output:reg}=await regRes.json();
 assert.ok(reg.device_token.startsWith('lps_dev_'));

 // Replay pairing token fails.
 const replayRes=await lpsRoute(await postJson(`${base}/api/v1/lps/device/register`,{pairing_token:pairing.pairing_token,local_port:8765},{origin:null}),env,db);
 assert.equal(replayRes.status,401);

 // Enqueue 2 parallel tasks (allowed), 3rd exceeds max_sessions=2.
 const t1=await (await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.enqueue',device_id:reg.device_id,command_id:'cmd_one',args:{k:'secret-1'}},{cookie:cookieA}),env,db)).json();
 const t2=await (await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.enqueue',device_id:reg.device_id,command_id:'cmd_two',args:{k:'secret-2'}},{cookie:cookieA}),env,db)).json();
 const t3=await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.enqueue',device_id:reg.device_id,command_id:'cmd_three',args:{}},{cookie:cookieA}),env,db);
 assert.equal(t1.status,'OK');
 assert.equal(t2.status,'OK');
 assert.equal(t3.status,429);

 // Actor B cannot see or poll actor A's task.
 const bPoll=await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.poll',task_id:t1.output.task_id},{cookie:cookieB}),env,db);
 assert.equal(bPoll.status,404);

 // Daemon polls & completes task 1 with secret in stdout (redacted).
 const polled=await (await lpsRoute(await postJson(`${base}/api/v1/lps/device/poll`,{},{origin:null,bearer:reg.device_token}),env,db)).json();
 assert.equal(polled.output.task_id,t1.output.task_id);
 assert.equal(polled.output.args.k,'secret-1');
 const evRes=await lpsRoute(await postJson(`${base}/api/v1/lps/device/event`,{task_id:t1.output.task_id,status:'COMPLETED',exit_code:0,stdout:'done Bearer supersecret999'},{origin:null,bearer:reg.device_token}),env,db);
 assert.equal(evRes.status,200);
 const polledBrowser=await (await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.poll',task_id:t1.output.task_id},{cookie:cookieA}),env,db)).json();
 assert.equal(polledBrowser.output.state,'COMPLETED');
 assert.ok(!polledBrowser.output.stdout.includes('supersecret999'));

 // Unbind cancels remaining active task 2 and revokes device bearer token.
 const unbindRes=await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'device.unbind',device_id:reg.device_id},{cookie:cookieA}),env,db);
 assert.equal(unbindRes.status,200);
 const t2After=await (await lpsRoute(await postJson(`${base}/api/v1/lps`,{op:'task.poll',task_id:t2.output.task_id},{cookie:cookieA}),env,db)).json();
 assert.equal(t2After.output.state,'CANCELLED');
 const revokedPoll=await lpsRoute(await postJson(`${base}/api/v1/lps/device/poll`,{},{origin:null,bearer:reg.device_token}),env,db);
 assert.equal(revokedPoll.status,403);

 // Zero raw tokens in audit logs.
 const auditJson=JSON.stringify(db.audits);
 assert.ok(!auditJson.includes(pairing.pairing_token));
 assert.ok(!auditJson.includes(reg.device_token));
});

test('LPS gateway integrates with command-core, isolates audit logs, and tool-activity formats 6-language LPS phases',async()=>{
 const storage=memStorage();
 const store=createLpsCommandStore({storage,actorId:'u1'});
 const audits=[];
 let taskSeq=0;
 const client={
  listDevices:async()=>[{device_id:'d1',status:'ONLINE',online:true,expired:false,revoked:false,active_sessions:0,max_sessions:2,expires_at:new Date(Date.now()+60000).toISOString(),last_seen_at:new Date().toISOString()}],
  enqueueTask:async()=>({task_id:'task-'+(++taskSeq),state:'QUEUED'}),
  pollTask:async({taskId})=>({task_id:taskId,state:'COMPLETED',exit_code:0,stdout:'ok',stderr:''}),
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
 await core.execute('wps direct system lps register --id hello_lps --name "Hello LPS"');
 const listed=await core.execute('wps direct system lps list');
 assert.equal(listed.result.commands.length,1);
 const ran=await core.execute('wps direct system lps execute --id hello_lps');
 assert.equal(ran.status,'SUCCESS');
 assert.equal(ran.result.stdout,'ok');
 assert.ok(verifyExecutionSignature(ran.result.signature));
 assert.ok(audits.some(e=>e.plugin_id==='lps'&&e.attributes?.source_channel==='LPS'&&e.event_type==='LPS_TASK_END'));

 // Tool activity supports LPS phases and terminal icon across all 6 languages.
 assert.ok(activityIconPath('terminal').includes('M9 20h6'));
 for(const lang of ['zh','en','fr','ja','es','hi']){
  const label=phaseLabel('LPS_EXECUTING',lang);
  assert.ok(label.length>0);
  const desc=normalizeToolActivity({tool:'lps',action:'hello_lps',phase:'LPS_EXECUTING',state:'running'},lang);
  assert.equal(desc.label,label);
  assert.equal(desc.icon,'terminal');
 }
});

test('db/019_lps.sql applies idempotently when O2_TEST_PG_URL is configured',async t=>{
 const pgUrl=process.env.O2_TEST_PG_URL;
 if(!pgUrl){t.skip('O2_TEST_PG_URL not set');return;}
 const {default:pg}=await import('pg');
 const sql=fs.readFileSync(path.join(rootDir,'db/019_lps.sql'),'utf8');
 const pool=new pg.Pool({connectionString:pgUrl});
 try{
  await pool.query(sql);
  await pool.query(sql);
  const {rows}=await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='cluster_o2_lps' ORDER BY table_name");
  assert.deepEqual(rows.map(r=>r.table_name),['devices','pairings','tasks']);
 }finally{
  await pool.end();
 }
});
