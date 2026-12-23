import assert from 'node:assert/strict';
import test from 'node:test';
import {CHAT_POLICY} from '../../modules/core/ai-main-core.mjs';
import {artifactCliRegistry,createArtifactCli,parseArtifactCommand} from '../../modules/artifact/cli.mjs';
import {MAX_MARKDOWN_BYTES} from '../../modules/artifact/markdown.mjs';
import {qualityReport} from '../../modules/artifact/pdf-quality.mjs';
const pdfFixtureQuality=(text,level='REFERENCE')=>{
 const beyond=['original','notbetter','bad layout'].includes(text);
 const bad=text==='regression';
 const row={page:1,width:300,height:420,textRuns:bad?0:1,outsideTextRuns:beyond?1:0,
  raster:level==='REFERENCE'?{inkPercent:bad?0:8,edgeInkPercent:0}:undefined};
 return {...qualityReport([row],1,row.raster?[1]:[],level),textFingerprint:text==='loss'?'other':'same'};
};
const mem=()=>{
 let value=null,fail=false;
 return {load:async()=>structuredClone(value),save:async next=>{if(fail){fail=false;throw Error('fixture store failure');}value=structuredClone(next);},fail:()=>{fail=true;}};
};
const fixture=(options={})=>{
 const store=options.store??mem(), events=[];
 const cli=createArtifactCli({actorId:'actorA',roomId:'roomA',store,authorize:async()=>true,audit:event=>events.push(event),...options});
 const run=(cmd,extra={})=>cli.run({source:'web',command:'artifact md '+cmd,...extra});
 return {run,cli,store,events};
};

test('Markdown registry, localized descriptors, and strict argument grammar',()=>{
 assert.deepEqual(artifactCliRegistry.nodes.map(x=>x.id),['artifact','artifact.md','artifact.pdf','artifact.pdf.template','artifact.pdf.reference','artifact.text']);
 assert.equal(artifactCliRegistry.commands.filter(c=>c.mode==='md').length,9);
 for(const entry of artifactCliRegistry.commands)for(const lang of ['zh','en','fr','ja','es','hi'])assert.ok(entry.description[lang]);
 assert.equal(parseArtifactCommand('artifact md create --name "雙語 README.md"').params.name,'雙語 README.md');
 for(const invalid of [
  'wps d file read --name x','artifact md create --name a.md --name b.md',
  'artifact md create --path a.md','artifact md create --name "open.md',
  'artifact md create --name a.md; rm','artifact md delete --id ""','artifact md create --name "x.md"more',
  'artifact md create --name '+ 'z'.repeat(1100),
 ])assert.throws(()=>parseArtifactCommand(invalid),invalid);
});

test('external or agent-session-labelled Artifact requests do not reach authorization or storage',async()=>{
 let calls=0;
 const {run,store}=fixture({authorize:async()=>{calls++;return true;}});
 const command='create --name test.md';
 for(const input of [{source:'mcp'},{source:'external'},{source:'web',agentSession:'remote-session'}]){
  const result=await run(command,input);
  assert.equal(result.error.code,'ARTIFACT_INVALID_REQUEST');
 }
 assert.equal(calls,0);assert.equal(await store.load(),null);
 assert.equal((await run(command)).status,'SUCCESS');
});

