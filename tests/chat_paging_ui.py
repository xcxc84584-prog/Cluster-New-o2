"""Authenticated Chromium + real V17/V18 IndexedDB; provider quota is fixture-only."""
import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SEED = """async () => {
 const res=await fetch('/api/v1/auth/session',{method:'POST'}), account=(await res.json()).output;
 const actor=JSON.stringify([account.kind||'google',account.id]);
 const get=r=>new Promise((a,b)=>{r.onsuccess=()=>a(r.result);r.onerror=()=>b(r.error)});
 const request=indexedDB.open('cluster-o2-chat-v1',2);
 request.onupgradeneeded=()=>{
  request.result.createObjectStore('actors');request.result.createObjectStore('rooms');
  request.result.createObjectStore('history').createIndex('recent','order',{unique:true});
  request.result.createObjectStore('search');
 };
 const db=await get(request), enc=new TextEncoder(),id='paging-fixture';
 const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
 const encrypt=async(name,value)=>{
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(name)},key,enc.encode(JSON.stringify(value)));
  return {iv,data};
 };
 const time='2026-12-19T12:00:00Z';
 const pdf={name:'old evidence.pdf',type:'application/pdf',size:750000,
  data:'data:application/pdf;base64,'+'AAAA'.repeat(250000)};
 const note='# Saved note';
 const md={name:'old note.md',type:'text/markdown',size:note.length,data:'data:text/markdown;base64,'+btoa(note)};
 const messages=Array.from({length:55},(_,i)=>({
  role:'user',format:'md',time,text:'Fixture message '+String(i+1).padStart(2,'0'),favorite:i===0,
  files:i===0?[pdf,md]:[],
 }));
 const content={id,customName:'Paging fixture',time,draft:'restored draft',pending:[],
  usage:[],bound:{model:'none'},messages,archivedRuns:[],run:null};
 const snapshot=await encrypt(JSON.stringify(['room',actor,id]),content);
 const summary=await encrypt(JSON.stringify(['history',actor,id]),{id,title:content.customName,time});
 const pointer=await encrypt(actor+':current',id);
 const tx=db.transaction(['actors','rooms','history'],'readwrite');
 tx.objectStore('actors').put(key,actor+':key');
 tx.objectStore('actors').put(pointer,actor+':current');
 tx.objectStore('rooms').put(snapshot,[actor,id]);
 tx.objectStore('history').put({...summary,order:[actor,Date.parse(time),id]},[actor,id]);
 await new Promise((a,b)=>{tx.oncomplete=a;tx.onabort=b}); db.close();
 return actor;
}"""
SPY = """(()=>{
 if(!location.pathname.startsWith('/assets/chat/'))return;
 window.libraryReads=0;
 window.pageReads={pages:0,files:0,rows:0,headers:0,chunks:0};
 const open=IDBObjectStore.prototype.openCursor,get=IDBObjectStore.prototype.get;
 IDBObjectStore.prototype.openCursor=function(...a){
  const request=open.apply(this,a);
  if(this.name==='libraryIndex')libraryReads++;
  if(this.name==='messagePages'){
   pageReads.pages++;request.addEventListener('success',()=>{if(request.result)pageReads.rows++});
  }
  return request;
 };
 IDBObjectStore.prototype.get=function(...a){
  if(this.name==='fileBodies')pageReads.files++;
  if(this.name==='rooms')pageReads.headers++;
  if(this.name==='fileChunks')pageReads.chunks++;
  return get.apply(this,a);
 };
})();"""


