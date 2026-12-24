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
