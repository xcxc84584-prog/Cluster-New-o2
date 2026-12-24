// ZIP is a transport wrapper around the existing verified .cluster-notes
// repository, not a second backup schema. Only our single-entry, stored ZIP32
// contract is accepted. No path extraction, compression, or arbitrary entries.
import {NOTE_BACKUP_POLICY as P} from '../core/ai-main-core.mjs';
import {buildNativeFilesZip} from '../chat/history-zip.mjs';
import {commitEntry,decodeRepository,emptyRepository,encodeRepository,fault} from './backup-format.mjs';
const ENTRY='cluster-note.cluster-notes';
const enc=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true});
const bytes=enc.encode(ENTRY),localSize=30+bytes.length,centralSize=46+bytes.length,overhead=localSize+centralSize+22;
const crcTable=Uint32Array.from({length:256},(_,v)=>{for(let j=0;j<8;j++)v=(v>>>1)^(v&1?0xedb88320:0);return v});
const check=(ok,code='BACKUP_ZIP_INVALID')=>{if(!ok)throw fault(code)};
const pause=()=>new Promise(resolve=>setTimeout(resolve,0));
async function* chunks(blob,guard){for(let pos=0;pos<blob.size;pos+=256*1024){guard();yield new Uint8Array(await blob.slice(pos,pos+256*1024).arrayBuffer());if(pos%(1024*1024)===0)await pause()}guard()}
export async function buildNoteZip(note,snapshot,guard=()=>{}){
 guard();const repo=(await commitEntry(emptyRepository(),note,snapshot.records,'full',null)).repo;
 const raw=new Blob([encodeRepository(repo)],{type:'application/json'});check(raw.size<=P.fileBytes,'BACKUP_LIMIT');
 return buildNativeFilesZip([{name:ENTRY,size:raw.size}],()=>chunks(raw,guard));
}
export async function readNoteZip(blob,guard=()=>{}){
 check(blob instanceof Blob&&blob.size>=overhead);check(blob.size<=P.fileBytes+overhead,'BACKUP_LIMIT');
 const load=async(start,end)=>{guard();return new Uint8Array(await blob.slice(start,end).arrayBuffer())};
 const end=await load(blob.size-22,blob.size),e=new DataView(end.buffer),u16=(v,o)=>v.getUint16(o,true),u32=(v,o)=>v.getUint32(o,true);
 check(u32(e,0)===0x06054b50&&u16(e,4)===0&&u16(e,6)===0&&u16(e,8)===1&&u16(e,10)===1&&u32(e,12)===centralSize&&u16(e,20)===0);
 const offset=u32(e,16);check(offset>=localSize&&offset+centralSize+22===blob.size);
 const central=await load(offset,offset+centralSize),c=new DataView(central.buffer),local=await load(0,localSize),l=new DataView(local.buffer),length=offset-localSize,crc=u32(c,16);
 check(u32(c,0)===0x02014b50&&u16(c,8)===0x800&&u16(c,10)===0&&u32(c,20)===length&&u32(c,24)===length&&u16(c,28)===bytes.length&&u16(c,30)===0&&u16(c,32)===0&&u16(c,34)===0&&u32(c,42)===0);
 check(u32(l,0)===0x04034b50&&u16(l,6)===0x800&&u16(l,8)===0&&u32(l,14)===crc&&u32(l,18)===length&&u32(l,22)===length&&u16(l,26)===bytes.length&&u16(l,28)===0);
 check(bytes.every((b,i)=>b===local[30+i]&&b===central[46+i]));
 const payload=blob.slice(localSize,offset);let sum=0xffffffff;
 for await(const part of chunks(payload,guard))for(const b of part)sum=(sum>>>8)^crcTable[(sum^b)&255];
 check((~sum>>>0)===crc,'BACKUP_INTEGRITY');
 let raw;try{raw=dec.decode(await payload.arrayBuffer())}catch{throw fault('BACKUP_ZIP_INVALID')}guard();
 const decoded=await decodeRepository(raw);check(decoded.repo.notes.length===1);const id=decoded.repo.notes[0].id;
 return {id,head:decoded.heads.get(id),version:decoded.repo.version};
}
