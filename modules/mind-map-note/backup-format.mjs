// Portable, explicitly versioned backup repository. No actor, secrets, or native
// handles are serialized. Each note has one full baseline and verified deltas.
import {sha256} from '../stream/vendor/sha256.mjs';
import {NOTE_BACKUP_POLICY as P} from '../core/ai-main-core.mjs';
const enc=new TextEncoder();
export const fault=code=>Object.assign(Error(code),{code});
export const validId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(id);
const check=(ok,code='BACKUP_INVALID')=>{if(!ok)throw fault(code)};
// The browser must have a task boundary to deliver input and cancellation;
// async iterators alone can continuously enqueue microtasks.
export function backupYield(guard=()=>{}){
 let deadline=performance.now()+P.yieldMs;
 return async()=>{guard();if(performance.now()>=deadline){await new Promise(resolve=>setTimeout(resolve,0));deadline=performance.now()+P.yieldMs;guard()}};
}
// Cancel a read-only wait without touching an outstanding native write.
export async function backupRead(pending,guard=()=>{},timeoutMs=0){
 const signal=guard.signal;if(!signal&&!timeoutMs){const value=await pending;guard();return value}
 let cancel,timer;try{
  const waits=[pending];
  if(signal)waits.push(new Promise((_,reject)=>{cancel=()=>reject(signal.reason);if(signal.aborted)cancel();else signal.addEventListener('abort',cancel,{once:true})}));
  if(timeoutMs)waits.push(new Promise((_,reject)=>{timer=setTimeout(()=>reject(fault('BACKUP_PROBE_TIMEOUT')),timeoutMs)}));
  const value=await Promise.race(waits);guard();return value;
 }finally{clearTimeout(timer);if(cancel)signal.removeEventListener('abort',cancel)}
}

