import assert from 'node:assert/strict';
import test from 'node:test';
import {TEXT_PLUGIN_POLICY} from '../../modules/core/ai-main-core.mjs';
import {artifactCliRegistry,createArtifactCli,parseArtifactCommand} from '../../modules/artifact/cli.mjs';
import {
 buildChangeRecord,
 checkSchemaCompatibility,
 createDocumentScopedStore,
 evaluateValidation,
 migrateArtifactState,
 rollbackArtifactState,
} from '../../modules/artifact/lifecycle.mjs';
import {
 appendToManifest,
 buildChunkManifest,
 collectUnreferencedChunks,
 createPluginLifecycleController,
 createTextFormatRegistry,
 defaultTextFormats,
 encodeValidUtf8,
 patchManifestBytes,
 readManifestRange,
 reconstructFromManifest,
 selectStorageMode,
 sha256Hex,
 sliceUtf8Bytes,
 transpileToAttachmentModel,
 validateTextFilename,
 verifyAndSealManifest,
} from '../../modules/artifact/text-engine.mjs';
import {
 createLogTransmitter,
 createStructuredLogEvent,
 deriveTextAeadKey,
 evaluateRwxda,
 formatRwxda,
 inspectTextSecurity,
 openTextEnvelope,
 sealTextEnvelope,
} from '../../modules/artifact/text-security.mjs';
import {
 buildBoundedRuntimeSnapshot,
 compactSettlements,
 createTextSettlement,
 renewLeaseLightweight,
 verifyLeaseFence,
} from '../../modules/artifact/text-collab.mjs';
import {createTextPluginLinker} from '../../modules/artifact/text-linker.mjs';
import {isMarkdownFile,isTextFile,textMimeFor} from '../../modules/chat/artifact-host.mjs';
import {adaptivePollIntervalMs} from '../src/agent.mjs';
import {createCollabOutbox} from '../src/collab-outbox.mjs';

const enc=new TextEncoder();
const dec=new TextDecoder();
const memStore=()=>{
 let value=null,failNext=false;
 return {
  load:async()=>structuredClone(value),
  save:async next=>{if(failNext){failNext=false;throw Error('fixture write failure');}value=structuredClone(next);},
  failNext:()=>{failNext=true;},
 };
};
const cliFixture=(options={})=>{
 const store=options.store??memStore(),events=[];
 const cli=createArtifactCli({actorId:'actorA',roomId:'roomA',store,authorize:async()=>true,audit:e=>events.push(e),...options});
 const run=(cmd,extra={})=>cli.run({source:'web',command:'artifact text '+cmd,...extra});
 return {run,cli,store,events};
};

test('Text CLI registry registers 11 localized commands and keeps Markdown separate',()=>{
 assert.ok(artifactCliRegistry.nodes.some(n=>n.id==='artifact.text'));
 const textCmds=artifactCliRegistry.commands.filter(c=>c.mode==='text');
 assert.equal(textCmds.length,11);
 for(const cmd of textCmds){
  for(const lang of ['zh','en','fr','ja','es','hi'])assert.ok(cmd.description[lang],`missing ${lang} on ${cmd.id}`);
 }
 assert.equal(parseArtifactCommand('artifact text create --name "main.cpp"').params.name,'main.cpp');
 assert.equal(parseArtifactCommand('artifact text read-range --id art_0123456789abcdef0123456789abcdef --offset 0 --length 128').params.length,'128');
 assert.equal(isTextFile({name:'main.cpp',size:120}),true);
 assert.equal(isTextFile({name:'notes.md',size:120}),false);
 assert.equal(isMarkdownFile({name:'notes.md',size:120}),true);
 assert.equal(textMimeFor('main.cpp'),'text/x-c++src');
 assert.equal(textMimeFor('data.json'),'application/json');
});

test('Filename validation rejects traversal, reserved names, bidi chars, .md, and unsupported extensions',()=>{
 for(const valid of ['main.cpp','app.py','index.html','styles.css','icon.svg','config.yaml','data.json','settings.toml','notes.txt']){
  assert.equal(validateTextFilename(valid),valid);
 }
 for(const bad of ['../secret.txt','dir/file.cpp','dir\\file.py','CON.txt','NUL.py','.hidden.txt','evil\u202etxt','readme.md','notes.markdown','bin.exe','noext']){
  assert.throws(()=>validateTextFilename(bad),bad);
 }
});

