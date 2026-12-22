// Account-scoped cursor and inverted-index storage for metadata only.
// All project mutations and postings commit atomically in one IndexedDB transaction.
import {NOTE_LOADING_POLICY as NOTE_LOADING} from '../core/ai-main-core.mjs';
export {NOTE_LOADING};
const DB='cluster-o2-mind-map-note',PROJECTS='projects',POSTINGS='note-postings',STATE='note-index-state';
const ORDER='live-order',STORES=[PROJECTS,POSTINGS,STATE];
export const normalizeNoteQuery=value=>String(value??'').trim().normalize('NFKC').toLowerCase();
export function noteGrams(value){
 const chars=Array.from(normalizeNoteQuery(value)),out=new Set();
 for(let i=0;i<chars.length;i++){out.add('1:'+chars[i]);if(i+1<chars.length)out.add('2:'+chars[i]+chars[i+1])}
 return [...out];
}
const queryGrams=value=>{const chars=Array.from(normalizeNoteQuery(value));return noteGrams(value).filter(gram=>gram.startsWith(chars.length===1?'1:':'2:'))};
const prefixRange=prefix=>IDBKeyRange.bound(prefix,[...prefix,[]],false,true);
const orderKey=row=>[row.createdAt||0,row.id];
const projectKey=(account,id)=>account+'|'+id;
const postingKey=(row,gram)=>[row.accountId,gram,...orderKey(row)];
const prefixCursor=(prefix,anchor,direction)=>direction==='prev'
 ?IDBKeyRange.bound(prefix,anchor?[...prefix,...anchor]:[...prefix,[]],false,true)
 :IDBKeyRange.bound(anchor?[...prefix,...anchor]:prefix,[...prefix,[]],!!anchor,true);
