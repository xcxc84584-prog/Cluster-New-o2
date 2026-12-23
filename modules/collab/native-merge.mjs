// Owner-local merge preparation. No filesystem mutation in this module.
// A divergent text merge accepts only disjoint edits; ambiguous changes fail closed.
import {digest,encode,fail,scan} from '../stream/core.mjs';
import {compactTextRanges} from '../artifact/text-collab.mjs';
import {TRANSFER_POLICY as policy} from '../core/ai-main-core.mjs';
const utf8=new TextEncoder();
const decode=b=>{try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b)}catch{throw fail('UNSUPPORTED_ENCODING')}};
const valid=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export const NATIVE_MERGE_ENABLED=true;
const low=(s,i)=>{const n=s.charCodeAt(i);return n>=0xdc00&&n<=0xdfff};
const wellFormed=s=>typeof s==='string'&&(s.isWellFormed?s.isWellFormed():decode(utf8.encode(s))===s);
function edit(base,next){
 let start=0,end=base.length,nextEnd=next.length;
 while(start<end&&start<nextEnd&&base[start]===next[start])start++;
 // A shared high or low surrogate is not an independently editable byte.
 if(start>0&&(low(base,start)||low(next,start)))start--;
 while(end>start&&nextEnd>start&&base[end-1]===next[nextEnd-1]){end--;nextEnd--}
 if(low(base,end)||low(next,nextEnd)){end++;nextEnd++;}
 return {start,end,value:next.slice(start,nextEnd)};
}
// Use bounded line LCS for independent hunks, with character-level refinement
// within each hunk. Large/ambiguous diffs fall back to a conservative single edit.
function edits(base,next){
 const a=base.match(/[^\n]*\n|[^\n]+$/g)||[],b=next.match(/[^\n]*\n|[^\n]+$/g)||[];
 if((a.length+1)*(b.length+1)>1_000_000)return [edit(base,next)];
 const cols=b.length+1,dp=new Uint32Array((a.length+1)*cols);
 for(let i=a.length-1;i>=0;i--)for(let j=b.length-1;j>=0;j--)
  dp[i*cols+j]=a[i]===b[j]?1+dp[(i+1)*cols+j+1]:Math.max(dp[(i+1)*cols+j],dp[i*cols+j+1]);
 const hunks=[];let i=0,j=0,offset=0,start=0,removed=[],added=[];
 function flush(){
  if(removed.length||added.length){
   if(removed.length===added.length){
    let at=start;
    for(let k=0;k<removed.length;k++){
     if(removed[k]!==added[k]){const e=edit(removed[k],added[k]);hunks.push({start:at+e.start,end:at+e.end,value:e.value})}
     at+=removed[k].length;
    }
   }else{const e=edit(removed.join(''),added.join(''));hunks.push({start:start+e.start,end:start+e.end,value:e.value})}
   removed=[];added=[];
  }
 }
 while(i<a.length||j<b.length){
  if(i<a.length&&j<b.length&&a[i]===b[j]){flush();offset+=a[i].length;i++;j++;continue}
  if(!removed.length&&!added.length)start=offset;
  if(j===b.length||i<a.length&&dp[(i+1)*cols+j]>=dp[i*cols+j+1]){removed.push(a[i]);offset+=a[i++].length}
  else added.push(b[j++]);
 }
 flush();return hunks;
}
export function mergeText(base,local,proposed){
 if(![base,local,proposed].every(wellFormed))throw fail('UNSUPPORTED_ENCODING');
 if(local===proposed||proposed===base)return local;
 if(local===base)return proposed;
 const changes=[...edits(base,local),...edits(base,proposed)];
 // Convert all edit boundaries in one linear pass without repeated prefix
 // encoding or a whole-document offset table. The shared planner uses bytes.
 const boundaries=[...new Set(changes.flatMap(e=>[e.start,e.end]))].sort((a,b)=>a-b),positions=new Map();
 let at=0,bytes=0;
 for(const boundary of boundaries){
  while(at<boundary){const cp=base.codePointAt(at);bytes+=cp<0x80?1:cp<0x800?2:cp<0x10000?3:4;at+=cp>0xffff?2:1;}
  if(at!==boundary)throw fail('UNSUPPORTED_ENCODING');positions.set(boundary,bytes);
 }
 const asRange=e=>({...e,range:{offset:positions.get(e.start),delete_length:positions.get(e.end)-positions.get(e.start)}});
 const {accepted:all,conflicts}=compactTextRanges(changes.map(asRange),
  {identical:(a,b)=>a.start===b.start&&a.end===b.end&&a.value===b.value});
 if(conflicts.length)throw fail('COLLAB_MERGE_CONFLICT');
 let cursor=0;const out=[];
 for(const e of all){if(e.start<cursor)throw fail('COLLAB_MERGE_CONFLICT');out.push(base.slice(cursor,e.start),e.value);cursor=e.end}
 out.push(base.slice(cursor));return out.join('');
}
export async function prepareTextMerge(args,{file,verify,progress,transfer,limit}){
 if(!valid(args['base-sha256'])||digest(utf8.encode(args.base))!==args['base-sha256'])throw fail('COLLAB_BASE_HASH_MISMATCH');
 const handle=await file(),snapshot=await handle.getFile();
 if(snapshot.size>limit)throw fail('DIRECT_LIMIT_EXCEEDED');
 await verify();
 const localBytes=new Uint8Array(await snapshot.arrayBuffer());
 const current=digest(localBytes),merged=utf8.encode(mergeText(args.base,decode(localBytes),args.data));
 if(merged.length>limit)throw fail('DIRECT_LIMIT_EXCEEDED');
 const target=digest(merged);
 if(!await handle.isSameEntry(await file())||await scan(await handle.getFile(),{verify,progress})!==current)throw fail('STREAM_VERSION_CONFLICT');
 if(current===target)return {state:'NO_CHANGE',base:current,sha256:target,bytes:merged.length};
 const opened=await transfer('open',{size:String(merged.length),sha256:target,'if-version':current});
 try{
  for(let i=0,offset=0;offset<merged.length;i++,offset+=policy.chunkBytes){
   const chunk=merged.subarray(offset,offset+policy.chunkBytes);
   await transfer('write',{session:opened.session,index:String(i),offset:String(offset),sha256:digest(chunk),data:encode(chunk)});
  }
  return {...await transfer('status',{session:opened.session}),base:current,sha256:target,rebased:current!==args['base-sha256']};
 }catch(error){try{await transfer('cancel',{session:opened.session})}catch{}throw error}
}
