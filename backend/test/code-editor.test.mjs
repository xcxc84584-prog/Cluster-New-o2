import assert from 'node:assert/strict';
import test from 'node:test';
import {EditorState} from '@codemirror/state';
import {history, isolateHistory, redo, undo} from '@codemirror/commands';
import {javascriptLanguage} from '@codemirror/lang-javascript';
import {pythonLanguage} from '@codemirror/lang-python';
import {cppLanguage} from '@codemirror/lang-cpp';
import {jsonLanguage} from '@codemirror/lang-json';
import {htmlLanguage} from '@codemirror/lang-html';
import {cssLanguage} from '@codemirror/lang-css';
import {CODE_EDITOR_POLICY,STORAGE_POLICY} from '../../modules/core/ai-main-core.mjs';
import {
 classifyCodeEditorFile,
 computeMinimalUtf8Patch,
 decodeEditorBytes,
 encodeEditorText,
 extractFallbackOutline,
 extractOutlineFromSyntaxTree,
 resolveEditorLanguage,
 searchDocumentText,
 utf16ToUtf8Offset,
 utf8ToUtf16Offset,
} from '../../modules/code-editor/core.mjs';
import {
 createArtifactTextIoAdapter,
 createBoundedPagedReader,
 createDocumentSession,
 createMountedFileIoAdapter,
} from '../../modules/code-editor/session.mjs';
import {textWindow} from '../../modules/chat/text-viewer.mjs';
import {createArtifactCli} from '../../modules/artifact/cli.mjs';
import {createTextSettlement,renewLeaseLightweight} from '../../modules/artifact/text-collab.mjs';
import {sha256Hex} from '../../modules/artifact/text-engine.mjs';

const enc=new TextEncoder();
const dec=new TextDecoder();

test('PRD-05: file classification matrix across code, markdown, binary MIME, unknown, and size tiers',()=>{
 for(const name of ['app.js','mod.mjs','types.ts','ui.tsx','main.py','core.cpp','api.h','data.json','index.html','style.css','notes.txt','run.sh']){
  const r=classifyCodeEditorFile({name,size:128,type:''});
  assert.equal(r.route,'CODE_EDITOR',name);
  assert.equal(r.tier,'DIRECT',name);
  assert.equal(r.editable,true,name);
 }
 // Controlled tier (> 64 KiB, <= 2 MiB)
 const mid=classifyCodeEditorFile({name:'big.js',size:CODE_EDITOR_POLICY.directEditableMaxBytes+1,type:'text/javascript'});
 assert.equal(mid.route,'CODE_EDITOR');
 assert.equal(mid.tier,'CONTROLLED');
 assert.equal(mid.editable,true);
 // Large paged read-only (> 2 MiB, <= 20 MiB)
 const big=classifyCodeEditorFile({name:'huge.log',size:CODE_EDITOR_POLICY.maxEditableBytes+1,type:'text/plain'});
 assert.equal(big.route,'TEXT_VIEWER_PAGED');
 assert.equal(big.tier,'LARGE_PAGED_READONLY');
 assert.equal(big.editable,false);
 // Oversize (> 20 MiB)
 const huge=classifyCodeEditorFile({name:'too_big.txt',size:STORAGE_POLICY.attachmentUploadBytes+1,type:'text/plain'});
 assert.equal(huge.route,'REJECT');
 assert.equal(huge.errorCode,'ARTIFACT_TOO_LARGE');
 // Markdown stays owned by Markdown Viewer unless explicitly allowed
 const md=classifyCodeEditorFile({name:'README.md',size:200,type:'text/markdown'});
 assert.equal(md.route,'MARKDOWN_VIEWER');
 const mdAllowed=classifyCodeEditorFile({name:'README.md',size:200,type:'text/markdown'},{allowMarkdown:true});
 assert.equal(mdAllowed.route,'CODE_EDITOR');
 // Unknown / no extension / binary MIME / negative size
 assert.equal(classifyCodeEditorFile({name:'Makefile',size:100,type:''}).route,'UNSUPPORTED');
 assert.equal(classifyCodeEditorFile({name:'bin.exe',size:100,type:''}).route,'UNSUPPORTED');
 assert.equal(classifyCodeEditorFile({name:'fake.js',size:100,type:'application/pdf'}).route,'REJECT');
 assert.equal(classifyCodeEditorFile({name:'img.txt',size:100,type:'image/png'}).route,'REJECT');
 assert.equal(classifyCodeEditorFile({name:'neg.txt',size:-1,type:'text/plain'}).route,'REJECT');
 // MIME fallback when extensionless lookup calls resolveEditorLanguage directly
 assert.equal(resolveEditorLanguage('script','text/x-python').id,'python');
 assert.equal(resolveEditorLanguage('unknown.xyz','').id,'plain');
});

test('PRD-17: strict UTF-8 decoding, BOM/EOL preservation, UTF-16/UTF-8 offsets, and minimal patch',()=>{
 const original='\uFEFFline1 中文\r\nline2 😀 end\r\n';
 const bytes=enc.encode(original);
 const decoded=decodeEditorBytes(bytes);
 assert.equal(decoded.hasBom,true);
 assert.equal(decoded.eol,'\r\n');
 assert.equal(decoded.text,'line1 中文\nline2 😀 end\n');
 const reencoded=encodeEditorText(decoded.text,{eol:decoded.eol,hasBom:decoded.hasBom});
 assert.equal(reencoded.text,original);
 assert.equal(reencoded.sha256,decoded.sha256);

 // Invalid UTF-8 and NUL bytes rejected loudly
 assert.throws(()=>decodeEditorBytes(new Uint8Array([0xff,0xfe,0x41])),{code:'TEXT_INVALID_UTF8'});
 assert.throws(()=>decodeEditorBytes(new Uint8Array([0x61,0x00,0x62])),{code:'TEXT_INVALID_UTF8'});
 assert.throws(()=>encodeEditorText('ok\0bad'),{code:'TEXT_INVALID_UTF8'});

 // Offset conversion across CJK (3B, 1 UTF-16 unit) and emoji (4B, 2 UTF-16 units)
 const mix='A中😀B';
 assert.equal(utf16ToUtf8Offset(mix,0),0);
 assert.equal(utf16ToUtf8Offset(mix,1),1);
 assert.equal(utf16ToUtf8Offset(mix,2),4);
 assert.equal(utf16ToUtf8Offset(mix,4),8);
 assert.equal(utf16ToUtf8Offset(mix,5),9);
 assert.equal(utf8ToUtf16Offset(mix,0),0);
 assert.equal(utf8ToUtf16Offset(mix,4),2);
 assert.equal(utf8ToUtf16Offset(mix,8),4);
 assert.throws(()=>utf16ToUtf8Offset(mix,3),{code:'TEXT_INVALID_UTF8'});
 assert.throws(()=>utf8ToUtf16Offset(mix,2),{code:'TEXT_INVALID_UTF8'});

 // Minimal patch preserves surrogate pairs and applies cleanly to raw UTF-8 bytes
 const patch=computeMinimalUtf8Patch('hello 😀 world','hello 🚀 world');
 assert.ok(patch);
 const oldB=enc.encode('hello 😀 world');
 const patched=new Uint8Array(oldB.length-patch.deleteLength+patch.insertBytes.length);
 patched.set(oldB.subarray(0,patch.offset),0);
 patched.set(patch.insertBytes,patch.offset);
 patched.set(oldB.subarray(patch.offset+patch.deleteLength),patch.offset+patch.insertBytes.length);
 assert.equal(dec.decode(patched),'hello 🚀 world');
 assert.equal(computeMinimalUtf8Patch('same','same'),null);
});