const waitTurn=()=>new Promise(resolve=>setTimeout(resolve,0));
export function openDb(){return new Promise((resolve,reject)=>{
 let blocked=false;const req=indexedDB.open(DB,2);
 req.onupgradeneeded=()=>{
  const db=req.result,store=db.objectStoreNames.contains(PROJECTS)?req.transaction.objectStore(PROJECTS):db.createObjectStore(PROJECTS,{keyPath:'key'});
  if(!store.indexNames.contains('account'))store.createIndex('account','accountId');
  // Tombstones have no createdAt, so this index contains only live projects.
  if(!store.indexNames.contains(ORDER))store.createIndex(ORDER,['accountId','createdAt','id']);
  if(!db.objectStoreNames.contains(POSTINGS))db.createObjectStore(POSTINGS);
  if(!db.objectStoreNames.contains(STATE))db.createObjectStore(STATE);
 };
 req.onsuccess=()=>{if(blocked)req.result.close();else resolve(req.result)};
 req.onerror=()=>reject(req.error);req.onblocked=()=>{blocked=true;reject(new Error('Database upgrade blocked'))};
})}
function transaction(db,names,mode,fn){return new Promise((resolve,reject)=>{
 let tx;try{tx=db.transaction(names,mode)}catch(error){reject(error);return}
 let result;tx.oncomplete=()=>resolve(result);tx.onabort=()=>reject(tx.error||Error('Note transaction aborted'));tx.onerror=()=>reject(tx.error);
 try{fn(tx,value=>{result=value})}catch(e){try{tx.abort()}catch{}reject(e)}
})}
function addPostings(store,row){for(const gram of noteGrams(row.name))store.put(1,postingKey(row,gram))}
function removePostings(store,row){for(const gram of noteGrams(row.name))store.delete(postingKey(row,gram))}
function advanceRevision(tx,account,set=()=>{}){
 const state=tx.objectStore(STATE),req=state.get(account);
 req.onsuccess=()=>{const revision=(req.result?.revision||0)+1;state.put({...req.result,revision},account);set(revision)};
}
export function readIndexState(db,account){return transaction(db,[STATE],'readonly',(tx,set)=>{
 const req=tx.objectStore(STATE).get(account);req.onsuccess=()=>set(req.result||{done:false,revision:0,processed:0});
})}
export function readProject(db,account,id){return transaction(db,[PROJECTS],'readonly',(tx,set)=>{
 const req=tx.objectStore(PROJECTS).get(projectKey(account,id));req.onsuccess=()=>set(req.result?.accountId===account&&!req.result.deletedAt?req.result:null);
})}
export function createProject(db,row){
 if(!row||typeof row.accountId!=='string'||!row.accountId||typeof row.id!=='string'||!row.id||row.key!==projectKey(row.accountId,row.id)||typeof row.name!=='string'||!row.name.trim()||row.name.length>120||!Number.isFinite(row.createdAt)||row.deletedAt)throw new TypeError('Invalid note metadata');
 return transaction(db,STORES,'readwrite',(tx,set)=>{
 tx.objectStore(PROJECTS).add(row);addPostings(tx.objectStore(POSTINGS),row);advanceRevision(tx,row.accountId,set);
})}
export function manageProject(db,account,target,name){return transaction(db,STORES,'readwrite',(tx,set)=>{
 const projects=tx.objectStore(PROJECTS),postings=tx.objectStore(POSTINGS),key=projectKey(account,target.id),req=projects.get(key);
 req.onsuccess=()=>{
  const row=req.result;
  if(!row||row.deletedAt||row.accountId!==account||row.id!==target.id||row.name!==target.name||(row.revision||0)!==(target.revision||0)){set(false);return}
  removePostings(postings,row);
  // Tombstones remain minimal and never enter the live order or search index.
  if(name===null)projects.put({key,accountId:account,id:row.id,deletedAt:Date.now()});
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
// Resumable V1-to-V2 search index backfill, at most 64 rows per transaction.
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
export async function makeSearchPlan(db,account,query){
 const normalized=normalizeNoteQuery(query),grams=queryGrams(normalized);if(!grams.length)return null;
 const samples=[...new Set([grams[0],grams[Math.floor(grams.length/3)],grams[Math.floor(grams.length*2/3)],grams.at(-1)])];
 const counts=await transaction(db,[POSTINGS],'readonly',(tx,set)=>{
  const out=Array(samples.length);set(out);samples.forEach((gram,i)=>{const req=tx.objectStore(POSTINGS).count(prefixRange([account,gram]));req.onsuccess=()=>out[i]={gram,count:req.result}});
 });
 counts.sort((a,b)=>a.count-b.count);return {query:normalized,pivot:counts[0].gram,other:counts[1]?.gram||null};
}
// Each transaction scans at most 128 posting keys, validates selected candidates
// only, and returns at most a page. The cursor advances even with no matches.
export function searchSlice(db,account,plan,{anchor=null,direction='prev',limit=NOTE_LOADING.page}={}){
 limit=Math.max(1,Math.min(NOTE_LOADING.page,Math.floor(Number(limit)||NOTE_LOADING.page)));
 return transaction(db,[POSTINGS,PROJECTS],'readonly',(tx,set)=>{
  const postings=tx.objectStore(POSTINGS),projects=tx.objectStore(PROJECTS);
  const req=postings.openKeyCursor(prefixCursor([account,plan.pivot],anchor,direction),direction);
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
export async function loadPage(db,account,{plan=null,anchor=null,direction='prev',cancelled=()=>false}={}){
 if(!plan)return listSlice(db,account,{anchor,direction});
 const rows=[];let more=true,scanned=0;
 while(more&&rows.length<NOTE_LOADING.page&&!cancelled()){
  const slice=await searchSlice(db,account,plan,{anchor,direction,limit:NOTE_LOADING.page-rows.length});
  rows.push(...slice.rows);scanned+=slice.scanned;more=slice.more;anchor=slice.anchor;
  if(more&&rows.length<NOTE_LOADING.page)await waitTurn();
 }
 return {rows,more,scanned,anchor};
}
export {orderKey,waitTurn};
