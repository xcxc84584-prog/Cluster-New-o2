// Account-scoped cursor and inverted-index storage for metadata only.
// All project mutations and postings commit atomically in one IndexedDB transaction.
import {NOTE_LOADING_POLICY as NOTE_LOADING} from '../core/ai-main-core.mjs';
export {NOTE_LOADING};
import {upgradeGraph,GRAPH_STORES,removeGraphMetadata} from './graph.mjs';
const DB='cluster-o2-mind-map-note',PROJECTS='projects',POSTINGS='note-terms',STATE='note-index-state',GRAMS='grams';
const NOTE_TRASH='note-trash';
const ORDER='live-order',STORES=[PROJECTS,POSTINGS,STATE];
export const normalizeNoteQuery=value=>String(value??'').trim().normalize('NFKC').toLowerCase();
export function noteGrams(value){
 const chars=Array.from(normalizeNoteQuery(value)),out=new Set();
 for(let i=0;i<chars.length;i++){out.add('1:'+chars[i]);if(i+1<chars.length)out.add('2:'+chars[i]+chars[i+1])}
 return [...out];
}
const queryGrams=value=>{const chars=Array.from(normalizeNoteQuery(value));return noteGrams(value).filter(gram=>gram.startsWith(chars.length===1?'1:':'2:'))};
const orderKey=row=>[row.createdAt||0,row.id];
const projectKey=(account,id)=>account+'|'+id;
const postingKey=(row,gram)=>[row.accountId,gram,...orderKey(row)];
const prefixCursor=(prefix,anchor,direction)=>direction==='prev'
 ?IDBKeyRange.bound(prefix,anchor?[...prefix,...anchor]:[...prefix,[]],false,true)
 :IDBKeyRange.bound(anchor?[...prefix,...anchor]:prefix,[...prefix,[]],!!anchor,true);