const plain=v=>v&&typeof v==='object'&&!Array.isArray(v);
export function canonical(value){
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 if(plain(value))return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
 return JSON.stringify(value);
}
// Keep the v1 canonical bytes and SHA-256 exactly compatible with existing
// repositories. Chunking bounds transient encoding allocations, not total size.
function* pieces(value,sorted){
 if(Array.isArray(value)){
  yield '[';for(let i=0;i<value.length;i++){if(i)yield ',';yield* pieces(value[i]??null,sorted)}yield ']';
 }else if(plain(value)){
  yield '{';let first=true;
  const keys=Object.keys(value);if(sorted)keys.sort();
  for(const key of keys){if(value[key]===undefined&&!sorted)continue;if(!first)yield ',';first=false;yield JSON.stringify(key)+':';yield* pieces(value[key],sorted)}yield '}';
 }else if(typeof value==='string'&&value.length>P.chunkBytes/4){
  yield '"';for(let start=0;start<value.length;){let end=Math.min(start+P.chunkBytes/4,value.length);const code=value.charCodeAt(end-1);if(end<value.length&&code>=0xd800&&code<=0xdbff)end--;yield JSON.stringify(value.slice(start,end)).slice(1,-1);start=end}yield '"';
 }else yield JSON.stringify(value);
}
export async function* repositoryChunks(value,{sorted=false,guard=()=>{}}={}){
 let pending='';const size=P.chunkBytes/4,tick=backupYield(guard);
 for(const part of pieces(value,sorted)){
  check(typeof part==='string');pending+=part;
  while(pending.length>=size){
   let end=size;const code=pending.charCodeAt(end-1);if(code>=0xd800&&code<=0xdbff)end--;
   await tick();yield enc.encode(pending.slice(0,end));pending=pending.slice(end);
  }
 }
 if(pending){guard();yield enc.encode(pending)}guard();
}
export async function hash(value,guard=()=>{}){
 const digest=sha256.create();for await(const bytes of repositoryChunks(value,{sorted:true,guard}))digest.update(bytes);
 return digest.hex();
}
// Decode UTF-8 in bounded slices; parse individual JSON tokens instead of
// constructing the entire serialized repository string. The graph record model
// remains unchanged. Reject malformed syntax, duplicate keys and deep nesting.
async function* jsonTokens(blob,digest,guard){
 const tick=backupYield(guard),dec=new TextDecoder('utf-8',{fatal:true});let token=[],quoted=false,escape=false,atom=false;
 const flush=()=>{const raw=token.join('');token=[];try{return {value:JSON.parse(raw)}}catch{throw fault('BACKUP_INVALID')}};
 function* scan(text){
  let i=0;
  while(i<text.length){
   if(quoted){
    const start=i;
    if(escape){i++;escape=false}
    const special=/["\\]/g;special.lastIndex=i;const found=special.exec(text);
    if(!found){token.push(text.slice(start));return}
    i=found.index+1;token.push(text.slice(start,i));
    if(found[0]==='\\'){escape=true;continue}
    quoted=false;yield flush();continue
   }
   if(atom){
    const start=i;while(i<text.length&&!/[\x20\t\r\n,\]}]/.test(text[i]))i++;
    token.push(text.slice(start,i));if(i===text.length)return;
    atom=false;yield flush();continue
   }
   const c=text[i++];
   if(/[\x20\t\r\n]/.test(c))continue;
   if('{}[],:'.includes(c)){yield {punct:c};continue}
   if(c==='"'){quoted=true;token.push(c);continue}
   if(/[-0-9tfn]/.test(c)){atom=true;token.push(c);continue}
   throw fault('BACKUP_INVALID');
  }
 }
 for(let offset=0;offset<blob.size;offset+=P.chunkBytes){
  await tick();const bytes=new Uint8Array(await backupRead(blob.slice(offset,offset+P.chunkBytes).arrayBuffer(),guard));digest.update(bytes);
  let text;try{text=dec.decode(bytes,{stream:true})}catch{throw fault('BACKUP_INVALID')}
  yield* scan(text);
 }
 let tail;try{tail=dec.decode()}catch{throw fault('BACKUP_INVALID')}yield* scan(tail);
 check(!quoted&&!escape);if(atom)yield flush();guard();
}
async function parseBlob(blob,digest,guard){
 const tick=backupYield(guard),tokens=jsonTokens(blob,digest,guard)[Symbol.asyncIterator]();
 const next=async()=>{await tick();const t=await tokens.next();return t.done?null:t.value};
 async function value(t,depth=0){
  check(t&&depth<=32);
  if(!t.punct)return t.value;
  const object=t.punct==='{';check(object||t.punct==='[');
  const result=object?{}:[],close=object?'}':']';let item=await next();
  if(item?.punct===close)return result;
  while(true){
   if(object){check(item&&!item.punct&&typeof item.value==='string'&&!Object.hasOwn(result,item.value));const key=item.value;check((await next())?.punct===':');Object.defineProperty(result,key,{value:await value(await next(),depth+1),enumerable:true,writable:true,configurable:true})}
   else result.push(await value(item,depth+1));
   item=await next();if(item?.punct===close)return result;check(item?.punct===',');item=await next();
  }
 }
 const repo=await value(await next());check(await next()===null);return repo;
}
export async function digestBlob(blob,guard=()=>{}){
 const digest=sha256.create();
 for(let offset=0;offset<blob.size;offset+=P.chunkBytes){guard();digest.update(new Uint8Array(await backupRead(blob.slice(offset,offset+P.chunkBytes).arrayBuffer(),guard)))}
 guard();return digest.hex();
}
export async function decodeRepositoryBlob(blob,guard=()=>{}){
 check(blob instanceof Blob);const digest=sha256.create();
 const repo=blob.size?await parseBlob(blob,digest,guard):emptyRepository();
 const decoded=await verifyRepository(repo,guard);return {...decoded,byteHash:digest.hex()};
}
const hex=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const validKey=k=>typeof k==='string'&&k.length<=400&&/^(meta|node:[A-Za-z0-9_-]+|edge:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+|file:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+|chat:[A-Za-z0-9_-]+)$/.test(k);
function records(v){check(plain(v)&&Object.keys(v).length<=P.records&&Object.keys(v).every(validKey));return Object.assign(Object.create(null),v)}
export const emptyRepository=()=>({format:'cluster-mindmap-notes',version:1,notes:[]});
export async function materialize(entry,guard=()=>{}){
 check(plain(entry)&&validId(entry.id)&&plain(entry.full)&&hex(entry.full.hash)&&Array.isArray(entry.deltas)&&entry.deltas.length<=P.chain);
 let current=records(entry.full.records),digest=await hash(current,guard);
 check(digest===entry.full.hash,'BACKUP_INTEGRITY');
 check(current.meta?.id===entry.id);
 for(const [i,delta] of entry.deltas.entries()){
  check(plain(delta)&&['differential','incremental'].includes(delta.kind)&&hex(delta.parent)&&hex(delta.hash));
  check(delta.parent===digest&&!(delta.kind==='differential'&&i!==0),'BACKUP_INTEGRITY');
  const put=records(delta.put),remove=delta.remove;
  check(Array.isArray(remove)&&remove.length<=P.records&&new Set(remove).size===remove.length&&remove.every(k=>validKey(k)&&Object.hasOwn(current,k)&&!Object.hasOwn(put,k)));
  for(const k of remove)delete current[k];Object.assign(current,put);current=records(current);
  digest=await hash(current,guard);check(digest===delta.hash&&current.meta?.id===entry.id,'BACKUP_INTEGRITY');
 }
 return {records:current,hash:digest};
}
export async function decodeRepository(raw){
 if(raw==='')return {repo:emptyRepository(),heads:new Map()};
 check(typeof raw==='string');
 let repo;try{repo=JSON.parse(raw)}catch{throw fault('BACKUP_INVALID')}
 return verifyRepository(repo);
}
async function verifyRepository(repo,guard=()=>{}){
 check(plain(repo)&&repo.format==='cluster-mindmap-notes'&&repo.version===1&&Array.isArray(repo.notes)&&repo.notes.length<=P.notes);
 const heads=new Map();for(const entry of repo.notes){check(plain(entry)&&validId(entry.id)&&!heads.has(entry.id));heads.set(entry.id,await materialize(entry,guard))}
 return {repo,heads};
}
export function encodeRepository(repo){return JSON.stringify(repo)}
// Canonical equality without copying large base64 strings or re-hashing every
// unchanged record. Object ordering is irrelevant, array ordering is not.
function same(a,b){
 if(a===b)return true;
 if(Array.isArray(a)||Array.isArray(b))return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>same(v,b[i]));
 if(!plain(a)||!plain(b))return false;
 const keys=Object.keys(a);return keys.length===Object.keys(b).length&&keys.every(k=>Object.hasOwn(b,k)&&same(a[k],b[k]));
}
export async function commitEntry(repo,id,next,mode,baseline,guard=()=>{}){
 check(validId(id)&&next.meta?.id===id&&['full','differential','incremental'].includes(mode));
 next=records(next);const digest=await hash(next,guard),old=repo.notes.find(n=>n.id===id);
 let entry;
 if(mode==='full')entry={id,full:{records:next,hash:digest},deltas:[]};
 else{
  if(!old)throw fault('BACKUP_FULL_REQUIRED');
  const head=await materialize(old,guard);
  if(!baseline||head.hash!==baseline)throw fault('BACKUP_CONFLICT');
  const base=mode==='differential'?records(old.full.records):head.records,baseHash=mode==='differential'?old.full.hash:head.hash;
  const put=Object.create(null),remove=[];
  for(const k of Object.keys(next)){guard();if(!Object.hasOwn(base,k)||!same(base[k],next[k]))put[k]=next[k]}
  for(const k of Object.keys(base))if(!Object.hasOwn(next,k))remove.push(k);
  const deltas=mode==='differential'?[]:[...old.deltas];check(deltas.length<P.chain,'BACKUP_FULL_REQUIRED');
  deltas.push({kind:mode,parent:baseHash,hash:digest,put,remove});entry={id,full:old.full,deltas};
 }
 const notes=repo.notes.filter(n=>n.id!==id);notes.push(entry);check(notes.length<=P.notes,'BACKUP_LIMIT');
 const updated={...emptyRepository(),notes};return {repo:updated,hash:digest};
}
