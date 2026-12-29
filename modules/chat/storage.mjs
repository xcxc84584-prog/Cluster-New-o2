import {normalizeConfig} from "../core/ai-profile.mjs";
import { createUsageLedger } from './usage-ledger.mjs';
import { isViewableImage } from './image-viewer.mjs';
import {isMarkdownFile,isTextFile,textMimeFor} from './artifact-host.mjs';
import {isPdfFile} from './pdf-viewer.mjs';
import {scan,digest} from '../stream/core.mjs';
import {sha256 as streamHasher} from '../stream/vendor/sha256.mjs';
import {STORAGE_POLICY,RENDER_POLICY,TRANSFER_POLICY,CHAT_REPLICA_POLICY,CHAT_LOADING_POLICY,NOTE_BACKUP_POLICY,TEXT_PLUGIN_POLICY} from '../core/ai-main-core.mjs';
// Actor-scoped encrypted IndexedDB. Only opaque room IDs and sort timestamps
// are outside encryption; transcripts, attachment names, and search text are not.
const request = r => new Promise((resolve, reject) => {
 r.onsuccess = () => resolve(r.result);
 r.onerror = () => reject(r.error);
});
const committed = t => new Promise((resolve, reject) => {
 t.oncomplete = resolve;
 t.onabort = () => reject(t.error || Error('CHAT_TRANSACTION_ABORTED'));
});
const stores = ['actors', 'rooms', 'history', 'search', 'messagePages', 'fileBodies', 'fileChunks', 'artifactChunks', 'artifactStreams', 'artifactDocuments', 'artifactTextChunks', 'libraryIndex', 'libraryProgress', 'thumbnailCache'];
export const MESSAGE_PAGE = CHAT_LOADING_POLICY.pageMessages;
const enc = new TextEncoder(), dec = new TextDecoder();
const text = value => String(value ?? '');
// Hold locks only for the current room; unrelated rooms and tabs can coexist.
const tryLock = (name, mode = 'exclusive', waitMs = 0) => new Promise((resolve, reject) => {
 let release;
 const held = new Promise(done => { release = done; });
 const signal=waitMs>0?AbortSignal.timeout(waitMs):null;
 navigator.locks.request(name, signal?{mode,signal}:{ifAvailable:true,mode}, async lock => {
  if (!lock) { resolve(null); return; }
  resolve(release);
  await held;
 }).catch(error=>signal?.aborted&&error===signal.reason?resolve(null):reject(error));
});
const revision = room => Number.isSafeInteger(room?._revision)&&room._revision>=0 ? room._revision : 0;
export const isMindMapRoom=room=>!!room?._mindMap;
const validMapScope=scope=>scope&&typeof scope==='object'&&/^[a-zA-Z0-9_-]{1,128}$/.test(scope.note||'')&&/^[a-zA-Z0-9_-]{1,128}$/.test(scope.node||'');
const fault = code => Object.assign(new Error(code), { code });