test('Standard 08: adding a new text format component does not modify Logic Core',()=>{
 const formats=createTextFormatRegistry();
 assert.equal(formats.has('.zig'),false);
 formats.register('.zig',{mimeType:'text/x-zig',validate:text=>({ok:text.includes('fn '),error_code:'ZIG_MISSING_FN',location:'line:1',reason:'No fn found'})});
 assert.equal(formats.has('.zig'),true);
 assert.equal(formats.mimeFor('build.zig'),'text/x-zig');
 assert.equal(validateTextFilename('build.zig',formats),'build.zig');
 assert.equal(formats.get('.zig').validate('const x = 1;').ok,false);
 assert.equal(formats.get('.zig').validate('pub fn main() void {}').ok,true);
 assert.throws(()=>formats.register('.md',{mimeType:'text/markdown'}),{code:'TEXT_RESERVED_FOR_MARKDOWN'});
});

test('UTF-8 safe byte-range slicing never splits multi-byte codepoints',()=>{
 const sample='A中B🧰C'; // A(1) 中(3) B(1) 🧰(4) C(1) = 10 bytes
 const bytes=encodeValidUtf8(sample);
 assert.equal(bytes.byteLength,10);
 // Start inside 中 (offset 2) and end inside 🧰 (offset 2+5=7)
 const slice=sliceUtf8Bytes(bytes,2,5);
 assert.equal(slice.adjusted,true);
 assert.equal(slice.text,'中B');
 assert.equal(dec.decode(slice.bytes),'中B');
 // Validating NUL or invalid UTF-8 fails loudly
 assert.throws(()=>encodeValidUtf8('bad\0text'),{code:'TEXT_INVALID_UTF8'});
 assert.throws(()=>encodeValidUtf8(new Uint8Array([0xff,0xfe])),{code:'TEXT_INVALID_UTF8'});
});

test('Standard 01: Chunk Manifest handles disorder reconstruction, missing/duplicate/corrupt/wrong-version detection',()=>{
 const text='Chunk test line 中文 🚀\n'.repeat(6000); // > 128 KiB
 const bytes=encodeValidUtf8(text);
 assert.equal(selectStorageMode(1024),'DIRECT_BLOB');
 assert.equal(selectStorageMode(TEXT_PLUGIN_POLICY.directBlobMaxBytes+1),'CHUNK_MANIFEST');
 assert.equal(selectStorageMode(TEXT_PLUGIN_POLICY.streamThresholdBytes+1),'STREAM_MANIFEST');

 const store=new Map();
 const manifest=buildChunkManifest({artifactId:'art_demo',filename:'big.txt',version:2,bytes,chunkStore:store,chunkBytes:32768});
 assert.ok(manifest.chunks.length>=4);
 const ordered=manifest.chunks.map(c=>({index:c.index,version:c.version,bytes:store.get(c.sha256)}));
 const shuffled=ordered.slice().reverse();
 const rebuilt=reconstructFromManifest(manifest,shuffled,{expectedVersion:2});
 assert.equal(rebuilt.sha256,manifest.sha256);
 assert.deepEqual(rebuilt.bytes,bytes);

 // Missing chunk
 assert.throws(()=>reconstructFromManifest(manifest,shuffled.slice(1)),{code:'TEXT_CHUNK_MISSING'});
 // Duplicate chunk
 assert.throws(()=>reconstructFromManifest(manifest,[...shuffled,shuffled[0]]),{code:'TEXT_CHUNK_DUPLICATE'});
 // Wrong version chunk
 const wrongVer=ordered.map((e,i)=>i===0?{...e,version:1}:e);
 assert.throws(()=>reconstructFromManifest(manifest,wrongVer),{code:'TEXT_CHUNK_VERSION_MISMATCH'});
 // Corrupt chunk bytes
 const corrupt=ordered.map((e,i)=>i===0?{...e,bytes:e.bytes.map((b,j)=>j===0?b^0xff:b)}:e);
 assert.throws(()=>reconstructFromManifest(manifest,corrupt),{code:'TEXT_CHUNK_CORRUPT'});
 // Version availability mismatch
 assert.throws(()=>reconstructFromManifest(manifest,ordered,{expectedVersion:99}),{code:'ARTIFACT_VERSION_CONFLICT'});
});