test('PRD-07/08: CodeMirror 6 single-state incremental transactions and undo/redo',()=>{
 let state=EditorState.create({doc:'const a = 1;\n',extensions:[history()]});
 state=state.update({changes:{from:10,to:11,insert:'42'}}).state;
 assert.equal(state.doc.toString(),'const a = 42;\n');
 state=state.update({changes:{from:state.doc.length,insert:'const b = 2;\n'},annotations:isolateHistory.of('full')}).state;
 assert.equal(state.doc.lines,3);
 const target={state,dispatch:tr=>{state=tr.state;target.state=state;}};
 assert.equal(undo(target),true);
 assert.equal(state.doc.toString(),'const a = 42;\n');
 assert.equal(undo(target),true);
 assert.equal(state.doc.toString(),'const a = 1;\n');
 assert.equal(redo(target),true);
 assert.equal(state.doc.toString(),'const a = 42;\n');
});

test('PRD-09/15: Lezer syntaxTree outline extraction across languages + malformed syntax non-crash',()=>{
 const js=`export class Engine {\n  start() { return 1; }\n}\nexport function boot() {}\nconst helper = () => 2;\n`;
 const jsTree=javascriptLanguage.parser.parse(js);
 const jsOutline=extractOutlineFromSyntaxTree(jsTree,js,'javascript');
 assert.ok(jsOutline.some(n=>n.name.includes('Engine')),JSON.stringify(jsOutline));
 assert.ok(jsOutline.some(n=>n.name.includes('boot')),JSON.stringify(jsOutline));
 assert.ok(jsOutline.some(n=>n.name.includes('helper')),JSON.stringify(jsOutline));

 const py=`class Worker:\n    def run(self):\n        return 1\ndef top():\n    pass\n`;
 const pyOutline=extractOutlineFromSyntaxTree(pythonLanguage.parser.parse(py),py,'python');
 assert.ok(pyOutline.length>=2,JSON.stringify(pyOutline));

 const cpp=`struct Vec { int x; };\nint add(int a, int b) { return a + b; }\n`;
 const cppOutline=extractOutlineFromSyntaxTree(cppLanguage.parser.parse(cpp),cpp,'cpp');
 assert.ok(cppOutline.length>=1,JSON.stringify(cppOutline));

 const jsJson=`{"alpha": 1, "beta": {"nested": 2}}`;
 const jsonOutline=extractOutlineFromSyntaxTree(jsonLanguage.parser.parse(jsJson),jsJson,'json');
 assert.ok(jsonOutline.some(n=>n.name==='alpha')&&jsonOutline.some(n=>n.name==='beta'),JSON.stringify(jsonOutline));

 const htmlDoc=`<section id="hero"><h1>Hello</h1></section><script>alert(1)</script>`;
 const htmlOutline=extractOutlineFromSyntaxTree(htmlLanguage.parser.parse(htmlDoc),htmlDoc,'html');
 assert.ok(htmlOutline.length>=1,JSON.stringify(htmlOutline));

 const cssDoc=`.card { color: red; }\n@media (max-width: 600px) { .card { color: blue; } }`;
 const cssOutline=extractOutlineFromSyntaxTree(cssLanguage.parser.parse(cssDoc),cssDoc,'css');
 assert.ok(cssOutline.length>=1,JSON.stringify(cssOutline));

 // Malformed code never throws during parse or outline extraction
 const broken='function ((( {{ class => "unterminated\n<script>xss()</script>';
 const brokenOutline=extractOutlineFromSyntaxTree(javascriptLanguage.parser.parse(broken),broken,'javascript');
 assert.ok(Array.isArray(brokenOutline));

 // Fallback outline for shell / toml / yaml
 assert.equal(extractFallbackOutline('build() {\n  echo ok\n}\n','shell')[0]?.name,'build');
 assert.equal(extractFallbackOutline('[server]\nport = 8080\n','toml')[0]?.name,'server');
 assert.equal(extractFallbackOutline('database:\n  host: local\n','yaml')[0]?.name,'database');
});

test('PRD-14: bounded literal search handles metacharacters, CJK, case-folding, and cap',()=>{
 const sample='foo(bar)[0] 中文\nFOO(BAR)[0]\n中文\n';
 const hit=searchDocumentText(sample,'foo(bar)[0]');
 assert.equal(hit.count,2);
 assert.equal(hit.matches[0].line,1);
 assert.equal(hit.matches[1].line,2);
 assert.equal(searchDocumentText(sample,'中文').count,2);
 assert.equal(searchDocumentText(sample,'missing').count,0);
 const many='x '.repeat(1200);
 const capped=searchDocumentText(many,'x',{maxMatches:100});
 assert.equal(capped.count,100);
 assert.equal(capped.truncated,true);
});

