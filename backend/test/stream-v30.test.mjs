import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {scan,route,encode,digest,chunkRange,readMountedSnapshot} from '../../modules/stream/core.mjs';
import {transfer} from '../../modules/stream/session.mjs';
import {parse} from '../../modules/command-core/registry.mjs';
import {createWps} from '../../modules/wps/index.mjs';
const MiB=1024*1024,verify=async()=>{},progress=()=>{};
test('mode boundary, byte accounting and independent reference hashes',async()=>{
 for(const n of [0,1,MiB-1,MiB,MiB+1,8*MiB-1,8*MiB,8*MiB+1]){
  const b=Buffer.alloc(n,7);
  assert.equal(route({size:n}),n>8*MiB?'STREAM':'DIRECT');
  assert.equal(await scan(new Blob([b]),{verify}),createHash('sha256').update(b).digest('hex'));
 }
 assert.equal(route({size:12,resume:true}),'STREAM');
 assert.equal(route({size:12,wire:21,limit:20}),'STREAM');
 assert.equal(route({size:null}),'STREAM');
 assert.throws(()=>chunkRange(1,MiB),{code:'INVALID_RANGE'});
});
function fixture(){
 let meta,contents=new Blob(['original']),writes=0,afterJournal=()=>{};
 const blocks=new Map(),phases=[];
 const area={close(){},start(){},read:()=>structuredClone(meta),save(m,i,b){meta=structuredClone(m);if(b)blocks.set(i,b);if(m.state==='COMMITTING')afterJournal()},chunk:i=>blocks.get(i),clear(){meta=null;blocks.clear()}};
 const handle={isSameEntry:async other=>other===handle,getFile:async()=>contents,createWritable:async()=>{
  const pending=[];return {write:async b=>pending.push(b),abort:async()=>{},close:async()=>{contents=new Blob(pending);writes++}};
 }};
 const call=(op,args)=>transfer(op,{session:meta?.session,...args},{file:async()=>handle,verify,progress:(...v)=>phases.push(v),markMutation(){},store:async()=>area});
 const data=Buffer.alloc(MiB+9,78);
 const open=()=>call('open',{size:data.length,sha256:digest(data),'if-version':digest('original')});
 const put=(i,b=data.subarray(i*MiB,(i+1)*MiB))=>call('write',{index:i,offset:i*MiB,data:encode(b),sha256:digest(b)});
 return {call,open,put,blocks,phases,data,writes:()=>writes,read:()=>contents,change:()=>{contents=new Blob(['replaced'])},afterMarker:fn=>{afterJournal=()=>fn(value=>{contents=new Blob([value])})}};
}
const key={'idempotency-key':'commit1'};
test('out-of-order durable chunks, duplicate ACK, pause/resume and one publish',async()=>{
 const f=fixture();await f.open();assert.equal((await f.put(1)).ack,'DURABLE');
 assert.equal((await f.put(1)).revision,1);
 await assert.rejects(f.put(1,Buffer.alloc(9)),{code:'CONFLICT'});
 await assert.rejects(f.call('commit',key),{code:'STREAM_MISSING_CHUNKS'});
 await f.call('pause');await assert.rejects(f.put(0),{code:'STREAM_PAUSED'});
 assert.deepEqual((await f.call('resume')).missing,[0]);await f.put(0);
 assert.equal((await f.call('commit',key)).state,'COMMITTED');await f.call('commit',key);
 assert.equal(f.writes(),1);assert.deepEqual(Buffer.from(await f.read().arrayBuffer()),f.data);
 assert.deepEqual(f.phases.filter(x=>x[0]==='REASSEMBLING').map(x=>x[1]),[MiB,MiB+9]);
});
test('corruption, changed source and cancellation leave original untouched',async()=>{
 const f=fixture();await f.open();await f.put(0);await f.put(1);
 f.blocks.get(0)[0]^=1;await assert.rejects(f.call('commit',key),{code:'STREAM_CHUNK_HASH_MISMATCH'});
 f.change();await assert.rejects(f.call('commit',key),{code:'STREAM_VERSION_CONFLICT'});
 await f.call('cancel');assert.equal(f.blocks.size,0);assert.equal(f.writes(),0);
});
test('Stream refuses a same-size external edit made while its commit journal is being saved',async()=>{
 const f=fixture();await f.open();await f.put(0);await f.put(1);
 f.afterMarker(set=>set('modified')); // same byte length as the base
 await assert.rejects(f.call('commit',key),{code:'STREAM_VERSION_CONFLICT'});
 assert.equal(f.writes(),0);assert.equal(await f.read().text(),'modified');
 assert.equal((await f.call('status')).state,'TRANSFERRING');
});
test('mounted write check requires the resolved native entry to stay the same after reading the version',async()=>{
 const snapshot=new Blob(['same contents']);
 const original={isSameEntry:async value=>value===original,getFile:async()=>snapshot};
 const replacement={getFile:async()=>snapshot};
 let current=original;
 await assert.rejects(readMountedSnapshot({handle:original,resolve:async()=>current,verify,
  compare:async()=>{current=replacement}}),{code:'CONFLICT'});
});
test('internal Markdown aliases are bounded, scoped and revision checked',async()=>{
 const cmd='md file read --resource root --path test.md';
 assert.throws(()=>parse(cmd));assert.throws(()=>parse(cmd+'x',8,{internal:true}));
 const local=s=>parse(s,8,{internal:true});
 assert.throws(()=>local(cmd.replace('read','write')+' --data x'),{code:'VERSION_REQUIRED'});
 const f=fixture(),file={getFile:async()=>f.read()};
 const root={kind:'directory',queryPermission:async()=>'granted',getFileHandle:async()=>file};
 const engine=createWps({permissions:{get:async()=>({R:'A'})},mounts:{capability:async()=>({handle:root,kind:'directory',revision:1})}});
 const execute=s=>engine.execute(local(s),{settings:{limitMiB:8},guard(){}});
 const {version}=await execute(cmd.replace('read','inspect'));assert.equal(version,digest('original'));
 assert.equal((await execute(cmd+' --offset 2 --length 3')).text,'igi');
 await assert.rejects(execute(cmd+' --if-version bad'),{code:'STREAM_VERSION_CONFLICT'});
});
import {locate,patchSource} from '../../modules/md/document.mjs';
test('MD UTF-8 index, literal search and patch preserve CRLF, BOM, fences and source bytes',async()=>{
 const text='\uFEFF# 第一章\r\n~~~\n# escaped\n~~~\n## 內容\n';
 const b=new Blob([text]),ctx={progress,verify};
 const result=await locate(b,{},ctx);
 assert.equal(result.matches.length,2);
 const {matches:[hit]}=await locate(b,{query:'內容'},ctx);
 const chunks=[];
 await patchSource(b,{offset:hit.offset,length:hit.length,data:'## 修訂\n'},{write:x=>chunks.push(x)},ctx);
 assert.deepEqual(Buffer.concat(chunks),Buffer.from(text.replace('內容','修訂')));
 await assert.rejects(patchSource(b,{offset:1,length:1,data:''},{},ctx),{code:'INVALID_RANGE'});
});

