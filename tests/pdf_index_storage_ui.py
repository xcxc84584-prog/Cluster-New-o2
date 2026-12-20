"""Real browser IndexedDB, actor sessions, HMAC keys, and encrypted cache isolation."""
import functools
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]/'backend/dist'
VERIFY=r"""async pass=>{
 const {openChatStore}=await import('/assets/chat/storage.mjs');
 const {createDocumentIndex}=await import('/assets/chat/document-index.mjs');
 const {RENDER_POLICY}=await import('/assets/core/ai-main-core.mjs');
 const {sha256}=await import('/assets/stream/vendor/sha256.mjs');
 const fixture=new Uint8Array([1,2,3]),hash=sha256(fixture);
 const identity=JSON.stringify(['pdf',RENDER_POLICY.pdfIndex.schema,hash]);
 const marker='synthetic private index content';
 const make=async(actor,file,text)=>{
  const store=await openChatStore(actor);const disk=store.documentIndexStore();
  let parses=0,report;
  const index=createDocumentIndex({size:file.length,read:(a,b)=>file.subarray(a,b),store:disk,
   adapter:{id:'pdf',count:1,async text(){parses++;return text}}});
  return {store,disk,run:async()=>{
   const matches=await index.search(marker,{onReport:stats=>{report=stats}});
   return {matches,parses,report};
  }};
 };
 const assert=(condition,message)=>{if(!condition)throw Error(message)};
 if(pass===1){
  const a=await make('alice-index-fixture',fixture,marker);
  const first=await a.run();
  assert(first.matches[0]===1&&first.parses===1,'Initial indexing was not persisted');
  a.store.close();
 }else{
  const a=await make('alice-index-fixture',fixture,'should not be parsed');
  const second=await a.run();
  assert(second.matches[0]===1&&second.parses===0&&second.report.disk===1,'Reload did not use encrypted index');
  const b=await make('bob-index-fixture',fixture,'other account');
  const third=await b.run();
  assert(third.matches.length===0&&third.parses===1&&third.report.disk===0,'Index data crossed the actor boundary');
  const changed=await make('alice-index-fixture',new Uint8Array([1,2,4]),'changed version');
  const fourth=await changed.run();
  assert(fourth.matches.length===0&&fourth.parses===1,'New document version used stale index');
  const oversized='x'.repeat(RENDER_POLICY.pdfIndex.pageBytes+1);
  await a.disk.write(identity,1,oversized,1);
  assert(await a.disk.read(identity,1)===marker,'Untrusted declared length bypassed storage bounds');
  a.store.close();b.store.close();changed.store.close();
  const req=r=>new Promise((ok,no)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
  const db=await req(indexedDB.open('cluster-o2-chat-v1'));
  try{
   const all=await req(db.transaction('documentIndex').objectStore('documentIndex').getAllKeys());
   const keys=all.filter(key=>key.includes('document-index-page.v2')).map(key=>JSON.parse(key));
   assert(keys.length===3&&keys.every(key=>key[2]!==hash),'Disk key exposed original content digest');
   const ids=new Set(keys.map(key=>key[2]));
   assert(ids.size===3,'Actor or revision had the same opaque key');
   const values=await req(db.transaction('documentIndex').objectStore('documentIndex').getAll());
   assert(values.every(r=>r.data instanceof ArrayBuffer&&r.iv instanceof Uint8Array),'Unencrypted index record');
  }finally{db.close()}
 }
 return true;
}"""

def main():
    handler=functools.partial(SimpleHTTPRequestHandler,directory=str(ROOT))
    with ThreadingHTTPServer(('127.0.0.1',0),handler) as server,sync_playwright() as p:
        Thread(target=server.serve_forever,daemon=True).start()
        browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
        page=browser.new_page()
        page.route('**/pdf-index-fixture.html',lambda r:r.fulfill(body='<!doctype html><title>Index isolation</title>',content_type='text/html'))
        page.goto(f'http://127.0.0.1:{server.server_port}/pdf-index-fixture.html')
        assert page.evaluate(VERIFY,1)
        page.reload()
        assert page.evaluate(VERIFY,2)
        browser.close()

if __name__=='__main__':
    main()