test('PRD-18/19/26/29: DocumentSession + Artifact Text CLI save, patch, JSON failure, CAS conflict, reload, Collab fence, and log redaction',async()=>{
 let dbState=null;
 const events=[];
 const store={load:async()=>structuredClone(dbState),save:async next=>{dbState=structuredClone(next);}};
 const exportsList=[];
 const cli=createArtifactCli({
  actorId:'actorA',roomId:'room1',store,authorize:async()=>true,audit:e=>events.push(e),
  exportAttachment:async rec=>exportsList.push(rec),
 });
 const run=(command,content)=>cli.run({source:'web',command,content,taskId:'t1',callId:'c-'+crypto.randomUUID()});

 // Create a > 64 KiB text artifact so save uses incremental CoW patch path.
 const created=await run('artifact text create --name big.js');
 const id=created.artifact_id;
 const base='// line\n'.repeat(9000)+'export const val = 1;\n';
 const wrote=await run(`artifact text write --id ${id} --content-ref content_inline`,base);
 const guard=` --if-revision ${wrote.artifact.draft_revision}`;
 await run(`artifact text validate --id ${id}${guard}`);
 const committed=await run(`artifact text commit --id ${id}${guard}`);
 let currentBytes=enc.encode(base);
 let currentVer=committed.version;

 const io=createArtifactTextIoAdapter({
  runCommand:async(cmd,content)=>run(cmd,content),
  readFileBytes:async f=>({file:f,bytes:currentBytes,version:currentVer}),
  reloadFile:async f=>({file:{...f,artifactVersion:currentVer,size:currentBytes.byteLength},bytes:currentBytes,version:currentVer}),
  downloadFile:async()=>{},
 });
 const sessionLogs=[];
 const session=createDocumentSession({io,actorId:'actorA',audit:e=>sessionLogs.push(e)});
 const opened=await session.open({name:'big.js',size:currentBytes.byteLength,artifactId:id,artifactVersion:currentVer},{editable:true});
 assert.equal(opened.session.state,'READY');
 assert.equal(opened.session.readonly,false);

 // Edit small slice -> adapter chooses PATCH mode automatically.
 const nextText=base.replace('val = 1','val = 999');
 session.markDirty(true);
 const saved=await session.save(()=>nextText);
 assert.equal(saved.saved,true);
 assert.equal(saved.result.mode,'PATCH');
 assert.equal(session.getState().dirty,false);
 assert.equal(session.getState().savedVersion,2);
 currentBytes=enc.encode(nextText);
 currentVer=2;

 // Simulate remote concurrent update -> CAS conflict must preserve local draft!
 const remoteText=nextText.replace('val = 999','val = 777');
 const remoteInspect=await run(`artifact text inspect --id ${id}`);
 const rWrite=await run(`artifact text write --id ${id} --if-version 2 --content-ref content_inline`,remoteText);
 await run(`artifact text validate --id ${id} --if-revision ${rWrite.artifact.draft_revision}`);
 await run(`artifact text commit --id ${id} --if-revision ${rWrite.artifact.draft_revision}`);
 currentBytes=enc.encode(remoteText);
 currentVer=3;

 session.markDirty(true);
 await assert.rejects(()=>session.save(()=>nextText.replace('val = 999','val = 123')),{code:'ARTIFACT_VERSION_CONFLICT'});
 assert.equal(session.getState().state,'CONFLICT');
 assert.equal(session.getState().dirty,true);
 assert.ok(session.getState().conflictInfo);

 // Reload recovers cleanly to authoritative version 3.
 const reloaded=await session.reload();
 assert.equal(reloaded.text,remoteText);
 assert.equal(reloaded.session.state,'READY');
 assert.equal(reloaded.session.dirty,false);
 assert.equal(reloaded.session.savedVersion,3);

 // Ensure structured logs never leaked document contents.
 const serializedLogs=JSON.stringify([...events,...sessionLogs]);
 assert.ok(!serializedLogs.includes('val = 777'));
 assert.ok(!serializedLogs.includes('val = 123'));
 assert.ok(remoteInspect.artifact.id===id);

 // Collab lease/fence rejection on expired/stale lease
 const now=100000;
 const badLease={agentId:'a1',fence:1,expiresAt:now-1,revoked:false};
 const collabIo=createArtifactTextIoAdapter({
  runCommand:async()=>({status:'SUCCESS'}),
  readFileBytes:async f=>({file:f,bytes:enc.encode('x'),version:1}),
  collab:{lease:badLease,currentFence:1,baseRevision:0,now:()=>now},
 });
 const cs=createDocumentSession({io:collabIo,actorId:'actorA'});
 await cs.open({name:'c.js',size:1,artifactId:id,artifactVersion:1},{editable:true});
 cs.markDirty(true);
 await assert.rejects(()=>cs.save(()=>'y'),{code:'COLLAB_LEASE_EXPIRED'});
 const liveLease=renewLeaseLightweight({agentId:'a1',fence:2,expiresAt:now+30000,revoked:false},{ttlMs:60000,now});
 assert.ok(createTextSettlement({artifactId:id,baseRevision:0,agentId:'a1',fence:liveLease.fence,offset:0,deleteLength:0,insertRef:'ref_1',insertLength:1,now}));
});

test('PRD-18: JSON validation failure preserves dirty draft without committing',async()=>{
 let dbState=null;
 const store={load:async()=>structuredClone(dbState),save:async next=>{dbState=structuredClone(next);}};
 const cli=createArtifactCli({actorId:'a',roomId:'r',store,authorize:async()=>true,audit:async()=>true});
 const run=(cmd,content)=>cli.run({source:'web',command:cmd,content,taskId:'t',callId:'c-'+crypto.randomUUID()});
 const io=createArtifactTextIoAdapter({
  runCommand:(cmd,c)=>run(cmd,c),
  readFileBytes:async f=>({file:f,bytes:enc.encode('{"ok":true}'),version:0}),
 });
 const session=createDocumentSession({io,actorId:'a'});
 await session.open({name:'cfg.json',size:11,type:'application/json'},{editable:true});
 session.markDirty(true);
 await assert.rejects(()=>session.save(()=>'{invalid'),{code:'TEXT_INVALID_JSON'});
 assert.equal(session.getState().dirty,true);
});