test('mounted Markdown auto routes to bounded UTF-8 continuation without changing explicit Direct',async()=>{
 const content='a'.repeat(65535)+'漢'+'b'.repeat(64);
 const file={getFile:async()=>new Blob([content])};
 const root={kind:'directory',queryPermission:async()=>'granted',getFileHandle:async()=>file};
 const wps=createWps({permissions:{get:async()=>({R:'A'})},mounts:{capability:async()=>({handle:root,kind:'directory',revision:1})}});
 const run=(command,internal)=>wps.execute(parse(command,8,{internal}),{settings:{limitMiB:8},guard(){}});
 const tail=' --resource root --path notes.md',md='md file read'+tail;
 const first=await run(md,true);
 assert.equal(first.mode,'STREAM');assert.equal(first.bytes,65535);assert.equal(first.next,65535);
 assert.equal(first.version,digest(content));
 const next=await run(md+' --offset '+first.next+' --if-version '+first.version,true);
 assert.equal(first.text+next.text,content);assert.equal(next.next,null);
 assert.equal((await run('wps direct file read'+tail,false)).text,content);
});

test('mounted Markdown automatically chunks large appends, writes and creates; explicit WPS remains unchanged',async()=>{
 const original='# Header\n'+'a'.repeat(8*MiB),files=new Map(),positions=[],phases=[];
 const handles=new Map();
 const root={
  kind:'directory',queryPermission:async()=> 'granted',
  async getFileHandle(name,{create=false}={}){
   if(!files.has(name)){
    if(!create)throw new DOMException('missing','NotFoundError');
    files.set(name,new Blob());
   }
   if(!handles.has(name))handles.set(name,{
    getFile:async()=>files.get(name),isSameEntry:async other=>other===handles.get(name),
    createWritable:async()=>{const parts=[];return {write:async b=>{positions.push(b.length);parts.push(b)},abort:async()=>{},close:async()=>files.set(name,new Blob(parts))};}
   });
   return handles.get(name);
  }
 };
 const wps=createWps({permissions:{get:async()=>({R:'A',W:'A',X:'A'})},mounts:{capability:async()=>({handle:root,kind:'directory',revision:1})}});
 const run=(command,internal=true)=>wps.execute(parse(command,16,{internal}),{settings:{limitMiB:16},guard(){},markMutation(){},progress:(...event)=>phases.push(event)});
 files.set('notes.md',new Blob([original]));
 const base=digest(original),at=' --resource root --path notes.md';
 const result=await run('md file append'+at+' --data tail --if-version '+base);
 assert.equal(result.mode,'STREAM');assert.equal(await files.get('notes.md').text(),original+'tail');
 assert(positions.length>1&&Math.max(...positions)<=MiB);
 assert.deepEqual(phases.at(-1),['COMMITTING',original.length+4,original.length+4]);
 positions.length=0;
 assert.equal((await run('md file write'+at+' --if-version '+digest(original+'tail')+' --data "'+original.replace('\n',' ')+'"')).mode,'STREAM');
 assert(positions.length>1&&Math.max(...positions)<=MiB);
 positions.length=0;
 assert.equal((await run('md file create --resource root --path new.md --data "'+original.replace('\n',' ')+'"')).mode,'STREAM');
 assert(positions.length>1&&Math.max(...positions)<=MiB);
 positions.length=0;
 assert.equal((await run('md file write'+at+' --data small --if-version '+digest(original.replace('\n',' ')))).mode,'DIRECT');
 assert.deepEqual(positions,[5]);
 assert.equal((await run('wps direct file write'+at+' --data direct',false)).mode,undefined);
});

