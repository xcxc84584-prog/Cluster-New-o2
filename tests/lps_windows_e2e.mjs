// Real Windows end-to-end verification harness for LPS V1.1 (PRD-32..38, 42).
// Runs in GitHub Actions `windows-latest` job (or any Windows machine with Node 22 + built assets).
// Exercises REAL cmd.exe launcher, SHA-256 verification, handoff deletion, background survival
// after CMD exit, PENDING_BIND isolation, manual Port/Token pairing, real PowerShell/Node
// command execution (success, non-zero failure, concurrent sessions + single-task cancel), and unbind.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {lpsRoute} from '../backend/src/lps-api.mjs';
import {digest,SESSION} from '../backend/src/google-oauth.mjs';
import {memoryLps} from './fixtures/lps-memory.mjs';
import {generateLpsSetupCmd,launcherFilename} from '../modules/lps/launcher.mjs';
import {verifyExecutionSignature} from '../modules/lps/contracts.mjs';
import {resolveLpsExecutionPlan} from '../modules/lps/registry.mjs';

const __dirname=path.dirname(fileURLToPath(import.meta.url));
const rootDir=path.resolve(__dirname,'..');
const runtimePsPath=path.join(rootDir,'backend/dist/assets/lps/runtime.ps1');
const manifestPath=path.join(rootDir,'backend/dist/assets/lps/runtime-manifest.json');

if(process.platform!=='win32'){
 console.log('LPS_WINDOWS_E2E_SKIP: non-Windows host');
 process.exit(0);
}

const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
const runtimeBytes=fs.readFileSync(runtimePsPath);
// Parse the exact worker asset before the hidden daemon is launched. A
// missing catch/finally otherwise appears as an unrelated startup timeout.
for(const shell of ['powershell.exe','pwsh.exe']){
 const parse=spawnSync(shell,['-NoProfile','-NonInteractive','-Command',
  '$t=$null; $e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile($env:LPS_PARSE_PATH,[ref]$t,[ref]$e); if($e.Count){$e | ForEach-Object { Write-Error ($_.Message + " at line " + $_.Extent.StartLineNumber) }; exit 1}'
 ],{encoding:'utf8',env:{...process.env,LPS_PARSE_PATH:runtimePsPath},windowsHide:true,timeout:15000});
 if(shell==='pwsh.exe'&&parse.error?.code==='ENOENT')continue;
 assert.ifError(parse.error);
 assert.equal(parse.status,0,`${shell} runtime syntax error:\n${parse.stderr}`);
}
const env={O2_FLOW_KEY:'windows-e2e-lps-flow-key-at-least-32-bytes'};
const actorId='aaaaaaaa-1111-4111-8111-111111111111';
const sessionTok='W'.repeat(43);
const cookie=`${SESSION}=${sessionTok}`;
const sessions=new Map([[await digest(sessionTok),{id:actorId,kind:'google'}]]);
const mem=memoryLps();
const db={lps:mem,session:async d=>sessions.get(d)||null,recordSystemEvent:async()=>true};
let capturedDeviceToken=null;
let standalonePollCalls=0;
let heartbeatCalls=0;
let faultTask=null,heartbeatFault=false,heartbeatDropped=false;
const terminalAttempts=[];