test('PRD-21..24: Mounted file adapter enforces distinct path identity, RWXDA, handle swap, external change, Stream routing, and non-atomic close UNKNOWN_OUTCOME',async()=>{
 function makeMemFile(name,content,{failClose=false}={}){
  let data=enc.encode(content),mtime=100;
  return {
   kind:'file',name,
   async getFile(){return new File([data],name,{type:'text/plain',lastModified:mtime});},
   async isSameEntry(other){return other===this;},
   async createWritable(){
    let next=null;
    return {
     async write(bytes){next=new Uint8Array(bytes);},
     async close(){if(failClose)throw Error('disk full');data=next;mtime++;},
     async abort(){next=null;},
    };
   },
   mutate(nextContent){data=enc.encode(nextContent);mtime++;},
   raw:()=>dec.decode(data),
  };
 }
 const fileA=makeMemFile('index.js','// dir A');
 const fileB=makeMemFile('index.js','// dir B');
 const fileSwap=makeMemFile('index.js','// swapped');
 const fileUncertain=makeMemFile('bad.js','// ok',{failClose:true});
 let activeA=fileA;
 const rootDir={
  kind:'directory',
  queryPermission:async({mode})=>mode==='read'||mode==='readwrite'?permState:'denied',
  async getDirectoryHandle(name){
   if(name==='dirA')return {kind:'directory',getFileHandle:async()=>activeA};
   if(name==='dirB')return {kind:'directory',getFileHandle:async()=>fileB};
   throw Object.assign(Error('missing'),{name:'NotFoundError'});
  },
  async getFileHandle(name){if(name==='bad.js')return fileUncertain;throw Error('missing');},
 };
 let permState='granted';
 let policyMap=new Map();
 const mounts={capability:async()=>({handle:rootDir,revision:'rev-1',kind:'directory'})};
 const permissions={get:async id=>policyMap.get(id)||{R:'-',W:'-',X:'-',D:'-'}};

 const ioA=createMountedFileIoAdapter({mountRootId:'root1',relativePath:['dirA','index.js'],mounts,permissions});
 const ioB=createMountedFileIoAdapter({mountRootId:'root1',relativePath:['dirB','index.js'],mounts,permissions});
 assert.notEqual(ioA.resourceId,ioB.resourceId);

 // The read-only Viewer receives metadata and ranges, with one QUERY
 // approval per open. Revision, native permission and identity stay live.
 const previewIo=createMountedFileIoAdapter({
  mountRootId:'root1',relativePath:['dirA','index.js'],mounts,permissions,
  approve:async()=>{promptCount++;return true;},
 });
 let promptCount=0;
 policyMap.set(ioA.resourceId,{R:'Q',W:'-',X:'-',D:'-'});
 const preview=await previewIo.openPreview();
 assert.deepEqual(preview.file,{name:'index.js',size:8,type:'text/plain'});
 assert.equal(dec.decode(await preview.read(3,8)),'dir A');
 assert.equal(dec.decode(await preview.read(0,2)),'//');
 assert.equal(promptCount,1);
 permState='denied';
 await assert.rejects(preview.read(0,1),/BROWSER_PERMISSION_REQUIRED/);
 permState='granted';
 activeA=fileSwap;
 await assert.rejects(preview.read(0,1),/MOUNT_CHANGED/);
 activeA=fileA;
 policyMap.delete(ioA.resourceId);
 await assert.rejects(preview.download(),/RWXD_DENIED/);

 // Default deny
 await assert.rejects(()=>ioA.read({name:'index.js'}),{code:'RWXD_DENIED'});

 // Read-only when W='-'
 policyMap.set(ioA.resourceId,{R:'A',W:'-',X:'-',D:'-'});
 const sessA=createDocumentSession({io:ioA,actorId:'u1'});
 const openA=await sessA.open({name:'index.js',size:8},{editable:true});
 assert.equal(openA.session.readonly,true);
 assert.equal(openA.session.readonlyReason,'RWXD_READ_ONLY');

 // Grant W='A', edit and save cleanly
 policyMap.set(ioA.resourceId,{R:'A',W:'A',X:'-',D:'-'});
 await sessA.open({name:'index.js',size:8},{editable:true});
 sessA.markDirty(true);
 await sessA.save(()=>'// updated A');
 assert.equal(fileA.raw(),'// updated A');

 // External modification -> conflict
 fileA.mutate('// external edit');
 sessA.markDirty(true);
 await assert.rejects(()=>sessA.save(()=>'// stale edit'),{code:'STREAM_VERSION_CONFLICT'});
 assert.equal(fileA.raw(),'// external edit');

 // Handle identity swap -> CONFLICT
 activeA=fileSwap;
 sessA.markDirty(true);
 await assert.rejects(()=>sessA.save(()=>'// swapped'),{code:'CONFLICT'});
 activeA=fileA;

 // Revoked permission reflected on reverifyAccess
 policyMap.set(ioA.resourceId,{R:'A',W:'-',X:'-',D:'-'});
 const rechecked=await sessA.reverifyAccess();
 assert.equal(rechecked.readonly,true);

 // Non-atomic close failure -> UNKNOWN_OUTCOME
 let streamCalled=false;
 const ioU=createMountedFileIoAdapter({mountRootId:'root1',relativePath:['bad.js'],mounts,permissions,directLimitBytes:4,streamTransfer:async()=>{streamCalled=true;return {revision:1};}});
 policyMap.set(ioU.resourceId,{R:'A',W:'A',X:'-',D:'-'});
 const sessU=createDocumentSession({io:ioU,actorId:'u1'});
 await sessU.open({name:'bad.js',size:5},{editable:true});
 sessU.markDirty(true);
 // Because directLimitBytes=4 and payload > 4, routes to STREAM
 await sessU.save(()=>'// stream!');
 assert.equal(streamCalled,true);

 const ioFailClose=createMountedFileIoAdapter({mountRootId:'root1',relativePath:['bad.js'],mounts,permissions});
 const sessFC=createDocumentSession({io:ioFailClose,actorId:'u1'});
 await sessFC.open({name:'bad.js',size:5},{editable:true});
 sessFC.markDirty(true);
 await assert.rejects(()=>sessFC.save(()=>'// fail close'),{code:'UNKNOWN_OUTCOME'});

 // AbortSignal cancels open cleanly
 const ac=new AbortController();ac.abort();
 await assert.rejects(()=>sessA.open({name:'index.js',size:8},{editable:true,signal:ac.signal}),{code:'CANCELLED'});
});

test('PRD-25/39: bounded LRU paged reader stays non-editable and textWindow preserves UTF-8 boundaries',async()=>{
 let reads=0;
 const payload=enc.encode('A'.repeat(65535)+'😀'+'B'.repeat(70000));
 const reader=createBoundedPagedReader({
  size:payload.byteLength,pageBytes:65536,maxPages:2,
  readRange:async(lo,hi)=>{reads++;return payload.subarray(lo,hi);},
 });
 assert.equal(reader.editable,false);
 assert.equal(reader.maxResidentBytes,131072);
 await reader.readPage(0);
 await reader.readPage(0); // hit
 assert.equal(reader.stats().hits,1);
 assert.equal(reader.stats().misses,1);
 await reader.readPage(1);
 await reader.readPage(2); // evicts page 0
 assert.equal(reader.stats().cachedPages,2);
 assert.equal(reads,3);
 await assert.rejects(()=>reader.readPage(99),{code:'ARTIFACT_INVALID_RANGE'});

 // Regression check on existing textWindow() in text-viewer.mjs
 const p0=await textWindow(async(lo,hi)=>payload.subarray(lo,hi),payload.byteLength,0);
 const p1=await textWindow(async(lo,hi)=>payload.subarray(lo,hi),payload.byteLength,1);
 assert.equal(p0.end,p1.begin);
 assert.ok(p0.text.endsWith('😀'));
 assert.equal(p1.text[0],'B');
});

