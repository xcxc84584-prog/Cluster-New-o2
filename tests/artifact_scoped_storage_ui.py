"""Real encrypted IndexedDB: 96-doc migration, scoped CLI I/O, atomic CAS and rollback.
Synthetic browser data only; no production account, model or cloud usage."""
import functools
import http.server
import os
from pathlib import Path
import threading
from playwright.sync_api import sync_playwright

ROOT=Path(os.environ.get('O2_TEST_DIST',str(Path(__file__).resolve().parents[1]/'backend/dist')))
INIT="""async()=>{
 const {openChatStore}=await import('/assets/chat/storage.mjs');
 const {createArtifactCli}=await import('/assets/artifact/cli.mjs');
 const {artifactDigest}=await import('/assets/artifact/markdown.mjs');
 const actor='scoped-fixture',room='room';
 window.store=await openChatStore(actor);
 if(!await store.claim(room,{create:true,waitMs:3000}))throw Error('ROOM_LEASE');
 window.art=store.artifactStore(room);
 window.cli=createArtifactCli({actorId:actor,roomId:room,store:art,authorize:async()=>true,audit:async()=>true});
 window.digest=artifactDigest;
 window.counts={reads:0,writes:0,readBytes:0,writeBytes:0};window.chunkIO={reads:0,writes:0};window.abortDoc=false;
 const get=IDBObjectStore.prototype.get,put=IDBObjectStore.prototype.put;
 const artifactData=(name,key)=>name==='artifactDocuments'||name==='actors'&&typeof key==='string'&&key.startsWith('["artifact.v1",');
 IDBObjectStore.prototype.get=function(...args){
  const request=get.apply(this,args);if(this.name==='artifactDocuments')counts.reads++;if(this.name==='artifactTextChunks')chunkIO.reads++;
  if(artifactData(this.name,args[0]))request.addEventListener('success',()=>{counts.readBytes+=(request.result?.data?.byteLength??0)});
  return request
 };
 IDBObjectStore.prototype.put=function(...args){
  if(this.name==='artifactTextChunks')chunkIO.writes++;
  if(this.name==='artifactDocuments'){counts.writes++;if(abortDoc){abortDoc=false;throw Error('fixture transaction abort')}}
  if(artifactData(this.name,args[1]))counts.writeBytes+=(args[0]?.data?.byteLength??0);return put.apply(this,args)
 };
}"""
def main():
    handler=functools.partial(http.server.SimpleHTTPRequestHandler,directory=str(ROOT))
    with http.server.ThreadingHTTPServer(('127.0.0.1',0),handler) as server,sync_playwright() as p:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
        page=browser.new_page()
        page.route('**/scoped-artifact-fixture.html',lambda route:route.fulfill(body='<!doctype html><title>Artifact storage</title>',content_type='text/html'))
        page.goto(f'http://127.0.0.1:{server.server_port}/scoped-artifact-fixture.html')
        page.evaluate(INIT)
        result=page.evaluate("""async()=>{
          const docs=[];
          for(let i=0;i<96;i++){
            const draft=('doc'+i+'😀').repeat(2048),hash=await digest(draft);
            docs.push({id:'art_'+i.toString(16).padStart(32,'0'),name:'note'+i+'.md',state:'DRAFT',draft,draftSize:hash.size,draftSha:hash.sha256,revision:0,commit:null,validated:null})
          }
          await art.save({schema:1,docs,receipts:[]});
          // Transaction abort must leave the complete previous schema readable.
          abortDoc=true;const fail=await cli.run({source:'web',command:'artifact md inspect --id art_00000000000000000000000000000003'});
          if(fail.status!=='ERROR'||JSON.stringify((await art.load()).docs)!==JSON.stringify(docs))throw Error('migration failure lost legacy data');
          const first=await cli.run({source:'web',command:'artifact md inspect --id art_00000000000000000000000000000003'});
          if(first.status!=='SUCCESS'||JSON.stringify((await art.load()).docs)!==JSON.stringify(docs))throw Error('migration changed documents');
          counts={reads:0,writes:0,readBytes:0,writeBytes:0};
          const start=performance.now();
          const append=await cli.run({source:'web',command:'artifact md append --id art_00000000000000000000000000000003 --content-ref content_inline',content:'tail'});
          const elapsed=performance.now()-start;
          if(append.status!=='SUCCESS'||counts.reads!==1||counts.writes!==1)throw Error('scoped CLI '+JSON.stringify({append,counts}));
          const scopedBytes={read:counts.readBytes,write:counts.writeBytes};
          const before=await art.load();if(before.docs[3].draft!==docs[3].draft+'tail'||before.docs[4].draft!==docs[4].draft)throw Error('unrelated doc changed');
          const a=await art.openScoped('art_00000000000000000000000000000003'),b=await art.openScoped('art_00000000000000000000000000000003');
          const change=a.state.docs.find(x=>x.id==='art_00000000000000000000000000000003');change.name='changed.md';await a.save(a.state,()=>{},'art_00000000000000000000000000000003');
          let cas=false;try{await b.save(b.state,()=>{},'art_00000000000000000000000000000003')}catch(e){cas=e.code==='ARTIFACT_VERSION_CONFLICT'}
          if(!cas)throw Error('stale CAS accepted');
          const old=await art.load();
          abortDoc=true;const failed=await cli.run({source:'web',command:'artifact md append --id art_00000000000000000000000000000003 --content-ref content_inline',content:'must not persist'});
          if(failed.status!=='ERROR'||JSON.stringify(await art.load())!==JSON.stringify(old))throw Error('write failure changed persisted state');
          await art.rollback();if(JSON.stringify(await art.load())!==JSON.stringify(old))throw Error('rollback changed state');
          // The next authoritative command remigrates the same content.
          const after=await cli.run({source:'web',command:'artifact md read --id art_00000000000000000000000000000003'});
          if(after.content!==docs[3].draft+'tail')throw Error('remigration mismatch');
          // Same browser, same corpus, legacy full-room path as the measured control.
          await store.claim('legacy-control',{create:true,waitMs:3000});
          const legacy=store.artifactStore('legacy-control');
          await legacy.save({schema:1,docs,receipts:[]});
          const {createArtifactCli}=await import('/assets/artifact/cli.mjs');
          const control=createArtifactCli({actorId:'scoped-fixture',roomId:'legacy-control',store:{load:legacy.load,save:legacy.save},authorize:async()=>true,audit:async()=>true});
          counts={reads:0,writes:0,readBytes:0,writeBytes:0};
          const t=performance.now();const legacyAppend=await control.run({source:'web',command:'artifact md append --id art_00000000000000000000000000000003 --content-ref content_inline',content:'tail'});
          const legacyMs=performance.now()-t,legacyBytes={read:counts.readBytes,write:counts.writeBytes};
          if(legacyAppend.status!=='SUCCESS'||legacyBytes.write<scopedBytes.write*10)throw Error('legacy control '+JSON.stringify({legacyAppend,legacyBytes,scopedBytes}));
          return {scopedReads:1,scopedWrites:1,elapsed,legacyMs,scopedBytes,legacyBytes,docs:old.docs.length,cas,rollback:true}
        }""")
        print(result)
        assert result['docs']==96 and result['scopedReads']==1 and result['scopedWrites']==1
        page.reload()
        page.evaluate(INIT)
        assert page.evaluate("""async()=>{
          const read=await cli.run({source:'web',command:'artifact md read --id art_00000000000000000000000000000003'});
          if(read.status!=='SUCCESS'||!read.content.endsWith('tail')||counts.reads!==1||counts.writes!==0)throw Error('reload read failed');
          await store.remove(['room']);
          const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('cluster-o2-chat-v1');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
          const count=await new Promise((resolve,reject)=>{const r=db.transaction('artifactDocuments').objectStore('artifactDocuments').count();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
          db.close();store.close();return count===0
        }""")
        # Independent shared chunks, one-region reads, no-op and persistent
        # corruption diagnostics. Use new disposable room/actor data only.
        page.reload()
        page.evaluate(INIT)
        chunk_result=page.evaluate('''async()=>{
          const {createArtifactCli}=await import('/assets/artifact/cli.mjs');
          const room='chunks-fixture';await store.claim(room,{create:true,waitMs:3000});
          const a=store.artifactStore(room),client=createArtifactCli({actorId:'scoped-fixture',roomId:room,store:a,authorize:async()=>true,audit:async()=>true});
          const run=(command,content)=>client.run({source:'web',command:'artifact text '+command,...(content===undefined?{}:{content})});
          const make=async name=>{const r=await run('create --name '+name);if(r.status!=='SUCCESS')throw Error(JSON.stringify(r));return r.artifact_id};
          const x=await make('a.txt'),y=await make('b.txt'),content='A'.repeat(65536)+'B'.repeat(65536)+'tail';
          const write=async id=>{const r=await run('write --id '+id+' --content-ref content_inline',content);if(r.status!=='SUCCESS')throw Error(JSON.stringify(r))};
          chunkIO={reads:0,writes:0};await write(x);if(chunkIO.writes!==3)throw Error('initial chunk writes '+JSON.stringify(chunkIO));
          chunkIO={reads:0,writes:0};await write(y);if(chunkIO.writes!==0)throw Error('shared chunk duplicated '+JSON.stringify(chunkIO));
          const binaryScope=await a.openScoped(x,()=>{},{action:'read-range',params:{offset:'0',length:'16'}});
          const bytes=Object.values(binaryScope.state.docs.find(d=>d.id===x).textChunks).filter(v=>v!==null);
          if(binaryScope.binaryTextChunks!==true||bytes.length!==1||!(bytes[0] instanceof Uint8Array))throw Error('scoped chunks are not native bytes');
          // Legacy rollback must still materialize JSON-safe base64, then remigrate
          // atomically and preserve both shared content hashes.
          const pre=await a.load();await a.rollback();
          if(JSON.stringify(await a.load())!==JSON.stringify(pre))throw Error('Text rollback changed legacy representation');
          if((await run('read --id '+y)).content!==content)throw Error('Text remigration changed content');
          chunkIO={reads:0,writes:0};const range=await run('read-range --id '+x+' --offset 0 --length 16');
          if(range.content!=='A'.repeat(16)||chunkIO.reads!==1||chunkIO.writes!==0)throw Error('range not bounded '+JSON.stringify({range,chunkIO}));
          chunkIO={reads:0,writes:0};const appended=await run('append --id '+x+' --content-ref content_inline','more');if(appended.status!=='SUCCESS'||chunkIO.reads!==1||chunkIO.writes!==1)throw Error('append not bounded '+JSON.stringify({appended,chunkIO}));
          const get=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
          const db=await get(indexedDB.open('cluster-o2-chat-v1'));
          const count=()=>get(db.transaction('artifactTextChunks').objectStore('artifactTextChunks').count());
          if(await count()!==4)throw Error('shared chunk count');
          if((await run('delete --id '+x)).status!=='SUCCESS'||await count()!==3)throw Error('GC deleted shared data or retained orphan');
          if((await run('read --id '+y)).content!==content)throw Error('surviving shared doc changed');
          if((await run('validate --id '+y)).status!=='SUCCESS')throw Error('validate');
          const first=await run('commit --id '+y);if(first.status!=='SUCCESS')throw Error(JSON.stringify(first));
          await write(y);await run('validate --id '+y);
          const noop=await run('commit --id '+y);
          if(noop.version!==first.version||noop.artifact.commit_seq!==first.artifact.commit_seq||noop.artifact.history_count!==0)throw Error('no-op version advanced');
          const scope=await a.openScoped(y,()=>{},{action:'inspect'}),doc=scope.state.docs.find(d=>d.id===y),missing=doc.manifest.chunks[0].sha256;
          const tx=db.transaction('artifactTextChunks','readwrite'),done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=reject});tx.objectStore('artifactTextChunks').delete(['scoped-fixture',room,missing]);await done;
          const invalid=await run('validate --id '+y);
          if(invalid.status!=='ERROR'||invalid.error.code!=='TEXT_CHUNK_MISSING')throw Error(JSON.stringify(invalid));
          const inspected=await run('inspect --id '+y);
          if(inspected.artifact.validation.integrity.ok!==false||inspected.artifact.state!=='DRAFT'||inspected.version!==first.version)throw Error('invalid state not durable '+JSON.stringify(inspected));
          if((await run('commit --id '+y)).status!=='ERROR')throw Error('corrupt draft committed');
          db.close();store.close();return {rangeReads:1,appendReads:1,appendWrites:1,sharedGC:true,noOp:true,persistentFailure:true}
        }''')
        print(chunk_result)
        browser.close()

if __name__=='__main__':main()
