"""Real Chromium IndexedDB V1 -> V2 migration + 10k metadata workload.
No production accounts, real mind-map contents, or device benchmark claims.
"""
import json
import os
from pathlib import Path
import subprocess
from time import monotonic
from tempfile import TemporaryDirectory
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]

SEED = """async()=>{
 const res=await fetch('/api/v1/auth/session',{method:'POST'}),account=(await res.json()).output;
 const actor=JSON.stringify([account.kind||'google',account.id]);
 const started=performance.now(),db=await new Promise((resolve,reject)=>{
  const req=indexedDB.open('cluster-o2-mind-map-note',1);
  req.onupgradeneeded=()=>{const store=req.result.createObjectStore('projects',{keyPath:'key'});store.createIndex('account','accountId')};
  req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
 });
 for(let n=0;n<10000;n+=250){
  await new Promise((resolve,reject)=>{
   const tx=db.transaction('projects','readwrite'),store=tx.objectStore('projects');
   tx.oncomplete=resolve;tx.onabort=reject;
   for(let i=n;i<Math.min(n+250,10000);i++){
    const id='n'+String(i).padStart(5,'0');
    store.put({key:actor+'|'+id,id,accountId:actor,name:i===0?'罕見紫色星球':'共同筆記 '+id,createdAt:i});
   }
   if(n===0)store.put({key:'other|outside',id:'outside',accountId:'other',name:'罕見紫色星球',createdAt:20000});
  });
 }
 db.close();return {actor,seedMs:Math.round(performance.now()-started)};
}"""

SPY = """()=>{
 const stats=window.noteReadStats={all:0,order:0,posting:0,project:0,migration:0,maxDom:0,maxReadSlice:0,maxMigrationSlice:0};const slices=new WeakMap();
 const idxAll=IDBIndex.prototype.getAll,storeAll=IDBObjectStore.prototype.getAll,idxCursor=IDBIndex.prototype.openCursor,keyCursor=IDBIndex.prototype.openKeyCursor,get=IDBObjectStore.prototype.get;
 IDBIndex.prototype.getAll=function(...args){if(this.objectStore.name==='projects'){stats.all++;throw Error('full note read prohibited')}return idxAll.apply(this,args)};
 IDBObjectStore.prototype.getAll=function(...args){if(this.name==='projects'){stats.all++;throw Error('full note read prohibited')}return storeAll.apply(this,args)};
 IDBIndex.prototype.openCursor=function(...args){
  const req=idxCursor.apply(this,args),mode=this.objectStore.transaction.mode;
  if(this.name==='live-order'){const tx=this.objectStore.transaction;req.addEventListener('success',()=>{if(req.result){stats[mode==='readonly'?'order':'migration']++;const n=(slices.get(tx)||0)+1;slices.set(tx,n);const key=mode==='readonly'?'maxReadSlice':'maxMigrationSlice';stats[key]=Math.max(stats[key],n)}})}
  return req;
 };
 IDBIndex.prototype.openKeyCursor=function(...args){const req=keyCursor.apply(this,args);if(this.name==='grams')req.addEventListener('success',()=>{if(req.result)stats.posting++});return req};
 IDBObjectStore.prototype.get=function(...args){if(this.name==='projects'&&this.transaction.mode==='readonly')stats.project++;return get.apply(this,args)};
 new MutationObserver(()=>{stats.maxDom=Math.max(stats.maxDom,document.querySelectorAll('.note-card').length)}).observe(document.documentElement,{childList:true,subtree:true});
}"""

