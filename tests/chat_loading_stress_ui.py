"""10,000-message/20,000-tiny-file synthetic IndexedDB projection workload.
No cloud account, real model, or 5 MB images. Counts storage reads, not FPS.
"""
import os
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]

def main():
    with ThreadingHTTPServer(('127.0.0.1',0),partial(SimpleHTTPRequestHandler,directory=ROOT)) as server, sync_playwright() as p:
        Thread(target=server.serve_forever,daemon=True).start()
        browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
        page=browser.new_page()
        page.goto(f'http://127.0.0.1:{server.server_port}/modules/chat/')
        stats=page.evaluate("""async()=>{
          const {openChatStore}=await import('./storage.mjs');
          const store=await openChatStore('loading-stress-fixture'),id='room',time=new Date().toISOString();
          await store.claim(id,{create:true});
          const c=document.createElement('canvas');c.width=c.height=1;
          const data=c.toDataURL('image/png'),size=atob(data.split(',')[1]).length;
          const image=i=>({name:'p'+i+'.png',type:'image/png',size,data});
          const doc=i=>({name:'d'+i+'.txt',type:'text/plain',size:1,data:'data:text/plain;base64,eA=='});
          const record=i=>({_seq:i,role:'user',format:'md',time,text:'message '+i,favorite:true,files:[image(i),doc(i)]});
          let started=performance.now();
          for(let n=0;n<10000;n+=250){
            await store.save({id,time,customName:'stress',draft:'',pending:[],favoriteFiles:[],bound:{model:'none'},
              messages:Array.from({length:250},(_,i)=>record(n+i))});
          }
          const seedMs=performance.now()-started;
          let fileReads=0,indexRows=0,messageRows=0;
          const cursor=IDBObjectStore.prototype.openCursor,get=IDBObjectStore.prototype.get;
          IDBObjectStore.prototype.openCursor=function(...args){
            const req=cursor.apply(this,args),name=this.name;
            req.addEventListener('success',()=>{if(req.result){if(name==='libraryIndex')indexRows++;if(name==='messagePages')messageRows++;}});
            return req;
          };
          IDBObjectStore.prototype.get=function(...args){if(this.name==='fileBodies')fileReads++;return get.apply(this,args);};
          try{
            const check=(condition,reason)=>{if(!condition)throw Error(reason);};
            started=performance.now();
            const first=await store.page(id);
            check(first.messages.length===20&&first.messages[0]._seq===9980,'transcript boundary');
            const transcriptMs=performance.now()-started;
            const pages={};for(const kind of ['images','docs','favorites']){
              const before=indexRows;started=performance.now();
              const a=await store.libraryPage(id,kind),b=await store.libraryPage(id,kind,'',a.older);
              check(a.messages.length===20&&b.messages.length===20&&a.older!==null,'library page boundary '+kind);
              check(new Set([...a.messages,...b.messages].map(m=>m._seq)).size===40,'duplicate '+kind);
              check(indexRows-before===42,'unbounded index scan '+kind);
              pages[kind]={ms:Math.round(performance.now()-started),indexRows:indexRows-before};
            }
            check(fileReads===0&&messageRows===21,'unexpected binary or transcript read');
            return {seedMs:Math.round(seedMs),transcriptMs:Math.round(transcriptMs),messageRows,fileReads,pages};
          }finally{IDBObjectStore.prototype.openCursor=cursor;IDBObjectStore.prototype.get=get;store.close();}
        }""")
        print(json.dumps(stats,sort_keys=True))
        browser.close()

if __name__=='__main__':
    main()
