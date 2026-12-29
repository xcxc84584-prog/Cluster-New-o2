"""Portable note backup with real Chromium IndexedDB/OPFS and mounted-directory registry.
The native picker is a controlled OPFS handle, not a physical-device picker."""
import os, subprocess, json
from pathlib import Path
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright, expect

ROOT=Path(__file__).resolve().parents[1]
ACTOR="""async()=>{const a=(await(await fetch('/api/v1/auth/session',{method:'POST'})).json()).output;return JSON.stringify([a.kind||'google',a.id])}"""
PICKER="""async files=>{const root=await navigator.storage.getDirectory(),dir=await root.getDirectoryHandle('notes-repository',{create:true});for(const [name,raw] of Object.entries(files)){const h=await dir.getFileHandle(name,{create:true}),w=await h.createWritable();await w.write(raw);await w.close()}window.showDirectoryPicker=async()=>dir;window.showOpenFilePicker=window.showSaveFilePicker=()=>{throw Error('wrong picker')};window.backupReads=[];const get=FileSystemFileHandle.prototype.getFile;FileSystemFileHandle.prototype.getFile=function(){window.backupReads.push(this.name);return get.call(this)}}"""
PERMIT="""async actor=>{const {openMountStorage}=await import('/assets/permission-registry/mount-storage.mjs'),{openPermissionStorage}=await import('/assets/permission-registry/storage.mjs'),{createPermissionRegistry}=await import('/assets/permission-registry/index.mjs');const m=await openMountStorage(),p=await openPermissionStorage(),r=createPermissionRegistry({store:p,actorId:actor});try{const rows=await m.list(actor),id=localStorage.getItem('cluster-o2:note-backup-mount:'+actor);if(!rows.some(x=>x.id===id&&x.name==='notes-repository'&&x.kind==='directory'))throw Error('not in shared mount registry');await r.set(id,{R:'A',W:'A',X:'-',D:'-'});return id}finally{r.dispose();m.close();p.close()}}"""
READ="""async id=>await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('notes-repository')).getFileHandle('cluster-note-'+id+'.cluster-notes')).getFile().then(f=>f.text())"""