const waitTurn=(delay=0)=>new Promise(resolve=>setTimeout(resolve,delay));
export function openDb(){return new Promise((resolve,reject)=>{
 let settled=false;const req=indexedDB.open(DB,6);
 const finish=(error,db)=>{if(settled){db?.close();return}settled=true;clearTimeout(timer);if(error)reject(error);else resolve(db)};
 const timer=setTimeout(()=>finish(Object.assign(Error('Note database open timed out'),{code:'NOTE_DB_TIMEOUT'})),NOTE_LOADING.openMs);
 req.onupgradeneeded=()=>{
  if(settled){req.transaction.abort();return}
  const db=req.result,store=db.objectStoreNames.contains(PROJECTS)?req.transaction.objectStore(PROJECTS):db.createObjectStore(PROJECTS,{keyPath:'key'});
  if(!store.indexNames.contains('account'))store.createIndex('account','accountId');
  // Tombstones have no createdAt, so this index contains only live projects.
  if(!store.indexNames.contains(ORDER))store.createIndex(ORDER,['accountId','createdAt','id']);
  if(!db.objectStoreNames.contains(POSTINGS))db.createObjectStore(POSTINGS,{keyPath:'key'}).createIndex(GRAMS,'terms',{multiEntry:true});
  upgradeGraph(db,req.transaction);
  if(!db.objectStoreNames.contains(NOTE_TRASH))db.createObjectStore(NOTE_TRASH,{keyPath:['accountId','id']});
  if(!db.objectStoreNames.contains(STATE))db.createObjectStore(STATE);
  if(db.objectStoreNames.contains('note-postings')){
   // V2 prerelease derived postings are rebuildable; preserve projects and
   // account revisions, reset only the derived search checkpoint.
   db.deleteObjectStore('note-postings');
   const state=req.transaction.objectStore(STATE),cursor=state.openCursor();
   cursor.onsuccess=()=>{const c=cursor.result;if(c){c.update({revision:c.value.revision||0,processed:0,done:false});c.continue()}};
  }
 };
 req.onsuccess=()=>finish(null,req.result);
 req.onerror=()=>finish(req.error);req.onblocked=()=>finish(Object.assign(Error('Database upgrade blocked'),{code:'NOTE_DB_BLOCKED'}));
})}
function transaction(db,names,mode,fn){return new Promise((resolve,reject)=>{
 let tx;try{tx=db.transaction(names,mode)}catch(error){reject(error);return}
 let result,timer=null;
 const finish=(err)=>{clearTimeout(timer);if(err)reject(err);else resolve(result)};
 tx.oncomplete=()=>finish();tx.onabort=()=>finish(tx.error||Error('Note transaction aborted'));tx.onerror=()=>{};
 // Read-only metadata timeouts can safely abort and retry. Never time out a
 // write as if it had rolled back while its result is still unknown.
 if(mode==='readonly')timer=setTimeout(()=>{try{tx.abort()}catch{}finish(Object.assign(Error('Note metadata read timed out'),{code:'NOTE_DB_TIMEOUT'}))},NOTE_LOADING.openMs);
 try{fn(tx,value=>{result=value})}catch(e){try{tx.abort()}catch{}finish(e)}
})}
// One record write per note; IndexedDB maintains the compound multi-entry postings.
function addPostings(store,row){store.put({key:row.key,terms:noteGrams(row.name).map(gram=>postingKey(row,gram))})}
function removePostings(store,row){store.delete(row.key)}
function advanceRevision(tx,account,set=()=>{}){
 const state=tx.objectStore(STATE),req=state.get(account);
 req.onsuccess=()=>{const revision=(req.result?.revision||0)+1;state.put({...req.result,revision},account);set(revision)};
}
export function readIndexState(db,account){return transaction(db,[STATE],'readonly',(tx,set)=>{
 const req=tx.objectStore(STATE).get(account);req.onsuccess=()=>set(req.result||{done:false,revision:0,processed:0});
})}
// Count only live note-file targets; capture their revision in the same
// readonly transaction so repository progress is tied to a stable inventory.
export function backupInventory(db,account){return transaction(db,[PROJECTS,STATE],'readonly',(tx,set)=>{
 const count=tx.objectStore(PROJECTS).index(ORDER).count(prefixCursor([account],null,'next')),state=tx.objectStore(STATE).get(account);
 state.onsuccess=()=>set({total:count.result,revision:state.result?.revision||0});
})}
export function readProject(db,account,id){return transaction(db,[PROJECTS],'readonly',(tx,set)=>{
 const req=tx.objectStore(PROJECTS).get(projectKey(account,id));req.onsuccess=()=>set(req.result?.accountId===account&&!req.result.deletedAt?req.result:null);
})}
export function createProject(db,row){
 if(!row||typeof row.accountId!=='string'||!row.accountId||typeof row.id!=='string'||!row.id||row.key!==projectKey(row.accountId,row.id)||typeof row.name!=='string'||!row.name.trim()||row.name.length>120||!Number.isFinite(row.createdAt)||row.deletedAt)throw new TypeError('Invalid note metadata');
 return transaction(db,STORES,'readwrite',(tx,set)=>{
 tx.objectStore(PROJECTS).add(row);addPostings(tx.objectStore(POSTINGS),row);advanceRevision(tx,row.accountId,set);
})}
export function manageProject(db,account,target,name){return transaction(db,name===null?[...STORES,NOTE_TRASH]:STORES,'readwrite',(tx,set)=>{
 const projects=tx.objectStore(PROJECTS),postings=tx.objectStore(POSTINGS),key=projectKey(account,target.id),req=projects.get(key);
 req.onsuccess=()=>{
  const row=req.result;
  if(!row||row.deletedAt||row.accountId!==account||row.id!==target.id||row.name!==target.name||(row.revision||0)!==(target.revision||0)){set(false);return}
  removePostings(postings,row);
  // Tombstones remain minimal and never enter the live order or search index.
  if(name===null){const deletedAt=Date.now();tx.objectStore(NOTE_TRASH).put({...row,deletedAt});projects.put({key,accountId:account,id:row.id,deletedAt});}
  else{const next={...row,name,revision:(row.revision||0)+1};projects.put(next);addPostings(postings,next)}
  advanceRevision(tx,account,set);
 };
})}
export async function migrateLegacy(db,account,legacyKey,isCancelled=()=>false){
 let legacy,raw;try{raw=localStorage.getItem(legacyKey);legacy=JSON.parse(raw||'[]')}catch{return false}
 if(!Array.isArray(legacy)||!legacy.length)return false;
 const seen=new Map();let complete=true,changed=false;
 for(let offset=0;offset<legacy.length;offset+=NOTE_LOADING.migration){
  if(isCancelled())return changed;
  await transaction(db,STORES,'readwrite',tx=>{
   const projects=tx.objectStore(PROJECTS),postings=tx.objectStore(POSTINGS);let batchChanged=false;
   for(const item of legacy.slice(offset,offset+NOTE_LOADING.migration)){
    if(!item||typeof item.id!=='string'||typeof item.name!=='string'||!item.id||!item.name){complete=false;continue}
    if(seen.has(item.id)){if(seen.get(item.id)!==item.name)complete=false;continue}seen.set(item.id,item.name);
    const key=projectKey(account,item.id),req=projects.get(key);
    req.onsuccess=()=>{
     if(!req.result){const row={key,accountId:account,id:item.id,name:item.name.slice(0,120),createdAt:0};projects.add(row);addPostings(postings,row);changed=true;if(!batchChanged){batchChanged=true;advanceRevision(tx,account)}}
     else if(!req.result.deletedAt&&req.result.name!==item.name.slice(0,120))complete=false;
    };
   }
  });
  await waitTurn();
 }
 if(complete)try{if(localStorage.getItem(legacyKey)===raw)localStorage.removeItem(legacyKey)}catch{}
 return changed;
}
// Resumable search index backfill, at most 64 rows per transaction.
// Both tabs serialize through the same state store and see the committed cursor.
export function migrateIndexBatch(db,account){return transaction(db,STORES,'readwrite',(tx,set)=>{
 const state=tx.objectStore(STATE),req=state.get(account);
 req.onsuccess=()=>{
  const current=req.result||{revision:0,processed:0,done:false};if(current.done){set(current);return}
  let count=0,anchor=current.anchor||null;
  const cursor=tx.objectStore(PROJECTS).index(ORDER).openCursor(prefixCursor([account],anchor,'next'),'next');
  function finish(done){const next={...current,anchor,done,processed:current.processed+count};state.put(next,account);set(next)}
  cursor.onsuccess=()=>{
   const c=cursor.result;if(!c){finish(true);return}
   if(count===NOTE_LOADING.migration){finish(false);return}
   addPostings(tx.objectStore(POSTINGS),c.value);anchor=orderKey(c.value);count++;c.continue();
  };
 };
})}
export function listSlice(db,account,{anchor=null,direction='prev',limit=NOTE_LOADING.page}={}){
 limit=Math.max(1,Math.min(NOTE_LOADING.page,Math.floor(Number(limit)||NOTE_LOADING.page)));
 return transaction(db,[PROJECTS],'readonly',(tx,set)=>{
  const req=tx.objectStore(PROJECTS).index(ORDER).openCursor(prefixCursor([account],anchor,direction),direction),rows=[];
  req.onsuccess=()=>{
   const c=req.result;if(!c||rows.length===limit){set({rows,more:!!c,scanned:rows.length,anchor:rows.length?orderKey(rows.at(-1)):anchor});return}
   rows.push(c.value);c.continue();
  };
 });
}
// Choose the rarest of up to four representative bigrams using key-only counts.
// Intersect with at least one other gram (when present), then verify exact substring.
function searchRange(prefix,anchor,direction,region,boundary){
 let lower=prefix,upper=[...prefix,[]],lowerOpen=false,upperOpen=true;
 const restrictLower=(key,open)=>{const cmp=indexedDB.cmp(key,lower);if(cmp>0){lower=key;lowerOpen=open}else if(cmp===0)lowerOpen=lowerOpen||open};
 const restrictUpper=(key,open)=>{const cmp=indexedDB.cmp(key,upper);if(cmp<0){upper=key;upperOpen=open}else if(cmp===0)upperOpen=upperOpen||open};
 if(anchor){if(direction==='prev')restrictUpper([...prefix,...anchor],true);else restrictLower([...prefix,...anchor],true)}
 if(region==='indexed'&&boundary)restrictUpper([...prefix,...boundary],false);
 if(region==='fallback'&&boundary)restrictLower([...prefix,...boundary],true);
 const cmp=indexedDB.cmp(lower,upper);if(cmp>0||cmp===0&&(lowerOpen||upperOpen))return null;
 return IDBKeyRange.bound(lower,upper,lowerOpen,upperOpen);
}
export async function makeSearchPlan(db,account,query){
 const normalized=normalizeNoteQuery(query),grams=queryGrams(normalized);if(!grams.length)return null;
 const state=await readIndexState(db,account),boundary=state.done?null:(state.anchor||null),incomplete=!state.done;
 const samples=[...new Set([grams[0],grams[Math.floor(grams.length/3)],grams[Math.floor(grams.length*2/3)],grams.at(-1)])];
 const counts=await transaction(db,[POSTINGS],'readonly',(tx,set)=>{
  const out=Array(samples.length);set(out);samples.forEach((gram,i)=>{
   const range=incomplete&&!boundary?null:searchRange([account,gram],null,'prev','indexed',boundary);
   if(!range){out[i]={gram,count:0};return}
   const req=tx.objectStore(POSTINGS).index(GRAMS).count(range);req.onsuccess=()=>out[i]={gram,count:req.result};
  });
 });
 counts.sort((a,b)=>a.count-b.count);return {query:normalized,pivot:counts[0].gram,other:counts[1]?.gram||null,incomplete,boundary};
}
// Each transaction scans at most 128 posting keys, validates selected candidates
// only, and returns at most a page. The cursor advances even with no matches.
export function searchSlice(db,account,plan,{anchor=null,direction='prev',limit=NOTE_LOADING.page}={}){
 limit=Math.max(1,Math.min(NOTE_LOADING.page,Math.floor(Number(limit)||NOTE_LOADING.page)));
 return transaction(db,[POSTINGS,PROJECTS],'readonly',(tx,set)=>{
  const postings=tx.objectStore(POSTINGS).index(GRAMS),projects=tx.objectStore(PROJECTS);
  const range=plan.incomplete&&!plan.boundary?null:searchRange([account,plan.pivot],anchor,direction,'indexed',plan.boundary);
  if(!range){set({rows:[],more:false,scanned:0,anchor});return}
  const req=postings.openKeyCursor(range,direction);
  const rows=[];let scanned=0,last=anchor;
  req.onsuccess=()=>{
   const c=req.result;
   if(!c||scanned===NOTE_LOADING.scan||rows.length===limit){set({rows,more:!!c,scanned,anchor:last});return}
   const [, ,time,id]=c.key;scanned++;last=[time,id];
   const check=()=>{const get=projects.get(projectKey(account,id));get.onsuccess=()=>{
    const row=get.result;
    if(row&&!row.deletedAt&&row.accountId===account&&normalizeNoteQuery(row.name).includes(plan.query))rows.push(row);
    c.continue();
   }};
   if(plan.other){const match=postings.getKey([account,plan.other,time,id]);match.onsuccess=()=>{if(match.result!==undefined)check();else c.continue()}}
   else check();
  };
 });
}
// During migration the older prefix has a complete index. Exact-check the
// remaining newer suffix in bounded metadata-only slices. Both disjoint ranges
// share the same ordered cursor, including reverse paging. No partial results
// are advertised as complete, and a foreground query need not wait for backfill.
export function fallbackSlice(db,account,plan,{anchor=null,direction='prev',limit=NOTE_LOADING.page}={}){
 limit=Math.max(1,Math.min(NOTE_LOADING.page,Math.floor(Number(limit)||NOTE_LOADING.page)));
 return transaction(db,[PROJECTS],'readonly',(tx,set)=>{
  const range=searchRange([account],anchor,direction,'fallback',plan.boundary);
  if(!range){set({rows:[],more:false,scanned:0,anchor});return}
  const req=tx.objectStore(PROJECTS).index(ORDER).openCursor(range,direction),rows=[];let last=anchor,scanned=0;
  req.onsuccess=()=>{
   const c=req.result;if(!c||scanned===NOTE_LOADING.scan||rows.length===limit){set({rows,more:!!c,scanned,anchor:last});return}
   scanned++;last=orderKey(c.value);if(normalizeNoteQuery(c.value.name).includes(plan.query))rows.push(c.value);c.continue();
  };
 });
}
export async function loadPage(db,account,{plan=null,anchor=null,direction='prev',cancelled=()=>false}={}){
 if(!plan)return listSlice(db,account,{anchor,direction});
 const rows=[];let more=false,scanned=0;
 const regions=plan.incomplete?(direction==='prev'?[fallbackSlice,searchSlice]:[searchSlice,fallbackSlice]):[searchSlice];
 for(let i=0;i<regions.length&&!cancelled();i++){
  const seek=regions[i];let remaining=true;
  while(remaining&&rows.length<NOTE_LOADING.page&&!cancelled()){
   const slice=await seek(db,account,plan,{anchor,direction,limit:NOTE_LOADING.page-rows.length});
   rows.push(...slice.rows);scanned+=slice.scanned;remaining=slice.more;anchor=slice.anchor;
   if(remaining&&rows.length<NOTE_LOADING.page)await waitTurn();
  }
  more=remaining||i+1<regions.length;
  if(rows.length===NOTE_LOADING.page||cancelled())break;
 }
 return {rows,more,scanned,anchor};
}
export {orderKey,waitTurn};