test('PRD-27: epoch guard prevents stale open/save responses from clobbering newer document',async()=>{
 let releaseFirst;
 const io={
  read:async f=>{
   if(f.name==='first.js'){await new Promise(r=>releaseFirst=r);return {file:f,bytes:enc.encode('OLD'),editable:true};}
   return {file:f,bytes:enc.encode('NEW'),editable:true};
  },
 };
 const session=createDocumentSession({io,actorId:'u'});
 const p1=session.open({name:'first.js',size:3},{editable:false});
 const p2=await session.open({name:'second.js',size:3},{editable:false});
 assert.equal(p2.text,'NEW');
 releaseFirst();
 await assert.rejects(()=>p1,{code:'CANCELLED'});
 assert.equal(session.getState().file.name,'second.js');
});

// ======================== V1.1 Large-File & Bundle Repair Tests ========================
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {CODE_EDITOR_SOURCE_CAPABILITIES} from '../../modules/core/ai-main-core.mjs';
import {resolveSyntaxDegradation} from '../../modules/code-editor/core.mjs';
import {
 alignUtf8End,
 alignUtf8Start,
 createByteRangeReader,
 createMemoryStore,
 createSparseLineIndex,
} from '../../modules/code-editor/large-range.mjs';
import {
 checkCommitStorageBudget,
 commitLargeDocument,
 createEditJournal,
} from '../../modules/code-editor/edit-journal.mjs';
import {
 chooseAdaptiveWindowBytes,
 cmPosToRawByteOffset,
 createLargeDocumentController,
 rawByteOffsetToCmPos,
} from '../../modules/code-editor/large-controller.mjs';
import {createOpfsFileIoAdapter} from '../../modules/code-editor/session.mjs';
import {makeWorker} from '../src/index.mjs';

const REPO_ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');

function makeVirtualLargeFile(totalBytes,linePattern='export const row = "中文😀"; // line\r\n'){
 const pat=enc.encode(linePattern);
 const patLen=pat.byteLength;
 const readRange=async(offset,length)=>{
  const lo=Math.max(0,Math.min(totalBytes,offset));
  const hi=Math.max(lo,Math.min(totalBytes,lo+Math.max(0,length)));
  const out=new Uint8Array(hi-lo);
  let p=0;
  while(p<out.length){
   const g=lo+p;
   const srcOff=g%patLen;
   const take=Math.min(out.length-p,patLen-srcOff);
   out.set(pat.subarray(srcOff,srcOff+take),p);
   p+=take;
  }
  return out;
 };
 return {totalBytes,pat,readRange};
}

test('V1.1 PR-01/08/10: source capability matrix and 20/100/500/1000 MB routing without enlarging chat/artifact caps',()=>{
 // Chat & artifact ceilings MUST stay unchanged.
 assert.equal(STORAGE_POLICY.attachmentUploadBytes,20*1024*1024);
 assert.equal(STORAGE_POLICY.artifactFileBytes,16*1024*1024);
 assert.equal(CODE_EDITOR_POLICY.maxEditableBytes,2*1024*1024);
 assert.equal(CODE_EDITOR_POLICY.largeFileMaxBytes,1000000000);
 assert.equal(CODE_EDITOR_SOURCE_CAPABILITIES['chat-artifact'].maxWindowedEditBytes,0);
 assert.equal(CODE_EDITOR_SOURCE_CAPABILITIES['artifact-cli'].maxWindowedEditBytes,0);
 assert.equal(CODE_EDITOR_SOURCE_CAPABILITIES['mount'].maxWindowedEditBytes,1000000000);
 assert.equal(CODE_EDITOR_SOURCE_CAPABILITIES['opfs'].maxWindowedEditBytes,1000000000);

 // Chat still paginates >2 MiB and rejects >20 MiB with import fallback flag.
 const chatBig=classifyCodeEditorFile({name:'a.js',size:25000000},{source:'chat-artifact'});
 assert.equal(chatBig.route,'REJECT');
 assert.equal(chatBig.canSaveAsLocal,true);
 assert.equal(chatBig.fallbackAction,'IMPORT_TO_LOCAL_WORKSPACE');

 // Mount / OPFS decimal MB routing (MB = 1,000,000 B).
 assert.equal(classifyCodeEditorFile({name:'s.js',size:1500000},{source:'mount'}).mode,'SMALL');
 assert.equal(classifyCodeEditorFile({name:'m20.js',size:20000000},{source:'mount'}).tier,'WINDOWED_2_20MB');
 assert.equal(classifyCodeEditorFile({name:'m100.js',size:100000000},{source:'mount'}).tier,'WINDOWED_20_100MB');
 const t500=classifyCodeEditorFile({name:'m500.js',size:500000000},{source:'opfs'});
 assert.equal(t500.tier,'WINDOWED_100_500MB');
 assert.equal(t500.persistentIndex,true);
 const t1000=classifyCodeEditorFile({name:'m1000.js',size:1000000000},{source:'opfs'});
 assert.equal(t1000.tier,'WINDOWED_500_1000MB');
 assert.equal(t1000.boundedWorkingSet,true);
 assert.equal(classifyCodeEditorFile({name:'over.js',size:1000000001},{source:'opfs'}).errorCode,'CODE_EDITOR_FILE_TOO_LARGE');

 // Local import is read-only windowed with save-as fallback.
 const li=classifyCodeEditorFile({name:'ro.js',size:50000000},{source:'local-import'});
 assert.equal(li.mode,'WINDOWED');
 assert.equal(li.editable,false);
 assert.equal(li.canSaveAsLocal,true);

 // Syntax degradation tiers (PR-10).
 assert.equal(resolveSyntaxDegradation({sizeBytes:1000,languageId:'javascript'}).mode,'FULL');
 assert.equal(resolveSyntaxDegradation({sizeBytes:50000000,languageId:'javascript'}).mode,'WINDOW_PARTIAL');
 assert.equal(resolveSyntaxDegradation({sizeBytes:200000000,languageId:'html'}).mode,'LINE_TOKEN');
 assert.equal(resolveSyntaxDegradation({sizeBytes:700000000,languageId:'javascript'}).mode,'PLAIN');
 assert.equal(resolveSyntaxDegradation({sizeBytes:100000,languageId:'javascript',maxLineLength:20000}).mode,'PLAIN');
});