test('commit, export, re-edit, reload and delete keep exact UTF-8 bytes',async()=>{
 let exported;
 const {run,store,events}=fixture({exportAttachment:async item=>{exported=item;}});
 const created=await run('create --name "Architecture.md"');
 assert.equal(created.artifact.state,'DRAFT');
 const id=created.artifact_id, arg=' --id '+id;
 const first='# 架構 🧰\r\n',more='\r\n**中文**\n';
 assert.equal((await run('write'+arg+' --content-ref content_001',{content:{ref:'content_001',text:first}})).status,'SUCCESS');
 assert.equal((await run('append'+arg+' --content-ref content_inline',{content:more})).status,'SUCCESS');
 assert.equal((await run('commit'+arg)).error.code,'ARTIFACT_VALIDATE_REQUIRED');
 assert.equal((await run('export'+arg+' --target chat')).error.code,'ARTIFACT_COMMIT_REQUIRED');
 const validated=await run('validate'+arg);
 assert.equal(validated.artifact.state,'VALIDATING');
 const committed=await run('commit'+arg+' --if-revision '+validated.artifact.draft_revision);
 assert.equal(committed.artifact.state,'READY');assert.equal(committed.version,1);
 assert.equal(committed.size,Buffer.byteLength(first+more));assert.equal(committed.sha256.length,64);
 assert.equal((await run('commit'+arg)).version,1);
 assert.equal((await run('export'+arg+' --target chat',{messageId:'message1'})).artifact.state,'EXPORTED');
 assert.equal(exported.text,first+more);assert.equal(exported.sha256,committed.sha256);
 assert.equal(exported.request.messageId,'message1');
 assert.equal((await fixture({store}).run('read'+arg)).content,first+more);
 assert.equal((await run('write'+arg+' --content-ref content_inline --if-version 0',{content:'stale'})).error.code,'ARTIFACT_VERSION_CONFLICT');
 await run('write'+arg+' --content-ref content_inline --if-version 1',{content:'# Updated'});
 await run('validate'+arg);
 assert.equal((await run('commit'+arg)).version,2);
 assert.equal((await run('delete'+arg)).artifact.state,'DELETED');
 assert.equal((await run('read'+arg)).error.code,'ARTIFACT_NOT_FOUND');
 assert.equal((await fixture().run('inspect'+arg)).error.code,'ARTIFACT_NOT_FOUND');
 assert.ok(!JSON.stringify(events).includes('Architecture.md'));
 assert.ok(!JSON.stringify(events).includes('架構'));
 assert.ok(events.every(e=>e.category==='EC'&&e.attributes.source_channel==='web'));
 for(let i=0;i<events.length;i+=2)assert.equal(events[i].operation_id,events[i+1].operation_id);
});

test('idempotency survives dispatcher restart and guards cannot be bypassed by replay',async()=>{
 const store=mem(), request={source:'chat',taskId:'taskA',callId:'provider-01',messageId:'message-a'};
 const a=fixture({store});
 const result=await a.run('create --name test.md',request);
 const b=fixture({store});
 const replay=await b.run('create --name test.md',request);
 assert.equal(replay.artifact_id,result.artifact_id);
 assert.equal((await store.load()).docs.length,1);
 assert.equal((await b.run('create --name changed.md',request)).error.code,'ARTIFACT_REQUEST_CONFLICT');
 assert.equal((await fixture({store,authorize:async()=>false}).run('create --name test.md',request)).error.code,'ARTIFACT_DENIED');
 const abort=new AbortController();abort.abort();
 assert.equal((await b.run('create --name cancelled.md',{signal:abort.signal})).error.code,'ARTIFACT_CANCELLED');
 const denied=fixture({store,authorize:async()=>()=>{throw Object.assign(Error('changed'),{code:'POLICY_CHANGED'});}});
 assert.equal((await denied.run('create --name revoked.md')).error.code,'POLICY_CHANGED');
 assert.equal((await store.load()).docs.length,1);
});

test('unsafe names, external content refs, encoding and payload bounds fail without state mutation',async()=>{
 const {run,store}=fixture();
 for(const name of ['../test.md','foo/bar.md','https://example.com/a.md','CON.md','bad.jpg']){
  assert.equal((await run('create --name "'+name+'"')).error.code,'ARTIFACT_INVALID_NAME');
 }
 const id=(await run('create --name test.md')).artifact_id;
 const write=(ref,content)=>run('write --id '+id+' --content-ref "'+ref+'"',{content});
 assert.equal((await write('https://localhost/file','x')).error.code,'ARTIFACT_INVALID_ARGUMENTS');
 assert.equal((await write('content_1','x')).error.code,'ARTIFACT_CONTENT_REF_INVALID');
 assert.equal((await write('content_1',{ref:'content_2',text:'x'})).error.code,'ARTIFACT_CONTENT_REF_INVALID');
 assert.equal((await write('content_inline','你'.repeat(MAX_MARKDOWN_BYTES/2))).error.code,'ARTIFACT_TOO_LARGE');
 assert.equal((await write('content_inline','\ud800')).error.code,'ARTIFACT_INVALID_MARKDOWN');
 assert.equal((await store.load()).docs[0].draft,'');
});