const server=http.createServer(async(req,res)=>{
 try{
  const origin=`http://127.0.0.1:${server.address().port}`;
  const fullUrl=origin+req.url;
  if(req.url==='/api/v1/lps/device/poll')standalonePollCalls++;
  if(req.url==='/api/v1/lps/device/heartbeat')heartbeatCalls++;
  if(req.method==='GET'&&req.url==='/assets/lps/runtime.ps1'){
   res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'});
   res.end(runtimeBytes);
   return;
  }
  const chunks=[];
  for await(const c of req)chunks.push(c);
  const body=Buffer.concat(chunks);
  if(req.url==='/api/v1/lps/device/heartbeat'&&heartbeatFault&&!heartbeatDropped){
   heartbeatDropped=true;
   res.writeHead(503,{'Content-Type':'application/json'});
   res.end(JSON.stringify({status:'ERROR',error:{code:'FIXTURE_HEARTBEAT_UNAVAILABLE'}}));
   return;
  }
  const headers={};
  for(const [k,v] of Object.entries(req.headers)){
   if(typeof v==='string')headers[k]=v;
  }
  const webReq=new Request(fullUrl,{method:req.method,headers,body:body.length?body:undefined});
  const webRes=await lpsRoute(webReq,env,db);
  const respBuf=Buffer.from(await webRes.arrayBuffer());
  if(req.url==='/api/v1/lps'&&webRes.status===200){
   const call=JSON.parse(body.toString('utf8'));
   if(call.op==='task.enqueue'&&call.command_id==='real_echo'){
    faultTask=JSON.parse(respBuf.toString('utf8')).output?.task_id;
   }
  }
  if(req.url==='/api/v1/lps/device/event'&&faultTask){
   const event=JSON.parse(body.toString('utf8'));
   if(event.task_id===faultTask&&event.status==='RUNNING')heartbeatFault=true;
   if(event.task_id===faultTask&&event.terminal_event_id&&webRes.status===200){
    terminalAttempts.push({id:event.terminal_event_id,body:body.toString('utf8')});
    if(terminalAttempts.length===1){
     res.writeHead(503,{'Content-Type':'application/json'});
     res.end(JSON.stringify({status:'ERROR',error:{code:'FIXTURE_TERMINAL_ACK_LOST'}}));
     return;
    }
   }
  }
  if(req.url==='/api/v1/lps/device/register'&&webRes.status===200){
   try{capturedDeviceToken=JSON.parse(respBuf.toString('utf8'))?.output?.device_token||null;}catch{}
  }
  res.writeHead(webRes.status,Object.fromEntries(webRes.headers.entries()));
  res.end(respBuf);
 }catch(e){
  res.writeHead(500,{'Content-Type':'application/json'});
  res.end(JSON.stringify({status:'ERROR',error:{code:'HARNESS_ERROR',reason:String(e.message||e)}}));
 }
});

async function api(origin,body){
 const r=await fetch(origin+'/api/v1/lps',{
  method:'POST',
  headers:{'Content-Type':'application/json',Origin:origin,Cookie:cookie},
  body:JSON.stringify(body),
 });
 return {status:r.status,json:await r.json()};
}

async function deviceApi(origin,route,body){
 const r=await fetch(origin+route,{
  method:'POST',
  headers:{'Content-Type':'application/json',Authorization:`Bearer ${capturedDeviceToken}`},
  body:JSON.stringify(body),
 });
 return {status:r.status,json:await r.json()};
}

async function waitForTask(origin,taskId,wantStates,timeoutMs=25000){
 const deadline=Date.now()+timeoutMs;
 while(Date.now()<deadline){
  const {json}=await api(origin,{op:'task.poll',task_id:taskId});
  if(wantStates.includes(json.output?.state))return json.output;
  await new Promise(r=>setTimeout(r,300));
 }
 throw new Error(`Timed out waiting for task ${taskId} in ${wantStates.join(',')}`);
}

await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin=`http://127.0.0.1:${server.address().port}`;
const tempDir=fs.mkdtempSync(path.join(os.tmpdir(),'lps-win-e2e-'));
let deviceId=null;