test('chunk failure or version conflict before publication never replaces the original',async()=>{
 const text='a'.repeat(8*MiB+1);
 let file=new Blob([text]),aborted=0,published=0,round=0,mutation=0,failAtChunk=true;
 const h={getFile:async()=>file,isSameEntry:async other=>other===h,createWritable:async()=>({
  write:async()=>{if(++round===2){if(failAtChunk)throw Error('fixture storage failure');file=new Blob(['external writer']);}},
  abort:async()=>{aborted++},close:async()=>{published++}
 })};
 const root={kind:'directory',queryPermission:async()=> 'granted',getFileHandle:async()=>h};
 const wps=createWps({permissions:{get:async()=>({R:'A',W:'A'})},mounts:{capability:async()=>({handle:root,kind:'directory',revision:1})}});
 const args=parse('md file append --resource root --path notes.md --data tail --if-version '+digest(text),8,{internal:true});
 const run=()=>wps.execute(args,{settings:{limitMiB:8},guard(){},markMutation(){mutation++}});
 await assert.rejects(run(),{code:'IO_ERROR'});
 assert.equal(file.size,text.length);
 failAtChunk=false;round=0;
 await assert.rejects(run(),{code:'STREAM_VERSION_CONFLICT'});
 assert.equal(await file.text(),'external writer');
 assert.deepEqual([aborted,published,mutation],[2,0,0]);
});

