"""Actual browser IndexedDB and Web Locks; interrupted commit acknowledgement is injected."""
import functools
import http.server
import os
from pathlib import Path
import threading

from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]/'backend/dist'
INIT="""async()=>{
 const {openChatStore}=await import('/assets/chat/storage.mjs');
 const {TRANSFER_POLICY}=await import('/assets/core/ai-main-core.mjs');
 window.store=await openChatStore('pdf-resume-fixture');
 if(!await store.claim('room',{create:true,waitMs:3000}))throw Error('ROOM_LEASE');
 window.art=store.artifactStore('room');
 window.makePdf=(value)=>new Blob([new Uint8Array(TRANSFER_POLICY.chunkBytes*2).fill(27),
   Uint8Array.of(value)],{type:'application/pdf'});
 window.attempt='art_'+'1'.repeat(32)+':'+'a'.repeat(64);
 window.writes=0;
 const put=IDBObjectStore.prototype.put;
 IDBObjectStore.prototype.put=function(...args){
  if(this.name==='artifactChunks')window.writes++;
  return put.apply(this,args);
 };
}"""

def main():
    handler=functools.partial(http.server.SimpleHTTPRequestHandler,directory=str(ROOT))
    with http.server.ThreadingHTTPServer(('127.0.0.1',0),handler) as server,sync_playwright() as p:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
        page=browser.new_page()
        page.route('**/pdf-stage-fixture.html',lambda route:route.fulfill(body='<!doctype html><title>Stage recovery</title>',content_type='text/html'))
        page.goto(f'http://127.0.0.1:{server.server_port}/pdf-stage-fixture.html')
        page.evaluate(INIT)
        assert page.evaluate("""async()=>{
          try{await art.binary.stageVerified(makePdf(4),()=>{},()=>{throw Error('fixture interrupted')},undefined,attempt)}
          catch(e){return e.message==='fixture interrupted'&&writes===1}
          return false
        }""")
        page.reload()
        page.evaluate(INIT)
        assert page.evaluate("""async()=>{
          if(await art.load()!==null)throw Error('partial PDF became visible');
          const file=makePdf(5),output=await art.binary.stageVerified(file,()=>{},()=>{},undefined,attempt);
          if(writes!==2)throw Error('checkpoint was not reused: '+writes);
          const record={...output,size:file.size};
          await art.save({schema:1,docs:[{commit:record}],receipts:[]});
          const first=(await art.binary.read(record,0,1))[0];
          const last=(await art.binary.read(record,file.size-1,1))[0];
          if(first!==27||last!==5)throw Error('recovered bytes differ');
          // Restart staging the same source must not overwrite published bytes.
          const next=await art.binary.stageVerified(makePdf(9),()=>{},()=>{},undefined,attempt);
          if(next.stream===output.stream)throw Error('committed stream was reused');
          return (await art.binary.read(record,file.size-1,1))[0]===5;
        }""")
        page.reload()
        page.evaluate(INIT)
        assert page.evaluate("""async()=>{
          const state=await art.load();const saved=state.docs[0].commit;
          const cancel=Object.assign(Error('cancel'),{code:'ARTIFACT_CANCELLED'});
          let caught=false;
          try{await art.binary.stageVerified(makePdf(11),()=>{},()=>{throw cancel},undefined,attempt)}
          catch(e){caught=e===cancel}
          if(!caught)throw Error('expected cancellation');
          const old=(await art.binary.read(saved,saved.size-1,1))[0];
          writes=0;await art.binary.stageVerified(makePdf(11),()=>{},()=>{},undefined,attempt);
          return old===5&&writes===3;
        }""")
        browser.close()

if __name__=='__main__':
    main()