test('storage interruption and export failure are recoverable without partial commit',async()=>{
 const store=mem(), files=new Map();let failExport=true;
 const {run}=fixture({store,exportAttachment:async item=>{
  if(failExport){failExport=false;throw Error('fixture upload failure');}
  files.set(item.request.messageId+item.artifact_id+item.version,item.text);
 }});
 const id=(await run('create --name recovery.md')).artifact_id, arg=' --id '+id;
 await run('write'+arg+' --content-ref content_inline',{content:'# complete'});
 await run('validate'+arg);
 store.fail();
 assert.equal((await run('commit'+arg)).error.code,'ARTIFACT_STORAGE_FAILED');
 assert.equal((await run('inspect'+arg)).version,0);
 assert.equal((await run('commit'+arg)).version,1);
 const exportOp={source:'chat',callId:'export-call',taskId:'task1',messageId:'msg1'};
 assert.equal((await run('export'+arg+' --target chat',exportOp)).error.code,'ARTIFACT_EXPORT_FAILED');
 assert.equal((await run('inspect'+arg)).artifact.state,'FAILED');
 store.fail(); // The file callback may have succeeded; it must tolerate a replay.
 assert.equal((await run('export'+arg+' --target chat',exportOp)).error.code,'ARTIFACT_STORAGE_FAILED');
 assert.equal((await run('export'+arg+' --target chat',exportOp)).artifact.state,'EXPORTED');
 assert.deepEqual([...files.values()],['# complete']);
});

test('serialized parallel dispatch and bounded task calls',async()=>{
 const {run,store}=fixture();
 const req={source:'chat',taskId:'buildDoc',callId:'one'};
 const [a,b]=await Promise.all([run('create --name single.md',req),run('create --name single.md',req)]);
 assert.equal(a.artifact_id,b.artifact_id);assert.equal((await store.load()).docs.length,1);
 for(let i=0;i<CHAT_POLICY.maxArtifactCalls-1;i++)assert.equal((await run('inspect --id '+a.artifact_id,{...req,callId:'read-'+i})).status,'SUCCESS');
 assert.equal((await run('read --id '+a.artifact_id,{...req,callId:'overflow'})).error.code,'ARTIFACT_TOOL_LIMIT');
});

test('PDF lifecycle creates real searchable binary, with version and type isolation',async()=>{
 const {readFile}=await import('node:fs/promises');
 const {default:init,TypstCompilerBuilder}=await import('@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler.mjs');
 const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
 const {composePdf}=await import('../../modules/artifact/pdf-compose.mjs');
 const fonts=await Promise.all(['NotoSansCJK-Regular.ttc','NotoSansCJK-Bold.ttc','math.ttf'].map(name=>readFile(new URL('../dist/assets/typst/'+name,import.meta.url))));
 const wasm=await readFile(new URL('../node_modules/@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm',import.meta.url));
 let published;
 const {cli,store}=fixture({renderPdf:async opts=>{const r=await composePdf({init,TypstCompilerBuilder},{...opts,wasm,fonts});const doc=await getDocument({data:r.bytes.slice()}).promise;try{const text=(await (await doc.getPage(1)).getTextContent()).items.map(x=>x.str).join('');assert.match(text,/學習筆記/);return {...r,pages:doc.numPages,engine:'typst-wasm'}}finally{await doc.destroy()}}, exportAttachment:async item=>{published=item}});
 const run=(cmd,extra={})=>cli.run({source:'web',command:'artifact pdf '+cmd,...extra});
 assert.equal((await run('create --name bad.pdf --style unsupported')).error.code,'PDF_STYLE_INVALID');
 const c=await run('create --name report.pdf --style technical');assert.equal(c.status,'SUCCESS');assert.equal(c.artifact.style,'technical');const arg=' --id '+c.artifact_id;
 assert.equal((await cli.run({source:'web',command:'artifact md read'+arg})).error.code,'ARTIFACT_NOT_FOUND');
 assert.equal((await run('compose'+arg+' --content-ref content_inline',{content:'# 學習筆記\n\nEnglish PDF composition. 中文內容。'})).status,'SUCCESS');
 assert.equal((await run('commit'+arg)).error.code,'ARTIFACT_VALIDATE_REQUIRED');
 const v=await run('render'+arg);assert.equal(v.status,'SUCCESS');assert.equal(v.artifact.pages,1);
 const commit=await run('commit'+arg);assert.equal(commit.status,'SUCCESS');assert.equal(commit.version,1);
 assert.equal((await run('export'+arg+' --target chat')).status,'SUCCESS');
 const binary=Buffer.from(published.data,'base64');assert.equal(binary.subarray(0,5).toString(),'%PDF-');assert.equal(binary.length,commit.size);
 const {createHash}=await import('node:crypto');assert.equal(createHash('sha256').update(binary).digest('hex'),commit.sha256);
 assert.equal((await run('append'+arg+' --content-ref content_inline',{content:'\n\nMore.'})).status,'SUCCESS');
 assert.equal((await run('export'+arg+' --target chat')).error.code,'ARTIFACT_COMMIT_REQUIRED');
 assert.equal((await store.load()).docs[0].commit.version,1);
 const bad=await run('create --name broken.pdf --format typst');
 await run('write --id '+bad.artifact_id+' --content-ref content_inline',{content:'#not-a-real-variable()'});
 const error=await run('render --id '+bad.artifact_id);assert.equal(error.error.code,'PDF_TYPST_COMPILE_FAILED');assert.match(error.error.diagnostic,/unknown variable/);
});