test('automatic journal never resumes over a changed version; reconciles a lost close acknowledgment only once',async()=>{
 const {resumeMarkdownWrite}=await import('../../modules/md/write-journal.mjs');
 const areaById=new Map(),written=[];
 const store=async id=>{
  let e=areaById.get(id);
  if(!e){e={m:null,blocks:new Map()};areaById.set(id,e);}
  return {exists:async()=>!!e.m,read:async()=>structuredClone(e.m),start:async()=>{},
   save:async(m,i,b)=>{e.m=structuredClone(m);if(b){e.blocks.set(i,b);written.push(i)}},
   chunk:async i=>e.blocks.get(i),close(){},clear:async()=>{e.m=null;e.blocks.clear()}};
 };
 let live=new Blob(['original']),stop=false,interrupt=true,closes=0;
 const bytes=Buffer.alloc(MiB+1,97);
 const spec={scope:['a','mount','notes.md'],base:digest('original'),descriptor:['write',digest(bytes)],store,
  locks:{request:async(_id,_options,fn)=>fn({})},current:async()=>live,
  prepare:async()=>({blob:new Blob([bytes]),resultBytes:bytes.length}),
  verify:async()=>{if(stop)throw Error('fixture interrupted')},
  progress:phase=>{if(interrupt&&phase==='TRANSFERRING')stop=true},markMutation(){},
  writer:async()=>{const chunks=[];return {write:async b=>chunks.push(b),abort:async()=>{},close:async()=>{closes++;live=new Blob(chunks);throw Error('lost close acknowledgment');}}}
 };
 await assert.rejects(resumeMarkdownWrite(spec),/fixture interrupted/);
 assert.deepEqual(written,[0]);
 live=new Blob(['changed elsewhere']);stop=false;interrupt=false;
 await assert.rejects(resumeMarkdownWrite(spec),{code:'STREAM_VERSION_CONFLICT'});
 assert.equal(closes,0);assert.deepEqual(written,[0]);
 live=new Blob(['original']);
 await assert.rejects(resumeMarkdownWrite(spec),{code:'UNKNOWN_OUTCOME'});
 assert.deepEqual(written,[0,1]);
 const entry=[...areaById.values()][0],liveReceipt=structuredClone(entry.m);
 entry.m.expiry=0;
 await assert.rejects(resumeMarkdownWrite(spec),{code:'UNKNOWN_OUTCOME'});
 assert.equal(entry.m.state,'COMMITTING');
 entry.m=liveReceipt;
 assert.equal((await resumeMarkdownWrite(spec)).replayed,true);
 assert.equal(closes,1);assert.equal(live.size,bytes.length);
});

test('Markdown write journal checks the base after recording intent, including same-size edits',async()=>{
 const {resumeMarkdownWrite}=await import('../../modules/md/write-journal.mjs');
 let journal=null,live=new Blob(['original']),closes=0,abort=0,change=true;
 const blocks=new Map(),spec={scope:['fixture','mount','doc'],base:digest('original'),descriptor:['write'],
  current:async()=>live,prepare:async()=>({blob:new Blob(['newtext']),resultBytes:7}),
  locks:{request:async(_key,_opts,fn)=>fn({})},
  store:async()=>({exists:()=>!!journal,start(){},close(){},read:()=>structuredClone(journal),
   save(m,i,b){journal=structuredClone(m);if(b)blocks.set(i,b);if(change&&m.state==='COMMITTING')live=new Blob(['modified'])},
   chunk:i=>blocks.get(i)}),
  verify,progress,markMutation(){},
  writer:async()=>{const output=[];return {write:b=>output.push(b),abort(){abort++},close(){closes++;live=new Blob(output)}}}
 };
 await assert.rejects(resumeMarkdownWrite(spec),{code:'STREAM_VERSION_CONFLICT'});
 assert.equal(closes,0);assert.equal(abort,1);assert.equal(journal.state,'STAGING');
 assert.equal(await live.text(),'modified');
 change=false;live=new Blob(['original']);
 assert.equal((await resumeMarkdownWrite(spec)).written,true);
 assert.equal(closes,1);assert.equal(await live.text(),'newtext');
});
