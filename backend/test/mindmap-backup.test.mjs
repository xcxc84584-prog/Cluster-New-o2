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