export function recycleNotesPage(db,account,after=null,limit=NOTE_LOADING.page){
 limit=Math.min(NOTE_LOADING.page,Math.max(1,Number.isSafeInteger(limit)?limit:NOTE_LOADING.page));
 return transaction(db,[NOTE_TRASH],'readonly',(tx,set)=>{
  const range=IDBKeyRange.bound(after?[account,after]:[account],[account,[]],!!after,true);
  const req=tx.objectStore(NOTE_TRASH).getAll(range,limit+1);
  req.onsuccess=()=>{const rows=req.result.slice(0,limit);set({rows,next:req.result.length>limit?rows.at(-1).id:null})};
 });
}
export function restoreRecycledNote(db,account,id,deletedAt){
 return transaction(db,[...STORES,NOTE_TRASH],'readwrite',(tx,set)=>{
  const trash=tx.objectStore(NOTE_TRASH),projects=tx.objectStore(PROJECTS),req=trash.get([account,id]);
  req.onsuccess=()=>{const row=req.result;if(!row||row.deletedAt!==deletedAt){set(false);return}
   const get=projects.get(projectKey(account,id));get.onsuccess=()=>{if(get.result?.deletedAt!==deletedAt||get.result.accountId!==account){set(false);return}
    const {deletedAt:ignored,...rest}=row,restored={...rest,revision:(row.revision||0)+1};
    projects.put(restored);addPostings(tx.objectStore(POSTINGS),restored);trash.delete([account,id]);advanceRevision(tx,account,set);
   };
  };
 });
}
export function purgeRecycledNote(db,account,id,deletedAt){
 return transaction(db,[...STORES,NOTE_TRASH,...GRAPH_STORES],'readwrite',(tx,set)=>{
  const trash=tx.objectStore(NOTE_TRASH),req=trash.get([account,id]);
  req.onsuccess=()=>{if(req.result?.deletedAt!==deletedAt){set(false);return}
   const get=tx.objectStore(PROJECTS).get(projectKey(account,id));get.onsuccess=()=>{if(get.result?.deletedAt!==deletedAt||get.result.accountId!==account){set(false);return}
    removeGraphMetadata(tx,account,id);trash.delete([account,id]);advanceRevision(tx,account,set);
   };
  };
 });
}

