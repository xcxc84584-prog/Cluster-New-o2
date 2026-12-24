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
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {lpsRoute} from '../backend/src/lps-api.mjs';
import {digest,SESSION} from '../backend/src/google-oauth.mjs';
import {memoryLps} from './fixtures/lps-memory.mjs';
import {generateLpsSetupCmd,launcherFilename} from '../modules/lps/launcher.mjs';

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
const env={O2_FLOW_KEY:'windows-e2e-lps-flow-key-at-least-32-bytes'};
const actorId='aaaaaaaa-1111-4111-8111-111111111111';
const sessionTok='W'.repeat(43);
const cookie=`${SESSION}=${sessionTok}`;
const sessions=new Map([[await digest(sessionTok),{id:actorId,kind:'google'}]]);
const mem=memoryLps();
const db={lps:mem,session:async d=>sessions.get(d)||null,recordSystemEvent:async()=>true};

const server=http.createServer(async(req,res)=>{
 try{
  const origin=`http://127.0.0.1:${server.address().port}`;
  const fullUrl=origin+req.url;
  if(req.method==='GET'&&req.url==='/assets/lps/runtime.ps1'){
   res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'});
   res.end(runtimeBytes);
   return;
  }
  const chunks=[];
  for await(const c of req)chunks.push(c);
  const body=Buffer.concat(chunks);
  const headers={};
  for(const [k,v] of Object.entries(req.headers)){
   if(typeof v==='string')headers[k]=v;
  }
  const webReq=new Request(fullUrl,{method:req.method,headers,body:body.length?body:undefined});
  const webRes=await lpsRoute(webReq,env,db);
  res.writeHead(webRes.status,Object.fromEntries(webRes.headers.entries()));
  res.end(Buffer.from(await webRes.arrayBuffer()));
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

 // Confirm handoff file deleted immediately by CMD.
 const readyFile=path.join(process.env.LOCALAPPDATA||'','ClusterNewO2',`pair-ready-${pairing.pairing_id}.json`);
 assert.equal(fs.existsSync(readyFile),false,'Handoff file must be deleted');

 // 3. Verify PENDING_BIND isolation (background runtime survives after CMD closed).
 const beforeList=await api(origin,{op:'device.list'});
 assert.equal(beforeList.json.output.length,1);
 assert.equal(beforeList.json.output[0].status,'PENDING_BIND');
 deviceId=beforeList.json.output[0].device_id;

 const blocked=await api(origin,{op:'task.enqueue',device_id:deviceId,command_id:'pre_bind',executable:process.execPath,argv:['-v']});
 assert.equal(blocked.status,409);
 assert.equal(blocked.json.error.code,'LPS_DEVICE_NOT_BOUND');

 // 4. Wrong token rejected; correct Port+Token binds to ONLINE.
 const wrong=await api(origin,{op:'pairing.complete',pairing_id:pairing.pairing_id,pairing_token:'lps_bind_'+'0'.repeat(48),local_port:shownPort});
 assert.equal(wrong.status,401);
 const bound=await api(origin,{op:'pairing.complete',pairing_id:pairing.pairing_id,pairing_token:shownToken,local_port:shownPort});
 assert.equal(bound.status,200);
 assert.equal(bound.json.output.status,'ONLINE');

 // 5. Execute REAL command (success + exact stdout + duration_ms).
 const marker=`WIN_E2E_OK_${Date.now()}`;
 const okEnq=await api(origin,{op:'task.enqueue',device_id:deviceId,command_id:'real_echo',executable:process.execPath,argv:['-e',`console.log('${marker}')`],timeout_sec:30});
 assert.equal(okEnq.status,200);
 const okDone=await waitForTask(origin,okEnq.json.output.task_id,['COMPLETED','FAILED','EXPIRED','CANCELLED']);
 assert.equal(okDone.state,'COMPLETED',JSON.stringify(okDone));
 assert.equal(okDone.exit_code,0);
 assert.ok(okDone.stdout.includes(marker));
 assert.ok(Number.isFinite(okDone.duration_ms));

 // 6. Execute failing command (non-zero exit code -> FAILED, never COMPLETED).
 const failEnq=await api(origin,{op:'task.enqueue',device_id:deviceId,command_id:'real_fail',executable:process.execPath,argv:['-e','console.error("BOOM");process.exit(5)'],timeout_sec:30});
 const failDone=await waitForTask(origin,failEnq.json.output.task_id,['COMPLETED','FAILED','EXPIRED','CANCELLED']);
 assert.equal(failDone.state,'FAILED');
 assert.equal(failDone.exit_code,5);
 assert.ok(failDone.stderr.includes('BOOM'));

 // 7. Concurrent sessions: cancel slow task A while task B completes cleanly.
 const slowEnq=await api(origin,{op:'task.enqueue',device_id:deviceId,command_id:'slow_a',executable:process.execPath,argv:['-e','setTimeout(()=>console.log("SLOW"),15000)'],timeout_sec:30});
 const fastEnq=await api(origin,{op:'task.enqueue',device_id:deviceId,command_id:'fast_b',executable:process.execPath,argv:['-e','setTimeout(()=>console.log("SIBLING_OK"),2500)'],timeout_sec:30});
 await waitForTask(origin,slowEnq.json.output.task_id,['RUNNING','COMPLETED','FAILED'],15000);
 await api(origin,{op:'task.cancel',task_id:slowEnq.json.output.task_id});
 const fastDone=await waitForTask(origin,fastEnq.json.output.task_id,['COMPLETED','FAILED','CANCELLED'],20000);
 assert.equal(fastDone.state,'COMPLETED',JSON.stringify(fastDone));
 assert.ok(fastDone.stdout.includes('SIBLING_OK'));
 const slowAfter=await api(origin,{op:'task.poll',task_id:slowEnq.json.output.task_id});
 assert.equal(slowAfter.json.output.state,'CANCELLED');

 // 8. Confirm state file holds NO tokens.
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