test('user-owned template prompt registration is separate from room artifacts; missing body is reported and removed explicitly',async()=>{
 let index={schema:1,templates:[]};const bodies=new Map();
 const templateStore={run:async(fn,guard)=>fn({index:structuredClone(index),read:async id=>bodies.get(id)??null,
 commit:async(next,changes,verify)=>{verify();index=structuredClone(next);for(const b of changes.puts??[])bodies.set(b.id,b.value);for(const id of changes.remove??[])bodies.delete(id);}})};
 const {cli,store}=fixture({templateStore});
 const run=(command,extra={})=>cli.run({source:'web',command:'artifact pdf template '+command,...extra});
 const c=await run('register-text --name Notes --text "# Notes"');assert.equal(c.status,'SUCCESS');const id=c.template.id;
 const extra=await run('register-text --name Business --content-ref content_inline',{content:'## Line 1\n\nLine 2'});assert.equal(extra.status,'SUCCESS');
 assert.equal((await run('register-text --name Invalid --text " "') ).error.code,'PDF_TEMPLATE_INVALID_PROMPT');
 assert.equal((await run('register-text --name Off --text off',{source:'chat'})).error.code,'PDF_TEMPLATE_USER_ONLY');
 assert.equal((await run('use --template-id '+id,{source:'chat'})).content,'# Notes');
 assert.equal(await store.load(),null);assert.equal((await run('list')).templates.length,2);
 bodies.delete(id);
 const missing=await run('use --template-id '+id);assert.equal(missing.error.code,'PDF_TEMPLATE_PATH_MISSING');assert.equal(missing.missing[0].path,'indexeddb://pdf-templates/'+id+'/prompt.md');assert.equal(missing.missing[0].file,'prompt.md');
 assert.deepEqual((await run('unregister-missing')).removed,[id]);
 assert.equal((await run('list')).templates.length,1);
 assert.equal((await run('unregister --template-id '+extra.template.id)).status,'SUCCESS');
 assert.equal((await run('list')).templates.length,0);
});