def main():
    with TemporaryDirectory() as temp, sync_playwright() as p:
        key,cert=(str(Path(temp)/name) for name in ('key.pem','cert.pem'))
        subprocess.run(['openssl','req','-newkey','rsa:2048','-nodes','-x509','-days','1','-subj','/CN=127.0.0.1','-keyout',key,'-out',cert],check=True,capture_output=True)
        server=subprocess.Popen(['node',str(ROOT/'tests/fixtures/oauth-ui.mjs'),key,cert,'notes'],stdout=subprocess.PIPE,text=True)
        try:
            origin=server.stdout.readline().strip()
            browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            context=browser.new_context(ignore_https_errors=True,viewport={'width':390,'height':760},has_touch=True)
            page=context.new_page();errors=[]
            page.on('pageerror',lambda e:errors.append(str(e)))
            page.goto(origin+'/signin');page.get_by_role('link',name='Google 登入').click()
            page.wait_for_url(origin+'/cloud/workspace')
            fixture=page.evaluate(SEED);page.evaluate(SPY)
            started=page.evaluate('performance.now()')
            page.locator('#notesNav').evaluate('e=>e.click()')
            note=page.locator('#notesWorkspace');grid=note.locator('.note-grid');search=note.locator('.note-search')
            expect(grid).to_have_attribute('data-loaded','20',timeout=15000)
            expect(note.locator('.note-card .note-name').first).to_have_text('共同筆記 n09999')
            first=page.evaluate('({ms:Math.round(performance.now()-'+str(started)+'),...noteReadStats})')
            assert first['all']==0 and first['order']<=21 and first['maxDom']<=40,first
            # Drive the real scroll viewport until old cache pages are evicted.
            for _ in range(7):
                before=page.evaluate('noteReadStats.order')
                grid.evaluate('e=>e.scrollTop=e.scrollHeight')
                page.wait_for_function('n=>noteReadStats.order>=n+20',arg=before,timeout=15000)
                page.wait_for_timeout(80)
                assert int(grid.get_attribute('data-loaded'))<=100
                assert note.locator('.note-card').count()<=40
            expect(grid).to_have_attribute('data-before','true')
            before=page.evaluate('noteReadStats.order')
            grid.evaluate('e=>e.scrollTop=0')
            page.wait_for_function('n=>noteReadStats.order>=n+20',arg=before)
            page.wait_for_timeout(100)
            assert int(grid.get_attribute('data-loaded'))<=100
            # Record the visible anchor before switching to independent search.
            anchor=grid.evaluate('''e=>{const b=e.getBoundingClientRect();return [...e.querySelectorAll('.note-card')].find(c=>c.getBoundingClientRect().bottom>b.top+1)?.getAttribute('aria-label')}''')
            assert anchor
            # Search for the oldest note, far beyond the loaded list window.
            started=page.evaluate('performance.now()')
            search.fill('罕見紫色')
            expect(note.locator('.note-card .note-name')).to_have_text('罕見紫色星球',timeout=45000)
            expect(grid).to_have_attribute('data-loaded','1')
            rare=page.evaluate('({ms:Math.round(performance.now()-'+str(started)+'),...noteReadStats})')
            print('cold',rare,flush=True)
            assert rare['all']==0 and rare['posting']<=3 and rare['project']<=3 and rare['maxReadSlice']<=129,rare
            # Wait for the explicitly reported backfill to finish before
            # measuring warm-index work. The cold search above must not wait.
            backfill_start=monotonic()
            deadline=backfill_start+240  # Background migration is not the foreground search deadline.
            while True:
                actual_state=page.evaluate('''async actor=>{const {openDb,readIndexState}=await import('/assets/mind-map-note/loading.mjs');const db=await openDb();try{return await readIndexState(db,actor)}finally{db.close()}}''',fixture['actor'])
                if actual_state['done']:break
                assert monotonic()<deadline,actual_state
                page.wait_for_timeout(250)
            backfill_wait_ms=round((monotonic()-backfill_start)*1000)
            print('state',actual_state,'background wait ms',backfill_wait_ms,flush=True)
            # Very broad query has 9,999 matches, yet reads only a result page.
            started=page.evaluate('performance.now()');before=page.evaluate('noteReadStats.posting')
            search.fill('共同')
            expect(grid).to_have_attribute('data-loaded','20')
            expect(note.locator('.note-card .note-name').first).to_have_text('共同筆記 n09999')
            broad=page.evaluate('({ms:Math.round(performance.now()-'+str(started)+'),...noteReadStats})')
            print('broad',broad,grid.get_attribute('data-more'),grid.evaluate('e=>[e.scrollHeight,e.clientHeight,e.scrollTop]'),flush=True)
            assert 20<=broad['posting']-before<=21,broad
            before=page.evaluate('noteReadStats.posting')
            grid.evaluate('e=>e.scrollTop=e.scrollHeight')
            print('scroll',grid.evaluate('e=>[e.scrollHeight,e.clientHeight,e.scrollTop]'),flush=True)
            page.wait_for_function('n=>noteReadStats.posting>=n+20',arg=before)
            expect(grid).to_have_attribute('data-loaded','40')
            # Query invalidation and zero-result state, including one-character matching.
            started=page.evaluate('performance.now()');warmBefore=page.evaluate('noteReadStats.posting')
            search.fill('共同');search.fill('不存在ＱＺＸ');search.fill('罕')
            expect(note.locator('.note-card .note-name')).to_have_text('罕見紫色星球')
            warm=page.evaluate('({ms:Math.round(performance.now()-'+str(started)+'),posting:noteReadStats.posting})')
            assert warm['posting']-warmBefore<=3,warm
            search.fill('不存在ＱＺＸ')
            expect(note.locator('.note-empty')).to_have_text('沒有符合的筆記')
            expect(grid).to_have_attribute('data-loaded','0')
            search.fill('')
            expect(grid).to_have_attribute('data-more','true')
            page.wait_for_function("()=>Number(document.querySelector('.note-grid').dataset.loaded)>0")
            # List position survives query switching, including an evicted head.
            page.wait_for_function('''name=>{const e=document.querySelector('.note-grid'),b=e.getBoundingClientRect();
                return [...e.querySelectorAll('.note-card')].some(c=>c.getAttribute('aria-label')===name&&c.getBoundingClientRect().bottom>b.top&&c.getBoundingClientRect().top<b.bottom)}''',arg=anchor)
            expect(note.locator('.note-status')).to_be_hidden()
            # A contiguous peer write sends one ID; a scrolled list does not
            # refetch its cursor window when the new note is outside that window.
            peer=context.new_page();peer.goto(origin+'/cloud/workspace')
            peer_note=peer.locator('#notesWorkspace')
            expect(peer_note.locator('.note-card').first).to_be_visible()
            before=page.evaluate('noteReadStats')
            peer_note.locator('.note-head button[data-action=create-note]').click()
            peer_note.locator('.note-dialog input').fill('新增差量專案')
            peer_note.locator('.note-dialog button[type=submit]').click()
            expect(peer_note.locator('.note-editor-head strong')).to_have_text('新增差量專案')
            page.wait_for_function('n=>noteReadStats.project>n',arg=before['project'])
            page.wait_for_timeout(100)
            delta=page.evaluate('noteReadStats')
            assert delta['order']==before['order'] and delta['project']-before['project']<=2,(before,delta)
            search.fill('新增差量')
            expect(note.locator('.note-card .note-name')).to_have_text('新增差量專案')
            peer.locator('#workspaceNoteBack').click()
            peer_note.locator('.note-card').filter(has_text='新增差量專案').click(button='right')
            peer_note.locator('.note-op').nth(0).click()
            peer_note.locator('.note-delete menu button').nth(1).click()
            expect(note.locator('.note-empty')).to_have_text('沒有符合的筆記')
            expect(grid).to_have_attribute('data-loaded','0')
            peer.close()
            stats=page.evaluate('noteReadStats')
            assert stats['all']==0 and stats['maxDom']<=40 and stats['maxReadSlice']<=129 and stats['maxMigrationSlice']<=65,stats
            # Prove a persisted backfill checkpoint using a separate test account.
            checkpoint=page.evaluate('''async()=>{
                const {openDb,migrateIndexBatch,readIndexState,makeSearchPlan,loadPage}=await import('/assets/mind-map-note/loading.mjs');
                let db=await openDb();const actor='checkpoint-fixture';
                await new Promise((resolve,reject)=>{const tx=db.transaction('projects','readwrite'),store=tx.objectStore('projects');
                    tx.oncomplete=resolve;tx.onabort=reject;
                    for(let i=0;i<130;i++){const id='r'+i;store.add({key:actor+'|'+id,accountId:actor,id,createdAt:i,name:'檢查點筆記 '+i})}
                });
                const first=await migrateIndexBatch(db,actor);db.close();db=await openDb();
                const persisted=await readIndexState(db,actor);
                // A cold query crosses disjoint indexed/unindexed halves in
                // both directions; a warm query must use only postings.
                const coldPlan=await makeSearchPlan(db,actor,'檢查點筆記');
                const coldA=await loadPage(db,actor,{plan:coldPlan});
                const coldB=await loadPage(db,actor,{plan:coldPlan,anchor:[110,'r110']});
                const coldCross=await loadPage(db,actor,{plan:coldPlan,anchor:[70,'r70']});
                const coldReverse=await loadPage(db,actor,{plan:coldPlan,anchor:[60,'r60'],direction:'next'});
                const coldRarePlan=await makeSearchPlan(db,actor,'檢查點筆記 129');
                const coldRare=await loadPage(db,actor,{plan:coldRarePlan});
                const second=await migrateIndexBatch(db,actor),third=await migrateIndexBatch(db,actor);
                const plan=await makeSearchPlan(db,actor,'檢查點筆記 129'),result=await loadPage(db,actor,{plan});db.close();
                return {first:first.processed,persisted:persisted.processed,second:second.processed,third:third.processed,done:third.done,result:result.rows.map(r=>r.id),cold: coldPlan.incomplete&&coldA.rows.length===20&&coldA.rows[0].id==='r129'&&coldB.rows[0].id==='r109'&&coldCross.rows.length===20&&coldCross.rows[0].id==='r69'&&coldCross.rows.at(-1).id==='r50'&&coldReverse.rows.length===20&&coldReverse.rows[0].id==='r61'&&coldReverse.rows.at(-1).id==='r80'&&coldRare.rows[0].id==='r129'};
            }''')
            assert checkpoint=={'first':64,'persisted':64,'second':128,'third':130,'done':True,'result':['r129'],'cold':True},checkpoint
            # A V2 preview database has a derived postings store and checkpoint.
            # V3 upgrades that index only, preserving project metadata/tombstones.
            fresh=browser.new_context(ignore_https_errors=True)
            upgrade=fresh.new_page();upgrade.goto(origin+'/signin')
            upgrade_result=upgrade.evaluate('''async()=>{
                const actor='v2-preview-migration',db=await new Promise((resolve,reject)=>{
                    const r=indexedDB.open('cluster-o2-mind-map-note',2);
                    r.onupgradeneeded=()=>{
                        const p=r.result.createObjectStore('projects',{keyPath:'key'});p.createIndex('account','accountId');
                        p.createIndex('live-order',['accountId','createdAt','id']);
                        r.result.createObjectStore('note-postings');r.result.createObjectStore('note-index-state')
                    };r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
                });
                await new Promise((resolve,reject)=>{
                    const tx=db.transaction(['projects','note-postings','note-index-state'],'readwrite'),p=tx.objectStore('projects');
                    tx.oncomplete=resolve;tx.onabort=reject;
                    p.add({key:actor+'|keep',id:'keep',accountId:actor,name:'保留預覽筆記',createdAt:1,revision:3});
                    p.add({key:actor+'|gone',id:'gone',accountId:actor,deletedAt:2});
                    tx.objectStore('note-postings').put(1,[actor,'1:保',1,'keep']);
                    tx.objectStore('note-index-state').put({revision:7,done:true,processed:1,anchor:[1,'keep']},actor)
                });db.close();
                const {openDb,readIndexState,migrateIndexBatch,readProject,makeSearchPlan,loadPage}=await import('/assets/mind-map-note/loading.mjs');
                const next=await openDb(),initial=await readIndexState(next,actor),old=await readProject(next,actor,'keep');
                const removed=await readProject(next,actor,'gone'),complete=await migrateIndexBatch(next,actor),plan=await makeSearchPlan(next,actor,'預覽'),result=await loadPage(next,actor,{plan});
                const oldStore=next.objectStoreNames.contains('note-postings');next.close();
                return {versionReset:!initial.done,revision:initial.revision,kept:old?.name,projectRevision:old?.revision,removed:removed===null,complete:complete.done,results:result.rows.map(x=>x.id),oldStore};
            }''')
            assert upgrade_result=={'versionReset':True,'revision':7,'kept':'保留預覽筆記','projectRevision':3,'removed':True,'complete':True,'results':['keep'],'oldStore':False},upgrade_result
            fresh.close()
            assert not errors,errors
            print(json.dumps({'seedMs':fixture['seedMs'],'firstPage':first,'coldHybridSearch':rare,'backgroundWaitMs':backfill_wait_ms,'broadSearch':broad,'warmRareSearch':warm,'final':stats,'deltaReads':{'order':delta['order']-before['order'],'project':delta['project']-before['project']},'checkpoint':checkpoint,'previewUpgrade':upgrade_result},ensure_ascii=False))
            browser.close()
        finally:
            server.terminate();server.wait(timeout=10)

if __name__=='__main__':main()