test('PRD-14/15/42: Incremental append, CoW patch, deferred SHA-256, and safe Chunk GC',()=>{
 const store=new Map();
 const base=encodeValidUtf8('0123456789abcdef'.repeat(5000)); // 80 KiB
 const v1=buildChunkManifest({artifactId:'art_cow',filename:'data.txt',revision:1,version:1,bytes:base,chunkStore:store,chunkBytes:32768});
 const extra=encodeValidUtf8('APPENDED-中文-TAIL\n'.repeat(2000));
 const draft=appendToManifest({manifest:v1,appendBytes:extra,chunkStore:store,revision:2,chunkBytes:32768});
 assert.equal(draft.sha256_state,'DEFERRED');
 assert.equal(draft.sha256,null);
 const sealed=verifyAndSealManifest(draft,store);
 assert.equal(sealed.manifest.sha256_state,'VERIFIED');
 const expectedFull=new Uint8Array(base.byteLength+extra.byteLength);
 expectedFull.set(base,0);
 expectedFull.set(extra,base.byteLength);
 assert.equal(sealed.manifest.sha256,sha256Hex(expectedFull));

 // Read bounded byte range touches only overlapping chunks
 const range=readManifestRange(sealed.manifest,store,base.byteLength,40);
 assert.ok(range.chunks_read<=2);
 assert.ok(range.text.startsWith('APPENDED-'));

 // Copy-on-Write patch preserves v1 completely unchanged
 const patched=patchManifestBytes({
  manifest:sealed.manifest,
  chunkStore:store,
  offset:0,
  deleteLength:4,
  insertBytes:encodeValidUtf8('WXYZ'),
  revision:3,
  chunkBytes:32768,
 });
 const rebuiltV1=reconstructFromManifest(v1,v1.chunks.map(c=>({index:c.index,version:c.version,bytes:store.get(c.sha256)})));
 assert.equal(dec.decode(rebuiltV1.bytes.subarray(0,4)),'0123');
 assert.equal(readManifestRange(patched,store,0,4).text,'WXYZ');

 // Safe GC removes only unreferenced chunks while protecting v1 + patched
 const orphanHash=sha256Hex(enc.encode('orphan-data'));
 store.set(orphanHash,enc.encode('orphan-data'));
 const gcDry=collectUnreferencedChunks(store,[v1,patched],{dryRun:true});
 assert.ok(gcDry.removed_hashes.includes(orphanHash));
 assert.equal(store.has(orphanHash),true);
 const gcReal=collectUnreferencedChunks(store,[v1,patched],{dryRun:false});
 assert.equal(store.has(orphanHash),false);
 assert.ok(gcReal.removed_count>=1);
 // Both v1 and patched stay intact after GC
 assert.equal(reconstructFromManifest(v1,v1.chunks.map(c=>({index:c.index,version:c.version,bytes:store.get(c.sha256)}))).size,base.byteLength);
 assert.equal(reconstructFromManifest(patched,patched.chunks.map(c=>({index:c.index,version:c.version,bytes:store.get(c.sha256)}))).size,expectedFull.byteLength);
});

test('PRD-06/07/08/09: Document-scoped store, reversible migration, change records, and split validation',async()=>{
 const legacy={
  schema:1,
  docs:Array.from({length:12},(_,i)=>({
   id:'art_'+String(i).padStart(32,'0'),
   kind:'text',
   name:`f${i}.txt`,
   state:'DRAFT',
   draft:'x'.repeat(2048),
   draftSize:2048,
   draftSha:'0'.repeat(64),
   revision:1,
   updated:i,
  })),
  receipts:[{key:'k1',fingerprint:'fp1',answer:{status:'SUCCESS'}}],
 };
 assert.equal(checkSchemaCompatibility(legacy).compatible,true);
 const migrated=migrateArtifactState(legacy);
 assert.equal(migrated.schema,2);
 assert.equal(checkSchemaCompatibility(migrated).compatible,true);
 const rolledBack=rollbackArtifactState(migrated);
 assert.equal(rolledBack.schema,1);
 assert.equal(rolledBack.docs.length,12);

 const scoped=createDocumentScopedStore({initial:legacy});
 scoped.resetMetrics();
 const target=await scoped.loadDoc('art_'+String(3).padStart(32,'0'));
 assert.equal(target.name,'f3.txt');
 // Loading 1 doc cloned only 1 doc, NOT all 12!
 assert.equal(scoped.getMetrics().clonedDocs,1);

 const change=buildChangeRecord({actorId:'actorA',prevVersion:0,nextVersion:1,commitSeq:7,digest:'abc'});
 assert.ok(change.event_id.startsWith('chg_'));
 assert.equal(change.commit_seq,7);

 // Standard 03: integrity passes, version availability fails
 const split=evaluateValidation({integrityOk:true,requestedVersion:3,actualVersion:2,committed:true});
 assert.equal(split.status,'FAIL');
 assert.equal(split.integrity.ok,true);
 assert.equal(split.version_availability.ok,false);
 assert.equal(split.version_availability.error_code,'ARTIFACT_VERSION_CONFLICT');
});

