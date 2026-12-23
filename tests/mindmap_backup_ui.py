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
                expect(canvas.locator('.mm-side button')).to_have_count(4)
                canvas.get_by_role('button',name=mode,exact=True).click()
                d=note.locator('.note-backup-dialog');d.get_by_role('button',name='確認提交').click()
                expect(d.locator('.note-backup-status')).to_contain_text(expected)
                d.get_by_role('button',name='關閉' if expected=='已提交並驗證備份' else '取消').click()
                # Toggling resets second-level menu to the original initial menu.
                if toggle.get_attribute('aria-expanded')=='true':toggle.click()
                return page.evaluate(READ,ids["note"])
            open_menu();expect(canvas.locator('[data-action=submit]')).to_contain_text('未同步')
            full=commit('完整備份')
            page.evaluate('''()=>{window.backupWrites=[];const original=FileSystemFileHandle.prototype.createWritable;FileSystemFileHandle.prototype.createWritable=function(...args){window.backupWrites.push(this.name);return original.apply(this,args)}}''')
            assert commit('完整備份')==full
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
            rename_node('latest.md');inc=commit('增量備份')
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
                d.get_by_role('button',name='確認提交').click()
                expect(d.locator('.note-backup-status')).to_contain_text(expected)
                d.get_by_role('button',name='關閉',exact=True).click()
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
                page2.wait_for_function("()=>document.querySelector('.note-repository-footer button').hidden||!document.querySelector('.note-repository-footer button').disabled")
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
                page2.wait_for_function("()=>document.querySelector('.note-repository-footer button').hidden||!document.querySelector('.note-repository-footer button').disabled")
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
            assert not errors,errors
            print('Real mounted OPFS directory: full/differential/incremental, conflicts, cross-device re-encryption, local-key preservation')
            ctx2.close();ctx.close();browser.close()
        finally:server.terminate();server.wait(timeout=10)
if __name__=='__main__':main()
