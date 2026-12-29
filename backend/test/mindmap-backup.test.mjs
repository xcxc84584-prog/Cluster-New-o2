import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyRepository,encodeRepository,decodeRepository,commitEntry,materialize} from '../../modules/mind-map-note/backup-format.mjs';
const id='note1';
const snapshot=(name,nodes={})=>({meta:{id,name,createdAt:0},...nodes});
test('full, differential and incremental reconstruct exact snapshots and enforce conflict baseline',async()=>{
 const full=await commitEntry(emptyRepository(),id,snapshot('A',{'node:n1':{name:'One'}}),'full',null);
 const diff=await commitEntry(full.repo,id,snapshot('B',{'node:n1':{name:'One'},'node:n2':{name:'Two'}}),'differential',full.hash);
 assert.equal(diff.repo.notes[0].deltas.length,1);assert.deepEqual(Object.keys(diff.repo.notes[0].deltas[0].put),['meta','node:n2']);
 const inc=await commitEntry(diff.repo,id,snapshot('C',{'node:n2':{name:'Two'}}),'incremental',diff.hash);
 assert.deepEqual(inc.repo.notes[0].deltas[1].remove,['node:n1']);
 const materialized=(await decodeRepository(encodeRepository(inc.repo))).heads.get(id);
 assert.equal(materialized.hash,inc.hash);assert.deepEqual({...materialized.records},snapshot('C',{'node:n2':{name:'Two'}}));
 await assert.rejects(commitEntry(inc.repo,id,snapshot('D'),'incremental',full.hash),{code:'BACKUP_CONFLICT'});
 await assert.rejects(commitEntry(emptyRepository(),id,snapshot('A'),'differential',null),{code:'BACKUP_FULL_REQUIRED'});
 const other=await commitEntry(inc.repo,'other',{meta:{id:'other',name:'Other'}},'full',null);
 const replace=await commitEntry(other.repo,id,snapshot('D'),'full',null);
 assert.equal(replace.repo.notes.length,2);
 assert.equal(replace.repo.notes.find(e=>e.id===id).deltas.length,0);
 assert.equal((await materialize(replace.repo.notes.find(e=>e.id==='other'))).records.meta.name,'Other');
 const changed=await commitEntry(inc.repo,id,snapshot('E'),'differential',inc.hash);
 assert.equal(changed.repo.notes[0].deltas.length,1);
 assert.equal(changed.repo.notes[0].deltas[0].parent,full.hash);
});
test('tamper, malformed repository, duplicate notes and forged keys fail closed',async()=>{
 const full=await commitEntry(emptyRepository(),id,snapshot('A'),'full',null);
 const delta=await commitEntry(full.repo,id,snapshot('B'),'incremental',full.hash);
 const bad=structuredClone(delta.repo);bad.notes[0].deltas[0].put.meta.name='tampered';
 await assert.rejects(decodeRepository(JSON.stringify(bad)),{code:'BACKUP_INTEGRITY'});
 await assert.rejects(decodeRepository(JSON.stringify({...full.repo,notes:[full.repo.notes[0],full.repo.notes[0]]})),{code:'BACKUP_INVALID'});
 await assert.rejects(decodeRepository('not JSON'),{code:'BACKUP_INVALID'});
 await assert.rejects(commitEntry(emptyRepository(),id,{...snapshot('A'),['__proto__']:{polluted:true}},'full',null),{code:'BACKUP_INVALID'});
 assert.equal({}.polluted,undefined);
});

test('single-note ZIP is the existing portable repository; reject path, compression, CRC and integrity tampering',async()=>{
 const {buildNoteZip,readNoteZip}=await import('../../modules/mind-map-note/backup-zip.mjs');
 const {buildNativeFilesZip}=await import('../../modules/chat/history-zip.mjs');
 const records={meta:{id,name:'Unicode 測試 / 🌟',createdAt:1},'node:n1':{name:'a'}};
 const blob=await buildNoteZip(id,{records}),parsed=await readNoteZip(blob);
 assert.equal(parsed.id,id);assert.equal(parsed.version,1);assert.deepEqual({...parsed.head.records},records);
 const bytes=new Uint8Array(await blob.arrayBuffer());
 for(const [pos,value] of [[30,46],[8,8],[70,255],[bytes.length-14,2]]){
  const tamper=bytes.slice();tamper[pos]=value;await assert.rejects(readNoteZip(new Blob([tamper])),{code:pos===70?'BACKUP_INTEGRITY':'BACKUP_ZIP_INVALID'});
 }
 const multi=await buildNativeFilesZip([{name:'a',size:1},{name:'b',size:1}],()=>[new Uint8Array([1])]);await assert.rejects(readNoteZip(multi),{code:'BACKUP_ZIP_INVALID'});
 const repo=(await commitEntry(emptyRepository(),id,records,'full',null)).repo;repo.notes[0].full.records.meta.name='tampered';
 const raw=new TextEncoder().encode(JSON.stringify(repo));
 const validCrcInvalidHash=await buildNativeFilesZip([{name:'cluster-note.cluster-notes',size:raw.length}],()=>[raw]);
 await assert.rejects(readNoteZip(validCrcInvalidHash),{code:'BACKUP_INTEGRITY'});
 const signal=new AbortController();signal.abort();await assert.rejects(buildNoteZip(id,{records},()=>signal.signal.throwIfAborted()),{name:'AbortError'});
});