test('Text CLI full lifecycle (create -> write -> append -> read-range -> patch -> validate -> commit -> export -> delete)',async()=>{
 let exported=null;
 const {run,store}=cliFixture({exportAttachment:async item=>{exported=item;}});
 const created=await run('create --name "main.cpp"');
 assert.equal(created.status,'SUCCESS');
 assert.equal(created.artifact.kind,'text');
 assert.equal(created.artifact.mime_type,'text/x-c++src');
 const id=created.artifact_id;

 const w=await run(`write --id ${id} --content-ref content_inline --if-revision 0`,{content:'#include <iostream>\n'});
 assert.equal(w.status,'SUCCESS');
 assert.equal(w.revision,1);

 const a=await run(`append --id ${id} --content-ref content_inline --if-revision 1`,{content:'int main(){/*中文*/return 0;}\n'});
 assert.equal(a.status,'SUCCESS');
 assert.equal(a.revision,2);

 // Stale revision fails with exact source location (Appendix L254)
 const stale=await run(`append --id ${id} --content-ref content_inline --if-revision 0`,{content:'stale'});
 assert.equal(stale.status,'ERROR');
 assert.equal(stale.error.code,'ARTIFACT_VERSION_CONFLICT');
 assert.ok(typeof stale.error.location==='string'&&stale.error.location.length>0);

 // Safe UTF-8 read-range ('#include <iostream>\n' is 20 bytes)
 const rr=await run(`read-range --id ${id} --offset 20 --length 20`);
 assert.equal(rr.status,'SUCCESS');
 assert.ok(rr.content.includes('int main()'));

 // Patch byte range
 const p=await run(`patch --id ${id} --offset 20 --delete-length 3 --content-ref content_inline --if-revision 2`,{content:'auto'});
 assert.equal(p.status,'SUCCESS');
 assert.equal(p.revision,3);

 // Commit requires validate first
 assert.equal((await run(`commit --id ${id}`)).error.code,'ARTIFACT_VALIDATE_REQUIRED');
 const v=await run(`validate --id ${id} --if-revision 3`);
 assert.equal(v.status,'SUCCESS');
 assert.equal(v.artifact.validation.integrity.ok,true);
 assert.equal(v.artifact.validation.version_availability.ok,true);

 const c=await run(`commit --id ${id} --if-revision 3`);
 assert.equal(c.status,'SUCCESS');
 assert.equal(c.version,1);

 const e=await run(`export --id ${id} --target chat`,{messageId:'msg-1'});
 assert.equal(e.status,'SUCCESS');
 assert.equal(e.artifact.state,'EXPORTED');
 assert.equal(exported.kind,'text');
 assert.equal(exported.name,'main.cpp');
 assert.equal(exported.mimeType,'text/x-c++src');
 assert.ok(exported.text.includes('auto main()'));

 // Invalid JSON fails validate cleanly
 const jc=await run('create --name "cfg.json"');
 await run(`write --id ${jc.artifact_id} --content-ref content_inline`,{content:'{bad json'});
 const jv=await run(`validate --id ${jc.artifact_id}`);
 assert.equal(jv.status,'ERROR');
 assert.equal(jv.error.code,'TEXT_INVALID_JSON');

 // Delete text artifact
 assert.equal((await run(`delete --id ${id}`)).artifact.state,'DELETED');
 assert.equal((await run(`read --id ${id}`)).error.code,'ARTIFACT_NOT_FOUND');
 assert.equal((await store.load()).docs.length,1);
});

test('Text CLI handles large (>64 KiB) chunked append, validation, commit, and export with idempotency',async()=>{
 const store=memStore();
 let exported=null;
 const {run}=cliFixture({store,exportAttachment:async item=>{exported=item;}});
 const req={source:'chat',taskId:'task-large',callId:'call-1'};
 const created=await run('create --name "log.txt"',req);
 const id=created.artifact_id;
 const chunk='LINE 0123456789 中文測試\n'.repeat(1500); // ~42 KiB
 await run(`write --id ${id} --content-ref content_inline`,{...req,callId:'call-2',content:chunk});
 const app=await run(`append --id ${id} --content-ref content_inline`,{...req,callId:'call-3',content:chunk});
 assert.equal(app.artifact.storage_mode,'CHUNK_MANIFEST');
 assert.ok(app.artifact.chunk_count>=2);
 assert.equal((await run(`validate --id ${id}`,{...req,callId:'call-4'})).status,'SUCCESS');
 const com=await run(`commit --id ${id}`,{...req,callId:'call-5'});
 assert.equal(com.version,1);
 const exp=await run(`export --id ${id} --target chat`,{...req,callId:'call-6',messageId:'msg-big'});
 assert.equal(exp.status,'SUCCESS');
 assert.equal(exported.blob instanceof Blob,true);
 assert.equal(exported.size,enc.encode(chunk+chunk).byteLength);
 // Replay idempotent create
 const replay=await run('create --name "log.txt"',req);
 assert.equal(replay.artifact_id,id);
});