def main():
    with TemporaryDirectory() as tmp, sync_playwright() as p:
        key,cert=[str(Path(tmp)/x) for x in ('key.pem','cert.pem')]
        subprocess.run(['openssl','req','-newkey','rsa:2048','-nodes','-x509','-days','1',
                        '-subj','/CN=127.0.0.1','-keyout',key,'-out',cert],check=True,capture_output=True)
        server=subprocess.Popen(['node',str(ROOT/'tests/fixtures/oauth-ui.mjs'),key,cert],stdout=subprocess.PIPE,text=True)
        try:
            origin=server.stdout.readline().strip()
            browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            context=browser.new_context(ignore_https_errors=True,viewport={'width':375,'height':760})
            context.add_init_script(SPY)
            tab=context.new_page(); errors=[]
            tab.on('pageerror',lambda error:errors.append(str(error)))
            tab.route('**/api/v1/chat',lambda r:r.fulfill(json={'output':{'used':0,'limit':100000}}))
            tab.goto(origin+'/signin')
            tab.get_by_role('link',name='Google 登入').click()
            tab.wait_for_url(origin+'/cloud/workspace')
            actor=tab.evaluate(SEED)
            tab.locator('#explorerToggle').click();tab.locator('#chatNav').click(); tab.locator('#explorerToggle').click()
            frame=tab.frame_locator('#chatFrame'); body=frame.locator('body')
            rows=frame.locator('.msgrow')
            expect(body).to_have_attribute('data-ready','true',timeout=10000)
            expect(rows).to_have_count(20)
            expect(frame.locator('#msg')).to_have_value('restored draft')
            expect(rows.first).to_contain_text('Fixture message 36')
            expect(rows.last).to_contain_text('Fixture message 55')
            tab.reload()
            expect(body).to_have_attribute('data-ready','true',timeout=10000)
            expect(rows).to_have_count(20)
            reads=body.evaluate('()=>pageReads')
            assert reads == {'pages':1,'files':0,'rows':21,'headers':1,'chunks':0}, reads
            cipher_length=tab.evaluate("""async actor=>{
              const get=r=>new Promise((a,b)=>{r.onsuccess=()=>a(r.result);r.onerror=()=>b(r.error)});
              const db=await get(indexedDB.open('cluster-o2-chat-v1'));
              const result=await get(db.transaction('rooms').objectStore('rooms').get([actor,'paging-fixture']));
              db.close();return result.data.byteLength;
            }""",actor)
            assert cipher_length < 10000, cipher_length
            # Library search must not populate the transcript or read attachment bytes.
            # Remove the derived index to exercise the paged V6 -> V7 backfill.
            tab.evaluate("""async () => {
              const req=indexedDB.open('cluster-o2-chat-v1');
              const db=await new Promise((ok,no)=>{req.onsuccess=()=>ok(req.result);req.onerror=no});
              const tx=db.transaction(['libraryIndex','libraryProgress'],'readwrite');
              tx.objectStore('libraryIndex').clear();tx.objectStore('libraryProgress').clear();
              await new Promise((ok,no)=>{tx.oncomplete=ok;tx.onabort=no});db.close();
            }""")
            if frame.locator('#plus').get_attribute('aria-expanded')=='false':
                frame.locator('#plus').click()
            frame.locator('#tools').get_by_role('button',name='聊天室',exact=True).evaluate('b=>b.click()')
            frame.locator('#tools').get_by_role('button',name='文件庫',exact=True).evaluate('b=>b.click()')
            expect(frame.locator('#workspace .attachment-hit')).to_have_count(2)
            assert body.evaluate('()=>pageReads.files') == 0
            frame.locator('#tools').get_by_role('button',name='聊天室',exact=True).evaluate('b=>b.click()')
            expect(rows).to_have_count(20)

            frame.locator('#msg').fill('changed with earlier messages unloaded')
            workspace=frame.locator('#workspace')
            workspace.evaluate("w=>{window.retainedChatRow=w.querySelector('.msgrow:last-child');w.scrollTop=0}")
            expect(rows).to_have_count(40)
            expect(rows.first).to_contain_text('Fixture message 16')
            assert workspace.evaluate("w=>window.retainedChatRow===w.querySelector('.msgrow:last-child')")
            top=workspace.evaluate('w=>w.scrollTop')
            assert top>0, top
            workspace.evaluate('w=>w.scrollTop=0')
            expect(workspace).to_have_attribute('data-virtual','')
            # Older records are loaded, but only a bounded dynamic slice is mounted.
            # Scroll all the way up after the prepend anchor has been restored.
            workspace.evaluate('w=>w.scrollTop=0')
            expect(rows.first).to_contain_text('Fixture message 01')
            assert 20<=rows.count()<=40
            expect(workspace.locator('[data-virtual-spacer=bottom]')).to_be_visible()
            workspace.evaluate('w=>w.scrollTop=w.scrollHeight')
            expect(rows.last).to_contain_text('Fixture message 55')
            assert 20<=rows.count()<=40
            expect(workspace.locator('[data-virtual-spacer=top]')).to_be_visible()
            workspace.evaluate('w=>w.scrollTop=0')
            expect(rows.first).to_contain_text('Fixture message 01')
            assert body.evaluate('()=>pageReads.files') == 0

            rows.first.locator('.attachment-group').click()
            attachments=frame.locator('.attachment-list .attachment-row')
            expect(attachments).to_have_count(2)
            expect(attachments.filter(has_text='old evidence.pdf').locator('button')).to_have_count(1)
            assert body.evaluate('()=>pageReads.files') == 0
            attachments.filter(has_text='old note.md').locator('.attachment-hit').click()
            expect(frame.locator('#mdv-preview h1')).to_have_text('Saved note')
            # Viewing a paged-in Markdown file reads only that file, not the PDF.
            assert body.evaluate('()=>pageReads.files') == 1
            with tab.expect_download() as download:
                frame.locator('#mdv-download').click()
            assert Path(download.value.path()).read_bytes() == b'# Saved note'
            assert body.evaluate('()=>pageReads.files') == 2
            tab.reload()
            expect(body).to_have_attribute('data-ready','true',timeout=10000)
            expect(frame.locator('#msg')).to_have_value('changed with earlier messages unloaded')
            expect(rows).to_have_count(20)
            # Real upload, encrypted IDB commit, reload, bounded read, and exact download.
            large=('# Big\n'+'漢'*1100000+'\nTAIL-BLOB').encode()
            chunk_count="""async () => {
              const r=indexedDB.open('cluster-o2-chat-v1');
              const db=await new Promise((ok,fail)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);});
              try{
                const q=db.transaction('fileChunks').objectStore('fileChunks').count();
                return await new Promise((ok,fail)=>{q.onsuccess=()=>ok(q.result);q.onerror=()=>fail(q.error);});
              }finally{db.close();}
            }"""
            baseline=tab.evaluate(chunk_count)
            frame.locator('#attachInput').set_input_files({
                'name':'chunked.md','mimeType':'text/markdown','buffer':large
            })
            pending=frame.locator('#pending .attachment-row').filter(has_text='chunked.md')
            expect(pending).to_be_visible()
            expected=(len(large)+384*1024-1)//(384*1024)
            tab.wait_for_function(f'async()=>await ({chunk_count})()==={baseline+expected}')
            # A real queued Web Lock delays the returning tab past the former
            # 120 ms cutoff, but must not replace its saved room with a blank one.
            lease_page=context.new_page()
            lease_page.goto(origin+'/__fixture/client-callback?room-lease=1')
            lease_page.evaluate("""actor=>{
                void navigator.locks.request('cluster-o2-chat-room:'+JSON.stringify([actor,'paging-fixture']),async()=>{
                    await new Promise(resolve=>setTimeout(resolve,700));
                });
            }""",actor)
            tab.reload()
            expect(body).to_have_attribute('data-ready','true',timeout=10000)
            lease_page.close()
            expect(rows).to_have_count(20)
            expect(pending).to_be_visible()
            assert body.evaluate('()=>pageReads.chunks')==0
            assert body.evaluate('()=>pageReads.files')==0
            pending.locator('.attachment-hit').click()
            expect(frame.locator('#mdv-source')).to_be_visible()
            prefix=frame.locator('#mdv-source').input_value()
            assert prefix == large[:512*1024].decode('utf-8',errors='ignore')
            assert body.evaluate('()=>pageReads.chunks')==2
            with tab.expect_download() as complete:
                frame.locator('#mdv-download').click()
            assert Path(complete.value.path()).read_bytes()==large
            assert body.evaluate('()=>pageReads.chunks')==2+expected
            frame.locator('#mdv-close').click()
            tab.locator('#workspaceHistory').click()
            frame.locator('.history-row[data-room="paging-fixture"]').press('Shift+F10')
            frame.locator('#historyDownload').click()
            frame.locator('#historyCommit').click()
            with tab.expect_download() as archive:
                frame.locator('#historyYes').click()
            with ZipFile(archive.value.path()) as zipped:
                names=[n for n in zipped.namelist() if n.endswith('-chunked.md')]
                assert len(names)==1 and zipped.read(names[0])==large
                pdfs=[n for n in zipped.namelist() if n.endswith('-old evidence.pdf')]
                assert len(pdfs)==1 and zipped.read(pdfs[0])==bytes(750000)
            # The old PDF is now also stored/exported in two encrypted chunks.
            assert body.evaluate('()=>pageReads.chunks')==2+2*expected+2
            frame.locator('#historyClose').click()
            # A valid ciphertext from a different chunk must not authenticate here.
            swap="""async () => {
              const read=r=>new Promise((ok,no)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});
              const db=await read(indexedDB.open('cluster-o2-chat-v1'));
              try{
                const all=await read(db.transaction('fileChunks').objectStore('fileChunks').getAllKeys());
                // The historical PDF may also have encrypted blocks, so select
                // the unique large pending file by its block count, not UUID order.
                const groups=new Map();
                for(const key of all){
                  const ref=JSON.stringify(key.slice(0,-1));
                  if(!groups.has(ref))groups.set(ref,[]);
                  groups.get(ref).push(key);
                }
                const candidates=[...groups.values()].filter(g=>g.length>2);
                if(candidates.length!==1)throw Error('Expected exactly one large pending attachment');
                const keys=candidates[0].slice(0,2);
                const s=db.transaction('fileChunks').objectStore('fileChunks');
                const values=await Promise.all(keys.map(key=>read(s.get(key))));
                const tx=db.transaction('fileChunks','readwrite');
                const done=new Promise((ok,no)=>{tx.oncomplete=ok;tx.onabort=no;});
                keys.forEach((key,i)=>tx.objectStore('fileChunks').put(values[1-i],key));
                await done;
              }finally{db.close();}
            }"""
            tab.evaluate(swap)
            frame.locator('#notice').evaluate("e=>e.textContent=''")
            pending.locator('.attachment-hit').click()
            expect(frame.locator('#notice')).not_to_be_empty()
            expect(frame.locator('dialog.mdv:not(.pdfv)')).to_be_hidden()
            tab.evaluate(swap)
            pending.locator('.attachment-button').last.click()
            expect(pending).to_have_count(0)
            tab.wait_for_function(f'async()=>await ({chunk_count})()==={baseline}')
            # Independent library page/query/scroll state, backed by real encrypted IDB.
            tab.evaluate("""async actor=>{
              const {openChatStore}=await import('/assets/chat/storage.mjs');
              const s=await openChatStore(actor),id='library-page-fixture';
              try{
               await s.claim(id,{create:true});const time=new Date().toISOString();
               await s.save({id,time,customName:'Independent library fixture',bound:{model:'none'},
                 messages:Array.from({length:65},(_,i)=>({role:'user',text:'Entry '+i,time,favorite:i%2===0,
                   files:[{name:'sample-'+String(i).padStart(2,'0')+'.txt',type:'text/plain',size:1,data:'data:text/plain;base64,eA=='}]})),
                 favoriteFiles:[],pending:[],draft:''},{keepActive:true});
              }finally{s.close();}
            }""",actor)
            tab.locator('#workspaceHistory').click()
            frame.locator('.history-row[data-room="library-page-fixture"]').click()
            expect(rows).to_have_count(20)
            if frame.locator('#plus').get_attribute('aria-expanded')=='false':
                frame.locator('#plus').click()
            tools=frame.locator('#tools')
            tools.get_by_role('button',name='聊天室',exact=True).evaluate('b=>b.click()')
            tools.get_by_role('button',name='文件庫',exact=True).evaluate('b=>b.click()')
            expect(workspace.locator('.attachment-hit')).to_have_count(20)
            expect(workspace.locator('.attachment-hit').first).to_contain_text('sample-45.txt')
            workspace.locator('.library-more').click()
            expect(workspace.locator('.attachment-hit').first).to_contain_text('sample-25.txt')
            workspace.evaluate('w=>w.scrollTop=160')
            saved_top=workspace.evaluate('w=>w.scrollTop')
            assert saved_top>0
            docs_reads=body.evaluate('()=>libraryReads')
            tools.get_by_role('button',name='收藏庫',exact=True).evaluate('b=>b.click()')
            expect(workspace.locator('.msgrow')).not_to_have_count(0)
            tools.get_by_role('button',name='圖片庫',exact=True).evaluate('b=>b.click()')
            expect(workspace.locator('.library-more')).to_have_count(0)
            last_reads=body.evaluate('()=>libraryReads')
            assert last_reads>docs_reads
            tools.get_by_role('button',name='文件庫',exact=True).evaluate('b=>b.click()')
            expect(workspace.locator('.attachment-hit').first).to_contain_text('sample-25.txt')
            expect(workspace.locator('.library-back')).to_be_visible()
            assert body.evaluate('()=>libraryReads')==last_reads
            assert abs(workspace.evaluate('w=>w.scrollTop')-saved_top)<3
            tools.get_by_role('button',name='聊天室',exact=True).evaluate('b=>b.click()')
            expect(rows).to_have_count(20)
            assert not errors,errors
            browser.close()
        finally:
            server.terminate();server.wait()


if __name__ == '__main__':
    main()