export function recycledNote(db,account,id){return transaction(db,[NOTE_TRASH],'readonly',(tx,set)=>{
 const req=tx.objectStore(NOTE_TRASH).get([account,id]);req.onsuccess=()=>set(req.result||null);
})}
export function recoverOriginalNote(db,account,id,name){
 if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(id)||typeof name!=='string'||!name.trim()||name.length>120)throw new Error('INVALID_NOTE');
 return transaction(db,[...STORES,NOTE_TRASH],'readwrite',(tx,set)=>{
  const projects=tx.objectStore(PROJECTS),key=projectKey(account,id),r=projects.get(key);
  r.onsuccess=()=>{if(r.result&&!r.result.deletedAt){set(false);return}
   const backup=tx.objectStore(NOTE_TRASH).get([account,id]);backup.onsuccess=()=>{if(backup.result){set(false);return}
    const row={key,accountId:account,id,name:name.trim(),createdAt:Date.now(),revision:0};projects.put(row);addPostings(tx.objectStore(POSTINGS),row);advanceRevision(tx,account,set);
   };
  };
 });
}

// Backup import is owner-only and never replaces a live project or tombstone.
// Publish the complete graph, encrypted attachment chunks and search index in
// a single transaction after the portable input has been validated.
export function hasProjectKey(db,account,id){return transaction(db,[PROJECTS],'readonly',(tx,set)=>{
 const req=tx.objectStore(PROJECTS).getKey(projectKey(account,id));req.onsuccess=()=>set(req.result!==undefined);
})}
export function importBackupProject(db,row,nodes,edges,chunks,{replace=null,guard=()=>{}}={}){
 return transaction(db,[...STORES,...GRAPH_STORES],'readwrite',(tx,set)=>{
  const projects=tx.objectStore(PROJECTS),revisions=tx.objectStore('map-revisions');
  const ns=tx.objectStore('map-nodes'),es=tx.objectStore('map-edges'),prefix=[row.accountId,row.id];
  const publish=()=>{try{
   guard();if(replace){projects.put(row);revisions.put({actor:row.accountId,note:row.id,revision:replace.graph+1,count:nodes.length})}
   else{projects.add(row);revisions.add({actor:row.accountId,note:row.id,revision:0,count:nodes.length})}
   addPostings(tx.objectStore(POSTINGS),row);
   for(const node of nodes)ns.add(node);
   for(const edge of edges)es.add(edge);
   for(const [key,record] of chunks)tx.objectStore('map-file-data').add(record,key);
   advanceRevision(tx,row.accountId,set);
  }catch(e){try{tx.abort()}catch{}}};
  if(!replace){publish();return}
  // Overwrite the live snapshot atomically, keeping displaced nodes, binary
  // chunks and room references in the existing recycle stores. Restored IDs
  // must be fresh; add() and CAS prevent silent collision or stale overwrite.
  const current=projects.get(row.key);current.onsuccess=()=>{
   if(!current.result||current.result.deletedAt||current.result.accountId!==row.accountId||(current.result.revision||0)!==replace.project){set(false);return}
   const r=revisions.get(prefix);r.onsuccess=()=>{
    if((r.result?.revision||0)!==replace.graph){set(false);return}
    const range=IDBKeyRange.bound(prefix,[...prefix,[]],false,true),now=Date.now();
    function archive(source,target,done,isEdge=false){
     const req=source.openCursor(range);req.onsuccess=()=>{const c=req.result;if(!c){done();return}
      if(isEdge)target.put(c.value);else target.add({...c.value,deletedAt:now});c.delete();c.continue();
     };
    }
    archive(ns,tx.objectStore('map-trash-nodes'),()=>archive(es,tx.objectStore('map-trash-edges'),publish,true));
   };
  };
 });
}