test('V1.1 PR-03/04: UTF-8 boundary safety, BOM, cross-chunk CRLF, ultra-long line, NUL rejection, and sparse line index resume/invalidation',async()=>{
 const sampleStr='\uFEFFline1 中文\r\nline2 😀\r\nno-trailing-lf';
 const sampleBytes=enc.encode(sampleStr);
 assert.equal(alignUtf8Start(sampleBytes,9),9);
 assert.equal(alignUtf8Start(sampleBytes,10),12);
 const emojiOff=sampleBytes.indexOf(0xF0);
 assert.equal(alignUtf8Start(sampleBytes,emojiOff+1),emojiOff+4);
 assert.equal(alignUtf8End(sampleBytes,emojiOff+2),emojiOff);

 const reader=createByteRangeReader({
  size:sampleBytes.byteLength,
  readRange:async(o,l)=>sampleBytes.subarray(o,o+l),
  chunkBytes:8, // Force cross-chunk UTF-8 and CRLF splits!
  lineAlignMaxBytes:64,
 });
 const probe=await reader.probe();
 assert.equal(probe.hasBom,true);
 assert.equal(probe.bomBytes,3);
 assert.equal(probe.eol,'\r\n');
 assert.equal(probe.hasTrailingNewline,false);

 const win=await reader.readAlignedWindow(emojiOff+1,12);
 assert.ok(win.text.includes('😀'));
 assert.equal(cmPosToRawByteOffset(sampleStr.slice(1),rawByteOffsetToCmPos(sampleStr.slice(1),6)),6);
 assert.equal(rawByteOffsetToCmPos(sampleStr.slice(1),7),6);

 // CRLF raw byte offset mapping roundtrip (CM6 treats CRLF as 1 unit).
 const crlfRaw='a中\r\nb😀\r\nc';
 assert.equal(cmPosToRawByteOffset(crlfRaw,2),4); // 'a' (1) + '中' (3)
 assert.equal(cmPosToRawByteOffset(crlfRaw,3),6); // + '\r\n' (2)
 assert.equal(rawByteOffsetToCmPos(crlfRaw,6),3);

 // Ultra-long line clamps cleanly without OOM or invalid UTF-8.
 const longBytes=enc.encode('中'.repeat(500));
 const longReader=createByteRangeReader({size:longBytes.byteLength,readRange:async(o,l)=>longBytes.subarray(o,o+l),lineAlignMaxBytes:32});
 const longWin=await longReader.readAlignedWindow(100,128);
 assert.equal(longWin.longLineClamped,true);
 assert.ok(longWin.text.length>0);

 // NUL byte rejected loudly.
 const binBytes=new Uint8Array([0x41,0x00,0x42]);
 const binReader=createByteRangeReader({size:binBytes.byteLength,readRange:async(o,l)=>binBytes.subarray(o,o+l)});
 await assert.rejects(()=>binReader.probe(),{code:'TEXT_INVALID_UTF8'});

 // Sparse line index persist, cancel/resume, and version mismatch invalidation.
 const store=createMemoryStore();
 const idx=createSparseLineIndex({reader,fileId:'f1',versionFingerprint:'v1',strideBytes:10,store,bomBytes:3,yieldEveryChunks:1});
 await idx.build();
 assert.equal((await idx.locateLine(2)).byteOffset,enc.encode('\uFEFFline1 中文\r\n').byteLength);
 assert.equal((await idx.locateLine(3)).byteOffset,enc.encode('\uFEFFline1 中文\r\nline2 😀\r\n').byteLength);

 const idxReload=createSparseLineIndex({reader,fileId:'f1',versionFingerprint:'v1',strideBytes:10,store,bomBytes:3});
 assert.equal(await idxReload.loadPersisted(),true);
 assert.equal(idxReload.getStats().complete,true);

 const idxStale=createSparseLineIndex({reader,fileId:'f1',versionFingerprint:'v2',strideBytes:10,store,bomBytes:3});
 assert.equal(await idxStale.loadPersisted(),false);
 assert.equal(idxStale.wasInvalidated(),true);
});

test('V1.1 PR-02/05/09: 1,000 MB virtual file bounded open, multi-window edits, journal spill, undo/redo, crash restore, and streaming search',async()=>{
 const ONE_GB=1000000000;
 assert.equal(chooseAdaptiveWindowBytes({deviceMemoryGiB:2}),1024*1024);
 assert.equal(chooseAdaptiveWindowBytes({deviceMemoryGiB:8}),4*1024*1024);
 const v=makeVirtualLargeFile(ONE_GB);
 const chunkStore=createMemoryStore();
 const journalStore=createMemoryStore();
 const indexStore=createMemoryStore();
 let maxSingleRead=0;
 const io={
  sourceKind:'opfs',
  async stat(){return {name:'huge-1gb.js',size:ONE_GB,lastModified:1,type:'text/javascript',fingerprint:'fp-1gb-v1',editable:true};},
  async readRange(offset,length){
   if(length>maxSingleRead)maxSingleRead=length;
   return v.readRange(offset,length);
  },
  async openLargeWriter(){throw Error('unused here');},
 };
 const ctrl=createLargeDocumentController({io,file:{name:'huge-1gb.js',size:ONE_GB},languageId:'javascript',source:'opfs',windowBytes:1024*1024,indexStore,chunkStore,journalStore});
 const opened=await ctrl.open({editable:true,startIndexInBackground:false});
 assert.equal(opened.totalBytes,ONE_GB);
 assert.equal(opened.syntaxMode,'PLAIN');
 assert.ok(opened.windowText.length<=1024*1024+65536);
 assert.ok(maxSingleRead<=2*1024*1024);

 // Edit at start + jump to middle (~500 MB) + edit near 900 MB via journal directly with spill.
 await ctrl.applyWindowChange({cmFrom:0,cmTo:6,insertText:'/*H1*/'});
 assert.equal(ctrl.getState().dirty,true);
 const undone=await ctrl.undo();
 assert.equal(undone.dirty,false);
 const redone=await ctrl.redo();
 assert.equal(redone.dirty,true);

 // Journal spilling large insert (>256 KiB) keeps heap bytes low.
 const j=createEditJournal({originalSize:ONE_GB,fileId:'j-1gb',baseFingerprint:'fp1',chunkStore,spillBytes:64*1024,heapBudgetBytes:128*1024});
 const bigInsert=enc.encode('X'.repeat(128*1024));
 const r1=await j.applyEdit({offset:500000000,deleteLength:10,insertBytes:bigInsert,opId:'op-mid'});
 assert.equal(r1.spilled,true);
 assert.equal(j.getHeapBytes(),0);
 assert.equal(j.getSpilledBytes(),128*1024);
 assert.equal(j.getLogicalSize(),ONE_GB+128*1024-10);
 const midSlice=await j.readLogicalRange(500000000,16,{readOrigRange:v.readRange});
 assert.equal(dec.decode(midSlice),'X'.repeat(16));

 // Crash recovery restore validates baseFingerprint.
 const snap=j.serialize();
 const jBad=createEditJournal({originalSize:ONE_GB,fileId:'j-1gb',baseFingerprint:'fp-CHANGED',chunkStore});
 assert.throws(()=>jBad.restore(snap),{code:'STREAM_VERSION_CONFLICT'});
 const jOk=createEditJournal({originalSize:ONE_GB,fileId:'j-1gb',baseFingerprint:'fp1',chunkStore});
 assert.equal(jOk.restore(snap),true);
 assert.equal(jOk.getLogicalSize(),ONE_GB+128*1024-10);

 // Streaming search on a 2 MB slice locates matches across chunk boundaries and supports cancel.
 const s2=makeVirtualLargeFile(2000000,'alpha beta gamma\n');
 const sCtrl=createLargeDocumentController({
  io:{sourceKind:'opfs',stat:async()=>({name:'s.txt',size:2000000,fingerprint:'sfp',editable:false}),readRange:s2.readRange},
  file:{name:'s.txt',size:2000000},languageId:'plain',source:'opfs',
 });
 await sCtrl.open({editable:false,startIndexInBackground:false});
 const batches=[];
 const found=await sCtrl.searchStream('gamma\nalpha',{maxMatches:5,onBatch:b=>batches.push(...b)});
 assert.equal(found.count,5);
 assert.equal(found.truncated,true);
 assert.ok(batches.length===5);
 const cancelAc=new AbortController();cancelAc.abort();
 const cancelled=await sCtrl.searchStream('alpha',{signal:cancelAc.signal});
 assert.equal(cancelled.cancelled,true);
 ctrl.dispose();sCtrl.dispose();j.dispose();jOk.dispose();jBad.dispose();
});