test('registered templates combine uploaded examples and mounted prompt by reference; missing paths and permission errors are distinguished',async()=>{
 let index={schema:1,templates:[]};const bodies=new Map(),mounts=new Map([['prompt.md',new TextEncoder().encode('# Mounted prompt')]]);
 const templateStore={run:async(fn,guard)=>fn({index:structuredClone(index),read:async id=>bodies.get(id)??null,
 commit:async(next,changes,verify)=>{verify();index=structuredClone(next);for(const b of changes.puts??[])bodies.set(b.id,b.value);for(const id of changes.remove??[])bodies.delete(id);}})};
 const {digest,encode}=await import('../../modules/stream/core.mjs');let denied=false;
 const templateMount=async command=>{
  if(denied)return {status:'ERROR',error:'RWXD_DENIED'};
  const path=JSON.parse(command.match(/--path ("[^"]+")/)[1]),bytes=mounts.get(path);
  if(!bytes)return {status:'ERROR',error:'FILE_NOT_FOUND'};
  if(command.includes('file inspect'))return {status:'SUCCESS',result:{bytes:bytes.length,version:digest(bytes)}};
  const offset=Number(command.match(/--offset (\d+)/)[1]),length=Number(command.match(/--length (\d+)/)[1]),part=bytes.slice(offset,offset+length);
  return {status:'SUCCESS',result:{data:encode(part),sha256:digest(part)}};
 };
 const {cli}=fixture({templateStore,templateMount});
 const run=(command,extra={})=>cli.run({source:'web',command:'artifact pdf template '+command,...extra});
 const uploaded=await run('register-upload --name Study',{uploads:[new File([Uint8Array.of(1,2,3)],'example.bin')]});
 assert.equal(uploaded.status,'SUCCESS');const id=uploaded.template.id,fid=uploaded.template.files[0].id;
 const mounted=await run('register-mount --template-id '+id+' --resource root --path prompt.md --role prompt');
 assert.equal(mounted.status,'SUCCESS');assert.equal(mounted.template.files.length,2);
 assert.equal(bodies.size,1);
 const use=await run('use --template-id '+id,{source:'chat'});assert.equal(use.content,'# Mounted prompt');assert.equal(use.examples.length,1);
 assert.deepEqual([...Buffer.from((await run('read-file --template-id '+id+' --file-id '+fid)).content,'base64')],[1,2,3]);
 denied=true;assert.equal((await run('unregister-missing')).error.code,'RWXD_DENIED');assert.equal(index.templates.length,1);denied=false;
 mounts.delete('prompt.md');const missing=await run('use --template-id '+id);assert.equal(missing.error.code,'PDF_TEMPLATE_PATH_MISSING');assert.equal(missing.missing[0].path,'mount://root/prompt.md');
 assert.deepEqual((await run('unregister-missing')).removed,[id]);assert.equal(bodies.size,0);
});
test('reference catalog is independent, version pinned, readonly and has valid native styles',async()=>{
 const {cli,store}=fixture();const call=command=>cli.run({source:'web',command:'artifact pdf reference '+command});
 const list=await call('list');assert.equal(list.status,'SUCCESS');assert.equal(list.references.length,5);
 const r=await call('use --reference-id charged-ieee');assert.equal(r.reference.license,'MIT-0');assert.equal(r.reference.revision.length,40);
 assert.equal(await store.load(),null);assert.equal((await call('use --reference-id nope')).error.code,'PDF_REFERENCE_NOT_FOUND');
 const c=await cli.run({source:'web',command:'artifact pdf create --name paper.pdf --style '+r.reference.style+' --format typst'});assert.equal(c.status,'SUCCESS');assert.equal(c.artifact.format,'typst');
});

test('PDF repair rejects content loss and non-improvements; streamed binary metadata excludes base64',async()=>{
 const bytes=new TextEncoder().encode('%PDF-1.7 fake test PDF');
 const records=new Map();let exported;
 const store={state:null,async load(){return this.state},async save(s,guard){guard();this.state=structuredClone(s)},binary:{
  async stage(blob,hash,guard){guard();const id=crypto.randomUUID();records.set(id,blob);return id},
  async open(meta,guard){guard();return records.get(meta.stream)}
 }};
 const {cli,events}=fixture({store,exportAttachment:async r=>{exported=r},renderPdf:async({text})=>({bytes,pages:1,quality:pdfFixtureQuality(text)})});
 const run=(command,extra={})=>cli.run({source:'web',command:'artifact pdf '+command,...extra});
 const c=await run('create --name test.pdf'),arg=' --id '+c.artifact_id;
 await run('write'+arg+' --content-ref content_inline',{content:'original'});
 const check=await run('render'+arg);assert.equal(check.quality.score,5);
 assert.equal(check.quality.status,'REVIEW_REQUIRED');
 assert.ok(!Object.hasOwn(check.quality,'textFingerprint'));
 assert.equal(events.at(-1).attributes.pdf_quality_status,'REVIEW_REQUIRED');
 assert.equal(events.at(-1).attributes.pdf_raster_pages,1);
 assert.equal(events.at(-1).attributes.pdf_text_pages,1);
 assert.ok(!JSON.stringify(events).includes('textFingerprint'));

 const candidate=arg+' --if-revision 1 --content-ref content_inline';
 assert.equal((await run('repair'+candidate,{content:'loss'})).error.code,'PDF_REPAIR_CONTENT_CHANGED');
 assert.equal((await run('repair'+candidate,{content:'notbetter'})).error.code,'PDF_REPAIR_NO_IMPROVEMENT');
 assert.equal((await run('repair'+candidate,{content:'regression'})).error.code,'PDF_REPAIR_REGRESSION');
 assert.equal(events.at(-1).error_code,'PDF_REPAIR_REGRESSION');
 assert.equal(records.size,1);
 assert.equal(store.state.docs[0].draft,'original');
 assert.equal((await run('repair'+candidate,{content:'fixed'})).quality.score,0);
 assert.equal(store.state.docs[0].revision,2);
 assert.equal(store.state.docs[0].rendered.data,undefined);
 assert.equal((await run('commit'+arg)).status,'SUCCESS');
 assert.equal((await run('export'+arg+' --target chat')).status,'SUCCESS');
 assert.ok(exported.blob instanceof Blob);assert.equal(await exported.blob.text(),new TextDecoder().decode(bytes));
});

test('a lost PDF commit acknowledgement replays the durable receipt without a second version', async()=>{
 const memory=mem();let loseAck=false;
 const store={load:memory.load,async save(state){
  await memory.save(state);
  if(loseAck){loseAck=false;throw Error('fixture: connection closed after durable commit')}
 }};
 const options={store,renderPdf:async()=>({bytes:new TextEncoder().encode('%PDF-1.7 test fixture bytes'),pages:1})};
 const cli=fixture(options).cli;
 const web=(command,content)=>cli.run({source:'web',command:'artifact pdf '+command,content});
 const {artifact_id:id}=await web('create --name Restart.pdf');
 assert.equal((await web('write --id '+id+' --content-ref content_inline','# fixture')).status,'SUCCESS');
 assert.equal((await web('validate --id '+id)).status,'SUCCESS');
 const request={source:'web',command:'artifact pdf commit --id '+id,
  taskId:'task-recovery',callId:'original-commit'};
 loseAck=true;
 assert.equal((await cli.run(request)).error.code,'ARTIFACT_STORAGE_FAILED');
 const replay=await fixture(options).cli.run(request);
 assert.equal(replay.status,'SUCCESS');assert.equal(replay.version,1);
 assert.equal((await memory.load()).docs[0].commit.version,1);
 assert.equal((await memory.load()).receipts.length,1);
});

test('PDF lifecycle audit aggregates allowed events without private input',async()=>{
 const f=fixture({renderPdf:async ({observePdf})=>{
  observePdf('PDF_COMPILE_START');observePdf('PRIVATE-TEST-CONTENT');observePdf('PDF_COMPILE_END');
  return {bytes:new TextEncoder().encode('%PDF-1.7 structured fixture bytes'),pages:1};
 }});
 const run=(command,content)=>f.cli.run({source:'web',command:'artifact pdf '+command,content});
 const {artifact_id:id}=await run('create --name Fixture.pdf');
 await run('write --id '+id+' --content-ref content_inline','# PDF');
 assert.equal((await run('validate --id '+id)).status,'SUCCESS');
 const end=f.events.at(-1);
 assert.equal(end.event_type,'ARTIFACT_END');
 assert.equal(end.attributes.pdf_events,'PDF_COMPILE_START:1,PDF_COMPILE_END:1');
 assert.ok(!JSON.stringify(f.events).includes('PRIVATE-TEST-CONTENT'));
});

test('PDF repair reservation survives a lost acknowledgement and dispatcher restart without overwriting the committed PDF',async()=>{
 const memory=mem();let loseAck=false,renders=0;
 const store={load:memory.load,async save(state){await memory.save(state);if(loseAck){loseAck=false;throw Error('lost repair reservation acknowledgement')}}};
 const options={store,renderPdf:async({text,level})=>{
  renders++;
  if(text==='broken')throw Object.assign(Error('compile blocked'),{artifactCode:'PDF_TYPST_COMPILE_FAILED'});
  return {bytes:new TextEncoder().encode('%PDF-1.7 fixture '+text),pages:1,quality:pdfFixtureQuality(text,level)};
 }};
 const cli=fixture(options).cli;
 const web=(command,content)=>cli.run({source:'chat',taskId:'task-repair-durable',profileLevel:'L3',command:'artifact pdf '+command,content});
 const {artifact_id:id}=await web('create --name Keep.pdf');
 const arg=' --id '+id,write='write'+arg+' --content-ref content_inline';
 assert.equal((await web(write,'committed')).status,'SUCCESS');
 assert.equal((await web('validate'+arg)).status,'SUCCESS');
 assert.equal((await web('commit'+arg)).version,1);
 assert.equal((await web(write,'bad layout')).status,'SUCCESS');
 assert.equal((await web('validate'+arg)).quality.score,5);
 const before=(await memory.load()).docs[0],initialRenders=renders;
 const request={source:'chat',profileLevel:'L3',taskId:'task-repair-durable',callId:'one',content:'broken',command:'artifact pdf repair'+arg+' --if-revision 2 --content-ref content_inline'};
 loseAck=true;
 assert.equal((await cli.run(request)).error.code,'ARTIFACT_STORAGE_FAILED');
 const restarted=fixture(options).cli;
 assert.equal((await restarted.run(request)).error.code,'PDF_REPAIR_RESULT_UNKNOWN');
 assert.equal(renders,initialRenders);
 assert.equal((await restarted.run({...request,callId:'two'})).error.code,'PDF_TYPST_COMPILE_FAILED');
 assert.equal((await fixture(options).cli.run({...request,callId:'three'})).error.code,'PDF_REPAIR_LIMIT');
 assert.equal(renders,initialRenders+1);
 assert.deepEqual((await memory.load()).docs[0],before);
});

test('PDF UI stages report real persistence and do not announce a failed commit',async()=>{
 const store=mem(),f=fixture({store,exportAttachment:async()=>{},renderPdf:async()=>({
  bytes:new TextEncoder().encode('%PDF-1.7 fixture for progress'),pages:1
 })});
 const milestones=[];
 const run=(command,content)=>f.cli.run({source:'web',command:'artifact pdf '+command,content,
  progress:(phase,done,total)=>milestones.push([phase,done,total])});
 const {artifact_id:id}=await run('create --name Progress.pdf');
 const arg=' --id '+id;
 await run('write'+arg+' --content-ref content_inline','# Progress');
 await run('validate'+arg);
 store.fail();
 assert.equal((await run('commit'+arg)).error.code,'ARTIFACT_STORAGE_FAILED');
 assert.ok(milestones.some(([phase])=>phase==='PDF_COMMITTING'));
 assert.ok(!milestones.some(([phase])=>phase==='PDF_COMMITTED'));
 await run('commit'+arg);
 await run('export'+arg+' --target chat');
 assert.deepEqual(milestones.filter(([phase])=>phase.startsWith('PDF_')),[
  ['PDF_SOURCE_SAVED',undefined,undefined],['PDF_COMMITTING',undefined,undefined],
  ['PDF_COMMITTING',undefined,undefined],['PDF_COMMITTED',undefined,undefined],
  ['PDF_EXPORTING',undefined,undefined],['PDF_EXPORTED',undefined,undefined]
 ]);
});

test('analysis timeout reports partial evidence but cannot replace a committed PDF',async()=>{
 let timeout=false;
 const {cli,store}=fixture({renderPdf:async()=>{
  if(timeout)throw Object.assign(Error('PDF_ANALYSIS_TIMEOUT'),{artifactCode:'PDF_ANALYSIS_TIMEOUT',quality:{completion:'TIMED_OUT',coverage:{raster:'PARTIAL'}}});
  return {bytes:new TextEncoder().encode('%PDF-1.7 fixture version one'),pages:2};
 }});
 const run=(command,content)=>cli.run({source:'web',command:'artifact pdf '+command,content});
 const {artifact_id:id}=await run('create --name Timeout.pdf');
 const key=' --id '+id;
 await run('write'+key+' --content-ref content_inline','original');
 await run('validate'+key);
 const prior=await run('commit'+key);
 assert.equal(prior.version,1);
 timeout=true;
 await run('write'+key+' --content-ref content_inline','new version');
 const result=await run('validate'+key);
 assert.equal(result.error.code,'PDF_ANALYSIS_TIMEOUT');
 assert.equal(result.quality.coverage.raster,'PARTIAL');
 assert.equal((await run('commit'+key)).error.code,'ARTIFACT_VALIDATE_REQUIRED');
 const current=await run('inspect'+key);
 assert.equal(current.version,1);
 assert.equal((await store.load()).docs[0].commit.sha256,prior.sha256);
});

test('only the current task’s staged revision can supply an approved PDF sample',async()=>{
 const store=mem(),bytes=new TextEncoder().encode('%PDF-1.7 test visual bytes');
 let reads=0;
 store.binary={stage:async()=>crypto.randomUUID(),read:async(_record,s,n,guard)=>{guard();reads++;return bytes.subarray(s,s+n)}};
 const {cli,events}=fixture({store,reviewPdfPage:async({read,page})=>{
  assert.equal(page,1);
  assert.deepEqual(await read(0,4),bytes.subarray(0,4));
  return '/9j/AA==';
 },renderPdf:async()=>({bytes,pages:1,quality:pdfFixtureQuality('fixed','L7')})});
 const run=(cmd,extra={})=>cli.run({source:'chat',taskId:'visual-task',profileLevel:'L7',
  command:'artifact pdf '+cmd,...extra});
 const {artifact_id:id}=await run('create --name Example.pdf');
 const key=' --id '+id;
 await run('write'+key+' --content-ref content_inline',{content:'hello'});
 await run('validate'+key);
 const view='review-page'+key+' --if-revision 1 --page 1';
 assert.equal((await run(view)).error.code,'PDF_VISION_UNAVAILABLE');
 assert.equal((await run(view,{pdfVision:true,taskId:'other-task'})).error.code,'PDF_VISION_REVISION_UNAVAILABLE');
 assert.equal((await run(view.replace('--if-revision 1','--if-revision 0'),{pdfVision:true})).error.code,'ARTIFACT_VERSION_CONFLICT');
 assert.equal(reads,0);
 const result=await run(view,{pdfVision:true});
 assert.deepEqual(result.pdfReview,{artifactId:id,page:1,revision:1,jpeg:'/9j/AA=='});
 assert.equal(reads,1);
 assert.equal(events.at(-1).attributes.pdf_events,'PDF_REVIEW_PAGE_READY:1');
 assert.ok(!JSON.stringify(events).includes('/9j/AA=='));
});

test('AI draft ownership survives restart, rejects other tasks and never grants legacy drafts',async()=>{
 const store=mem(),f=fixture({store});
 const task={source:'chat',taskId:'owner-task',profileLevel:'L3'};
 const other={...task,taskId:'other-task'};
 const a=await f.run('create --name draft.md',task),arg=' --id '+a.artifact_id;
 const write='write'+arg+' --content-ref content_inline';
 assert.equal((await f.run(write,{...other,content:'forbidden'})).error.code,'ARTIFACT_TASK_OWNERSHIP_DENIED');
 assert.equal((await fixture({store}).run(write,{...task,content:'allowed'})).status,'SUCCESS');
 assert.equal((await f.run('delete'+arg,other)).error.code,'ARTIFACT_TASK_OWNERSHIP_DENIED');
 const legacy=await f.run('create --name legacy.md');
 assert.equal((await f.run('write --id '+legacy.artifact_id+' --content-ref content_inline',{...task,content:'no'})).error.code,'ARTIFACT_TASK_OWNERSHIP_DENIED');
 assert.equal((await f.run(write,{content:'manual'})).status,'SUCCESS');
 assert.equal((await f.run(write,{...task,content:'old grant'})).error.code,'ARTIFACT_TASK_OWNERSHIP_DENIED');
});

test('published Chat Artifact stays read-only to its creator after export',async()=>{
 const f=fixture({exportAttachment:async()=>{}});
 const task={source:'chat',taskId:'publish-task',profileLevel:'L3'};
 const {artifact_id:id}=await f.run('create --name publish.md',task),arg=' --id '+id;
 assert.equal((await f.run('write'+arg+' --content-ref content_inline',{...task,content:'# published'})).status,'SUCCESS');
 assert.equal((await f.run('validate'+arg,task)).status,'SUCCESS');
 assert.equal((await f.run('commit'+arg,task)).status,'SUCCESS');
 assert.equal((await f.run('export'+arg+' --target chat',task)).status,'SUCCESS');
 assert.equal((await f.run('write'+arg+' --content-ref content_inline',{...task,content:'overwrite'})).error.code,'ARTIFACT_TASK_OWNERSHIP_DENIED');
 assert.equal((await f.run('read'+arg,task)).content,'# published');
});