export async function openChatStore(actor) {
 // V15 used this same name exclusively for the entire actor. A shared guard
 // allows new tabs to coexist but prevents older builds from writing blindly.
 const guard = await tryLock('cluster-o2-chat-writer:' + actor, 'shared');
 if (!guard) throw fault('CHAT_CLOSE_OLD_TAB');
 const underMutation = fn => navigator.locks.request('cluster-o2-chat-mutation:' + actor, fn);
 const claims = new Map();
 const roomLock = id => 'cluster-o2-chat-room:' + JSON.stringify([actor, id]);
 let db, closed = false;
 const releaseRoom = id => { claims.get(id)?.(); claims.delete(id); };
 const close = () => {
  if (closed) return;
  closed = true;
  for (const id of claims.keys()) releaseRoom(id);
  db?.close();
  guard();
 };
 try {
  const r = indexedDB.open('cluster-o2-chat-v1', 11);
  let abandoned = false;
  r.onupgradeneeded = ev => {
   if (abandoned) { r.transaction.abort(); return; }
   if (!ev.oldVersion) r.result.createObjectStore('actors');
   if (ev.oldVersion < 2) {
    r.result.createObjectStore('rooms');
    r.result.createObjectStore('history').createIndex('recent', 'order', { unique:true });
    r.result.createObjectStore('search');
   }
   if(ev.oldVersion<3){
    r.result.createObjectStore('messagePages');
    r.result.createObjectStore('fileBodies');
   }
   if(ev.oldVersion<4)r.result.createObjectStore('fileChunks');
   if(ev.oldVersion<6)r.result.createObjectStore('documentIndex');
   if(ev.oldVersion<7){r.result.createObjectStore('libraryIndex');r.result.createObjectStore('libraryProgress');}
   if(ev.oldVersion<8)r.result.createObjectStore('thumbnailCache');
   if(ev.oldVersion<5){r.result.createObjectStore('artifactChunks');r.result.createObjectStore('artifactStreams');}
   if(ev.oldVersion<10)r.result.createObjectStore('artifactDocuments');
   if(ev.oldVersion<11)r.result.createObjectStore('artifactTextChunks');
  };
  db = await new Promise((resolve, reject) => {
   r.onblocked = () => { abandoned = true; reject(Error('CHAT_CLOSE_OLD_TAB')); };
   r.onerror = () => reject(r.error);
   r.onsuccess = () => { if (abandoned) r.result.close(); else resolve(r.result); };
  });
  db.onversionchange = close;
  const keyId = actor + ':key', legacyId = actor + ':data', pointerId = actor + ':current', credentialId = actor + ':credentials';
  const get = (store, id) => request(db.transaction(store).objectStore(store).get(id));
  const exists = (store,id) => request(db.transaction(store).objectStore(store).getKey(id)).then(key=>key!==undefined);
  const write = (names, apply) => {
   const tx = db.transaction(names, 'readwrite');
   const done = committed(tx);
   try { apply(name => tx.objectStore(name)); } catch (e) { tx.abort(); return done.catch(() => { throw e; }); }
   return done;
  };
  const key = await underMutation(async () => {
   let value = await get('actors', keyId);
   if (!value) {
    value = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await write(['actors'], s => s('actors').put(value, keyId));
   }
   return value;
  });
  const sealBytes = async (id, value) => {
   const iv = crypto.getRandomValues(new Uint8Array(12));
   const data = await crypto.subtle.encrypt({ name:'AES-GCM', iv, additionalData:enc.encode(id) }, key, value);
   return { iv, data };
  };
  const seal=(id,value)=>sealBytes(id,enc.encode(JSON.stringify(value)));
  const unsealBytes=async(id,record)=>{
   if(!record)return null;
   return new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:record.iv,additionalData:enc.encode(id)},key,record.data));
  };
  const unseal = async (id, record) => {
   const bytes=await unsealBytes(id,record);
   return bytes?JSON.parse(dec.decode(bytes)):null;
  };
  const roomKey = id => [actor, id];
  const artifactKey = id => JSON.stringify(['artifact.v1', actor, id]);
  let indexKeyPromise;
  const indexKeyId=JSON.stringify(['document-index-key.v2',actor]);
  function indexKey(){
   if(!indexKeyPromise)indexKeyPromise=underMutation(async()=>{
    if(closed)throw fault('CHAT_STORE_CLOSED');
    const stored=await get('actors',indexKeyId);if(stored)return stored;
    const secret=await crypto.subtle.generateKey({name:'HMAC',hash:'SHA-256'},false,['sign']);
    await write(['actors'],s=>s('actors').put(secret,indexKeyId));return secret;
   }).catch(error=>{indexKeyPromise=null;throw error});
   return indexKeyPromise;
  }
  function documentIndexStore(){
   const meta=JSON.stringify(['document-index-catalog.v2',actor]),memo=new Map();
   const limit=RENDER_POLICY.pdfIndex;
   const validPage=page=>Number.isSafeInteger(page)&&page>=1&&page<=RENDER_POLICY.pdfMaxPages;
   async function pageKey(document,page){
    if(typeof document!=='string'||document.length>128)return null;
    let identity;
    try{identity=JSON.parse(document)}catch{return null}
    if(!Array.isArray(identity)||identity.length!==3||identity[0]!=='pdf'||identity[1]!==limit.schema||
     typeof identity[2]!=='string'||!/^[0-9a-f]{64}$/.test(identity[2])||!validPage(page))return null;
    const canonical=JSON.stringify(identity);
    if(!memo.has(canonical)){
     if(memo.size>=limit.maxIdentifiers)memo.delete(memo.keys().next().value);
     memo.set(canonical,indexKey().then(secret=>crypto.subtle.sign('HMAC',secret,enc.encode(canonical)))
      .then(data=>Array.from(new Uint8Array(data),x=>x.toString(16).padStart(2,'0')).join(''))
      .catch(error=>{memo.delete(canonical);throw error}));
    }
    return JSON.stringify(['document-index-page.v2',actor,await memo.get(canonical),page]);
   }
   return Object.freeze({
    async read(document,page){
     if(closed)return null;
     const id=await pageKey(document,page);if(!id||closed)return null;
     return unseal(id,await get('documentIndex',id));
    },
    async write(document,page,content,bytes){
     if(closed||typeof content!=='string'||!Number.isSafeInteger(bytes)||content.length>limit.pageBytes||
      bytes>limit.pageBytes||bytes!==enc.encode(content).byteLength)return;
     const id=await pageKey(document,page);if(!id||closed)return;
     const record=await seal(id,content),size=record.data.byteLength+record.iv.byteLength;
     return underMutation(async()=>{
      if(closed)return;
      const old=await unseal(meta,await get('documentIndex',meta))||[];
      const entries=old.filter(([key])=>key!==id),obsolete=[];
      let total=entries.reduce((n,[,count])=>n+count,size),i=0;
      while(i<entries.length&&(total>limit.diskBytes||entries.length-i>=limit.maxEntries)){
       const [key,count]=entries[i++];obsolete.push(key);total-=count;
      }
      const catalog=await seal(meta,[...entries.slice(i),[id,size]]);
      if(closed)return;
      await write(['documentIndex'],s=>{const store=s('documentIndex');for(const key of obsolete)store.delete(key);store.put(record,id);store.put(catalog,meta)});
     });
    }
   });
  }
  const thumbnailCatalog=JSON.stringify(['thumbnail-catalog-v1',actor]);
  const thumbKey=(id,ref,side)=>[actor,id,ref,side];
  const thumbContext=(id,ref,side)=>JSON.stringify(['thumbnail-v1',actor,id,ref,side]);
  function thumbValid(id,ref,side){
   return typeof id==='string'&&typeof ref==='string'&&ref.length<=128&&
    [CHAT_LOADING_POLICY.thumbnailSide,CHAT_LOADING_POLICY.inlineSide,CHAT_LOADING_POLICY.previewSide].includes(side);
  }
  async function thumbnailRead(id,ref,side){
   if(closed||!thumbValid(id,ref,side))return null;
   const bytes=await unsealBytes(thumbContext(id,ref,side),await get('thumbnailCache',thumbKey(id,ref,side)));
   if(!bytes||bytes.length<2||bytes.length>CHAT_LOADING_POLICY.thumbnailMaxBytes+1||![1,2].includes(bytes[0]))return null;
   return new Blob([bytes.subarray(1)],{type:bytes[0]===1?'image/png':'image/webp'});
  }
  async function thumbnailWrite(id,ref,side,blob){
   if(closed||!thumbValid(id,ref,side)||!(blob instanceof Blob)||!['image/png','image/webp'].includes(blob.type)||blob.size>CHAT_LOADING_POLICY.thumbnailMaxBytes)return;
   const key=thumbKey(id,ref,side),bytes=new Uint8Array(blob.size+1);
   bytes[0]=blob.type==='image/png'?1:2;bytes.set(new Uint8Array(await blob.arrayBuffer()),1);
   const rec=await sealBytes(thumbContext(id,ref,side),bytes),size=rec.data.byteLength+rec.iv.byteLength;
   await underMutation(async()=>{
    // A late image decoder cannot repopulate data for a deleted room/file.
    if(closed||!(await exists('rooms',roomKey(id)))||!(await exists('fileBodies',fileKey(id,ref))))return;
    const catalog=await unseal(thumbnailCatalog,await get('actors',thumbnailCatalog))||[];
    const entries=catalog.filter(([k])=>JSON.stringify(k)!==JSON.stringify(key));
    let total=entries.reduce((sum,[,n])=>sum+n,size),remove=[];
    while(entries.length&&(total>CHAT_LOADING_POLICY.thumbnailDiskBytes||entries.length>=CHAT_LOADING_POLICY.thumbnailDiskEntries)){
     const row=entries.shift();total-=row[1];remove.push(row[0]);
    }
    const next=await seal(thumbnailCatalog,[...entries,[key,size]]);
    await write(['actors','thumbnailCache'],s=>{
     for(const k of remove)s('thumbnailCache').delete(k);
     s('thumbnailCache').put(rec,key);s('actors').put(next,thumbnailCatalog);
    });
   });
  }
  function artifactStore(id) {
   const lease=claims.get(id), assertOwner=()=>{
    if(!lease||closed||claims.get(id)!==lease)throw fault('CHAT_ROOM_NOT_OWNED');
   };
   const chunkBytes=TRANSFER_POLICY.chunkBytes;
   const manifestKey=ref=>[actor,id,ref], blockKey=(ref,i)=>[actor,id,ref,i];
   const aad=(ref,i)=>JSON.stringify(['artifact-stream-v1',actor,id,ref,i]);
   const refRange=ref=>IDBKeyRange.bound([actor,id,ref],[actor,id,ref,[]],true,true);
   const streamRange=()=>IDBKeyRange.bound([actor,id],[actor,id,[]],true,true);
   const resumeRef='pdf-resume-v1',resumeKey=manifestKey(resumeRef);
   const refs=state=>new Set((state?.docs??[]).flatMap(d=>[d.rendered?.stream,d.commit?.stream]).filter(Boolean));
   const loadResume=async()=>{
    const rec=await get('artifactStreams',resumeKey);if(!rec)return null;
    const value=await unseal(aad(resumeRef,-1),rec);
    return value?.schema===1&&/^[0-9a-f-]{36}$/.test(value.ref)&&typeof value.attempt==='string'&&
     Number.isSafeInteger(value.size)&&Number.isFinite(value.expires)?value:null;
   };
   const stale=async state=>{
    const retained=refs(state),pending=await loadResume();
    if(pending&&pending.expires>Date.now()&&!retained.has(pending.ref)){
     retained.add(resumeRef);retained.add(pending.ref);
    }
    const keys=await request(db.transaction('artifactStreams').objectStore('artifactStreams').getAllKeys(streamRange()));
    return keys.filter(k=>!retained.has(k[2]));
   };
   const purge=(s,keys)=>{for(const k of keys){s('artifactStreams').delete(k);s('artifactChunks').delete(refRange(k[2]))}};
   async function manifest(record){
    const ref=record.stream,meta=await unseal(aad(ref,-1),await get('artifactStreams',manifestKey(ref)));
    if(!meta||![undefined,1,2].includes(meta.schema)||meta.size!==record.size||meta.sha256!==record.sha256||meta.count!==Math.ceil(meta.size/chunkBytes)||(meta.schema===2&&(!Array.isArray(meta.chunkHashes)||meta.chunkHashes.length!==meta.count)))throw fault('ARTIFACT_STREAM_MISSING');
    return meta;
   }
   const binary=Object.freeze({
    async read(record,offset,length,verify=()=>{}){
     assertOwner();verify();const meta=await manifest(record),result=new Uint8Array(length);
     if(offset<0||length<1||offset+length>meta.size||length>65536)throw fault('ARTIFACT_INVALID_ARGUMENTS');
     for(let i=Math.floor(offset/chunkBytes);i<=Math.floor((offset+length-1)/chunkBytes);i++){
      assertOwner();verify();const start=i*chunkBytes,bytes=await unsealBytes(aad(record.stream,i),await get('artifactChunks',blockKey(record.stream,i)));
      if(!bytes||bytes.length!==Math.min(chunkBytes,meta.size-start))throw fault('ARTIFACT_STREAM_MISSING');
      if(meta.chunkHashes&&digest(bytes)!==meta.chunkHashes[i])throw fault('ARTIFACT_STREAM_HASH_MISMATCH');
      const lo=Math.max(offset,start),hi=Math.min(offset+length,start+bytes.length);result.set(bytes.subarray(lo-start,hi-start),lo-offset);
     }
     assertOwner();verify();return result;
    },
    async stage(blob,sha256,verify=()=>{},progress=()=>{}){
     return (await binary.stageVerified(blob,verify,progress,sha256)).stream;
    },
    async stageVerified(blob,verify=()=>{},progress=()=>{},expected,attempt=null){
     assertOwner();verify();
     if(attempt!==null&&(!/^art_[0-9a-f]{32}:[0-9a-f]{64}$/.test(attempt)||blob.size>STORAGE_POLICY.artifactFileBytes))throw fault('ARTIFACT_INVALID_ARGUMENTS');
     const prior=attempt&&await loadResume();
     const retained=prior&&refs(await unseal(artifactKey(id),await get('actors',artifactKey(id))));
     const resume=prior&&prior.expires>Date.now()&&prior.attempt===attempt&&prior.size===blob.size&&!retained.has(prior.ref);
     const ref=resume?prior.ref:crypto.randomUUID(),key=manifestKey(ref);
     // A single bounded checkpoint per owned room. On recompile, compare each
     // authenticated stored block with incoming bytes rather than assuming the
     // compiler output is deterministic or trusting a stale journal count.
     const slot=attempt&&await seal(aad(resumeRef,-1),{schema:1,ref,attempt,size:blob.size,expires:Date.now()+TRANSFER_POLICY.pdfStageResumeMs});
     assertOwner();verify();
     await write(['artifactStreams','artifactChunks'],s=>{
      if(attempt){
       if(prior&&!resume&&!retained.has(prior.ref))purge(s,[manifestKey(prior.ref)]);
       s('artifactStreams').put(slot,resumeKey);
      }
      s('artifactStreams').put({pending:true},key);
     });
     try{
      const chunkHashes=[];
      const actual=await scan(blob,{verify:()=>{assertOwner();verify()},progress,phase:'TRANSFERRING',consume:async(bytes,offset)=>{
       const i=offset/chunkBytes,block=blockKey(ref,i),associated=aad(ref,i);chunkHashes[i]=digest(bytes);
       if(resume){
        const stored=await get('artifactChunks',block);
        const plain=await unsealBytes(associated,stored).catch(()=>null);
        assertOwner();verify();
        if(plain?.length===bytes.length&&digest(plain)===chunkHashes[i])return;
       }
       const record=await sealBytes(associated,bytes);assertOwner();verify();
       await write(['artifactChunks'],s=>s('artifactChunks').put(record,block));
      }});
      if(expected!==undefined&&actual!==expected)throw fault('ARTIFACT_STREAM_HASH_MISMATCH');
      const record=await seal(aad(ref,-1),{schema:2,chunkHashes,size:blob.size,sha256:actual,count:Math.ceil(blob.size/chunkBytes)});
      assertOwner();verify();await write(['artifactStreams'],s=>s('artifactStreams').put(record,key));return {stream:ref,sha256:actual};
     }catch(e){
      const code=e?.artifactCode??e?.code;
      if(!closed&&claims.get(id)===lease&&(!attempt||['ARTIFACT_CANCELLED','ARTIFACT_DENIED','ARTIFACT_STREAM_HASH_MISMATCH'].includes(code))){
       await write(['artifactStreams','artifactChunks'],s=>purge(s,attempt?[key,resumeKey]:[key])).catch(()=>{});
      }
      throw e;
     }
    },
    async open(record,verify=()=>{},progress=()=>{}){
     assertOwner();verify();const ref=record.stream;
     const meta=await manifest(record);
     const parts=[],hash=streamHasher.create();
     for(let i=0,offset=0;i<meta.count;i++,offset+=chunkBytes){
      assertOwner();verify();const bytes=await unsealBytes(aad(ref,i),await get('artifactChunks',blockKey(ref,i)));
      if(!bytes||bytes.length!==Math.min(chunkBytes,meta.size-offset))throw fault('ARTIFACT_STREAM_MISSING');
      if(meta.chunkHashes&&digest(bytes)!==meta.chunkHashes[i])throw fault('ARTIFACT_STREAM_HASH_MISMATCH');
      hash.update(bytes);parts.push(new Blob([bytes]));progress('REASSEMBLING',offset+bytes.length,meta.size);
     }
     const blob=new Blob(parts,{type:'application/pdf'});
     assertOwner();verify();if(hash.hex()!==record.sha256)throw fault('ARTIFACT_STREAM_HASH_MISMATCH');
     return blob;
    }
   });
   // Schema 2 catalog is the only authority; bodies are encrypted separately
   // under actor/room/document AAD. The legacy reader is retained for import
   // and explicit rollback, not for normal CLI reads.
   const docKey=docId=>[actor,id,docId],docRange=()=>IDBKeyRange.bound([actor,id],[actor,id,[]],true,true);
   const docAAD=docId=>JSON.stringify(['artifact-document.v2',actor,id,docId]);
   const textKey=hash=>[actor,id,hash],textRange=docRange;
   const textAAD=hash=>JSON.stringify(['artifact-text-chunk.v1',actor,id,hash]);
   const hashPattern=/^[0-9a-f]{64}$/;
   const refsFor=d=>{
    const refs=Object.hasOwn(d,'textChunks')?Object.keys(d.textChunks||{}):d.textChunkRefs??d.chunkRefs??[];
    if(!Array.isArray(refs)||refs.some(h=>!hashPattern.test(h))||new Set(refs).size!==refs.length)throw fault('ARTIFACT_STORAGE_SCHEMA');
    return refs.slice().sort();
   };
   const textRefs=rows=>new Set(rows.flatMap(d=>d.chunkRefs??[]));
   const decodeChunk=(encoded,hash)=>{
    if(typeof encoded!=='string'&&!(encoded instanceof Uint8Array))throw fault('TEXT_CHUNK_MISSING');
    let bytes;try{bytes=encoded instanceof Uint8Array?encoded:Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))}catch{throw fault('TEXT_CHUNK_CORRUPT')}
    if(bytes.length>TEXT_PLUGIN_POLICY.chunkBytes||digest(bytes)!==hash)throw fault('TEXT_CHUNK_CORRUPT');
    return bytes;
   };
   const encodeChunk=bytes=>{let raw='';for(let at=0;at<bytes.length;at+=8192)raw+=String.fromCharCode(...bytes.subarray(at,at+8192));return btoa(raw)};
   async function readTextChunk(hash,verify){
    assertOwner();verify();const record=await get('artifactTextChunks',textKey(hash));if(!record)throw fault('TEXT_CHUNK_MISSING');
    let bytes;try{bytes=await unsealBytes(textAAD(hash),record)}catch{throw fault('TEXT_CHUNK_CORRUPT')}
    assertOwner();verify();if(!bytes||bytes.length>TEXT_PLUGIN_POLICY.chunkBytes||digest(bytes)!==hash)throw fault('TEXT_CHUNK_CORRUPT');
    return bytes;
   }
   function storedDoc(doc){
    if(doc.kind!=='text')return doc;
    const {textChunks,textChunkErrors,...rest}=doc;
    return {...rest,textChunkRefs:refsFor(doc)};
   }
   // Select only chunks needed by this command. Metadata and delete need none,
   // append needs at most an incomplete tail; patch/full validation read draft.
   function requiredTextChunks(doc,action,params){
    const manifest=action==='export'?doc.commit?.manifest:doc.manifest;
    const chunks=manifest?.chunks??[];
    if(action==='append')return chunks.length&&chunks.at(-1).length<TEXT_PLUGIN_POLICY.chunkBytes?[chunks.at(-1)]:[];
    if(action==='read-range'){
     const offset=Number(params?.offset),length=Number(params?.length);
     if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(length)||length<=0||length>TEXT_PLUGIN_POLICY.maxReadRangeBytes)return [];
     const lo=Math.max(0,offset-3),hi=Math.min(manifest?.size??0,offset+length+3);
     return chunks.filter(c=>c.offset+c.length>lo&&c.offset<hi);
    }
    return ['read','patch','validate','commit','export'].includes(action)?chunks:[];
   }
   const catalog=async()=>unseal(artifactKey(id),await get('actors',artifactKey(id)));
   const project=d=>{
    if(typeof d?.id!=='string'||!d.id||d.id.length>180||!Number.isSafeInteger(d.draftSize)||d.draftSize<0)throw fault('ARTIFACT_STORAGE_SCHEMA');
    const meta=record=>record?{size:record.size,sha256:record.sha256??null,version:record.version??null,...(record.stream?{stream:record.stream}:{})}:null;
    return {id:d.id,kind:d.kind??'md',draftSize:d.draftSize,revision:d.revision??0,draftSha:d.draftSha??null,commit:meta(d.commit),rendered:meta(d.rendered),...(d.kind==='text'?{chunkRefs:refsFor(d),historyBytes:d.historyBytes??(d.history??[]).reduce((n,h)=>n+(h.size??0),0)}:{})};
   };
   const checked=state=>{
    if(!state||![1,2].includes(state.schema)||!Array.isArray(state.docs)||!Array.isArray(state.receipts))throw fault('ARTIFACT_STORAGE_SCHEMA');
    if(state.schema===2){
     if(typeof state.epoch!=='string'||!state.epoch||!Number.isSafeInteger(state.generation)||state.generation<0||new Set(state.docs.map(d=>d.id)).size!==state.docs.length)throw fault('ARTIFACT_STORAGE_SCHEMA');
     for(const row of state.docs)project(row);
    }
    return state;
   };
   async function readDoc(meta,verify,{action=null,params=null,all=false}={}){
    assertOwner();verify();const body=await unseal(docAAD(meta.id),await get('artifactDocuments',docKey(meta.id)));
    assertOwner();verify();if(!body)throw fault('ARTIFACT_STORAGE_SCHEMA');
    const projection=project(body);if(!Object.hasOwn(meta,'chunkRefs'))delete projection.chunkRefs;if(!Object.hasOwn(meta,'historyBytes'))delete projection.historyBytes;
    if(JSON.stringify(projection)!==JSON.stringify(meta))throw fault('ARTIFACT_STORAGE_SCHEMA');
    // Older schema-2 preview builds stored inline chunks. Only migration reads
    // those; a published v1 split catalog always contains independent records.
    if(body.kind!=='text'||!Object.hasOwn(body,'textChunkRefs'))return body;
    const refs=refsFor(body),wanted=all?refs:requiredTextChunks(body,action,params).map(c=>c.sha256);
    const textChunks=Object.fromEntries(refs.map(h=>[h,null])),textChunkErrors={};
    for(const hash of new Set(wanted)){
     if(!Object.hasOwn(textChunks,hash)){if(all)throw fault('TEXT_CHUNK_MISSING');continue}
     try{const bytes=await readTextChunk(hash,verify);textChunks[hash]=all?encodeChunk(bytes):bytes}
     catch(e){if(all||!['TEXT_CHUNK_MISSING','TEXT_CHUNK_CORRUPT'].includes(e.code))throw e;textChunkErrors[hash]=e.code}
    }
    delete body.textChunkRefs;body.textChunks=textChunks;if(Object.keys(textChunkErrors).length)body.textChunkErrors=textChunkErrors;
    return body;
   }
   async function save(state,verify=()=>{}){
    // Compatibility writer only accepts a not-yet-migrated room. A legacy
    // caller cannot silently replace a published schema 2 catalog.
    assertOwner();verify();const k=artifactKey(id),value=await seal(k,state);
    return underMutation(async()=>{
     assertOwner();verify();if((await catalog())?.schema===2)throw fault('ARTIFACT_STORAGE_SCHEMA');
     const keys=await stale(state);assertOwner();verify();return write(['actors','artifactStreams','artifactChunks'],s=>{s('actors').put(value,k);purge(s,keys)});
    });
   }
   async function load(verify=()=>{}){
     assertOwner();verify();const value=await catalog();assertOwner();
     if(value)checked(value);
     if(value?.schema===2){
      const docs=[];for(const row of value.docs)docs.push(await readDoc(row,verify,{all:true}));
      const current=await catalog();if(current?.schema!==2||current.epoch!==value.epoch||current.generation!==value.generation)throw fault('ARTIFACT_VERSION_CONFLICT');
      return {schema:1,docs,receipts:value.receipts,...(value.repairAttempts?{repairAttempts:value.repairAttempts}:{})};
     }
     await underMutation(async()=>{const keys=await stale(value);assertOwner();verify();if(keys.length)await write(['artifactStreams','artifactChunks'],s=>purge(s,keys))});
     // Migrate earlier V33 inline PDF outputs on the next owned read.
     let migrated=false;
     for(const d of value?.docs??[])if(d.kind==='pdf')for(const output of [d.rendered,d.commit]){
      if(!output?.data||output.stream)continue;
      const parts=[];for(let i=0;i<output.data.length;i+=4*65536)parts.push(new Blob([Uint8Array.from(atob(output.data.slice(i,i+4*65536)),c=>c.charCodeAt(0))]));
      const blob=new Blob(parts,{type:'application/pdf'});if(blob.size!==output.size)throw fault('ARTIFACT_STREAM_HASH_MISMATCH');
      output.stream=await binary.stage(blob,output.sha256,()=>{assertOwner();verify()});delete output.data;migrated=true;
     }
     if(migrated)await save(value,()=>{assertOwner();verify()});
     return value;
   }
   async function ensureScoped(verify){
    assertOwner();verify();const existing=await catalog();if(existing?.schema===2&&existing.chunkFormat===1)return checked(existing);
    // Reuse the prior inline-PDF migration before document splitting. Legacy
    // records remain authoritative until the entire new transaction commits.
    if(existing?.schema!==2)await load(verify);
    return underMutation(async()=>{
     assertOwner();verify();const legacy=await catalog();if(legacy?.schema===2&&legacy.chunkFormat===1)return checked(legacy);
     let old=legacy?checked(legacy):{schema:1,docs:[],receipts:[]};
     if(old.schema===2){const docs=[];for(const row of old.docs)docs.push(await readDoc(row,verify,{all:true}));old={...old,docs}}

     const rows=old.docs.map(project);
     if(new Set(rows.map(d=>d.id)).size!==rows.length)throw fault('ARTIFACT_STORAGE_SCHEMA');
     const header={schema:2,chunkFormat:1,epoch:crypto.randomUUID(),generation:0,docs:rows,receipts:old.receipts,...(old.repairAttempts?{repairAttempts:old.repairAttempts}:{})};
     const bodies=[],chunks=new Map();for(const d of old.docs){
      assertOwner();verify();
      if(d.kind==='text')for(const [hash,encoded] of Object.entries(d.textChunks||{})){const bytes=decodeChunk(encoded,hash);if(!chunks.has(hash))chunks.set(hash,await sealBytes(textAAD(hash),bytes))}
      bodies.push([docKey(d.id),await seal(docAAD(d.id),storedDoc(d))])
     }
     const encrypted=await seal(artifactKey(id),header);assertOwner();verify();
     await write(['actors','artifactDocuments','artifactTextChunks'],s=>{s('artifactDocuments').delete(docRange());s('artifactTextChunks').delete(textRange());for(const [k,v] of bodies)s('artifactDocuments').put(v,k);for(const [hash,v] of chunks)s('artifactTextChunks').put(v,textKey(hash));s('actors').put(encrypted,artifactKey(id))});
     return header;
    });
   }
   async function openScoped(target,verify=()=>{},route={}){
    const header=await ensureScoped(verify);
    let generation=header.generation,priorRows=header.docs;
    // All non-target entries are metadata stubs for existing room budgets.
    // No unrelated document ciphertext or body is loaded.
    const docs=[];for(const row of header.docs)docs.push(row.id===target?await readDoc(row,verify,{action:route.action,params:route.params}):structuredClone(row));
    const current=await catalog();assertOwner();verify();if(current?.schema!==2||current.epoch!==header.epoch||current.generation!==generation)throw fault('ARTIFACT_VERSION_CONFLICT');
    const loadedHashes=new Set(Object.entries(docs.find(d=>d.id===target)?.textChunks??{}).filter(([,value])=>typeof value==='string'||value instanceof Uint8Array).map(([hash])=>hash));
    const state={schema:1,docs,receipts:structuredClone(header.receipts),...(header.repairAttempts?{repairAttempts:structuredClone(header.repairAttempts)}:{})};
    async function persist(next,guard=verify,changedId=null){
     assertOwner();guard();checked(next);
     if(next.schema!==1)throw fault('ARTIFACT_STORAGE_SCHEMA');
     const rows=next.docs.map(project);
     if(new Set(rows.map(d=>d.id)).size!==rows.length||changedId!==null&&(target&&changedId!==target))throw fault('ARTIFACT_STORAGE_SCHEMA');
     // No command can alter another document's metadata or body.
     if(JSON.stringify(rows.filter(d=>d.id!==changedId))!==JSON.stringify(priorRows.filter(d=>d.id!==changedId)))throw fault('ARTIFACT_STORAGE_SCHEMA');
     if(changedId!==null&&!target&&priorRows.some(d=>d.id===changedId))throw fault('ARTIFACT_STORAGE_SCHEMA');
     const body=changedId&&next.docs.find(d=>d.id===changedId);
     const encryptedBody=body?await seal(docAAD(changedId),storedDoc(body)):null;
     const oldRefs=textRefs(priorRows),newRefs=textRefs(rows),chunkWrites=[];
     if(body?.kind==='text')for(const [hash,encoded] of Object.entries(body.textChunks||{})){
      if(encoded===null){if(!oldRefs.has(hash))throw fault('TEXT_CHUNK_MISSING');continue}
      if(oldRefs.has(hash)&&loadedHashes.has(hash))continue;
      const bytes=decodeChunk(encoded,hash);
      if(oldRefs.has(hash)){try{await readTextChunk(hash,guard);continue}catch(e){if(!['TEXT_CHUNK_MISSING','TEXT_CHUNK_CORRUPT'].includes(e.code))throw e}}
      chunkWrites.push([hash,await sealBytes(textAAD(hash),bytes)]);
     }
     const chunkDeletes=[...oldRefs].filter(hash=>!newRefs.has(hash));
     const newHeader={schema:2,chunkFormat:1,epoch:header.epoch,generation:generation+1,docs:rows,receipts:next.receipts,...(next.repairAttempts?{repairAttempts:next.repairAttempts}:{})};
     const encrypted=await seal(artifactKey(id),newHeader);
     return underMutation(async()=>{
      assertOwner();guard();const current=await catalog();if(current?.schema!==2||current.epoch!==header.epoch||current.generation!==generation)throw fault('ARTIFACT_VERSION_CONFLICT');
      const keys=await stale(newHeader);assertOwner();guard();
      await write(['actors','artifactDocuments','artifactStreams','artifactChunks','artifactTextChunks'],s=>{
       for(const hash of chunkDeletes)s('artifactTextChunks').delete(textKey(hash));for(const [hash,value] of chunkWrites)s('artifactTextChunks').put(value,textKey(hash));
       if(changedId){if(encryptedBody)s('artifactDocuments').put(encryptedBody,docKey(changedId));else s('artifactDocuments').delete(docKey(changedId))}
       s('actors').put(encrypted,artifactKey(id));purge(s,keys)
      });
      generation=newHeader.generation;priorRows=rows;
     });
    }
    return Object.freeze({state,save:persist,binaryTextChunks:true});
   }
   async function rollback(verify=()=>{}){
    return underMutation(async()=>{
     assertOwner();verify();const header=await catalog();if(!header||header.schema===1)return;
     checked(header);const docs=[];for(const row of header.docs)docs.push(await readDoc(row,verify,{all:true}));
     const old={schema:1,docs,receipts:header.receipts,...(header.repairAttempts?{repairAttempts:header.repairAttempts}:{})};
     const value=await seal(artifactKey(id),old);assertOwner();verify();
     await write(['actors','artifactDocuments','artifactTextChunks'],s=>{s('actors').put(value,artifactKey(id));s('artifactDocuments').delete(docRange());s('artifactTextChunks').delete(textRange())});
    });
   }
   return Object.freeze({binary,load,save,openScoped,rollback,runExclusive:fn=>navigator.locks.request('cluster-o2-artifact-operation:'+JSON.stringify([actor,id]),fn)});
  }

  function templateStore(){
   const indexKey=JSON.stringify(['pdf-template-index.v1',actor]),bodyKey=id=>JSON.stringify(['pdf-template-body.v1',actor,id]);
   return Object.freeze({run:(fn,guard)=>navigator.locks.request('cluster-o2-pdf-template:'+actor,async()=>{
    if(closed)throw fault('CHAT_STORE_CLOSED');guard();
    const index=await unseal(indexKey,await get('actors',indexKey))??{schema:1,templates:[]};
    return fn({index,read:async id=>unseal(bodyKey(id),await get('actors',bodyKey(id))),
     commit:async(next,changes,verify)=>{
      const sealed=await seal(indexKey,next),bodies=await Promise.all((changes.puts??(changes.put?[changes.put]:[])).map(async b=>({id:b.id,record:await seal(bodyKey(b.id),b.value)})));
      if(closed)throw fault('CHAT_STORE_CLOSED');verify();
      await write(['actors'],s=>{const records=s('actors');records.put(sealed,indexKey);for(const b of bodies)records.put(b.record,bodyKey(b.id));for(const id of changes.remove??[])records.delete(bodyKey(id));});
     }});
   })});
  }
  const context = (kind, id) => JSON.stringify([kind, actor, id]);
  const sliceRange = (id, before) => IDBKeyRange.bound([actor,id], before === undefined ? [actor,id,[]] : [actor,id,before], true,true);
  const messageKey = (id, seq) => [actor,id,seq], fileKey = (id, ref) => [actor,id,ref];
  const payloadContext = (kind,id,ref) => JSON.stringify([kind,actor,id,ref]);
  const readHeader = async id => unseal(context('room', id), await get('rooms', roomKey(id)));
  const readRecord = (id,seq) => get('messagePages', messageKey(id,seq));
  const openMessage = (id,seq,record) => unseal(payloadContext('message',id,seq),record);
  const cache = new Map(), persistedFiles = new Map();
  const cacheRoom = id => {
   if (!cache.has(id)) cache.set(id,new Map());
   return cache.get(id);
  };
  const chunkBytes=STORAGE_POLICY.markdownAttachmentChunkBytes;
  const chunkKey=(id,ref,index)=>[actor,id,ref,index];
  const chunkContext=(id,ref,index)=>payloadContext('file-chunk',id,[ref,index]);
  const chunkRange=(id,ref)=>IDBKeyRange.bound([actor,id,ref],[actor,id,ref,[]],true,true);
  const format='markdown-chunks-v1';
  const readFileBody=async(id,ref)=>unseal(payloadContext('file',id,ref),await get('fileBodies',fileKey(id,ref)));
  // Read and authenticate one binary block at a time. Descriptors are encrypted
  // with their room or message; the independent manifest authenticates lengths.
  async function *fileChunks(id,descriptor,limit=descriptor.size){
   const ref=descriptor._file;
   const meta=ref?await readFileBody(id,ref):null;
   if(meta?.format!==format||!(isMarkdownFile(descriptor)||isPdfFile(descriptor)||isTextFile(descriptor))||meta.size!==descriptor.size||
      meta.count!==Math.ceil(meta.size/chunkBytes)||meta.chunkBytes!==chunkBytes)throw fault('CHAT_ATTACHMENT_MISSING');
   const end=Math.min(limit,meta.size);
   for(let i=0,offset=0;offset<end;i++,offset+=chunkBytes){
    const part=await unsealBytes(chunkContext(id,ref,i),await get('fileChunks',chunkKey(id,ref,i)));
    if(!part||part.length!==Math.min(chunkBytes,meta.size-offset))throw fault('CHAT_ATTACHMENT_MISSING');
    yield part.subarray(0,Math.min(part.length,end-offset));
   }
  }
  async function fileRange(id,descriptor,begin,end){
   if(!Number.isSafeInteger(begin)||!Number.isSafeInteger(end)||begin<0||end<=begin||end>descriptor.size)throw fault('CHAT_ATTACHMENT_RANGE');
   if(descriptor._blob instanceof Blob)return new Uint8Array(await descriptor._blob.slice(begin,end).arrayBuffer());
   const ref=descriptor._file,meta=ref?await readFileBody(id,ref):null;
   if(meta?.format!==format||!(isPdfFile(descriptor)||isMarkdownFile(descriptor)||isTextFile(descriptor))||meta.size!==descriptor.size||
      meta.count!==Math.ceil(meta.size/chunkBytes)||meta.chunkBytes!==chunkBytes)throw fault('CHAT_ATTACHMENT_MISSING');
   const output=new Uint8Array(end-begin);
   for(let i=Math.floor(begin/chunkBytes);i<=Math.floor((end-1)/chunkBytes);i++){
    const at=i*chunkBytes,part=await unsealBytes(chunkContext(id,ref,i),await get('fileChunks',chunkKey(id,ref,i)));
    if(!part||part.length!==Math.min(chunkBytes,meta.size-at))throw fault('CHAT_ATTACHMENT_MISSING');
    const lo=Math.max(begin,at),hi=Math.min(end,at+part.length);output.set(part.subarray(lo-at,hi-at),lo-begin);
   }
   return output;
  }
  const encodePart=bytes=>{
   let raw='';for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
   return btoa(raw);
  };
  const file = async (id, descriptor) => {
   if (typeof descriptor?.data === 'string') return descriptor;
   if(descriptor?._blob instanceof Blob||descriptor?._chunked===true){
    const parts=[];
    if(descriptor._blob instanceof Blob){
     for(let offset=0;offset<descriptor.size;offset+=chunkBytes)
      parts.push(encodePart(new Uint8Array(await descriptor._blob.slice(offset,offset+chunkBytes).arrayBuffer())));
    }else for await(const part of fileChunks(id,descriptor))parts.push(encodePart(part));
    const {_blob,_chunked,...clean}=descriptor;
    const mime=isPdfFile(descriptor)?'application/pdf':isTextFile(descriptor)?(descriptor.type||textMimeFor(descriptor.name)):'text/markdown';
    return {...clean,data:'data:'+mime+';base64,'+parts.join('')};
   }
   const ref=descriptor?._file;
   if(!ref)throw fault('CHAT_ATTACHMENT_MISSING');
   const data=await readFileBody(id,ref);
   if(typeof data!=='string')throw fault('CHAT_ATTACHMENT_MISSING');
   return {...descriptor,data};
  };
  async function markdownBlob(id,descriptor){
   if(descriptor?._blob instanceof Blob)return descriptor._blob;
   const parts=[];
   for await(const bytes of fileChunks(id,descriptor))parts.push(new Blob([bytes]));
   return new Blob(parts,{type:'application/octet-stream'});
  }
  async function markdownPreview(id,descriptor){
   const limit=RENDER_POLICY.markdownSourcePreviewBytes;
   const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
   if(descriptor?._blob instanceof Blob)return decoder.decode(await descriptor._blob.slice(0,limit).arrayBuffer(),{stream:descriptor.size>limit});
   let prefix='';
   for await(const bytes of fileChunks(id,descriptor,limit))prefix+=decoder.decode(bytes,{stream:true});
   return prefix;
  }
  async function sealFile(id,ref,descriptor,data,blob){
   if(descriptor._chunked!==true)return {record:await seal(payloadContext('file',id,ref),data),chunks:[]};
   const chunks=[],start=typeof data==='string'?data.indexOf(',')+1:0;
   if(blob&&blob.size!==descriptor.size||!blob&&(!start||!data.slice(0,start-1).endsWith(';base64')||data.length-start!==4*Math.ceil(descriptor.size/3)))
    throw fault('CHAT_ATTACHMENT_MISSING');
   for(let i=0,offset=0;offset<descriptor.size;i++,offset+=chunkBytes){
    const length=Math.min(chunkBytes,descriptor.size-offset);
    const from=start+offset/3*4;
    const bytes=blob?new Uint8Array(await blob.slice(offset,offset+length).arrayBuffer()):Uint8Array.from(atob(data.slice(from,from+4*Math.ceil(length/3))),c=>c.charCodeAt(0));
    if(bytes.length!==length)throw fault('CHAT_ATTACHMENT_MISSING');
    chunks.push(await sealBytes(chunkContext(id,ref,i),bytes));
   }
   return {record:await seal(payloadContext('file',id,ref),{format,size:descriptor.size,count:chunks.length,chunkBytes}),chunks};
  }
  const page = async (id, before, limit = MESSAGE_PAGE, memoize = true, target = db.transaction('messagePages').objectStore('messagePages')) => {
   const max = Math.max(1,Math.min(MESSAGE_PAGE,Number(limit)||MESSAGE_PAGE));
   const records = await new Promise((resolve,reject) => {
    const rows=[], r=target.openCursor(sliceRange(id,before),'prev');
    r.onerror=()=>reject(r.error);
    r.onsuccess=()=>{
     const cursor=r.result;
     if(!cursor){resolve(rows);return}
     rows.push([cursor.primaryKey[2],cursor.value]);
     if(rows.length > max)resolve(rows);else cursor.continue();
    };
   });
   const older=records.length > max ? records[max-1][0] : null;
   const messages=await Promise.all(records.slice(0,max).reverse().map(async ([seq,entry]) => {
    const value=await openMessage(id,seq,entry);
    if(memoize&&claims.has(id))cacheRoom(id).set(seq,{hash:digest(enc.encode(JSON.stringify(value))),indexed:!!value.favorite||!!value.files?.length});
    return value;
   }));
   return {messages,older};
  };
  // A sparse, encrypted attachment/favorite projection. The index never holds
  // attachment bytes or non-favorite message text. Legacy rooms are backfilled
  // in bounded pages, under the same revision fence as normal writes.
  const libraryContext=(id,seq)=>payloadContext('library-index-v1',id,seq);
  const project=m=>({files:m.files, favorite:!!m.favorite,text:m.favorite?m.text:''});
  const projection=async(id,m)=>m.favorite||m.files.length?seal(libraryContext(id,m._seq),project(m)):null;
  const matches=(m,kind,q)=>kind==='favorites'?m.favorite&&text(m.text+' '+m.files.map(f=>f.name).join(' ')).toLowerCase().includes(q):
   m.files.some(f=>(kind==='images')===(f._viewable===true)&&text(kind==='images'?f.name:f.name+' '+(f.type||'')).toLowerCase().includes(q));
  const progressContext=id=>context('library-progress-v1',id);
  async function libraryPage(id,kind,query='',before){
   if(closed||!['images','docs','favorites'].includes(kind))throw fault('INVALID_CHAT_LIBRARY');
   const q=text(query).toLowerCase(), progress=await unseal(progressContext(id),await get('libraryProgress',roomKey(id)));
   if(progress?.complete){
    const records=await new Promise((resolve,reject)=>{
     const rows=[],r=db.transaction('libraryIndex').objectStore('libraryIndex').openCursor(sliceRange(id,before),'prev');
     r.onerror=()=>reject(r.error);r.onsuccess=()=>{
      const c=r.result;if(!c){resolve(rows);return}
      rows.push([c.primaryKey[2],c.value]);if(rows.length>MESSAGE_PAGE)resolve(rows);else c.continue();
     };
    });
    const batch=records.slice(0,MESSAGE_PAGE);
    const keep=await Promise.all(batch.map(async([seq,value])=>matches(await unseal(libraryContext(id,seq),value),kind,q)?seq:null));
    const rows=await Promise.all(keep.filter(seq=>seq!==null).map(async seq=>openMessage(id,seq,await readRecord(id,seq))));
    return {messages:rows.filter(m=>m&&matches(m,kind,q)),older:records.length>MESSAGE_PAGE?batch.at(-1)[0]:null};
   }
   const header=await readHeader(id);
   const batch=await page(id,before,MESSAGE_PAGE,false);
   // Only advance a contiguous migration checkpoint. A concurrent write or
   // deletion invalidates the prepared batch; readers still get the legacy page.
   if(header&&(progress?.before??undefined)===before){
    const rows=await Promise.all(batch.messages.map(async m=>[m._seq,await projection(id,m)]));
    const next=await seal(progressContext(id),{complete:batch.older===null,before:batch.older});
    await underMutation(async()=>{
     if(closed||revision(await readHeader(id))!==revision(header)||!(await readHeader(id)))return;
     const latest=await unseal(progressContext(id),await get('libraryProgress',roomKey(id)));
     if(latest?.complete||(latest?.before??undefined)!==before)return;
     await write(['libraryIndex','libraryProgress'],s=>{
      for(const [seq,value] of rows){if(value)s('libraryIndex').put(value,messageKey(id,seq));else s('libraryIndex').delete(messageKey(id,seq));}
      s('libraryProgress').put(next,roomKey(id));
     });
    });
   }
   return {messages:batch.messages.filter(m=>matches(m,kind,q)).reverse(),older:batch.older};
  }
  async function *iterate(id) {
   let older;
   do {
    const chunk=await page(id,older,MESSAGE_PAGE,false);
    // Callers which need chronological order assemble bounded pages in reverse.
    yield chunk.messages;
    older=chunk.older;
   } while(older !== null);
  }
  const allMessages = async id => {
   const batches=[];
   for await(const batch of iterate(id))batches.push(batch);
   return batches.reverse().flat();
  };
  // AI context reads only the newest bounded pages; exports retain all history.
  const recentMessages=async(id,limit)=>{
   if(!Number.isSafeInteger(limit)||limit<1)throw fault('AI_HISTORY_LIMIT');
   const batches=[];let count=0;
   for await(const batch of iterate(id)){batches.push(batch);count+=batch.length;if(count>=limit)break;}
   return batches.reverse().flat().slice(-limit);
  };
  const hydrate = async (id,messages,{streamAttachments=false}={}) => {
   const out=[];
   for(const m of messages){
    const bare={...m,files:[]};delete bare._seq;
    for(const f of m.files||[]){
     if(streamAttachments&&f._chunked){bare.files.push(f);continue;}
     const full={...await file(id,f)};delete full._file;delete full._viewable;
     bare.files.push(full);
    }
    out.push(bare);
   }
   return out;
  };
  const stripFiles = async (id,files,items) => {
   const out=[];
   for(const f of files||[]){
    const {data,_blob,...descriptor}=f;
    const ref=typeof f._file === 'string' && f._file ? f._file : crypto.randomUUID();
    if(typeof data === 'string'||_blob instanceof Blob){
     const known=persistedFiles.get(id)?.get(ref);
     descriptor._viewable=known??isViewableImage(f);
     delete descriptor._chunked;
     if(isPdfFile(descriptor)||isTextFile(descriptor)&&_blob instanceof Blob||(isMarkdownFile(descriptor)||isTextFile(descriptor))&&descriptor.size>RENDER_POLICY.markdownRenderBytes)descriptor._chunked=true;
     if(_blob instanceof Blob&&!descriptor._chunked)throw fault('CHAT_ATTACHMENT_MISSING');
     if(known===undefined&&!items.has(ref))
      items.set(ref,{...await sealFile(id,ref,descriptor,data,_blob),viewable:descriptor._viewable});
    }
    else if(!f._file)throw fault('CHAT_ATTACHMENT_MISSING');
    out.push({...descriptor,_file:ref});
   }
   return out;
  };
  const indexMessage = (id,seq,message,fileItems) => stripFiles(id,message.files,fileItems)
   .then(files => ({...message,_seq:seq,files}));
  function firstTitle(messages) {
   const first = messages.find(m => m.role==='user' && text(m.text).trim());
   return first ? {seq:first._seq,title:first.text.trim().split('\n')[0]} : null;
  }
  const summarize = room => {
   const title = room.customName || room._title?.title || room._firstFile || room.draft || room.pending?.[0]?.name || '';
   const run=room.run;
   const taskStatus=run?.state===0?'RUNNING':run?.state===1?'COMPLETED':
    run?.state===2&&['TOOL_READY','ROUND_READY'].includes(run.checkpoint?.status)?'CHECKPOINTED':
    run?.state===2?'STOPPED':null;
   return {id:room.id,title:title.slice(0,300),time:room.time,taskStatus};
  };
  async function prepareSplit(room, previous, deleted = [], migrating = false, keepRemovedFiles = false) {
   if (typeof room.id !== 'string' || !room.id) throw fault('INVALID_CHAT_ID');
   const id=room.id, prior=previous?._paged?previous:null;
   const files=new Map(), entries=[], rendered=[];
   const {messages=[], ...metadata}=room;
   const removed=new Set(deleted);
   let nextSeq=prior?._nextSeq||0;
   for(const m of messages){
    const seq=migrating||!Number.isSafeInteger(m._seq)?nextSeq:m._seq;
    if(seq<0||removed.has(seq))throw fault('CHAT_MESSAGE_SEQUENCE');
    nextSeq=Math.max(nextSeq,seq+1);
    const value=await indexMessage(id,seq,m,files);
    const serialized=JSON.stringify(value);
    if(cache.get(id)?.get(seq)?.hash!==digest(enc.encode(serialized)))
     entries.push([seq,await seal(payloadContext('message',id,seq),value),serialized,await projection(id,value)]);
    rendered.push(value);
   }
   const pending=await stripFiles(id,room.pending,files);
   const favoriteFiles=await stripFiles(id,room.favoriteFiles,files);
   const keepFile = new Set([...favoriteFiles,...pending,...rendered.flatMap(m=>m.files)].map(f=>f._file));
   const fileDeletes=[];
   for(const f of prior?.pending||[])if(!keepFile.has(f._file))fileDeletes.push(f._file);
   for(const [seq,_,encoded] of entries){
    if(!prior||seq>=prior._nextSeq)continue;
    const next=JSON.parse(encoded);
    if(!next.files.some(f=>f.artifactId))continue;
    const previous=await openMessage(id,seq,await readRecord(id,seq));
    for(const old of previous?.files||[]){
     if(old.artifactId&&!keepFile.has(old._file)&&next.files.some(f=>f.artifactId===old.artifactId))fileDeletes.push(old._file);
    }
   }
   if(!keepRemovedFiles)for(const seq of removed){
    const old=await openMessage(id,seq,await readRecord(id,seq));
    for(const f of old?.files||[])if(!keepFile.has(f._file))fileDeletes.push(f._file);
   }
   const title=firstTitle(rendered);
   const oldTitle=prior?._title;
   let savedTitle=oldTitle && !removed.has(oldTitle.seq) && !rendered.some(m=>m._seq===oldTitle.seq)
    && (!title||title.seq>oldTitle.seq) ? oldTitle : title;
   if(!savedTitle && prior && oldTitle && (removed.has(oldTitle.seq)||rendered.some(m=>m._seq===oldTitle.seq))){
    // The generated title's source was edited/deleted. Look only as far back
    // as needed and respect the pending changes in this transaction.
    const changes=new Map(rendered.map(m=>[m._seq,m]));
    for await(const batch of iterate(id)){
     for(const old of batch){
      if(removed.has(old._seq))continue;
      const m=changes.get(old._seq)||old, candidate=firstTitle([m]);
      if(candidate&&(!savedTitle||candidate.seq<savedTitle.seq))savedTitle=candidate;
     }
    }
   }
   const oldCount=prior?._count||0;
   const added=rendered.filter(m=>m._seq>=(prior?._nextSeq||0)).length;
   const count=oldCount+added-removed.size;
   if(count<0)throw fault('CHAT_MESSAGE_SEQUENCE');
   // Keep a filename fallback in sync without opening older message pages.
   const knownFirst=prior?._firstFileSeq;
   const firstRemoved=removed.has(knownFirst??0);
   const first=firstRemoved?rendered[0]:rendered.find(m=>m._seq===(knownFirst??0));
   const fallback=first?first.files[0]?.name||'':firstRemoved?'':prior?._firstFile||rendered[0]?.files?.[0]?.name||'';
   const firstFileSeq=first?first._seq:firstRemoved?undefined:knownFirst??(prior?._firstFile?undefined:rendered[0]?._seq);
   const changeCount=entries.length+removed.size;
   const _replicaPatch=prior&&changeCount<=CHAT_REPLICA_POLICY.patchRows?
    {base:revision(prior),changed:entries.map(([seq])=>seq),removed:[...removed]}:null;
   // Room revision includes drafts and streaming text; library revision changes
   // only when a resource projection can change. Inspect removed projections
   // even during lazy migration, when the sparse index is not yet complete.
   let libraryChanged=!prior||removed.size>0||
    JSON.stringify(prior.favoriteFiles||[])!==JSON.stringify(favoriteFiles);
   if(!libraryChanged)for(const [seq,,,projected] of entries){
    if(projected){libraryChanged=true;break;}
    if(seq<prior._nextSeq){
     const known=cache.get(id)?.get(seq);
     if(known){if(known.indexed){libraryChanged=true;break;}continue;}
     const old=await openMessage(id,seq,await readRecord(id,seq));
     if(old&&(old.favorite||old.files?.length)){libraryChanged=true;break;}
    }
   }
   const libraryRevision=(prior?._libraryRevision??0)+Number(libraryChanged);
   const body={...metadata,pending,favoriteFiles,_libraryRevision:libraryRevision,_revision:revision(previous)+1,_replicaPatch,_paged:true,_nextSeq:nextSeq,_count:count,_title:savedTitle,
    _firstFile:fallback,_firstFileSeq:firstFileSeq};
   const note=!isMindMapRoom(body)&&(count||body.customName||body.draft||pending.length) ? await seal(context('history',id),summarize(body)) : null;
   return {id,body:await seal(context('room',id),body),note,entries,files,removed,fileDeletes,libraryRevision,
    libraryProgress:!prior?await seal(progressContext(id),{complete:true}):null,
    order:[actor,Date.parse(body.time)||0,id]};
  }
  const putRoom = (s,entry) => {
   const {id}=entry,k=roomKey(id);
   s('rooms').put(entry.body,k);
   if(entry.note)s('history').put({...entry.note,order:entry.order},k);
   else s('history').delete(k);
   s('search').delete(k);
   if(entry.libraryProgress)s('libraryProgress').put(entry.libraryProgress,k);
   for(const [seq,item,_,projected] of entry.entries){
    const key=messageKey(id,seq);s('messagePages').put(item,key);
    if(projected)s('libraryIndex').put(projected,key);else s('libraryIndex').delete(key);
   }
   for(const seq of entry.removed){const key=messageKey(id,seq);s('messagePages').delete(key);s('libraryIndex').delete(key);}
   for(const [ref,item] of entry.files){
    s('fileBodies').put(item.record,fileKey(id,ref));
    for(const [i,block] of item.chunks.entries())s('fileChunks').put(block,chunkKey(id,ref,i));
   }
   for(const ref of entry.fileDeletes){
    s('fileBodies').delete(fileKey(id,ref));s('fileChunks').delete(chunkRange(id,ref));s('thumbnailCache').delete(chunkRange(id,ref));
   }
  };
  const rememberEntries=entry=>{
   const c=cacheRoom(entry.id);
   for(const [seq,_,value,projected] of entry.entries)c.set(seq,{hash:digest(enc.encode(value)),indexed:!!projected});
   for(const seq of entry.removed)c.delete(seq);
   if(!persistedFiles.has(entry.id))persistedFiles.set(entry.id,new Map());
   const known=persistedFiles.get(entry.id);
   for(const [ref,item] of entry.files)known.set(ref,item.viewable);
   for(const ref of entry.fileDeletes)known.delete(ref);
  };
  const migrateRoom = async (id, header) => {
   if(!header||header._paged)return header;
   // V17 embedded messages and attachment bodies in one encrypted value.
   // Split the one opened room, and replace it only on transaction commit.
   const entry=await prepareSplit(header,null,[],true);
   await underMutation(()=>write(stores,s=>putRoom(s,entry)));
   return readHeader(id);
  };
  await underMutation(async () => {
   const legacy = await unseal(legacyId, await get('actors', legacyId));
   if (legacy) {
    // V14 encrypted all rooms in one record. Decode it once, then atomically
    // install the split records and remove the superseded snapshot.
    if (!Array.isArray(legacy.chats)) throw Error('INVALID_LEGACY_CHAT_STORE');
    const entries = [];
    for (const room of legacy.chats) entries.push(await prepareSplit(room,null,[],true));
    const pointer = await seal(pointerId, legacy.chatId || null);
    await write(stores, s => {
     for (const entry of entries) putRoom(s, entry);
     s('actors').put(pointer, pointerId);
     s('actors').delete(legacyId);
    });
   }
  });
  const summaries = async (after, max = 6) => {
   const range = IDBKeyRange.bound([actor], after || [actor, []], true, true);
   const index = db.transaction('history').objectStore('history').index('recent');
   const rows = await new Promise((resolve, reject) => {
    const found = [], r = index.openCursor(range, 'prev');
    r.onerror = () => reject(r.error);
    r.onsuccess = () => {
     const cursor = r.result;
     if (!cursor) { resolve(found); return; }
     found.push(cursor.value);
     if (found.length >= max) resolve(found); else cursor.continue();
    };
   });
   return Promise.all(rows.map(async row => ({
    ...await unseal(context('history', row.order[2]), row), cursor:row.order,
   })));
  };
  const active = async () => unseal(pointerId, await get('actors', pointerId));
  const read = async (id,{streamAttachments=false}={}) => {
   const summary=await readHeader(id);
   if(!summary?._paged)return summary;
   const pending=[];
   for(const f of summary.pending||[])pending.push(streamAttachments&&f._chunked?f:await file(id,f));
   return {...summary,pending,messages:await hydrate(id,await allMessages(id),{streamAttachments})};
  };
  const ledger = createUsageLedger({actor,db,get,write,seal,unseal,readHeader,mutate:underMutation});
  const modelPreferenceId = actor + ':model-preference', preferenceCredentialId=actor+':model-preference-credential';
  const initialCredentials = new Map();
  const readCredentials = async () => new Map(await unseal(credentialId, await get('actors', credentialId)) || []);
  // Read the two encrypted preference records within one IDB snapshot. A
  // concurrent binding in another room must not pair the previous Web mode
  // with a newly committed personal key (or vice versa). An explicit sealed
  // null is a revocation, not a reason to fall back to legacy credentials.
  async function readModelPreference(){
   const tx=db.transaction('actors','readonly'),a=tx.objectStore('actors');
   const [meta,secret]=await Promise.all([request(a.get(modelPreferenceId)),request(a.get(preferenceCredentialId))]);
   const preference=await unseal(modelPreferenceId,meta);
   const credential=secret?await unseal(preferenceCredentialId,secret):preference?.credential;
   return {preference,credential};
  }
  async function readRoomBinding(id){
   const lease=claims.get(id);if(!lease||closed)throw fault('CHAT_ROOM_NOT_OWNED');
   const tx=db.transaction(['rooms','actors'],'readonly');
   const [roomRecord,secretRecord]=await Promise.all([request(tx.objectStore('rooms').get(roomKey(id))),request(tx.objectStore('actors').get(credentialId))]);
   const [room,entries]=await Promise.all([unseal(context('room',id),roomRecord),unseal(credentialId,secretRecord)]);
   if(closed||claims.get(id)!==lease)throw fault('CHAT_ROOM_NOT_OWNED');
   if(!room)throw fault('CHAT_ROOM_NOT_FOUND');
   const credential=new Map(entries||[]).get(id);
   return {bound:normalizeConfig(room.bound||{}),credential:typeof credential==='string'&&credential.trim()?credential:null,explicit:!!room.bound?.model};
  }

  return {
   active, read, summaries, close, readRoomBinding,
   // Independent Note attachments use the existing non-exportable actor key,
   // with a distinct authenticated namespace. No room or message is created.
   mindMapFileCodec(note,node,version=1,member=null){
    if(closed||!validMapScope({note,node})||!Number.isSafeInteger(version)||version<1||member!==null&&!/^[a-zA-Z0-9_-]{1,128}$/.test(member))throw fault('INVALID_ATTACHMENT_REFERENCE');
    const aad=i=>JSON.stringify(member===null?['mindmap-upload.v1',actor,note,node,version,i]:['mindmap-upload-group.v1',actor,note,node,member,version,i]);
    const check=i=>{if(closed||!Number.isSafeInteger(i)||i<0)throw fault('INVALID_ATTACHMENT_REFERENCE')};
    return Object.freeze({seal:async(i,bytes)=>{check(i);return sealBytes(aad(i),bytes)},open:async(i,record)=>{check(i);return unsealBytes(aad(i),record)}});
   },
   // Recycle inventory decrypts only room headers in bounded actor pages.
   // General rooms are never returned, nor are drafts/credentials/messages.
   async mapRoomStatus(id){
    const h=await readHeader(id);if(!isMindMapRoom(h))return null;
    const protectedTask=[h.run,...(h.archivedRuns||[])].some(r=>r&&(r.state===0||r.state!==1&&r.checkpoint&&r.checkpoint.status!=='CANCELLED'));
    return {id,scope:{...h._mindMap},title:summarize(h).title||id,revision:revision(h),hasDraft:!!h.draft,hasPending:!!h.pending?.length,protectedTask};
   },
   // Owner-initiated note backup: verify scope and page metadata before
   // hydrating attachments; no aggregate byte ceiling or credential access.
   async prepareMapRoomBackup(id,scope,guard=()=>{}){
    if(closed||!validMapScope(scope))throw fault('CHAT_SCOPE_MISMATCH');
    guard();
    const header=await readHeader(id);
    if(!header?._paged||!isMindMapRoom(header)||header._mindMap.note!==scope.note||header._mindMap.node!==scope.node)throw fault('CHAT_SCOPE_MISMATCH');
    let count=0,fileCount=0;const batches=[];
    const validate=files=>{for(const f of files||[]){if(!Number.isSafeInteger(f.size)||f.size<0)throw fault('CHAT_ATTACHMENT_MISSING');fileCount++}};
    validate(header.pending);validate(header.favoriteFiles);
    for await(const batch of iterate(id)){
     guard();for(const m of batch){count++;validate(m.files);if(count>NOTE_BACKUP_POLICY.messages)throw fault('BACKUP_LIMIT')}
     batches.push(batch);
    }
    const expected=revision(header);
    const verify=async()=>{guard();if(closed||revision(await readHeader(id))!==expected)throw fault('VERSION_CONFLICT')};
    await verify();
    return {revision:expected,fileCount,async read(convert){
    await verify();
    const full=async files=>{const result=[];for(const f of files||[]){guard();const body=await file(id,f);guard();result.push(convert(body))}return result};
    const messages=[];for(const batch of batches.slice().reverse())for(const m of batch){guard();messages.push({...m,files:await full(m.files)})}
    const pending=await full(header.pending),favoriteFiles=await full(header.favoriteFiles);
    await verify();
    const display=r=>r?{id:r.id,state:r.state,tokens:r.tokens,rows:(r.rows||[]).map(({id,op,target,state,durationMs,error,resultSummary})=>({id,op,target,state,durationMs,error,resultSummary:resultSummary?{bytes:resultSummary.bytes,entries:resultSummary.entries}:null}))}:null;
    return {customName:header.customName,time:header.time,draft:header.draft,messages,pending,favoriteFiles,run:display(header.run),archivedRuns:(header.archivedRuns||[]).map(display)};
    }};
   },
   async mapRoomPage(after=null,limit=20){
    if(closed||after!==null&&(typeof after!=='string'||!after))throw fault('INVALID_CURSOR');
    const cap=Math.min(20,Math.max(1,Number.isSafeInteger(limit)?limit:20)),range=IDBKeyRange.bound(after?[actor,after]:[actor],[actor,[]],!!after,true);
    const keys=await request(db.transaction('rooms').objectStore('rooms').getAllKeys(range,cap+1));
    const rooms=[];for(const [owner,id] of keys.slice(0,cap)){if(owner!==actor)throw fault('CHAT_SCOPE_MISMATCH');if(await exists('history',roomKey(id)))continue;const row=await this.mapRoomStatus(id);if(row)rooms.push(row)}
    return {rooms,next:keys.length>cap?keys[cap-1][1]:null,scanned:Math.min(cap,keys.length)};
   },
   async purgeMapRoom(id,scope,expected,verify){
    if(typeof verify!=='function'||!validMapScope(scope)||!Number.isSafeInteger(expected))throw fault('INVALID_REQUEST');
    return this.remove([id],{requireUnclaimed:true,validate:async (id,h)=>{
     if(!isMindMapRoom(h)||h._mindMap.note!==scope.note||h._mindMap.node!==scope.node||revision(h)!==expected)throw fault('CHAT_SCOPE_CHANGED');
     const protectedTask=[h.run,...(h.archivedRuns||[])].some(r=>r&&(r.state===0||r.state!==1&&r.checkpoint&&r.checkpoint.status!=='CANCELLED'));
     if(protectedTask)throw fault('CHAT_TASK_PROTECTED');await verify();
    }});
   },
   async mapTitle(id,scope){const header=await readHeader(id);if(!header)return null;if(!isMindMapRoom(header)||scope&&(header._mindMap.note!==scope.note||header._mindMap.node!==scope.node))throw fault('CHAT_SCOPE_MISMATCH');return header.customName||summarize(header).title},
   async ensureMapRoom(node){
    const scope={note:node.note,node:node.id};if(!validMapScope(scope)||!/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(node.chatId))throw fault('INVALID_CHAT_ID');
    if(await this.mapTitle(node.chatId,scope)!==null)return;
    const reservation=await this.claim(node.chatId,{allowMapCreate:scope,waitMs:1500});if(!reservation)throw fault('CHAT_ROOM_BUSY');
    try{if(!reservation.room)await this.save({id:node.chatId,_mindMap:scope,customName:node.name,messages:[],pending:[],favoriteFiles:[],bound:normalizeConfig(reservation.modelPreference||{}),usage:[],run:null,time:new Date().toISOString(),draft:''},{keepActive:true})}
    finally{this.release(node.chatId)}
   },
   async messageDescriptor(id,seq){if(typeof id!=='string'||!Number.isSafeInteger(seq)||seq<0)throw fault('INVALID_ARGUMENT');const m=await openMessage(id,seq,await readRecord(id,seq));if(!m)throw fault('CHAT_MESSAGE_MISSING');return m},
   async attachmentDescriptor(id,seq,ref){
    if(typeof id!=='string'||!Number.isSafeInteger(seq)||seq<0||typeof ref!=='string')throw fault('INVALID_ATTACHMENT_REFERENCE');
    const m=await openMessage(id,seq,await readRecord(id,seq));const f=m?.files?.find(f=>f._file===ref);
    if(!f||!await exists('fileBodies',fileKey(id,ref)))throw fault('CHAT_ATTACHMENT_MISSING');return f;
   },
   async summary(id){
    if(closed||typeof id!=='string'||!id)throw fault('INVALID_CHAT_ID');
    const value=await get('history',roomKey(id));
    return value?unseal(context('history',id),value):null;
   }, page, libraryPage, async libraryRevision(id){const h=await readHeader(id);return h?(h._libraryRevision??0):null;}, thumbnailRead, thumbnailWrite, file, fileChunks, fileRange, markdownPreview, markdownBlob, allMessages, recentMessages, hydrate, artifactStore, templateStore, documentIndexStore,
   usage: ledger.all, searchUsage:ledger.allSearch, recordSearchUsage:ledger.recordSearch,
   release(id) { initialCredentials.delete(id); cache.delete(id); persistedFiles.delete(id); releaseRoom(id); },
   async matchesTerms(id,query,alive=()=>true) {
    const wanted=new Set(query.map(q=>text(q).toLowerCase()).filter(Boolean));
    const match=fields=>{for(const value of fields){const lower=text(value).toLowerCase();for(const q of wanted)if(lower.includes(q))wanted.delete(q);}return !wanted.size;};
    const header=await readHeader(id);if(!header||!alive())return false;
    if(match([header.customName,header.draft,...(header.pending||[]).map(f=>f.name)]))return true;
    const legacy=await get('search',roomKey(id));
    if(legacy)return alive()&&match(await unseal(context('search',id),legacy)||[]);
    for await(const batch of iterate(id)){
     if(!alive())return false;
     if(match(batch.flatMap(m=>[m.text,...m.files.map(f=>f.name)])))return true;
     await new Promise(resolve=>setTimeout(resolve,0));
    }
    return false;
   },
   async observe(id,{since=null}={}) {
    if(typeof id!=='string'||!id||closed)throw fault('INVALID_CHAT_ID');
    const pack=(header,preview,removed)=> {
     if(!header?._paged)return null;
     const {draft,pending,run,archivedRuns,_replicaPatch,...room}=header;
     const displayRun=r=>({id:r.id,chat:id,state:r.state,tokens:r.tokens,waitingForTool:r.state===2&&r.checkpoint?.status==='TOOL_READY',rows:r.rows||[]});
     return {room:{...room,run:run?displayRun(run):null,archivedRuns:(archivedRuns||[]).map(displayRun)},
      ...preview,removed,observer:true,id};
    };
    if(Number.isSafeInteger(since)&&since>=0){
     const header=await readHeader(id), patch=header?._replicaPatch;
     if(header?._paged&&revision(header)===since)return {unchanged:true,id};
     if(header?._paged&&revision(header)===since+1&&patch?.base===since&&
      Array.isArray(patch.changed)&&Array.isArray(patch.removed)&&
      patch.changed.length+patch.removed.length<=CHAT_REPLICA_POLICY.patchRows&&
      [...patch.changed,...patch.removed].every(n=>Number.isSafeInteger(n)&&n>=0)){
      // Read the exact changed records and re-read the version in one IDB
      // transaction. If the writer advanced, discard this patch entirely.
      const tx=db.transaction(['rooms','messagePages'],'readonly');
      const versions=request(tx.objectStore('rooms').get(roomKey(id))).then(r=>unseal(context('room',id),r));
      const records=Promise.all(patch.changed.map(seq=>
       request(tx.objectStore('messagePages').get(messageKey(id,seq))).then(r=>openMessage(id,seq,r))));
      const [confirmed,messages]=await Promise.all([versions,records]);
      if(confirmed&&revision(confirmed)===since+1&&messages.every(Boolean))
       return pack(confirmed,{messages,delta:true},patch.removed);
     }
    }
    // First load, a missed revision or a large edit: one consistent page.
    const tx=db.transaction(['rooms','messagePages'],'readonly');
    const [header,preview]=await Promise.all([
     request(tx.objectStore('rooms').get(roomKey(id))).then(record=>unseal(context('room',id),record)),
     page(id,undefined,MESSAGE_PAGE,false,tx.objectStore('messagePages')),
    ]);
    return pack(header,preview,[]);
   },
   async claim(id, { create = false, waitMs = 0, allowMapCreate = null } = {}) {
    if (typeof id !== 'string' || !id || closed) throw fault('INVALID_CHAT_ID');
    if (claims.has(id)) throw fault('CHAT_ALREADY_CLAIMED');
    const release = await tryLock(roomLock(id),'exclusive',waitMs);
    if (!release) return null;
    try {
     const header = await readHeader(id);
     if(allowMapCreate&&(!validMapScope(allowMapCreate)||header&&(!isMindMapRoom(header)||header._mindMap.note!==allowMapCreate.note||header._mindMap.node!==allowMapCreate.node))){release();throw fault('CHAT_SCOPE_MISMATCH')}
     create=create||Boolean(allowMapCreate&&header===null);
     const room = create ? header : await migrateRoom(id,header);
     if (closed || (create ? room !== null : room === null)) { release(); return null; }
     const {preference,credential}=create?await readModelPreference():{preference:null,credential:(await readCredentials()).get(id)};
     if (closed) { release(); return null; }
     claims.set(id, release);
     if (create && typeof credential === 'string' && credential) initialCredentials.set(id, credential);
     const preview = room?await page(id):{messages:[],older:null};
     return { room, mapScope:allowMapCreate, ...preview, credential:typeof credential === 'string' ? credential : null, modelPreference:preference?.bound ?? null };
    } catch(e) {
     if(claims.get(id)===release){claims.delete(id);initialCredentials.delete(id);cache.delete(id);persistedFiles.delete(id)}
     release();throw e;
    }
   },
   async save(room, { credential, rememberModel = false, deleteMessages = [], keepRemovedFiles=false, keepActive=false } = {}) {
    const lease = claims.get(room.id);
    if (!lease || closed) throw fault('CHAT_ROOM_NOT_OWNED');
    const header=await readHeader(room.id);
    if(header&&JSON.stringify(header._mindMap||null)!==JSON.stringify(room._mindMap||null)||room._mindMap&&!validMapScope(room._mindMap))throw fault('CHAT_SCOPE_MISMATCH');
    const entry=await prepareSplit(room,header,deleteMessages,false,keepRemovedFiles);
    return underMutation(async () => {
     if (claims.get(room.id) !== lease || closed) throw fault('CHAT_ROOM_NOT_OWNED');
     if(revision(await readHeader(room.id))!==revision(header))throw fault('CHAT_ROOM_REVISION_CONFLICT');
     const usageEntry = await ledger.capture(room.id, room.usage);
     let sealedCredential;
     const effectiveCredential = credential === undefined ? initialCredentials.get(room.id) : credential;
     if (effectiveCredential !== undefined) {
      const values = await readCredentials();
      if (typeof effectiveCredential === 'string' && effectiveCredential) values.set(room.id, effectiveCredential);
      else if (effectiveCredential === null) values.delete(room.id);
      else throw fault('INVALID_CHAT_CREDENTIAL');
      sealedCredential = await seal(credentialId, [...values]);
     }
     const previousPreference=rememberModel?await unseal(modelPreferenceId,await get('actors',modelPreferenceId)):null;
     const modelPreference = rememberModel ? await seal(modelPreferenceId, {
      bound:{...normalizeConfig(room.bound),revision:Math.max(room.bound.revision,(previousPreference?.bound?.revision||0)+1)},
     }) : null;
     const preferenceCredential=rememberModel?await seal(preferenceCredentialId,effectiveCredential??null):null;
     const pointer = keepActive||isMindMapRoom(room)?null:await seal(pointerId, room.id);
     if (claims.get(room.id) !== lease || closed) throw fault('CHAT_ROOM_NOT_OWNED');
     await write(stores, s => {
      putRoom(s, entry);
      if(pointer)s('actors').put(pointer, pointerId);
      if (sealedCredential) s('actors').put(sealedCredential, credentialId);
      if (modelPreference) {s('actors').put(modelPreference, modelPreferenceId);s('actors').put(preferenceCredential,preferenceCredentialId);}
      ledger.put(s, usageEntry);
     });
     initialCredentials.delete(room.id);
     rememberEntries(entry);return {libraryRevision:entry.libraryRevision};
    });
   },
   async rename(id, name) {
    if (typeof id !== 'string' || !id || closed) throw fault('INVALID_CHAT_ID');
    const customName=typeof name==='string'?name.trim():'';
    if (!customName || customName.length>300) throw fault('INVALID_CHAT_TITLE');
    const own=claims.get(id), release=own?null:await tryLock(roomLock(id));
    if (!own && !release) throw fault('CHAT_ROOM_BUSY');
    try {
     return await underMutation(async () => {
      const k=roomKey(id), header=await readHeader(id), previous=await get('history',k);
      if(!header || !previous&&!isMindMapRoom(header)) throw fault('CHAT_NOT_FOUND');
      const body={...header,customName,_revision:revision(header)+1,_replicaPatch:{base:revision(header),changed:[],removed:[]}};
      const [sealed,note]=await Promise.all([
       seal(context('room',id),body),seal(context('history',id),summarize(body))
      ]);
      if(closed || (own && claims.get(id)!==own)) throw fault('CHAT_ROOM_NOT_OWNED');
      // Only the encrypted header and summary change; keep history ordering and active-room pointer.
      await write(['rooms','history'],s=>{
       s('rooms').put(sealed,k);if(previous&&!isMindMapRoom(header))s('history').put({...note,order:previous.order},k);else s('history').delete(k);
      });
     });
    } finally { release?.(); }
   },
   async remove(ids,{requireUnclaimed=false,validate=null}={}) {
    const chosen = new Set(ids), leases = [];
    try {
     for (const id of chosen) {
      if (typeof id !== 'string' || !id || closed) throw fault('INVALID_CHAT_ID');
      if (claims.has(id)){if(requireUnclaimed)throw fault('CHAT_ROOM_BUSY');continue;}
      const release = await tryLock(roomLock(id));
      if (!release) throw fault('CHAT_ROOM_BUSY');
      leases.push(release);
     }
     await underMutation(async () => {
      if (closed) throw fault('CHAT_STORE_CLOSED');
      if(validate)for(const id of chosen)await validate(id,await readHeader(id));
      const [current, values] = await Promise.all([active(), readCredentials()]);
      for (const id of chosen) values.delete(id);
      const retainedUsage=[];
      for (const id of chosen) { const entry=await ledger.beforeDelete(id);if(entry)retainedUsage.push(entry); }
      const [pointer, credential] = await Promise.all([
       chosen.has(current) ? seal(pointerId, null) : null,
       seal(credentialId, [...values]),
      ]);
      // Release owned rooms before the actor write lock is returned, so any
      // queued save for a deleted room must fail its ownership check.
      await write(stores, s => {
       for(const id of chosen){
        s('actors').delete(artifactKey(id));
        for(const name of ['rooms','history','search','libraryProgress'])s(name).delete(roomKey(id));
        for(const name of ['messagePages','fileBodies','fileChunks','artifactChunks','artifactStreams','artifactDocuments','artifactTextChunks','libraryIndex','thumbnailCache'])s(name).delete(sliceRange(id));
       }
       if (pointer) s('actors').put(pointer, pointerId);
       s('actors').put(credential, credentialId);
       for (const entry of retainedUsage) ledger.put(s, entry);
      });
      for (const id of chosen) { initialCredentials.delete(id); cache.delete(id); persistedFiles.delete(id); releaseRoom(id); }
     });
    } finally { for (const release of leases) release(); }
   },
  };
 } catch (e) { close(); throw e; }
}