try{
 // 1. Issue bootstrap pairing and generate verified CMD launcher.
 const issued=await api(origin,{op:'pairing.issue',duration_minutes:30,local_port:18865,name:'CI Windows Runner'});
 assert.equal(issued.status,200);
 const pairing=issued.json.output;
 const cmdContent=generateLpsSetupCmd({
  origin,durationMinutes:30,pairingId:pairing.pairing_id,bootstrapToken:pairing.bootstrap_token,
  localPort:18865,runtimeSha256:manifest.sha256,locale:'en',
 });
 const cmdFile=path.join(tempDir,launcherFilename(30));
 fs.writeFileSync(cmdFile,cmdContent,'utf8');

 // 2. Run REAL cmd.exe launcher asynchronously (LPS_NO_PAUSE=1 for CI) so the in-process HTTP server stays responsive.
 const cmdRun=await new Promise((resolve,reject)=>{
  const child=spawn('cmd.exe',['/c',cmdFile],{
   env:{...process.env,LPS_NO_PAUSE:'1'},
   stdio:['ignore','pipe','pipe'],
   windowsHide:true,
  });
  let stdout='',stderr='',settled=false;
  const timer=setTimeout(()=>{
   if(!settled){
    settled=true;
    try{child.kill();}catch{}
    reject(new Error(`CMD timed out after 45000ms\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
   }
  },45000);
  child.stdout.on('data',d=>{stdout+=d.toString('utf8');});
  child.stderr.on('data',d=>{stderr+=d.toString('utf8');});
  child.on('error',e=>{if(!settled){settled=true;clearTimeout(timer);reject(e);}});
  child.on('close',code=>{if(!settled){settled=true;clearTimeout(timer);resolve({status:code,stdout,stderr});}});
 });
 console.log('CMD STDOUT:\n'+cmdRun.stdout);
 if(cmdRun.stderr)console.log('CMD STDERR:\n'+cmdRun.stderr);
 assert.equal(cmdRun.status,0,`CMD exited ${cmdRun.status}`);

 const portMatch=cmdRun.stdout.match(/Local Port:\s*(\d+)/);
 const tokenMatch=cmdRun.stdout.match(/Pairing Token:\s*(lps_bind_[a-f0-9]{48})/);
 assert.ok(portMatch,'CMD must display Local Port');
 assert.ok(tokenMatch,'CMD must display CSPRNG Pairing Token');
 const shownPort=Number(portMatch[1]);
 const shownToken=tokenMatch[1];
 assert.ok(capturedDeviceToken,'Daemon register must return device_token');

 // Confirm handoff file deleted immediately by CMD.
 const readyFile=path.join(process.env.LOCALAPPDATA||'','ClusterNewO2',`pair-ready-${pairing.pairing_id}.json`);
 assert.equal(fs.existsSync(readyFile),false,'Handoff file must be deleted');

 // 3. Verify PENDING_BIND isolation (background runtime survives after CMD closed).
 const beforeList=await api(origin,{op:'device.list'});
 assert.equal(beforeList.json.output.length,1);
 assert.equal(beforeList.json.output[0].status,'PENDING_BIND');
 deviceId=beforeList.json.output[0].device_id;
 const marker=`WIN_E2E_OK_${Date.now()}`;
 const allow=(id,executable,fixed_args,timeout_sec=300,execution_kind='executable')=>({
  actorId,deviceId,revision:1,permission:'AUTO',nonIdempotent:false,definition:{id,executable,fixed_args,timeout_sec,execution_kind},
 });
 const definitions=[
  allow('pre_bind',process.execPath,['-v']),
  allow('real_echo',process.execPath,['-e',`setTimeout(()=>process.stdout.write('${marker}'+String.fromCodePoint(0x1f600).repeat(90000)),5500)`],45),
  allow('ps_direct','powershell.exe',['-NoProfile','-NonInteractive','-Command','Get-Process'],30),
  allow('ps_cmdlet_proc','Get-Process',[],30,'powershell_cmdlet'),
  allow('missing_exe','definitely_missing_lps_exe_xyz',[],30),
  allow('unwrapped_alias','gps',[],30),
  allow('unwrapped_cmdlet','Get-Process',[],30),
  allow('real_fail',process.execPath,['-e','console.error("BOOM");process.exit(5)'],30),
  allow('slow_a',process.execPath,['-e','setTimeout(()=>console.log("SLOW"),15000)'],30),
  allow('fast_b',process.execPath,['-e','setTimeout(()=>console.log("SIBLING_OK"),2500)'],30),
 ];
 env.LPS_RELAY_COMMANDS_JSON=JSON.stringify(definitions.slice(0,1));

 const blocked=await api(origin,{op:'task.enqueue',device_id:deviceId,command_id:'pre_bind',command_revision:1,executable:process.execPath,argv:['-v']});
 assert.equal(blocked.status,409);
 assert.equal(blocked.json.error.code,'LPS_DEVICE_NOT_BOUND');

 // 4. Wrong token rejected; correct Port+Token binds to ONLINE.
 const wrong=await api(origin,{op:'pairing.complete',pairing_id:pairing.pairing_id,pairing_token:'lps_bind_'+'0'.repeat(48),local_port:shownPort});
 assert.equal(wrong.status,401);
 const bound=await api(origin,{op:'pairing.complete',pairing_id:pairing.pairing_id,pairing_token:shownToken,local_port:shownPort});
 assert.equal(bound.status,200);
 assert.equal(bound.json.output.status,'ONLINE');
 // Exercise persisted, device-scoped owner authority through the REAL
 // Windows worker. Only the pre-bind fixture used the deployment allowlist.
 delete env.LPS_RELAY_COMMANDS_JSON;
 for(const row of definitions.slice(1)){
  const grant=await api(origin,{op:'authority.save',device_id:deviceId,definition:row.definition,
   command_revision:1,permission:row.definition.id==='ps_direct'?'QUERY':'AUTO',non_idempotent:true,expected_generation:null});
  assert.equal(grant.status,200,JSON.stringify(grant.json));
 }


 // 5. Execute REAL command with Collab Subagent trace_id & agent_id correlation + signature verify.
 const traceId=`trace-win-${Date.now()}`;
 const agentId='subagent-win-1';
 const opId=`op-win-${Date.now()}`;
 const okEnq=await api(origin,{
  op:'task.enqueue',device_id:deviceId,operation_id:opId,trace_id:traceId,agent_id:agentId,
  command_id:'real_echo',command_revision:1,executable:process.execPath,argv:['-e',`setTimeout(()=>process.stdout.write('${marker}'+String.fromCodePoint(0x1f600).repeat(90000)),5500)`],timeout_sec:45,
 });
 assert.equal(okEnq.status,200);
 faultTask=okEnq.json.output.task_id;
 const okDone=await waitForTask(origin,okEnq.json.output.task_id,['COMPLETED','FAILED','EXPIRED','CANCELLED']);
 assert.equal(okDone.state,'COMPLETED',JSON.stringify(okDone));
 assert.equal(okDone.exit_code,0);
 assert.ok(okDone.stdout.startsWith(marker));
 assert.ok(!okDone.stdout.includes('�'));
 assert.equal(okDone.output_summary.truncated,true);
 assert.equal(okDone.output_summary.stdout_bytes,Buffer.byteLength(okDone.stdout,'utf8'));
 assert.ok(okDone.output_summary.stdout_bytes<=262144);
 assert.equal(heartbeatDropped,true,'The running process must survive a failed heartbeat');
 const outboxFile=path.join(process.env.LOCALAPPDATA,'ClusterNewO2','lps-receipts',`${deviceId}-${faultTask}.receipt`);
 const ackDeadline=Date.now()+20000;
 while((terminalAttempts.length<2||fs.existsSync(outboxFile))&&Date.now()<ackDeadline){
  await new Promise(resolve=>setTimeout(resolve,250));
 }
 assert.equal(terminalAttempts.length,2);
 assert.deepEqual(terminalAttempts[0],terminalAttempts[1]);
 assert.equal(fs.existsSync(outboxFile),false,'Authoritative ACK removes the protected receipt');
 assert.ok(Number.isFinite(okDone.duration_ms));
 assert.equal(okDone.trace_id,traceId);
 assert.equal(okDone.agent_id,agentId);
 assert.equal(okDone.authoritative,true);
 assert.equal(verifyExecutionSignature(okDone.signature),true);

 // Verify task.by_operation returns authoritative correlated receipt.
 const byOp=await api(origin,{op:'task.by_operation',device_id:deviceId,operation_id:opId});
 assert.equal(byOp.status,200);
 assert.equal(byOp.json.output.task_id,okDone.task_id);
 assert.equal(byOp.json.output.trace_id,traceId);
 assert.equal(byOp.json.output.agent_id,agentId);
 assert.equal(verifyExecutionSignature(byOp.json.output.signature),true);

 // Verify terminal dedup (200 deduplicated=true) and conflicting terminal rejection (409 LPS_TERMINAL_CONFLICT).
 const dupEvent=await deviceApi(origin,'/api/v1/lps/device/event',{
  task_id:okDone.task_id,session_id:okDone.session_id,status:'COMPLETED',exit_code:0,
  terminal_event_id:`term_${okDone.task_id}_${okDone.session_id}`,stdout:okDone.stdout,stderr:'',
 });
 assert.equal(dupEvent.status,200,JSON.stringify(dupEvent.json));
 assert.equal(dupEvent.json.output.deduplicated,true);
 const conflictEvent=await deviceApi(origin,'/api/v1/lps/device/event',{
  task_id:okDone.task_id,session_id:okDone.session_id,status:'FAILED',exit_code:9,error_code:'FAKE_CONFLICT',
 });
 assert.equal(conflictEvent.status,409);
 assert.equal(conflictEvent.json.error.code,'LPS_TERMINAL_CONFLICT');

 // 6. Execute controlled PowerShell cmdlet via both direct powershell.exe and execution_kind='powershell_cmdlet'.
 const psDirectRequest={op:'task.enqueue',device_id:deviceId,operation_id:'win-query-process',command_id:'ps_direct',command_revision:1,
  executable:'powershell.exe',argv:['-NoProfile','-NonInteractive','-Command','Get-Process'],timeout_sec:30};
 const deniedDirect=await api(origin,psDirectRequest);assert.equal(deniedDirect.json.error.code,'LPS_PERMISSION_REQUIRED');
 const approvalDirect=await api(origin,{...psDirectRequest,op:'authority.approve'});assert.equal(approvalDirect.status,200,JSON.stringify(approvalDirect.json));
 const psDirect=await api(origin,psDirectRequest);assert.equal(psDirect.status,200,JSON.stringify(psDirect.json));
 const psDirectDone=await waitForTask(origin,psDirect.json.output.task_id,['COMPLETED','FAILED','EXPIRED','CANCELLED']);
 assert.equal(psDirectDone.state,'COMPLETED',JSON.stringify(psDirectDone));
 assert.equal(psDirectDone.exit_code,0);
 assert.ok(psDirectDone.stdout.trim().length>0);

 const psPlan=resolveLpsExecutionPlan({
  id:'ps_cmdlet_proc',revision:1,executable:'Get-Process',execution_kind:'powershell_cmdlet',fixed_args:[],arg_schema:{},
 },{});
 const psKindEnq=await api(origin,{
  op:'task.enqueue',device_id:deviceId,command_id:psPlan.command_id,command_revision:psPlan.command_revision,
  execution_kind:psPlan.execution_kind,executable:psPlan.executable,argv:[...psPlan.argv],timeout_sec:30,
 });
 const psKindDone=await waitForTask(origin,psKindEnq.json.output.task_id,['COMPLETED','FAILED','EXPIRED','CANCELLED']);
 assert.equal(psKindDone.state,'COMPLETED',JSON.stringify(psKindDone));
 assert.equal(psKindDone.exit_code,0);
 assert.ok(psKindDone.stdout.trim().length>0);

 // 7. Verify missing executable, unwrapped PowerShell alias, and unwrapped cmdlet error classifications.
 const missingEnq=await api(origin,{op:'task.enqueue',device_id:deviceId,command_id:'missing_exe',command_revision:1,executable:'definitely_missing_lps_exe_xyz',argv:[],timeout_sec:30});
 const missingDone=await waitForTask(origin,missingEnq.json.output.task_id,['COMPLETED','FAILED','EXPIRED','CANCELLED']);
 assert.equal(missingDone.state,'FAILED');
 assert.equal(missingDone.error_code,'LPS_EXECUTABLE_NOT_FOUND',JSON.stringify(missingDone));

 const aliasEnq=await api(origin,{op:'task.enqueue',device_id:deviceId,command_id:'unwrapped_alias',command_revision:1,executable:'gps',argv:[],timeout_sec:30});
 const aliasDone=await waitForTask(origin,aliasEnq.json.output.task_id,['COMPLETED','FAILED','EXPIRED','CANCELLED']);
 assert.equal(aliasDone.state,'FAILED');
 assert.equal(aliasDone.error_code,'LPS_ALIAS_REQUIRES_POWERSHELL',JSON.stringify(aliasDone));

 const cmdletEnq=await api(origin,{op:'task.enqueue',device_id:deviceId,command_id:'unwrapped_cmdlet',command_revision:1,executable:'Get-Process',argv:[],timeout_sec:30});
 const cmdletDone=await waitForTask(origin,cmdletEnq.json.output.task_id,['COMPLETED','FAILED','EXPIRED','CANCELLED']);
 assert.equal(cmdletDone.state,'FAILED');
 assert.equal(cmdletDone.error_code,'LPS_CMDLET_REQUIRES_POWERSHELL',JSON.stringify(cmdletDone));

 // 8. Execute failing command (non-zero exit code -> FAILED, never COMPLETED).
 const failEnq=await api(origin,{op:'task.enqueue',device_id:deviceId,command_id:'real_fail',command_revision:1,executable:process.execPath,argv:['-e','console.error("BOOM");process.exit(5)'],timeout_sec:30});
 const failDone=await waitForTask(origin,failEnq.json.output.task_id,['COMPLETED','FAILED','EXPIRED','CANCELLED']);
 assert.equal(failDone.state,'FAILED');
 assert.equal(failDone.exit_code,5);
 assert.ok(failDone.stderr.includes('BOOM'));

 // 9. Concurrent sessions: cancel slow task A while task B completes cleanly.
 const slowEnq=await api(origin,{op:'task.enqueue',device_id:deviceId,command_id:'slow_a',command_revision:1,executable:process.execPath,argv:['-e','setTimeout(()=>console.log("SLOW"),15000)'],timeout_sec:30});
 const fastEnq=await api(origin,{op:'task.enqueue',device_id:deviceId,command_id:'fast_b',command_revision:1,executable:process.execPath,argv:['-e','setTimeout(()=>console.log("SIBLING_OK"),2500)'],timeout_sec:30});
 await waitForTask(origin,slowEnq.json.output.task_id,['RUNNING','COMPLETED','FAILED'],15000);
 await api(origin,{op:'task.cancel',task_id:slowEnq.json.output.task_id});
 const fastDone=await waitForTask(origin,fastEnq.json.output.task_id,['COMPLETED','FAILED','CANCELLED'],20000);
 assert.equal(fastDone.state,'COMPLETED',JSON.stringify(fastDone));
 assert.ok(fastDone.stdout.includes('SIBLING_OK'));
 const slowAfter=await api(origin,{op:'task.poll',task_id:slowEnq.json.output.task_id});
 assert.equal(slowAfter.json.output.state,'CANCELLED');

 // Verify combined heartbeat+claim avoided separate /device/poll calls.
 assert.ok(heartbeatCalls>0,'Expected heartbeat calls');
 assert.equal(standalonePollCalls,0,`Expected 0 standalone /device/poll calls when combined heartbeat is active, got ${standalonePollCalls}`);

 // 10. Confirm state file holds NO tokens.
 const statePath=path.join(process.env.LOCALAPPDATA||'','ClusterNewO2','lps-state.json');
 const stateText=fs.readFileSync(statePath,'utf8');
 assert.ok(!stateText.includes(shownToken));
 assert.ok(!stateText.includes(pairing.bootstrap_token));
 console.log('LPS_WINDOWS_E2E_OK');
}finally{
 if(deviceId){
  await api(origin,{op:'device.unbind',device_id:deviceId}).catch(()=>{});
  await new Promise(r=>setTimeout(r,2000));
 }
 server.closeAllConnections?.();
 server.close();
 fs.rmSync(tempDir,{recursive:true,force:true});
}
