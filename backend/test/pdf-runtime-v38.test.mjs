import test from 'node:test';
import assert from 'node:assert/strict';
import {runTemplates} from '../../modules/artifact/templates.mjs';
import {digest,encode} from '../../modules/stream/core.mjs';

test('template cold read checks chunks, final version, and digest; cache is actor scoped',async()=>{
 const original=new Uint8Array(70_000).fill(65);
 const hash=digest(original);
 const file={id:'tf_'+'b'.repeat(32),name:'example.txt',source:'mount',role:'example',resource:'mount_1',size:original.length,sha256:hash};
 const template={id:'tpl_'+'a'.repeat(32),files:[file]};
 let inspections=0,reads=0,analyses=0,changed=false;
 const storage={run:fn=>fn({index:{schema:1,templates:[template]}})};
 async function mount(cmd){
  if(cmd.startsWith('wps direct file inspect')){
   inspections++;return {status:'SUCCESS',result:{version:changed&&inspections%2===0?'e'.repeat(64):hash,bytes:original.length}};
  }
  const offset=Number(cmd.match(/--offset (\d+)/)[1]),count=Number(cmd.match(/--length (\d+)/)[1]);
  const bytes=original.subarray(offset,offset+count);reads++;
  return {status:'SUCCESS',result:{data:encode(bytes),sha256:digest(bytes)}};
 }
 const run=actorId=>runTemplates({action:'analyze'},{'template-id':template.id},{
  templateStore:storage,templateMount:mount,request:{source:'web',actorId},guard(){},
  async analyzeExample(){analyses++;return {kind:'source',lines:1}}
 });
 assert.equal((await run('owner-1')).analyses[0].features.lines,1);
 assert.deepEqual([inspections,reads,analyses],[2,2,1]);
 await run('owner-1');assert.deepEqual([inspections,reads,analyses],[3,2,1]);
 inspections=0;changed=true;
 await assert.rejects(run('owner-2'),/PDF_TEMPLATE_FILE_CHANGED/);
 assert.equal(analyses,1);
});

test('compiler pool reuses a healthy worker and terminates a cancelled job',async()=>{
 const nav=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 Object.defineProperty(globalThis,'navigator',{value:{deviceMemory:8},configurable:true});
 const env=new EventTarget();globalThis.addEventListener=env.addEventListener.bind(env);globalThis.removeEventListener=env.removeEventListener.bind(env);
 globalThis.matchMedia=()=>({matches:true});
 let made=0,terminated=0,hold=false,linear=65536;
 globalThis.Worker=class{
  constructor(){made++}
  postMessage(){if(!hold)queueMicrotask(()=>this.onmessage?.({data:{error:'PDF_TYPST_COMPILE_FAILED',wasmLinearBytes:linear}}))}
  terminate(){terminated++}
 };
 try{
  const {renderPdf}=await import('../../modules/chat/pdf-render.mjs');
  const args={text:'fixture',guard(){}};
  for(let i=0;i<2;i++)await assert.rejects(renderPdf(args),/PDF_TYPST_COMPILE_FAILED/);
  assert.equal(made,1);
  hold=true;
  const ctrl=new AbortController(),pending=renderPdf({...args,signal:ctrl.signal});
  ctrl.abort();
  await assert.rejects(pending,/ARTIFACT_CANCELLED/);
  assert.equal(terminated,1);
  hold=false;
  await assert.rejects(renderPdf(args),/PDF_TYPST_COMPILE_FAILED/);
  assert.equal(made,2);
  linear=512*1024*1024;
  const stats=[];
  await assert.rejects(renderPdf({...args,observePdf:e=>stats.push(e)}),/PDF_TYPST_COMPILE_FAILED/);
  assert.equal(terminated,2);
  assert.ok(stats.includes('PDF_RESOURCE_BUDGET_EXCEEDED'));
  linear=65536;
  await assert.rejects(renderPdf(args),/PDF_TYPST_COMPILE_FAILED/);
  assert.equal(made,3);
 }finally{
  env.dispatchEvent(new Event('pagehide'));
  if(nav)Object.defineProperty(globalThis,'navigator',nav);else delete globalThis.navigator;
  delete globalThis.Worker;delete globalThis.matchMedia;delete globalThis.addEventListener;delete globalThis.removeEventListener;
 }
});