test('Draft mutations invalidate validation without changing committed history across storage modes',async()=>{
 let time=1000;
 const {run,store}=cliFixture({now:()=>++time});
 const id=(await run('create --name document.html')).artifact_id;
 const mutate=async(action,content,extra,mode,stale)=>{
  const before=(await store.load()).docs[0];
  const result=await run(action+' --id '+id+' --content-ref content_inline '+extra,{content});
  assert.equal(result.status,'SUCCESS',JSON.stringify(result.error));
  const doc=(await store.load()).docs[0];
  assert.equal(doc.revision,before.revision+1);
  assert.equal(doc.state,'DRAFT');assert.equal(doc.validated,null);assert.equal(doc.validation,null);
  assert.equal(doc.storageMode,mode);assert.equal(doc.security.stale,stale);
  assert.ok(doc.updated>before.updated);
  assert.deepEqual(doc.commit,before.commit);assert.deepEqual(doc.history,before.history);
  assert.equal(doc.commitSeq,before.commitSeq);
  assert.equal((await run('commit --id '+id)).error.code,'ARTIFACT_VALIDATE_REQUIRED');
  return doc;
 };
 const direct=TEXT_PLUGIN_POLICY.directBlobMaxBytes;
 let body='中文😀'+ 'x'.repeat(direct-10);
 await mutate('write',body,'','DIRECT_BLOB',false);
 assert.equal((await run('validate --id '+id)).status,'SUCCESS');
 assert.equal((await run('commit --id '+id)).status,'SUCCESS');
 await mutate('append','y','','CHUNK_MANIFEST',true);
 // Use the actual policy boundary, not a hard-coded test-only threshold.
 const big='a'.repeat(TEXT_PLUGIN_POLICY.streamThresholdBytes);
 await mutate('write',big,'','CHUNK_MANIFEST',false);
 await mutate('append','中','','STREAM_MANIFEST',true);
 for(const replacement of ['Z','Q']){
  await mutate('patch',replacement,'--offset 0 --delete-length 1','STREAM_MANIFEST',true);
  assert.equal((await run('read-range --id '+id+' --offset 0 --length 1')).content,replacement);
 }
 await mutate('write','final','', 'DIRECT_BLOB',false);
 assert.equal((await run('validate --id '+id)).status,'SUCCESS');
 assert.equal((await run('commit --id '+id)).status,'SUCCESS');
 const final=(await store.load()).docs[0];
 assert.equal(final.commit.version,2);
 assert.ok(final.history.length>=1);
});

test('Standard 04: HTML/SVG safety scan and AEAD envelope reject wrong key, tampering, untrusted context, and revoked key',async()=>{
 const htmlSec=inspectTextSecurity('page.html','<div onclick="alert(1)"><script>evil()</script></div>');
 assert.equal(htmlSec.sandbox_required,true);
 assert.equal(htmlSec.executable,false);
 assert.equal(htmlSec.active_content_detected,true);
 assert.ok(htmlSec.findings.includes('SCRIPT_TAG'));
 assert.ok(htmlSec.findings.includes('EVENT_HANDLER'));

 const key1=await deriveTextAeadKey('1'.repeat(64));
 const key2=await deriveTextAeadKey('2'.repeat(64));
 const env=await sealTextEnvelope('secret code 中文',{key:key1,actorId:'actorA',artifactId:'art_1',version:1,keyId:'k1'});
 assert.equal(await openTextEnvelope(env,{key:key1,actorId:'actorA',artifactId:'art_1',version:1}),'secret code 中文');
 await assert.rejects(openTextEnvelope(env,{key:key2,actorId:'actorA',artifactId:'art_1',version:1}),{code:'DECRYPT_FAILED'});
 await assert.rejects(openTextEnvelope(env,{key:key1,actorId:'actorB',artifactId:'art_1',version:1}),{code:'DECRYPT_FAILED'});
 await assert.rejects(openTextEnvelope({...env,ciphertext:(env.ciphertext[0]==='0'?'1':'0')+env.ciphertext.slice(1)},{key:key1,actorId:'actorA',artifactId:'art_1',version:1}),{code:'DECRYPT_FAILED'});
 await assert.rejects(openTextEnvelope(env,{key:key1,actorId:'actorA',artifactId:'art_1',version:1,trusted:false}),{code:'UNTRUSTED_DECRYPT_DENIED'});
 await assert.rejects(openTextEnvelope(env,{key:key1,actorId:'actorA',artifactId:'art_1',version:1,revokedKeys:new Set(['k1'])}),{code:'KEY_REVOKED'});
});