test('V1.1 PR-06/07: real disk 25 MB streaming commit + SHA-256 verification and fault injection (low storage, ENOSPC, close UNKNOWN_OUTCOME, conflict)',async()=>{
 const tmpDir=await fs.mkdtemp(path.join(os.tmpdir(),'cluster-ce-v11-'));
 const filePath=path.join(tmpDir,'test-25mb.js');
 try{
  const SIZE=25000000;
  const line=enc.encode('export const n = 12345; // 中文\n');
  const fh=await fs.open(filePath,'w');
  try{
   let written=0;
   const block=Buffer.alloc(1024*1024);
   for(let p=0;p+line.length<=block.length;p+=line.length)block.set(line,p);
   const usable=Math.floor(block.length/line.length)*line.length;
   while(written<SIZE){
    const take=Math.min(usable,SIZE-written);
    await fh.write(block,0,take,written);
    written+=take;
   }
  }finally{await fh.close();}

  const readOrigRange=async(offset,length)=>{
   const f=await fs.open(filePath,'r');
   try{
    const buf=Buffer.alloc(length);
    const {bytesRead}=await f.read(buf,0,length,offset);
    return new Uint8Array(buf.buffer,buf.byteOffset,bytesRead);
   }finally{await f.close();}
  };
  const journal=createEditJournal({originalSize:SIZE,fileId:'disk-25mb',baseFingerprint:'v1',chunkStore:createMemoryStore()});
  await journal.applyEdit({offset:0,deleteLength:0,insertBytes:enc.encode('/*START*/')});
  await journal.applyEdit({offset:12000000,deleteLength:5,insertBytes:enc.encode('99999')});
  const tmpOut=path.join(tmpDir,'test-25mb.tmp');
  const target={
   atomicity:'ATOMIC_RENAME',
   async openWriter(){
    const wf=await fs.open(tmpOut,'w');
    return {
     atomicity:'ATOMIC_RENAME',
     async write(chunk){await wf.write(chunk);},
     async close(){await wf.close();await fs.rename(tmpOut,filePath);},
     async abort(){await wf.close().catch(()=>{});await fs.rm(tmpOut,{force:true});},
    };
   },
   async computeStreamingSha256(){
    const h=createHash('sha256');
    const rf=await fs.open(filePath,'r');
    let pos=0;
    try{
     const buf=Buffer.alloc(1024*1024);
     while(true){
      const {bytesRead}=await rf.read(buf,0,buf.length,pos);
      if(!bytesRead)break;
      h.update(buf.subarray(0,bytesRead));
      pos+=bytesRead;
     }
    }finally{await rf.close();}
    return {size:pos,sha256:h.digest('hex')};
   },
  };

  // 1. Low storage preflight blocks destructive write.
  const budgetFail=await checkCommitStorageBudget({outputBytes:SIZE,estimateFreeBytes:async()=>1024});
  assert.equal(budgetFail.ok,false);
  await assert.rejects(()=>commitLargeDocument({journal,readOrigRange,target,estimateFreeBytes:async()=>1024}),{code:'CODE_EDITOR_INSUFFICIENT_STORAGE'});

  // 2. External version conflict blocks write.
  await assert.rejects(()=>commitLargeDocument({journal,readOrigRange,target,estimateFreeBytes:async()=>1e9,verifyVersion:async()=>{throw Object.assign(Error('conflict'),{code:'STREAM_VERSION_CONFLICT'});}}),{code:'STREAM_VERSION_CONFLICT'});

  // 3. Mid-write ENOSPC aborts cleanly.
  let writes=0;
  await assert.rejects(()=>commitLargeDocument({
   journal,readOrigRange,estimateFreeBytes:async()=>1e9,
   target:{openWriter:async()=>({atomicity:'NON_ATOMIC_COMMIT',write:async()=>{if(++writes===3)throw Object.assign(Error('full'),{code:'ENOSPC'});},close:async()=>{},abort:async()=>{}})},
  }),{code:'CODE_EDITOR_INSUFFICIENT_STORAGE'});

  // 4. close() failure yields UNKNOWN_OUTCOME and keeps journal dirty.
  await assert.rejects(()=>commitLargeDocument({
   journal,readOrigRange,estimateFreeBytes:async()=>1e9,
   target:{openWriter:async()=>({atomicity:'NON_ATOMIC_COMMIT',write:async()=>{},close:async()=>{throw Error('io error');},abort:async()=>{}})},
  }),{code:'UNKNOWN_OUTCOME'});
  assert.equal(journal.getPendingState().state,'COMMITTING');

  // 5. Real 25 MB atomic commit succeeds and matches streaming SHA-256!
  const res=await commitLargeDocument({journal,readOrigRange,target,estimateFreeBytes:async()=>1e9});
  assert.equal(res.committed,true);
  assert.equal(res.verified,true);
  assert.equal(res.atomicity,'ATOMIC_RENAME');
  assert.equal(res.bytesWritten,SIZE+9);
  const headAfter=dec.decode(await readOrigRange(0,9));
  assert.equal(headAfter,'/*START*/');
 }finally{
  await fs.rm(tmpDir,{recursive:true,force:true});
 }
});