test('streamed v1 repository preserves canonical hashes and handles >64 MiB without a whole-document string',async()=>{
 const {createHash}=await import('node:crypto');
 const {hash,canonical,repositoryChunks,decodeRepositoryBlob,digestBlob}=await import('../../modules/mind-map-note/backup-format.mjs');
 // Five legal 16 MiB attachments exceed both the 64 MiB backup and old 100 MiB ZIP ceilings.
 const data=Buffer.alloc(16*1024*1024,137).toString('base64');
 const records=snapshot('🌟雪"\\\n'+ 'a'.repeat(65530)+'🌠',Object.fromEntries(Array.from({length:5},(_,i)=>['file:n'+i+':single',data])));
 const full=await commitEntry(emptyRepository(),id,records,'full',null);
 assert.equal(full.hash,createHash('sha256').update(canonical(records)).digest('hex'));
 const parts=[];for await(const bytes of repositoryChunks(full.repo)){assert.ok(bytes.length<=256*1024);parts.push(new Blob([bytes]))}
 const blob=new Blob(parts);
 assert.ok(blob.size>64*1024*1024);
 const parsed=await decodeRepositoryBlob(blob);
 assert.equal(parsed.heads.get(id).hash,full.hash);assert.equal(parsed.heads.get(id).records['file:n3:single'],data);
 assert.equal(parsed.byteHash,await digestBlob(blob));
 const delta=await commitEntry(parsed.repo,id,{...records,meta:{...records.meta,name:'changed'}},'incremental',full.hash);
 assert.deepEqual(Object.keys(delta.repo.notes[0].deltas[0].put),['meta']);
 const {buildNoteZip,readNoteZip}=await import('../../modules/mind-map-note/backup-zip.mjs');
 const zip=await buildNoteZip(id,{records});assert.ok(zip.size>100*1024*1024);
 assert.equal((await readNoteZip(zip)).head.hash,full.hash);
 const signal=new AbortController();let steps=0;
 await assert.rejects(decodeRepositoryBlob(blob,()=>{if(++steps===4)signal.abort();signal.signal.throwIfAborted()}),{name:'AbortError'});
 assert.equal(await hash({nested:'a'.repeat(65535)+'🌟\\\n'}),createHash('sha256').update(canonical({nested:'a'.repeat(65535)+'🌟\\\n'})).digest('hex'));
});
test('stream parser rejects duplicate keys, truncated escape, invalid UTF-8 and corrupt legacy hashes',async()=>{
 const {decodeRepositoryBlob}=await import('../../modules/mind-map-note/backup-format.mjs');
 for(const raw of ['{"format":1,"format":2}','{"x":"bad\\','[1,]','{"x":01}',new Uint8Array([123,255,125])]){
  await assert.rejects(decodeRepositoryBlob(new Blob([raw])),{code:'BACKUP_INVALID'});
 }
 const full=await commitEntry(emptyRepository(),id,snapshot('a'.repeat(262100)+'🌟\\\"\n'),'full',null);
 const raw=encodeRepository(full.repo);
 assert.deepEqual((await decodeRepositoryBlob(new Blob([raw]))).repo,JSON.parse(raw));
 await assert.rejects(decodeRepositoryBlob(new Blob([raw.replace(full.hash,'0'.repeat(64))])),{code:'BACKUP_INTEGRITY'});
});

test('backup progress shows processed and remaining file counts in every locale',async()=>{
 const {backupProgressText}=await import('../../modules/mind-map-note/backup-ui.mjs');
 assert.equal(backupProgressText({processed:0,remaining:null},0),'處理中...(0/—)');
 assert.equal(backupProgressText({processed:0,remaining:4},0),'處理中...(0/4)');
 assert.equal(backupProgressText({processed:3,remaining:1},0),'處理中...(3/1)');
 assert.equal(backupProgressText({processed:4,remaining:0},0),'處理中...(4/0)');
 for(let lang=0;lang<6;lang++)assert.match(backupProgressText({processed:17,remaining:2},lang),/\(17\/2\)$/);
});

test('stalled read waits abort promptly and CPU-heavy hashing yields to cancellation',async()=>{
 const {backupRead,hash}=await import('../../modules/mind-map-note/backup-format.mjs');
 const controller=new AbortController(),guard=()=>controller.signal.throwIfAborted();guard.signal=controller.signal;
 let finish;const pending=new Promise(resolve=>finish=resolve);
 const reading=backupRead(pending,guard);controller.abort();await assert.rejects(reading,{name:'AbortError'});finish('late data');
 const cpu=new AbortController(),check=()=>cpu.signal.throwIfAborted();
 const large={data:'x'.repeat(16*1024*1024)};
 const timer=setTimeout(()=>cpu.abort(),0);
 try{await assert.rejects(hash(large,check),{name:'AbortError'})}finally{clearTimeout(timer)}
});


test('read-only repository probes time out without accepting late results',async()=>{
 const {backupRead}=await import('../../modules/mind-map-note/backup-format.mjs');
 let finish;const pending=new Promise(resolve=>{finish=resolve});
 let checked=0;
 await assert.rejects(backupRead(pending,()=>{checked++},5),e=>e.code==='BACKUP_PROBE_TIMEOUT');
 finish('late permission');await Promise.resolve();assert.equal(checked,0);
});
