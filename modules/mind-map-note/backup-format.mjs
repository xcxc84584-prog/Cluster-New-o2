// Portable, explicitly versioned backup repository. No actor, secrets, or native
// handles are serialized. Each note has one full baseline and verified deltas.
import {NOTE_BACKUP_POLICY as P} from '../core/ai-main-core.mjs';
const enc=new TextEncoder();
export const fault=code=>Object.assign(Error(code),{code});
export const validId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(id);
const check=(ok,code='BACKUP_INVALID')=>{if(!ok)throw fault(code)};
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v);
export function canonical(value){
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 if(plain(value))return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
 return JSON.stringify(value);
}
export async function hash(value){const bytes=enc.encode(canonical(value));check(bytes.length<=P.fileBytes,'BACKUP_LIMIT');return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(b=>b.toString(16).padStart(2,'0')).join('')}
const hex=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const validKey=k=>typeof k==='string'&&k.length<=400&&/^(meta|node:[A-Za-z0-9_-]+|edge:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+|file:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+|chat:[A-Za-z0-9_-]+)$/.test(k);
function records(v){check(plain(v)&&Object.keys(v).length<=P.records&&Object.keys(v).every(validKey));return Object.assign(Object.create(null),v)}
export const emptyRepository=()=>({format:'cluster-mindmap-notes',version:1,notes:[]});
export async function materialize(entry){
 check(plain(entry)&&validId(entry.id)&&plain(entry.full)&&hex(entry.full.hash)&&Array.isArray(entry.deltas)&&entry.deltas.length<=P.chain);
 let current=records(entry.full.records),digest=await hash(current);
 check(digest===entry.full.hash,'BACKUP_INTEGRITY');
 check(current.meta?.id===entry.id);
 for(const [i,delta] of entry.deltas.entries()){
  check(plain(delta)&&['differential','incremental'].includes(delta.kind)&&hex(delta.parent)&&hex(delta.hash));
  check(delta.parent===digest&&!(delta.kind==='differential'&&i!==0),'BACKUP_INTEGRITY');
  const put=records(delta.put),remove=delta.remove;
  check(Array.isArray(remove)&&remove.length<=P.records&&new Set(remove).size===remove.length&&remove.every(k=>validKey(k)&&Object.hasOwn(current,k)&&!Object.hasOwn(put,k)));
  for(const k of remove)delete current[k];Object.assign(current,put);current=records(current);
  digest=await hash(current);check(digest===delta.hash&&current.meta?.id===entry.id,'BACKUP_INTEGRITY');
 }
 return {records:current,hash:digest};
}
export async function decodeRepository(raw){
 if(raw==='')return {repo:emptyRepository(),heads:new Map()};
 check(typeof raw==='string'&&enc.encode(raw).length<=P.fileBytes,'BACKUP_LIMIT');
 let repo;try{repo=JSON.parse(raw)}catch{throw fault('BACKUP_INVALID')}
 check(plain(repo)&&repo.format==='cluster-mindmap-notes'&&repo.version===1&&Array.isArray(repo.notes)&&repo.notes.length<=P.notes);
 const heads=new Map();for(const entry of repo.notes){check(plain(entry)&&validId(entry.id)&&!heads.has(entry.id));heads.set(entry.id,await materialize(entry))}
 return {repo,heads};
}
export function encodeRepository(repo){const value=JSON.stringify(repo);check(enc.encode(value).length<=P.fileBytes,'BACKUP_LIMIT');return value}
export async function commitEntry(repo,id,next,mode,baseline){
 check(validId(id)&&next.meta?.id===id&&['full','differential','incremental'].includes(mode));
 next=records(next);const digest=await hash(next),old=repo.notes.find(n=>n.id===id);
 let entry;
 if(mode==='full')entry={id,full:{records:next,hash:digest},deltas:[]};
 else{
  if(!old)throw fault('BACKUP_FULL_REQUIRED');
  const head=await materialize(old);
  if(!baseline||head.hash!==baseline)throw fault('BACKUP_CONFLICT');
  const base=mode==='differential'?records(old.full.records):head.records,baseHash=mode==='differential'?old.full.hash:head.hash;
  const put=Object.create(null),remove=[];
  for(const k of Object.keys(next))if(!Object.hasOwn(base,k)||canonical(base[k])!==canonical(next[k]))put[k]=next[k];
  for(const k of Object.keys(base))if(!Object.hasOwn(next,k))remove.push(k);
  const deltas=mode==='differential'?[]:[...old.deltas];check(deltas.length<P.chain,'BACKUP_FULL_REQUIRED');
  deltas.push({kind:mode,parent:baseHash,hash:digest,put,remove});entry={id,full:old.full,deltas};
 }
 const notes=repo.notes.filter(n=>n.id!==id);notes.push(entry);check(notes.length<=P.notes,'BACKUP_LIMIT');
 const updated={...emptyRepository(),notes};encodeRepository(updated);return {repo:updated,hash:digest};
}