test('Standard 05: RWXDA traverses all 32 bit patterns; A never expands RWXD and explicit deny wins',()=>{
 for(let mask=0;mask<32;mask++){
  const code=formatRwxda(mask);
  const autoBit=(mask&1)===1;
  for(const [op,bit] of [['R',16],['W',8],['X',4],['D',2]]){
   const res=evaluateRwxda({rules:[code],operation:op});
   const expectedAllowed=(mask&bit)!==0;
   assert.equal(res.allowed,expectedAllowed,`mask=${code} op=${op}`);
   assert.equal(res.decision,expectedAllowed?(autoBit?'AUTO':'QUERY'):'DENY');
  }
 }
 // 00001 grants nothing
 assert.equal(evaluateRwxda({rules:['00001'],operation:'R'}).allowed,false);
 // Combined rules: 10001 + 01000 => R is AUTO, W is QUERY, D is DENY
 assert.equal(evaluateRwxda({rules:['10001','01000'],operation:'R'}).decision,'AUTO');
 assert.equal(evaluateRwxda({rules:['10001','01000'],operation:'W'}).decision,'QUERY');
 assert.equal(evaluateRwxda({rules:['10001','01000'],operation:'D'}).decision,'DENY');
 // Explicit deny overrides allow
 assert.equal(evaluateRwxda({rules:['11111'],denyRules:['01000'],operation:'W'}).decision,'DENY');
 // Revoked / expired fail closed
 assert.equal(evaluateRwxda({rules:['11111'],operation:'R',revoked:true}).error_code,'PERMISSION_REVOKED');
 assert.equal(evaluateRwxda({rules:['11111'],operation:'R',expired:true}).error_code,'PERMISSION_EXPIRED');
});

test('Standard 09/10/11/12 & Appendix: Transpiler, Plugin lifecycle, multiple Linkers, and exact error logging',async()=>{
 // Transpiler forbids silent truncation
 assert.throws(()=>transpileToAttachmentModel({name:'a.txt',text:'x'.repeat(200)},{maxBytes:100}),{code:'TRANSPILER_LOSSY_REJECTED'});

 // Plugin lifecycle: uninstall drains and never deletes user data
 const life=createPluginLifecycleController({pluginId:'text',version:'1.3.0'});
 life.install();life.register();life.enable();
 const done=life.beginTask();
 assert.throws(()=>life.uninstall(),{code:'PLUGIN_BUSY'});
 done();
 life.pause();life.disable();
 assert.equal(life.uninstall().user_data_deleted,false);
 life.restore();
 assert.equal(life.getState(),'ENABLED');

 // Multiple independent Linkers coexist (Appendix L255)
 const logsA=[],logsB=[];
 const linkerChat=createTextPluginLinker({linkerId:'chat-text',sink:e=>logsA.push(e)});
 const linkerMcp=createTextPluginLinker({linkerId:'mcp-text',sink:e=>logsB.push(e)});
 linkerChat.registerPlugin('upper',{run:async({input})=>String(input).toUpperCase()});
 linkerMcp.registerPlugin('lower',{run:async({input})=>String(input).toLowerCase()});
 assert.equal((await linkerChat.executeChain({chainId:'C1',steps:[{plugin:'upper'}],initialInput:'ab'})).output,'AB');
 assert.equal((await linkerMcp.executeChain({chainId:'C2',steps:[{plugin:'lower'}],initialInput:'AB'})).output,'ab');
 assert.equal(linkerChat.hasPlugin('lower'),false);
 assert.equal(linkerMcp.hasPlugin('upper'),false);
 assert.ok(logsA.some(e=>e.event_type==='CHAIN_START')&&logsA.some(e=>e.event_type==='CHAIN_END'));

 // Standard 12 log redaction and exact error_location (Appendix L254)
 const evt=createStructuredLogEvent({
  category:'EC',
  error_code:'SAMPLE_FAIL',
  error_location:'modules/artifact/text.mjs:42',
  error_reason:'Synthetic failure',
  attributes:{authorization:'Bearer secret',token:'tok',content:'private body',bytes:12},
 });
 assert.equal(evt.error_location,'modules/artifact/text.mjs:42');
 assert.equal(evt.attributes.authorization,'[REDACTED]');
 assert.equal(evt.attributes.token,'[REDACTED]');
 assert.equal(evt.attributes.content,'[REDACTED]');
 assert.equal(evt.attributes.bytes,12);
 const emitted=[];
 createLogTransmitter({pluginId:'text',sink:e=>emitted.push(e)}).error('BOOM','file.mjs:99','bad');
 assert.equal(emitted[0].error_location,'file.mjs:99');
});