test('V1.1 PR-08: createOpfsFileIoAdapter detects ATOMIC_RENAME vs NON_ATOMIC_COMMIT fallback',async()=>{
 function makeMemDir({supportMove=true}={}){
  const files=new Map();
  const makeHandle=name=>({
   kind:'file',name,
   async getFile(){return new File([files.get(name)||new Uint8Array(0)],name,{type:'text/plain',lastModified:1});},
   async createWritable(){let buf=new Uint8Array(0);return {async write(c){const n=new Uint8Array(buf.length+c.length);n.set(buf);n.set(c,buf.length);buf=n;},async close(){files.set(name,buf);},async abort(){}};},
   ...(supportMove?{async move(_dir,targetName){files.set(targetName,files.get(name));files.delete(name);}}:{}),
  });
  return {files,async getFileHandle(name,{create}={}){if(!files.has(name)&&create)files.set(name,new Uint8Array(0));return makeHandle(name);},async removeEntry(name){files.delete(name);}};
 }
 const dirAtomic=makeMemDir({supportMove:true});
 dirAtomic.files.set('a.txt',enc.encode('hello'));
 const ioAtomic=createOpfsFileIoAdapter({dirHandle:dirAtomic,filename:'a.txt'});
 const w1=await ioAtomic.openLargeWriter({operationId:'op1'});
 assert.equal(w1.atomicity,'ATOMIC_RENAME');
 await w1.write(enc.encode('world'));await w1.close();
 assert.equal(dec.decode(dirAtomic.files.get('a.txt')),'world');

 const dirNon=makeMemDir({supportMove:false});
 dirNon.files.set('a.txt',enc.encode('hello'));
 const ioNon=createOpfsFileIoAdapter({dirHandle:dirNon,filename:'a.txt'});
 const w2=await ioNon.openLargeWriter({operationId:'op2'});
 assert.equal(w2.atomicity,'NON_ATOMIC_COMMIT');
 await w2.write(enc.encode('ok'));await w2.close();
 assert.equal(dec.decode(dirNon.files.get('a.txt')),'ok');
});

test('V1.1 PR-11/12/13: bundle cold-open drops >=30% vs PR #112, singleton state chunk, wrangler negative route, and Worker Cache-Control/ETag/304',async()=>{
 const manifest=JSON.parse(await fs.readFile(path.join(REPO_ROOT,'backend/dist/assets/codemirror/manifest.json'),'utf8'));
 assert.equal(manifest.schema,2);
 assert.ok(manifest.singletonStateChunk.startsWith('chunks/'));
 // PR #112 baseline: core raw=867098 gz=209868 br=171477; core+js raw=1057033 gz=270278 br=221740.
 assert.ok(manifest.coldOpen.core.rawBytes<=867098*0.7,manifest.coldOpen.core);
 assert.ok(manifest.coldOpen.core.gzipBytes<=209868*0.7,manifest.coldOpen.core);
 assert.ok(manifest.coldOpen.core.brotliBytes<=171477*0.7,manifest.coldOpen.core);
 assert.ok(manifest.coldOpen['lang-javascript'].rawBytes<=1057033*0.7,manifest.coldOpen['lang-javascript']);
 assert.ok(manifest.coldOpen['lang-javascript'].gzipBytes<=270278*0.7,manifest.coldOpen['lang-javascript']);
 assert.ok(manifest.coldOpen['lang-javascript'].brotliBytes<=221740*0.7,manifest.coldOpen['lang-javascript']);

 // wrangler.toml excludes /assets/codemirror/* from run_worker_first.
 const wrangler=await fs.readFile(path.join(REPO_ROOT,'backend/wrangler.toml'),'utf8');
 assert.match(wrangler,/run_worker_first\s*=\s*\[\s*"\/\*"\s*,\s*"!\/assets\/codemirror\/\*"\s*\]/);

 // Worker Cache-Control, ETag, 304 on immutable chunk & entry; private /assets/chat/panel.html stays no-store.
 const chunkPath='/assets/codemirror/'+manifest.singletonStateChunk;
 const env={
  O2_ENABLED:'1',O2_FLOW_KEY:'ab'.repeat(32),O2_GOOGLE_CLIENT_ID:'fixture.apps.googleusercontent.com',O2_GOOGLE_CLIENT_SECRET:'y',
  O2_DATABASE_URL:'postgresql://u:p@ep-x.neon.tech/db',O2_ORIGIN:'https://o2.example',
  ASSETS:{fetch:async req=>{
   const p=new URL(req.url).pathname;
   if(p.endsWith('.html'))return new Response('<h1>hi</h1>',{headers:{'Content-Type':'text/html'}});
   return new Response('export const x=1;',{headers:{'Content-Type':'text/javascript'}});
  }},
 };
 const worker=makeWorker(()=>null);
 const rChunk=await worker.fetch(new Request('https://o2.example'+chunkPath),env);
 assert.equal(rChunk.status,200);
 assert.equal(rChunk.headers.get('Cache-Control'),'public, max-age=31536000, immutable');
 const etag=rChunk.headers.get('ETag');
 assert.ok(etag);
 const r304=await worker.fetch(new Request('https://o2.example'+chunkPath,{headers:{'If-None-Match':etag}}),env);
 assert.equal(r304.status,304);

 const rEntry=await worker.fetch(new Request('https://o2.example/assets/codemirror/core.mjs'),env);
 assert.equal(rEntry.headers.get('Cache-Control'),'public, max-age=0, must-revalidate');

 const rPanel=await worker.fetch(new Request('https://o2.example/assets/chat/panel.html'),env);
 assert.equal(rPanel.headers.get('Cache-Control'),'no-store');
});

