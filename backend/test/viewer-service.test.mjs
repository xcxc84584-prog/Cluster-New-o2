import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveBuiltinViewer,openBuiltinViewer} from '../../modules/chat/viewer-service.mjs';
import {createViewerReadSession} from '../../modules/chat/viewer-shell.mjs';

test('built-in viewer routing keeps HTML and SVG in text mode and applies format limits',()=>{
 const imageAvailable=file=>file.name==='frame.png';
 const choose=(name,size=10,type)=>resolveBuiltinViewer({name,size,type},imageAvailable);
 assert.equal(choose('report.pdf'),'pdf');
 assert.equal(choose('report.pdf',0),null);
 assert.equal(choose('note.md'),'markdown');
 assert.equal(choose('page.html',10,'image/png'),'text');
 assert.equal(choose('chart.svg'),'text');
 assert.equal(choose('frame.png'),'image');
 assert.equal(choose('payload.bin',10,'application/pdf'),null);
});

test('async preview suppresses stale reads and keeps source-specific edit permission',async()=>{
 const file={name:'note.md',size:10};
 const opens=[];
 let current=true;
 let finish;
 const pending=new Promise(resolve=>{finish=resolve;});
 const request={
  files:[file],index:0,alive:()=>current,
  viewers:{markdown:(entry,{text,editable})=>opens.push({entry,text,editable:editable()})},
  imageAvailable:()=>false,readMarkdown:()=>pending,editable:()=>false,onOpen:()=>{}
 };
 const stale=openBuiltinViewer(request);
 current=false;
 finish('# Local text');
 assert.equal(await stale,false);
 assert.deepEqual(opens,[]);
 current=true;
 assert.equal(await openBuiltinViewer(request),true);
 assert.deepEqual(opens,[{entry:file,text:'# Local text',editable:false}]);
});

test('a locally loaded image preserves gallery order and rejects an invalid image',async()=>{
 const files=[{name:'first.png'},{name:'second.png'}];
 const loaded={name:'second.png',data:'fixture'};
 const request={
  files,index:1,alive:()=>true,imageAvailable:()=>true,readImage:async()=>loaded,
  onOpen:()=>{},viewers:{image:(file,context)=>{
   assert.equal(file,loaded);
   assert.equal(context.index,1);
   assert.deepEqual(context.files,[files[0],loaded]);
  }}
 };
 assert.equal(await openBuiltinViewer(request),true);
 assert.equal(files[1].data,undefined);
 assert.equal(await openBuiltinViewer({...request,readImage:async()=>null}),false);
});

test('viewer read session validates ranges, byte length and current authority',async()=>{
 let authorized=true,calls=0;
 const source=createViewerReadSession(3,async(begin,end)=>{
  calls++;
  return Uint8Array.of(7);
 },{alive:()=>authorized});
 assert.deepEqual(await source.read(3,3),new Uint8Array());
 await assert.rejects(source.read(-1,0),/VIEWER_RANGE_INVALID/);
 await assert.rejects(source.read(0,4),/VIEWER_RANGE_INVALID/);
 assert.equal(calls,0);
 assert.deepEqual(await source.read(1,2),Uint8Array.of(7));
 await assert.rejects(source.read(0,3),/VIEWER_RANGE_INVALID/);
 authorized=false;
 await assert.rejects(source.read(1,2),/VIEWER_SESSION_CLOSED/);
 assert.equal(calls,2);
});

test('closing a viewer aborts pending source work and drops late bytes',async()=>{
 let finish,sourceSignal;
 const pending=new Promise(resolve=>{finish=resolve;});
 const source=createViewerReadSession(1,(_begin,_end,signal)=>{
  sourceSignal=signal;
  return pending;
 });
 const read=source.read(0,1);
 source.close();
 assert.equal(sourceSignal.aborted,true);
 finish(Uint8Array.of(42));
 await assert.rejects(read,/VIEWER_SESSION_CLOSED/);
});