test('S6/S7: Collab settlements, compaction, fencing, bounded snapshot, adaptive polling, and batched outbox',async()=>{
 const lease={agentId:'a1',fence:3,expiresAt:Date.now()+60000};
 assert.equal(verifyLeaseFence({lease,currentFence:3}),true);
 const renewed=renewLeaseLightweight(lease,{ttlMs:120000});
 assert.equal(renewed.renewalCount,1);
 assert.throws(()=>verifyLeaseFence({lease,currentFence:4}),{code:'COLLAB_FENCE_STALE'});
 assert.throws(()=>verifyLeaseFence({lease:{...lease,revoked:true},currentFence:3}),{code:'COLLAB_LEASE_REVOKED'});

 // Non-overlapping settlements compact cleanly
 const s1=createTextSettlement({artifactId:'art_1',baseRevision:1,agentId:'a1',fence:3,offset:0,deleteLength:2,insertLength:3,insertRef:'chunk_ref_1',operationId:'op1'});
 const s2=createTextSettlement({artifactId:'art_1',baseRevision:1,agentId:'a2',fence:3,offset:10,deleteLength:2,insertLength:2,insertRef:'chunk_ref_2',operationId:'op2'});
 const sDup=createTextSettlement({artifactId:'art_1',baseRevision:1,agentId:'a1',fence:3,offset:0,deleteLength:2,insertLength:3,insertRef:'chunk_ref_1',operationId:'op1'});
 const txOk=compactSettlements([s1,s2,sDup],{currentRevision:1,currentFence:3});
 assert.equal(txOk.status,'READY');
 assert.equal(txOk.settlements.length,2);
 assert.equal(txOk.next_revision,2);

 // Overlapping settlement conflicts
 const sOverlap=createTextSettlement({artifactId:'art_1',baseRevision:1,agentId:'a2',fence:3,offset:1,deleteLength:2,insertLength:1,insertRef:'chunk_ref_3',operationId:'op3'});
 const txConflict=compactSettlements([s1,sOverlap],{currentRevision:1,currentFence:3});
 assert.equal(txConflict.status,'CONFLICT');
 assert.equal(txConflict.conflicts[0].code,'COLLAB_RANGE_CONFLICT');
 assert.throws(()=>verifyLeaseFence({lease:{...lease,fence:4},currentFence:3}),{code:'COLLAB_FENCE_STALE'});
 assert.equal(compactSettlements([s1,{...s2,artifact_id:'other'}],{currentRevision:1,currentFence:3}).conflicts[0].code,'COLLAB_ARTIFACT_SCOPE_MISMATCH');
 assert.equal(compactSettlements([s1,{...s2,fence:4}],{currentRevision:1,currentFence:3}).conflicts[0].code,'COLLAB_FENCE_STALE');
 assert.equal(compactSettlements([s1,{...sDup,insert_ref:'changed'}],{currentRevision:1,currentFence:3}).conflicts[0].code,'IDEMPOTENCY_CONFLICT');
 assert.throws(()=>createTextSettlement({artifactId:'art_1',baseRevision:1,agentId:'a1',fence:3,offset:0,deleteLength:0,insertLength:1,insertRef:'../bad'}),{code:'COLLAB_INVALID_SETTLEMENT'});
 assert.throws(()=>buildBoundedRuntimeSnapshot({id:'t1',workspaces:[{index:{entries:[{content:'forbidden'}]}}]}),{code:'COLLAB_SNAPSHOT_FORBIDDEN_PAYLOAD'});


 // Bounded runtime snapshot rejects embedded text payloads & oversized state
 assert.throws(()=>buildBoundedRuntimeSnapshot({id:'t1',text:'forbidden'}),{code:'COLLAB_SNAPSHOT_FORBIDDEN_PAYLOAD'});
 assert.throws(()=>buildBoundedRuntimeSnapshot({id:'t1',meta:'x'.repeat(900001)}),{code:'COLLAB_SNAPSHOT_LIMIT'});
 assert.ok(buildBoundedRuntimeSnapshot({id:'t1',artifact_ref:'art_1'}).size_bytes<100);

 // Adaptive polling keeps fresh active tasks at 3000ms and backs off aged/offline tasks
 assert.equal(adaptivePollIntervalMs({status:'QUEUED',ageMs:0,online:true}),3000);
 assert.equal(adaptivePollIntervalMs({status:'WAITING_FOR_PERMISSION',ageMs:0,online:true}),5000);
 assert.equal(adaptivePollIntervalMs({status:'QUEUED',ageMs:0,online:false}),10000);
 assert.ok(adaptivePollIntervalMs({status:'QUEUED',ageMs:180000,online:true})>3000);
 assert.ok(adaptivePollIntervalMs({status:'QUEUED',ageMs:9999999,online:true})<=15000);

 // Batched outbox drains 32 events in 2 round trips
 const outbox=createCollabOutbox({query:async()=>[{receipt:{status:'EMPTY'}}],verifiedActorId:'00000000-0000-0000-0000-000000000001'});
 const events=Array.from({length:32},(_,i)=>({treeId:'tree1',revision:i,claimId:'00000000-0000-0000-0000-000000000002',attempt:'1'}));
 const batched=await outbox.drainBatched({
  limit:32,
  claimBatch:async()=>events,
  finishBatch:async(_actor,items)=>items.map(()=>({status:'DELIVERED'})),
 });
 assert.equal(batched.delivered,32);
 assert.equal(batched.round_trips,2);
 assert.equal(batched.mode,'BATCHED');
});