def main():
    with TemporaryDirectory() as temp, sync_playwright() as p:
        key,cert=(str(Path(temp)/n) for n in ('key.pem','cert.pem'))
        subprocess.run(['openssl','req','-newkey','rsa:2048','-nodes','-x509','-days','1','-subj','/CN=127.0.0.1','-keyout',key,'-out',cert],check=True,capture_output=True)
        server=subprocess.Popen(['node',str(ROOT/'tests/fixtures/oauth-ui.mjs'),key,cert,'notes'],stdout=subprocess.PIPE,text=True)
        try:
            origin=server.stdout.readline().strip()
            browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            errors=[]
            def device(raw):
                ctx=browser.new_context(ignore_https_errors=True,viewport={'width':390,'height':800},has_touch=True)
                page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)))
                page.goto(origin+'/signin');page.get_by_role('link',name='Google 登入').click();page.wait_for_url(origin+'/cloud/workspace')
                actor=page.evaluate(ACTOR);page.evaluate(PICKER,raw)
                page.locator('#notesNav').evaluate('e=>e.click()')
                note=page.locator('#notesWorkspace');expect(note.locator('.note-head')).to_be_visible()
                expect(note.locator('.note-local-storage')).to_contain_text('未啟用')
                return ctx,page,actor,note
            ctx,page,actor,note=device({})
            # Real note, graph, independent encrypted upload and chat in the first device.
            note.locator('[data-action=create-note]').click();note.locator('.note-dialog input').fill('Portable note');note.locator('.note-dialog button[type=submit]').click()
            canvas=note.locator('.mm-root');expect(canvas).to_be_visible()
            ids=page.evaluate("""async actor=>{
             const L=await import('/assets/mind-map-note/loading.mjs'),G=await import('/assets/mind-map-note/graph.mjs'),{openChatStore}=await import('/assets/chat/storage.mjs');
             const note=JSON.parse(sessionStorage.getItem('cluster-o2:note-position:'+actor)).activeId,db=await L.openDb(),s=await openChatStore(actor),g=G.createGraphStore(db,actor,note);
             try{
              const upload=await G.prepareOwnedAttachment(new File(['# Portable attachment'],'portable.md',{type:'text/markdown'}),s.mindMapFileCodec(note,'file'));
              const large=await G.prepareOwnedAttachment(new File([new Uint8Array(400000).fill(42)],'large.bin',{type:'application/octet-stream'}),s.mindMapFileCodec(note,'group',1,'large'));
              const short=await G.prepareOwnedAttachment(new File(['group member'],'small.txt',{type:'text/plain'}),s.mindMapFileCodec(note,'group',1,'small'));
              await g.mutate(0,[{op:'create',id:'chat',type:'chat',name:'Portable chat',x:40,y:40},{op:'create',id:'file',type:'attachment',name:'portable.md',x:40,y:150},{op:'create',id:'group',type:'attachment',name:'Portable group',x:260,y:150},{op:'connect',id:'chat',to:'file'},{op:'connect',id:'chat',to:'group'}],()=>{},new Map([['file',upload],['group',[{id:'large',...large},{id:'small',...short}]]]));
              const node=(await g.read('chat')).node;await s.ensureMapRoom(node);
              await s.claim(node.chatId,{waitMs:1500});
              await s.save({id:node.chatId,_mindMap:{note,node:'chat'},customName:'Portable chat',time:'2026-12-23T00:00:00.000Z',draft:'Draft across devices',bound:{model:'none'},usage:[],run:{id:'run-1',chat:node.chatId,state:2,tokens:12,checkpoint:{status:'ROUND_READY',history:'fixture-checkpoint-never-exported'},rows:[{id:'tool-1',op:'READ',target:'hello.txt',state:'stopped',durationMs:8,resultSummary:{bytes:5}}]},archivedRuns:[],pending:[],favoriteFiles:[],messages:[{role:'user',format:'md',modelTaskId:'run-1',text:'Portable conversation',time:'2026-12-23T00:00:00.000Z',files:[{name:'hello.txt',type:'text/plain',size:5,data:'data:text/plain;base64,aGVsbG8='}],favorite:true}]},{credential:'fixture-secret-never-exported',keepActive:true});
              s.release(node.chatId);return {note,chat:node.chatId};
             }finally{s.close();db.close()}
            }""",actor)
            page.locator('#workspaceNoteBack').click()
            def mount_and_grant(page,note,actor):
                note.locator('.note-local-storage').click()
                expect(note.locator('.note-local-storage')).to_have_attribute('aria-busy','false')
                expect(note.locator('.note-backup-dialog')).not_to_be_visible()
                expect(note.locator('.note-local-storage')).to_contain_text('已啟用 · notes-repository')
                assert page.evaluate("""async actor=>{const {openMountStorage}=await import('/assets/permission-registry/mount-storage.mjs'),{openPermissionStorage}=await import('/assets/permission-registry/storage.mjs'),{createPermissionRegistry}=await import('/assets/permission-registry/index.mjs');const m=await openMountStorage(),p=await openPermissionStorage(),r=createPermissionRegistry({store:p,actorId:actor});try{const id=localStorage.getItem('cluster-o2:note-backup-mount:'+actor);if(!(await m.list(actor)).some(x=>x.id===id&&x.kind==='directory'))throw Error('not mounted');return await r.get(id)}finally{r.dispose();p.close();m.close()}}""",actor)=={'R':'A','W':'A','X':'-','D':'-'}
                expect(note.locator('.note-repository-hint')).to_contain_text('已導入')
                expect(note.locator('.note-repository-hint')).not_to_contain_text('失敗')
            mount_and_grant(page,note,actor)
            # Same mount is in the existing management store. Header stays aligned.
            for width in (320,390,1024):
                page.set_viewport_size({'width':width,'height':800})
                assert note.locator('.note-title-row').evaluate("""e=>{const h=e.querySelector('h2').getBoundingClientRect(),b=e.querySelector('button').getBoundingClientRect(),r=e.getBoundingClientRect();return h.right<=b.left&&Math.abs(b.right-r.right)<1&&Math.abs((h.top+h.bottom-b.top-b.bottom)/2)<2}""")
            note.locator('.note-card').filter(has_text='Portable note').click()
            expect(canvas).to_be_visible()
            toggle=page.locator('#workspaceMapToggle')
            def open_menu():
                if toggle.get_attribute('aria-expanded')!='true':toggle.click()
                expect(canvas.locator('[data-action=submit]')).to_be_visible()
            def commit(mode,expected='已提交並驗證備份'):
                open_menu()
                canvas.locator('[data-action=submit]').click()
                expect(canvas.locator('.mm-side button')).to_have_count(6)
                canvas.get_by_role('button',name=mode,exact=True).click()
                d=note.locator('.note-backup-dialog');d.get_by_role('button',name='確認提交').click()
                task=note.locator('.note-backup-task');expect(d).not_to_be_visible()
                expect(task.locator('.note-backup-task-status')).to_contain_text(expected,timeout=30000)
                task.get_by_role('button',name='關閉',exact=True).click()
                # Toggling resets second-level menu to the original initial menu.
                if toggle.get_attribute('aria-expanded')=='true':toggle.click()
                return page.evaluate(READ,ids["note"])
            open_menu();expect(canvas.locator('[data-action=submit]')).to_contain_text('未同步')
            full=commit('完整備份')
            page.evaluate('''()=>{window.backupWrites=[];const original=FileSystemFileHandle.prototype.createWritable;FileSystemFileHandle.prototype.createWritable=function(...args){window.backupWrites.push(this.name);return original.apply(this,args)}}''')
            assert commit('完整備份')==full
            # A stuck read must not monopolize interaction, the policy lock,
            # or the next explicit backup. Keep the old read unresolved until
            # the new backup has already completed.
            page.evaluate("""()=>{const original=FileSystemFileHandle.prototype.getFile;window.stallStarted=false;window.stallOnce=true;FileSystemFileHandle.prototype.getFile=function(){if(window.stallOnce&&this.name.endsWith('.cluster-notes')&&document.querySelector('.note-backup-task[aria-busy=true]')){window.stallOnce=false;window.stallStarted=true;return new Promise(resolve=>window.releaseStall=()=>resolve(original.call(this)))}return original.call(this)}}""")
            open_menu();canvas.locator('[data-action=submit]').click();canvas.get_by_role('button',name='完整備份',exact=True).click()
            note.locator('.note-backup-dialog').get_by_role('button',name='確認提交').click()
            page.wait_for_function('()=>window.stallStarted')
            expect(note.locator('.note-backup-dialog')).not_to_be_visible()
            assert page.evaluate("""async actor=>navigator.locks.request('cluster-o2:mindmap-policy:'+actor,{ifAvailable:true},lock=>!!lock)""",actor)
            # Create and recycle a real node while the old filesystem read is
            # still unresolved. The status dock must not cover the canvas or
            # sidebar, and the new graph revision must be usable immediately.
            assert note.locator('.note-backup-task').evaluate(
                "e=>e.getBoundingClientRect().top>=document.querySelector('.mm-root').getBoundingClientRect().bottom-1")
            if toggle.get_attribute('aria-expanded')=='true':toggle.click()
            toggle.click()
            canvas.locator('[data-action=create]').click()
            canvas.locator('[data-action=chat]').click()
            canvas.locator('.mm-side input').fill('During stalled backup')
            canvas.locator('[data-action=add]').click()
            expect(canvas.locator('.mm-node').filter(has_text='During stalled backup')).to_have_count(1)
            expect(canvas.locator('.mm-node').filter(has_text='During stalled backup')).to_have_attribute('aria-pressed','true')
            canvas.locator('[data-action=delete]').click()
            canvas.locator('[data-action=confirm]').click()
            expect(canvas.locator('.mm-node').filter(has_text='During stalled backup')).to_have_count(0)
            expect(canvas).to_have_attribute('aria-busy','false')
            expect(note.locator('.note-backup-task')).to_have_attribute('aria-busy','true')
            # Ordinary panel navigation is possible while the read remains stuck.
            page.locator('#workspaceNoteBack').click();expect(note.locator('.note-head')).to_be_visible()
            page.locator('#chatNav').evaluate('e=>e.click()');page.locator('#notesNav').evaluate('e=>e.click()')
            expect(note.locator('.note-backup-task')).to_have_attribute('aria-busy','true')
            note.locator('.note-card').filter(has_text='Portable note').click();expect(canvas).to_be_visible()
            assert commit('完整備份')==full
            page.evaluate('()=>window.releaseStall()')
            assert page.evaluate(READ,ids['note'])==full
            assert page.evaluate('window.backupWrites')==[]

            assert 'fixture-secret-never-exported' not in full and 'fixture-checkpoint-never-exported' not in full
            repo=json.loads(full);assert len(repo['notes'])==1 and repo['notes'][0]['deltas']==[]
            open_menu();expect(canvas.locator('[data-action=submit] .mm-sync-status')).to_have_count(0)
            def rename_node(name):
                page.evaluate("""async ([actor,note,name])=>{const L=await import('/assets/mind-map-note/loading.mjs'),G=await import('/assets/mind-map-note/graph.mjs'),db=await L.openDb();try{const g=G.createGraphStore(db,actor,note);await g.mutate((await g.info()).revision,[{op:'rename',id:'file',name}]);const c=new BroadcastChannel('cluster-o2:mindmap:'+JSON.stringify([actor,note]));c.postMessage({});c.close()}finally{db.close()}}""",[actor,ids['note'],name])
            page.evaluate("""async actor=>{const {openPermissionStorage}=await import('/assets/permission-registry/storage.mjs'),{createPermissionRegistry}=await import('/assets/permission-registry/index.mjs'),p=await openPermissionStorage(),r=createPermissionRegistry({store:p,actorId:actor});try{await r.set(localStorage.getItem('cluster-o2:note-backup-mount:'+actor),{R:'A',W:'-',X:'-',D:'-'})}finally{r.dispose();p.close()}}""",actor)
            assert commit('完整備份','BACKUP_RWXD_DENIED')==full
            page.evaluate(PERMIT,actor)
            rename_node('updated.md');open_menu();expect(canvas.locator('[data-action=submit]')).to_contain_text('未同步')
            diff=commit('差異備份')
            delta=json.loads(diff)['notes'][0]['deltas'];assert len(delta)==1 and delta[0]['kind']=='differential' and 'node:file' in delta[0]['put']
            # A prior repository may be very large: the real source file count
            # must be visible before the first byte of that baseline is decoded.
            page.evaluate("""()=>{window.baselineProgress=[];window.savedFileSlice=File.prototype.slice;File.prototype.slice=function(...args){if(this.name.endsWith('.cluster-notes')&&document.querySelector('.note-backup-task[aria-busy=true]'))window.baselineProgress.push(document.querySelector('.note-backup-task-status').textContent);return window.savedFileSlice.apply(this,args)}}""")
            rename_node('latest.md');inc=commit('增量備份')
            assert page.evaluate('window.baselineProgress[0]')=='處理中...(0/4)'
            page.evaluate('()=>{File.prototype.slice=window.savedFileSlice;delete window.savedFileSlice}')
            delta=json.loads(inc)['notes'][0]['deltas'];assert len(delta)==2 and delta[1]['kind']=='incremental' and delta[1]['parent']==delta[0]['hash']
            # Simulate another device committing a different valid version into
            # the same repository. A differential/incremental commit must stop.
            remote=page.evaluate("""async id=>{const F=await import('/assets/mind-map-note/backup-format.mjs');const h=await(await navigator.storage.getDirectory()).getDirectoryHandle('notes-repository').then(d=>d.getFileHandle('cluster-note-'+id+'.cluster-notes')),{repo,heads}=await F.decodeRepository(await (await h.getFile()).text()),records=heads.get(id).records;records.meta={...records.meta,name:'Remote edit'};const next=await F.commitEntry(repo,id,records,'full',null);const raw=F.encodeRepository(next.repo),w=await h.createWritable();await w.write(raw);await w.close();return raw}""",ids['note'])
            rename_node('local-wins.md')
            assert commit('增量備份','備份版本衝突')==remote
            assert commit('差異備份','備份版本衝突')==remote
            # Entire-repository backup: one conflict does not prevent independent
            # notes from being backed up, including a new baseline. It never imports.
            page.locator('#workspaceNoteBack').click()
            page.evaluate('''async actor=>{const L=await import('/assets/mind-map-note/loading.mjs'),db=await L.openDb();try{await L.createProject(db,{id:'second',key:actor+'|second',accountId:actor,name:'Second local',createdAt:Date.now(),revision:0});const F=await import('/assets/mind-map-note/backup-format.mjs'),dir=await(await navigator.storage.getDirectory()).getDirectoryHandle('notes-repository'),h=await dir.getFileHandle('cluster-note-folder-only.cluster-notes',{create:true}),w=await h.createWritable();await w.write(F.encodeRepository((await F.commitEntry(F.emptyRepository(),'folder-only',{meta:{id:'folder-only',name:'Remote only',createdAt:1}},'full',null)).repo));await w.close()}finally{db.close()}}''',actor)
            def bulk(mode,expected):
                note.locator('[data-action=local-backup]').click()
                d=note.locator('.note-backup-dialog')
                assert d.locator('.note-backup-actions').evaluate('''e=>{const a=[...e.children].map(x=>x.getBoundingClientRect());return a.length===3&&a.every(x=>Math.abs(x.top-a[0].top)<1&&Math.abs(x.width-a[0].width)<1&&Math.abs(x.height-a[0].height)<1)}''')
                d.get_by_role('button',name=mode,exact=True).click()
                page.evaluate("""()=>{window.bulkProgress=[];const status=document.querySelector('.note-backup-task-status');const observer=new MutationObserver(()=>window.bulkProgress.push(status.textContent));observer.observe(status,{childList:true,characterData:true,subtree:true});window.stopBulkProgress=()=>observer.disconnect()}""")
                d.get_by_role('button',name='確認提交').click()
                task=note.locator('.note-backup-task');expect(d).not_to_be_visible();expect(task.locator('.note-backup-task-status')).to_contain_text(expected,timeout=30000)
                counts=page.evaluate("()=>{window.stopBulkProgress();return window.bulkProgress.filter(x=>x.startsWith('處理中...(')&&!x.includes('—')).map(x=>x.match(/\\((\\d+)\\/(\\d+)\\)/).slice(1).map(Number))}")
                assert counts and counts[0][0]==0 and counts[-1][1]==0,counts
                assert counts==[[i,counts[0][1]-i] for i in range(counts[0][1]+1)],counts
                task.get_by_role('button',name='關閉',exact=True).click()
            folder_only=page.evaluate(READ,'folder-only')
            bulk('增量備份','衝突（雙方保留） 1')
            assert page.evaluate(READ,ids['note'])==remote
            second=page.evaluate(READ,'second')
            assert json.loads(second)['notes'][0]['full']['records']['meta']['name']=='Second local'
            assert page.evaluate(READ,'folder-only')==folder_only
            assert page.evaluate('''async actor=>{const L=await import('/assets/mind-map-note/loading.mjs'),db=await L.openDb();try{return await L.readProject(db,actor,'folder-only')}finally{db.close()}}''',actor) is None
            page.evaluate('window.backupWrites=[]')
            bulk('完整備份','已寫入 1 · 無變更 1')
            assert page.evaluate('window.backupWrites')==['cluster-note-'+ids['note']+'.cluster-notes']

            final=page.evaluate(READ,ids['note'])
            assert page.evaluate(READ,'folder-only')==folder_only
            bulk('差異備份','無變更 2')
            page.evaluate('''async actor=>{const L=await import('/assets/mind-map-note/loading.mjs'),db=await L.openDb();try{await L.manageProject(db,actor,await L.readProject(db,actor,'second'),'Second changed')}finally{db.close()}}''',actor)
            bulk('差異備份','已寫入 1')
            assert json.loads(page.evaluate(READ,'second'))['notes'][0]['deltas'][0]['kind']=='differential'
            assert page.evaluate(READ,ids['note'])==final
            # Full uses the verified materialized head, including a valid delta chain.
            second_with_delta=page.evaluate(READ,'second')
            page.evaluate('window.backupWrites=[]')
            bulk('完整備份','已寫入 0 · 無變更 2')
            assert page.evaluate('window.backupWrites')==[]
            assert page.evaluate(READ,'second')==second_with_delta
            assert page.evaluate(READ,ids['note'])==final


            assert json.loads(final)['notes'][0]['full']['records']['meta']['name']=='Portable note'
            # Independent browser profile/device imports the portable file.
            # Populate thirteen other independent notes and a non-repository file.
            extra=page.evaluate("""async()=>{const F=await import('/assets/mind-map-note/backup-format.mjs'),out={};for(let i=0;i<13;i++){const id='remote-'+i;out['cluster-note-'+id+'.cluster-notes']=F.encodeRepository((await F.commitEntry(F.emptyRepository(),id,{meta:{id,name:'Remote note '+i,createdAt:i}},'full',null)).repo)}return out}""")
            ctx2,page2,actor2,note2=device({'cluster-note-'+ids['note']+'.cluster-notes':final,**extra,'unrelated.txt':'do not read'});assert actor2==actor
            mount_and_grant(page2,note2,actor2)
            assert 0<len(page2.evaluate("window.backupReads"))<=6
            expect(note2.locator('.note-repository-hint')).to_contain_text('尚未全部同步')
            # Import more only on demand. No read of non-repository files.
            for _ in range(4):
                more=note2.locator('.note-repository-footer button')
                if not more.is_visible():break
                more.click()
                page2.wait_for_function("()=>document.querySelector('.note-repository-footer button').hidden||document.querySelector('.note-local-storage').getAttribute('aria-busy')==='false'")
            expect(note2.locator('.note-card').filter(has_text='Portable note')).to_be_visible()
            assert len(page2.evaluate("window.backupReads"))==14 and 'unrelated.txt' not in page2.evaluate("window.backupReads")
            verification=page2.evaluate("""async ([actor,ids])=>{const B=await import('/assets/mind-map-note/backup-data.mjs'),F=await import('/assets/mind-map-note/backup-format.mjs'),L=await import('/assets/mind-map-note/loading.mjs'),{openChatStore}=await import('/assets/chat/storage.mjs'),db=await L.openDb(),s=await openChatStore(actor);
              try{const snapshot=await B.collectNote(db,actor,ids.note,s),h=await(await navigator.storage.getDirectory()).getDirectoryHandle('notes-repository').then(d=>d.getFileHandle('cluster-note-'+ids.note+'.cluster-notes')),{heads}=await F.decodeRepository(await(await h.getFile()).text());return {same:snapshot.hash===heads.get(ids.note).hash,chat:snapshot.records['chat:chat'].messages[0].text,attachment:atob(snapshot.records['file:file:single']),edge:snapshot.records['edge:chat:file'],draft:snapshot.records['chat:chat'].draft,large:atob(snapshot.records['file:group:large']).length,small:atob(snapshot.records['file:group:small'])}}finally{db.close();s.close()}}""",[actor2,ids])
            assert verification=={'same':True,'chat':'Portable conversation','attachment':'# Portable attachment','edge':{'from':'chat','to':'file'},'draft':'Draft across devices','large':400000,'small':'group member'},verification
            # Same key never overwrites a local rename on re-import.
            page2.evaluate("""async ([actor,note])=>{const L=await import('/assets/mind-map-note/loading.mjs'),db=await L.openDb();try{await L.manageProject(db,actor,await L.readProject(db,actor,note),'Keep local edit')}finally{db.close()}}""",[actor2,ids['note']])
            page2.evaluate("window.backupReads=[]")
            note2.locator('.note-local-storage').click()
            expect(note2.locator('.note-local-storage')).to_have_attribute('aria-busy','false')
            expect(note2.locator('.note-repository-hint')).to_contain_text('保留本機')
            expect(note2.locator('.note-backup-dialog')).not_to_be_visible()
            assert page2.evaluate("window.backupReads")==[]
            assert page2.evaluate("""async ([actor,note])=>{const L=await import('/assets/mind-map-note/loading.mjs'),db=await L.openDb();try{return(await L.readProject(db,actor,note)).name}finally{db.close()}}""",[actor2,ids['note']])=='Keep local edit'
            # A child-specific DENY is not bypassed by AUTO on the directory.
            page2.evaluate("""async actor=>{const F=await import('/assets/mind-map-note/backup-format.mjs'),{openPermissionStorage}=await import('/assets/permission-registry/storage.mjs'),{createPermissionRegistry}=await import('/assets/permission-registry/index.mjs'),{childId}=await import('/assets/permission-registry/resource-id.mjs'),p=await openPermissionStorage(),r=createPermissionRegistry({store:p,actorId:actor}),name='cluster-note-denied.cluster-notes';try{await r.set(childId(localStorage.getItem('cluster-o2:note-backup-mount:'+actor),name),{R:'-',W:'-',X:'-',D:'-'});const dir=await(await navigator.storage.getDirectory()).getDirectoryHandle('notes-repository'),h=await dir.getFileHandle(name,{create:true}),w=await h.createWritable();await w.write(F.encodeRepository((await F.commitEntry(F.emptyRepository(),'denied',{meta:{id:'denied',name:'Denied note',createdAt:20}},'full',null)).repo));await w.close()}finally{r.dispose();p.close()}}""",actor2)
            page2.evaluate("window.backupReads=[]")
            note2.locator('.note-local-storage').click()
            expect(note2.locator('.note-local-storage')).to_have_attribute('aria-busy','false')
            expect(note2.locator('.note-repository-footer button')).to_be_visible()
            for _ in range(5):
                more=note2.locator('.note-repository-footer button')
                if not more.is_visible():break
                more.click()
                page2.wait_for_function("()=>document.querySelector('.note-repository-footer button').hidden||document.querySelector('.note-local-storage').getAttribute('aria-busy')==='false'")
            expect(note2.locator('.note-repository-footer button')).not_to_be_visible()
            expect(note2.locator('.note-repository-hint')).to_contain_text('尚未全部同步')
            assert page2.evaluate("window.backupReads")==[]
            assert page2.evaluate("""async actor=>{const L=await import('/assets/mind-map-note/loading.mjs'),db=await L.openDb();try{return await L.readProject(db,actor,'denied')}finally{db.close()}}""",actor2) is None
            # Cancelling the native directory chooser preserves the existing mount.
            page2.evaluate("()=>{window.showDirectoryPicker=async()=>{throw new DOMException('cancel','AbortError')}}")
            note2.locator('.note-local-storage').click()
            expect(note2.locator('.note-local-storage')).to_have_attribute('aria-busy','false')
            expect(note2.locator('.note-local-storage')).to_contain_text('已啟用 · notes-repository')
            page2.locator('#permissionNav').evaluate('e=>e.click()')
            expect(page2.locator('#permissionHost').get_by_text('notes-repository',exact=True)).to_be_visible()
            # More than one metadata page: back up notes outside the rendered list.
            page.evaluate('''async actor=>{const L=await import('/assets/mind-map-note/loading.mjs'),db=await L.openDb();try{for(let i=0;i<22;i++)await L.createProject(db,{id:'page-'+i,key:actor+'|page-'+i,accountId:actor,name:'Page '+i,createdAt:i+1,revision:0})}finally{db.close()}}''',actor)
            bulk('增量備份','已寫入 22')
            assert json.loads(page.evaluate(READ,'page-0'))['notes'][0]['full']['records']['meta']['name']=='Page 0'
            # Restore/ZIP uses the same actual mounted directory and Note/Chat stores.
            # Use the independently imported device: unlike the original fixture room,
            # its display-only run has no protected resumable checkpoint.
            page2.locator('#notesNav').evaluate('e=>e.click()')
            note2.locator('.note-search').fill('Keep local edit')
            note2.locator('.note-card').filter(has_text='Keep local edit').click()
            cv=note2.locator('.mm-root');expect(cv).to_be_visible()
            toggle2=page2.locator('#workspaceMapToggle')
            d=note2.locator('.note-backup-dialog')
            def backup_menu():
                if toggle2.get_attribute('aria-expanded')=='true':toggle2.click()
                toggle2.click()
                cv.locator('[data-action=submit]').click()
                expect(cv.locator('.mm-side button')).to_have_count(6)
                assert cv.locator('.mm-side').evaluate("e=>e.children.length===1&&e.firstElementChild.classList.contains('mm-backup-list')&&[...e.firstElementChild.children].every(x=>x.tagName==='BUTTON')")
            write_backup="""async ([id,raw])=>{const dir=await(await navigator.storage.getDirectory()).getDirectoryHandle('notes-repository'),h=await dir.getFileHandle('cluster-note-'+id+'.cluster-notes',{create:true}),w=await h.createWritable();await w.write(raw);await w.close()}"""
            page2.evaluate(write_backup,[ids['note'],inc])
            for width in (320,1024):
                page2.set_viewport_size({'width':width,'height':700})
                for lang in range(6):
                    page2.locator('#lang').evaluate("(e,i)=>{e.value=i;e.dispatchEvent(new Event('change',{bubbles:true}))}",str(lang))
                    backup_menu()
                    assert cv.locator('.mm-side').evaluate("""e=>{const b=[...e.querySelectorAll('.mm-backup-list > button')],r=b.map(x=>x.getBoundingClientRect());return b.map(x=>x.dataset.action).join(',')==='back,full,differential,incremental,restore,zip'&&r.every(x=>Math.abs(x.height-r[0].height)<1&&Math.abs(x.left-r[0].left)<1&&Math.abs(x.right-r[0].right)<1)&&b.every(x=>x.scrollWidth<=x.clientWidth+1&&x.querySelector('svg').getBoundingClientRect().width===20)}""")
            page2.locator('#lang').evaluate("e=>{e.value='0';e.dispatchEvent(new Event('change',{bubbles:true}))}")
            # Regression for the real mobile screenshot: the submenu must not
            # distribute unused viewport height among its options. It shares
            # the primary drawer's sizing metrics and can scroll in landscape.
            def menu_metrics():
                return cv.locator('.mm-side').evaluate("""e=>{const row=e.querySelector('button'),s=getComputedStyle(row),d=getComputedStyle(e);return {height:row.getBoundingClientRect().height,drawerWidth:e.getBoundingClientRect().width,minWidth:d.minWidth,maxWidth:d.maxWidth,minHeight:s.minHeight,gap:s.gap,padding:s.padding,lineHeight:s.lineHeight,listHeight:e.querySelector('.mm-backup-list')?.getBoundingClientRect().height||0,drawerHeight:e.clientHeight,scrollHeight:e.scrollHeight}}""")
            page2.set_viewport_size({'width':390,'height':800})
            if toggle2.get_attribute('aria-expanded')=='true':toggle2.click()
            toggle2.click();primary=menu_metrics()
            cv.locator('[data-action=submit]').click();compact=menu_metrics()
            for key in ('minWidth','maxWidth','minHeight','gap','padding','lineHeight'):
                assert primary[key]==compact[key],(key,primary,compact)
            assert abs(primary['height']-compact['height'])<1,(primary,compact)
            assert compact['listHeight']<=compact['height']*6+1 and compact['listHeight']<compact['drawerHeight']*.8,compact
            page2.set_viewport_size({'width':390,'height':1100})
            tall=menu_metrics();assert abs(tall['height']-compact['height'])<1 and abs(tall['listHeight']-compact['listHeight'])<1,tall
            page2.set_viewport_size({'width':700,'height':300})
            short=menu_metrics();assert short['scrollHeight']>=short['listHeight']-1,short
            cv.locator('[data-action=zip]').scroll_into_view_if_needed();expect(cv.locator('[data-action=zip]')).to_be_visible()
            print('Compact backup submenu: primary row metrics, stable height at 800/1100px and scrollable landscape')
            page2.set_viewport_size({'width':320,'height':700})
            # Use a dark, light and contrasting user-custom palette through the existing theme.
            for color in ('#141414','#f5f5f5','#d6dadd','#d9e7ee','#dfe7d4','#e7e0ef','#f7f4e6','#efdadd','#100719','#7856b0'):
                page2.locator('#bg').evaluate("(e,c)=>{e.value=c;e.dispatchEvent(new Event('input',{bubbles:true}))}",color)
                assert cv.locator('.mm-side').evaluate("e=>{const b=e.querySelector('button');return getComputedStyle(b).color===getComputedStyle(b.querySelector('svg')).color&&getComputedStyle(b).borderTopColor===getComputedStyle(e).borderLeftColor}")
            def preview():
                backup_menu()
                cv.locator('[data-action=restore]').click()
                expect(d.get_by_role('button',name='覆蓋目前筆記')).to_be_visible()
                expect(d.locator('.note-backup-body')).to_contain_text('格式版本／版本鏈: 1 / 3')
                expect(d.locator('.note-backup-body')).to_contain_text('來源檔案修改時間')
                assert d.locator('.note-backup-body').evaluate("e=>e.scrollWidth<=e.clientWidth+1")
            snapshot="""async([actor,id])=>{const L=await import('/assets/mind-map-note/loading.mjs'),B=await import('/assets/mind-map-note/backup-data.mjs'),{openChatStore}=await import('/assets/chat/storage.mjs'),db=await L.openDb(),s=await openChatStore(actor);try{const v=await B.collectNote(db,actor,id,s);return {hash:v.hash,stamp:v.stamp,records:v.records}}finally{db.close();s.close()}}"""
            original=page2.evaluate(snapshot,[actor2,ids['note']])
            preview();d.get_by_role('button',name='取消',exact=True).click()
            assert page2.evaluate(snapshot,[actor2,ids['note']])==original
            # Corrupted source and revoked child R permission.
            page2.evaluate(write_backup,[ids['note'],'invalid JSON'])
            backup_menu();cv.locator('[data-action=restore]').click();expect(d.locator('.note-backup-status')).to_contain_text('BACKUP_INVALID')
            d.get_by_role('button',name='取消',exact=True).click()
            page2.evaluate(write_backup,[ids['note'],inc])
            child_policy="""async ([actor,id,mode])=>{const {openPermissionStorage}=await import('/assets/permission-registry/storage.mjs'),{createPermissionRegistry}=await import('/assets/permission-registry/index.mjs'),{childId}=await import('/assets/permission-registry/resource-id.mjs'),p=await openPermissionStorage(),r=createPermissionRegistry({store:p,actorId:actor});try{await r.set(childId(localStorage.getItem('cluster-o2:note-backup-mount:'+actor),'cluster-note-'+id+'.cluster-notes'),{R:mode,W:'A',X:'-',D:'-'})}finally{p.close();r.dispose()}}"""
            page2.evaluate(child_policy,[actor2,ids['note'],'-'])
            backup_menu();cv.locator('[data-action=restore]').click();expect(d.locator('.note-backup-status')).to_contain_text('BACKUP_RWXD_DENIED')
            d.get_by_role('button',name='取消',exact=True).click()
            page2.evaluate(child_policy,[actor2,ids['note'],'A'])
            preview();d.get_by_role('button',name='覆蓋目前筆記').click();page2.evaluate(write_backup,[ids['note'],final])
            d.get_by_role('button',name='確認還原').click();expect(d.locator('.note-backup-status')).to_contain_text('BACKUP_CONFLICT')
            assert page2.evaluate(snapshot,[actor2,ids['note']])==original
            d.get_by_role('button',name='取消',exact=True).click();page2.evaluate(write_backup,[ids['note'],inc])
            # Preview is bound to the local authoritative revision and source file.
            preview();d.get_by_role('button',name='覆蓋目前筆記').click()
            page2.evaluate("""async ([actor,note])=>{const L=await import('/assets/mind-map-note/loading.mjs'),G=await import('/assets/mind-map-note/graph.mjs'),db=await L.openDb();try{const g=G.createGraphStore(db,actor,note);await g.mutate((await g.info()).revision,[{op:'rename',id:'file',name:'New local after preview'}])}finally{db.close()}}""",[actor2,ids['note']])
            changed=page2.evaluate(snapshot,[actor2,ids['note']])
            d.get_by_role('button',name='確認還原').click();expect(d.locator('.note-backup-status')).to_contain_text('VERSION_CONFLICT')
            assert page2.evaluate(snapshot,[actor2,ids['note']])==changed
            d.get_by_role('button',name='取消',exact=True).click()
            # Refuse overwrite when another store owns the live chat editing lease.
            preview();d.get_by_role('button',name='覆蓋目前筆記').click()
            page2.evaluate("""async ([actor,chat])=>{const {openChatStore}=await import('/assets/chat/storage.mjs');window.heldRestoreChat=await openChatStore(actor);if(!await window.heldRestoreChat.claim(chat))throw Error('fixture lock failed')}""",[actor2,ids['chat']])
            d.get_by_role('button',name='確認還原').click();expect(d.locator('.note-backup-status')).to_contain_text('CHAT_ROOM_BUSY')
            assert page2.evaluate(snapshot,[actor2,ids['note']])==changed
            page2.evaluate("(chat)=>{window.heldRestoreChat.release(chat);window.heldRestoreChat.close();delete window.heldRestoreChat}",ids['chat'])
            d.get_by_role('button',name='取消',exact=True).click()
            # Failure during the atomic Note transaction must retain old graph
            # and room references; inject a real transaction abort.
            preview();d.get_by_role('button',name='覆蓋目前筆記').click()
            page2.evaluate("""()=>{window.restoreOriginalAdd=IDBObjectStore.prototype.add;IDBObjectStore.prototype.add=function(...args){if(this.name==='map-nodes')throw new DOMException('injected quota','QuotaExceededError');return window.restoreOriginalAdd.apply(this,args)}}""")
            d.get_by_role('button',name='確認還原').click();expect(d.locator('.note-backup-status')).to_contain_text('未確認提交')
            page2.evaluate("()=>{IDBObjectStore.prototype.add=window.restoreOriginalAdd;delete window.restoreOriginalAdd}")
            assert page2.evaluate(snapshot,[actor2,ids['note']])==changed
            d.get_by_role('button',name='取消',exact=True).click()
            # Record the local permission policy; overwrite must not import ACLs.
            policy="""async([actor,id,set])=>{const {noteResource}=await import('/assets/mind-map-note/cli.mjs'),{openPermissionStorage}=await import('/assets/permission-registry/storage.mjs'),{createPermissionRegistry}=await import('/assets/permission-registry/index.mjs'),p=await openPermissionStorage(),r=createPermissionRegistry({store:p,actorId:actor});try{if(set)await r.set(noteResource(id),{R:'Q',W:'-',X:'-',D:'-'});return await r.get(noteResource(id))}finally{r.dispose();p.close()}}"""
            before_policy=page2.evaluate(policy,[actor2,ids['note'],True])
            preview();d.get_by_role('button',name='覆蓋目前筆記').click()
            expect(d.locator('.note-backup-body')).to_contain_text('回收站')
            d.get_by_role('button',name='確認還原').click();expect(d.locator('.note-backup-status')).to_contain_text('已還原並驗證筆記')
            d.get_by_role('button',name='關閉',exact=True).click()
            restored=page2.evaluate(snapshot,[actor2,ids['note']])
            assert restored['records']['meta']['name']=='Portable note'
            def semantic(records):
                nodes={n['id']:n for k,n in records.items() if k.startswith('node:')}
                return sorted((n['type'],n['name'],n['x'],n['y']) for n in nodes.values()),sorted((nodes[e['from']]['name'],nodes[e['to']]['name']) for k,e in records.items() if k.startswith('edge:')),sorted(v['messages'][0]['text'] for k,v in records.items() if k.startswith('chat:')),sorted(v for k,v in records.items() if k.startswith('file:'))
            assert 'node:file' not in restored['records'] and any(n.get('name')=='latest.md' for k,n in restored['records'].items() if k.startswith('node:'))
            assert page2.evaluate(policy,[actor2,ids['note'],False])==before_policy
            assert page2.evaluate(READ,ids['note'])==inc
            assert page2.evaluate("""async([actor,id])=>{const {openDb}=await import('/assets/mind-map-note/loading.mjs'),{roomReferences,recycleNodesPage}=await import('/assets/mind-map-note/graph.mjs'),d=await openDb();try{return {count:await roomReferences(d,actor,id),trash:(await recycleNodesPage(d,actor)).rows.length}}finally{d.close()}}""",[actor2,ids['chat']])=={'count':1,'trash':3}
            # New-note restore must not replace the current one even with a
            # conflicting ID in the native source. The restored contents are equivalent.
            preview();d.get_by_role('button',name='還原為新筆記').click();d.get_by_role('button',name='確認還原').click()
            expect(d.locator('.note-backup-status')).to_contain_text('已還原為新筆記')
            d.get_by_role('button',name='關閉',exact=True).click()
            assert page2.evaluate(snapshot,[actor2,ids['note']])==restored
            # Download through UI and inspect the actual ZIP; no other notes included.
            backup_menu();cv.locator('[data-action=zip]').click()
            with page2.expect_download() as event:
                d.get_by_role('button',name='下載 ZIP 備份',exact=True).click()
            downloaded=event.value
            task=note2.locator('.note-backup-task');expect(task.locator('.note-backup-task-status')).to_contain_text('ZIP 已準備')
            task.get_by_role('button',name='關閉',exact=True).click()
            data=Path(downloaded.path()).read_bytes()
            import zipfile,io,base64
            with zipfile.ZipFile(io.BytesIO(data)) as f:
                assert f.namelist()==['cluster-note.cluster-notes']
                archive=json.loads(f.read('cluster-note.cluster-notes'))
                assert len(archive['notes'])==1 and archive['notes'][0]['id']==ids['note']
                assert semantic(archive['notes'][0]['full']['records'])==semantic(restored['records'])
            copyid='zip-'+archive['notes'][0]['full']['hash']
            # Existing folder importer recognizes ZIP and remaps the independent copy.
            page2.locator('#workspaceNoteBack').click()
            page2.evaluate("""async ([name,data])=>{const dir=await(await navigator.storage.getDirectory()).getDirectoryHandle('notes-repository'),h=await dir.getFileHandle(name,{create:true}),w=await h.createWritable();await w.write(Uint8Array.from(atob(data),c=>c.charCodeAt(0)));await w.close();window.showDirectoryPicker=async()=>dir}""",[downloaded.suggested_filename,base64.b64encode(data).decode()])
            def import_again():
                note2.locator('.note-local-storage').click()
                expect(note2.locator('.note-local-storage')).to_have_attribute('aria-busy','false')
                for _ in range(6):
                    more=note2.locator('.note-repository-footer button')
                    if not more.is_visible():break
                    more.click()
                    page2.wait_for_function("()=>document.querySelector('.note-repository-footer button').hidden||document.querySelector('.note-local-storage').getAttribute('aria-busy')==='false'")
            import_again()
            copied=page2.evaluate(snapshot,[actor2,copyid]);assert semantic(copied['records'])==semantic(restored['records'])
            import_again();assert page2.evaluate(snapshot,[actor2,copyid])==copied
            assert page2.evaluate(policy,[actor2,copyid,False])=={'R':'-','W':'-','X':'-','D':'-'}
            print('Restore and ZIP: actual UI, 6 languages, stale revision, writer lease, failed transaction, recycle-preserving overwrite, fresh note and ZIP roundtrip')
            # Re-select a repository while its previous scan is waiting on a
            # native read. The second mount must import, not be silently skipped
            # by the old syncing/picking flags or overwritten on late settlement.
            racectx,racepage,raceactor,racenote=device({})
            racepage.evaluate("""async()=>{
              const F=await import('/assets/mind-map-note/backup-format.mjs'),root=await navigator.storage.getDirectory();
              for(const [dirName,id] of [['notes-repository','slow'],['notes-repository-next','next']]){
                const dir=await root.getDirectoryHandle(dirName,{create:true}),h=await dir.getFileHandle('cluster-note-'+id+'.cluster-notes',{create:true}),w=await h.createWritable();
                await w.write(F.encodeRepository((await F.commitEntry(F.emptyRepository(),id,{meta:{id,name:'Mount '+id,createdAt:1}},'full',null)).repo));await w.close()
              }
              const get=FileSystemFileHandle.prototype.getFile;window.waitingOldMount=false;
              FileSystemFileHandle.prototype.getFile=function(){if(this.name==='cluster-note-slow.cluster-notes'&&!window.waitingOldMount){window.waitingOldMount=true;return new Promise(resolve=>window.releaseOldMount=()=>resolve(get.call(this)))}return get.call(this)};
            }""")
            racenote.locator('.note-local-storage').click()
            racepage.wait_for_function('()=>window.waitingOldMount')
            expect(racenote.locator('.note-local-storage')).to_have_attribute('aria-busy','true')
            racepage.evaluate("async()=>{const dir=await(await navigator.storage.getDirectory()).getDirectoryHandle('notes-repository-next');window.showDirectoryPicker=async()=>dir}")
            racenote.locator('.note-local-storage').click()
            expect(racenote.locator('.note-local-storage')).to_contain_text('notes-repository-next')
            expect(racenote.locator('.note-local-storage')).to_have_attribute('aria-busy','false')
            expect(racenote.locator('.note-card').filter(has_text='Mount next')).to_have_count(1)
            racepage.evaluate('()=>window.releaseOldMount()')
            expect(racenote.locator('.note-card').filter(has_text='Mount slow')).to_have_count(0)
            expect(racenote.locator('.note-local-storage')).to_contain_text('notes-repository-next')
            racectx.close()
            # Reload with an existing persisted mount: fault-inject an IndexedDB
            # open that never delivers an event, then a native permission probe
            # that never settles. The local list must recover without deleting
            # storage or needing the mounted directory to answer.
            reloadctx,reloadpage,reloadactor,reloadnote=device({})
            reloadnote.locator('[data-action=create-note]').click()
            reloadnote.locator('.note-dialog input').fill('Retained after reload')
            reloadnote.locator('.note-dialog button[type=submit]').click()
            expect(reloadnote.locator('.mm-root')).to_be_visible()
            reloadpage.locator('#workspaceNoteBack').click()
            mount_and_grant(reloadpage,reloadnote,reloadactor)
            reloadpage.add_init_script("""(()=>{
              const original=IDBFactory.prototype.open;window.noteOpenStalled=false;window.noteOpenBlocked=true;
              IDBFactory.prototype.open=function(name,...args){
                if(name==='cluster-o2-mind-map-note'&&window.noteOpenBlocked){window.noteOpenStalled=true;return {}}
                return original.call(this,name,...args)
              };
              const query=FileSystemDirectoryHandle.prototype.queryPermission;
              window.repoProbeStarted=false;
              FileSystemDirectoryHandle.prototype.queryPermission=function(opts){
                if(this.name==='notes-repository'){window.repoProbeStarted=true;return new Promise(()=>{})}
                return query.call(this,opts)
              };
            })()""")
            reloadpage.reload();assert reloadpage.evaluate('()=>window.noteOpenBlocked===true')
            reloadpage.locator('#notesNav').evaluate('e=>e.click()')
            reloadpage.wait_for_function('()=>window.noteOpenStalled===true')
            expect(reloadnote.locator('.note-status')).to_contain_text('載入中')
            expect(reloadnote.locator('.note-retry')).to_be_visible(timeout=20000)
            assert reloadpage.evaluate('()=>window.noteOpenStalled')
            reloadpage.evaluate('()=>window.noteOpenBlocked=false')
            reloadnote.locator('.note-retry').click()
            expect(reloadnote.locator('.note-card').filter(has_text='Retained after reload')).to_have_count(1)
            expect(reloadnote.locator('[data-action=create-note]')).to_be_enabled()
            reloadpage.wait_for_function('()=>window.repoProbeStarted')
            # Local notes are usable before the mount reports permission.
            reloadnote.locator('[data-action=create-note]').click()
            reloadnote.locator('.note-dialog input').fill('New note despite mount failure')
            reloadnote.locator('.note-dialog button[type=submit]').click()
            reloadcanvas=reloadnote.locator('.mm-root')
            expect(reloadcanvas).to_be_visible()
            reloadtoggle=reloadpage.locator('#workspaceMapToggle')
            if reloadtoggle.get_attribute('aria-expanded')!='true':reloadtoggle.click()
            reloadcanvas.locator('[data-action=create]').click()
            reloadcanvas.locator('[data-action=chat]').click()
            reloadcanvas.locator('.mm-side input').fill('Node despite mount failure')
            reloadcanvas.locator('[data-action=add]').click()
            expect(reloadcanvas.locator('.mm-node').filter(has_text='Node despite mount failure')).to_have_count(1)
            expect(reloadcanvas.locator('.mm-node').filter(has_text='Node despite mount failure')).to_have_attribute('aria-pressed','true')
            reloadcanvas.locator('[data-action=delete]').click()
            reloadcanvas.locator('[data-action=confirm]').click()
            expect(reloadcanvas.locator('.mm-node').filter(has_text='Node despite mount failure')).to_have_count(0)
            reloadpage.locator('#workspaceNoteBack').click()
            expect(reloadnote.locator('.note-card').filter(has_text='Retained after reload')).to_have_count(1)
            expect(reloadnote.locator('.note-card').filter(has_text='New note despite mount failure')).to_have_count(1)
            expect(reloadnote.locator('.note-local-storage')).to_be_enabled()
            # A stalled permission probe must settle as unavailable rather than
            # disabling the entire page or silently losing the mount.
            expect(reloadnote.locator('.note-local-storage')).to_have_attribute('aria-busy','false',timeout=20000)
            assert reloadpage.evaluate("actor=>!!localStorage.getItem('cluster-o2:note-backup-mount:'+actor)",reloadactor)
            reloadctx.close()
            print('Reload recovery: blocked IDB open, explicit retry, stalled native mount, local create/delete')
            # A real >64 MiB portable note, with both graph and Chat attachment
            # storage. No giant source JSON is injected into the application.
            bigctx,bigpage,bigactor,bignote=device({})
            bignote.locator('[data-action=create-note]').click()
            bignote.locator('.note-dialog input').fill('Large portable note')
            bignote.locator('.note-dialog button[type=submit]').click()
            bigcanvas=bignote.locator('.mm-root');expect(bigcanvas).to_be_visible()
            bigid=bigpage.evaluate("""async actor=>{
             const L=await import('/assets/mind-map-note/loading.mjs'),G=await import('/assets/mind-map-note/graph.mjs'),{openChatStore}=await import('/assets/chat/storage.mjs');
             const id=JSON.parse(sessionStorage.getItem('cluster-o2:note-position:'+actor)).activeId,db=await L.openDb(),s=await openChatStore(actor),g=G.createGraphStore(db,actor,id),size=17*1024*1024;
             try{
              for(let i=0;i<2;i++){const key='large'+i,name=key+'.bin',u=await G.prepareOwnedAttachment(new File([new Uint8Array(size).fill(30+i)],name,{type:'application/octet-stream'}),s.mindMapFileCodec(id,key));
               await g.mutate((await g.info()).revision,[{op:'create',id:key,type:'attachment',name,x:40,y:40+i*120}],()=>{},new Map([[key,u]]))}
              await g.mutate((await g.info()).revision,[{op:'create',id:'chat',type:'chat',name:'Chat',x:300,y:40}]);
              const node=(await g.read('chat')).node;await s.ensureMapRoom(node);await s.claim(node.chatId,{waitMs:1500});
              try{await s.save({id:node.chatId,_mindMap:{note:id,node:'chat'},customName:'Chat',time:'2026-12-23T00:00:00.000Z',draft:'',bound:{model:'none'},usage:[],run:null,archivedRuns:[],pending:[],favoriteFiles:[],messages:[{role:'user',format:'md',text:'Large file',time:'2026-12-23T00:00:00.000Z',files:[{name:'large.txt',type:'text/plain',size,data:'data:text/plain;base64,'+btoa('x'.repeat(size))}]}]},{keepActive:true})}finally{s.release(node.chatId)}
              return id;
             }finally{s.close();db.close()}
            }""",bigactor)
            bigpage.locator('#workspaceNoteBack').click()
            mount_and_grant(bigpage,bignote,bigactor)
            bignote.locator('.note-card').filter(has_text='Large portable note').click()
            expect(bigcanvas).to_be_visible()
            if bigpage.locator('#workspaceMapToggle').get_attribute('aria-expanded')!='true':bigpage.locator('#workspaceMapToggle').click()
            bigcanvas.locator('[data-action=submit]').click()
            bigcanvas.get_by_role('button',name='完整備份',exact=True).click()
            bigdialog=bignote.locator('.note-backup-dialog')
            bigpage.evaluate("""()=>{window.backupProgress=[];const status=document.querySelector('.note-backup-task-status');new MutationObserver(()=>{window.backupProgress.push(status.textContent)}).observe(status,{childList:true,characterData:true,subtree:true})}""")
            bigdialog.get_by_role('button',name='確認提交').click()
            expect(bigdialog).not_to_be_visible();expect(bignote.locator('.note-backup-task-status')).to_contain_text('已提交並驗證備份',timeout=120000)
            progress=bigpage.evaluate('window.backupProgress')
            assert [x for x in progress if x.startswith('處理中...(') and '—' not in x]==['處理中...(0/3)','處理中...(1/2)','處理中...(2/1)','處理中...(3/0)'],progress
            verified=bigpage.evaluate("""async id=>{
             const F=await import('/assets/mind-map-note/backup-format.mjs'),dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('notes-repository'),file=await (await dir.getFileHandle('cluster-note-'+id+'.cluster-notes')).getFile();
             const {heads}=await F.decodeRepositoryBlob(file),r=heads.get(id).records;
             return {size:file.size,counts:Object.keys(r).filter(k=>k.startsWith('file:')).length,chat:r['chat:chat'].messages[0].files[0].size}
            }""",bigid)
            assert verified['size']>64*1024*1024 and verified['counts']==2 and verified['chat']==17*1024*1024,verified
            print('Large mounted backup verified:',verified['size'],'bytes')
            bigctx.close()
            assert not errors,errors
            print('Real mounted OPFS directory: full/differential/incremental, conflicts, cross-device re-encryption, local-key preservation')
            ctx2.close();ctx.close();browser.close()
        finally:server.terminate();server.wait(timeout=10)
if __name__=='__main__':main()