test('Text final security metadata detects cross-append and patch content; invalid drafts persist',async()=>{
 const {run,store}=cliFixture();
 const created=await run('create --name file.html'),id=created.artifact_id;
 const head='x'.repeat(TEXT_PLUGIN_POLICY.chunkBytes-4)+'<scr';
 assert.equal((await run('write --id '+id+' --content-ref content_inline',{content:head})).status,'SUCCESS');
 const append=await run('append --id '+id+' --content-ref content_inline',{content:'ipt>demo</script>'});
 assert.equal(append.artifact.security.stale,true);
 assert.equal(append.artifact.security.active_content_detected,null);
 const verified=await run('validate --id '+id);
 assert.equal(verified.status,'SUCCESS');
 assert.ok(verified.artifact.security.findings.includes('SCRIPT_TAG'));
 assert.equal(verified.artifact.security.sha256,verified.sha256);
 const commit=await run('commit --id '+id);
 assert.equal(commit.version,1);
 const patch=await run('patch --id '+id+' --offset 0 --delete-length 1 --content-ref content_inline',{content:'<iframe>'});
 assert.equal(patch.artifact.security.stale,true);
 const validated=await run('validate --id '+id);
 assert.ok(validated.artifact.security.findings.includes('IFRAME_TAG'));
 const corrupt=await store.load(),draft=corrupt.docs[0];
 delete draft.textChunks[draft.manifest.chunks[0].sha256];
 await store.save(corrupt);
 const failure=await run('validate --id '+id);
 assert.equal(failure.status,'ERROR');
 assert.equal(failure.error.code,'TEXT_CHUNK_MISSING');
 const persisted=(await store.load()).docs[0];
 assert.equal(persisted.state,'DRAFT');assert.equal(persisted.validated,null);
 assert.equal(persisted.validation.integrity.ok,false);assert.equal(persisted.commit.version,1);
 assert.equal((await run('commit --id '+id)).error.code,'ARTIFACT_VALIDATE_REQUIRED');
});

test('Text identical commit does not advance history/sequence; prior direct history keeps bytes',async()=>{
 const {run,store}=cliFixture();
 const id=(await run('create --name history.txt')).artifact_id;
 const write=text=>run('write --id '+id+' --content-ref content_inline',{content:text});
 const commit=async()=>{assert.equal((await run('validate --id '+id)).status,'SUCCESS');return run('commit --id '+id)};
 await write('v1');const first=await commit();assert.equal(first.version,1);
 await write('v1');const noop=await commit();
 assert.equal(noop.version,1);assert.equal(noop.artifact.commit_seq,first.artifact.commit_seq);
 assert.equal(noop.artifact.history_count,0);
 await write('v2');const next=await commit();assert.equal(next.version,2);
 const doc=(await store.load()).docs[0];
 assert.equal(doc.history[0].text,'v1');assert.equal(doc.history[0].sha256,sha256Hex(enc.encode('v1')));
 assert.equal(doc.changeLog.length,2);
});
