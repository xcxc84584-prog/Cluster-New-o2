"""Authenticated local Chromium acceptance for MindMap V1. No live provider claims."""
import os, subprocess, json
from pathlib import Path
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright, expect
from chat_paging_ui import SEED
ROOT=Path(__file__).resolve().parents[1]

def main():
    with TemporaryDirectory() as temp, sync_playwright() as p:
        key,cert=(str(Path(temp)/name) for name in ('key.pem','cert.pem'))
        subprocess.run(['openssl','req','-newkey','rsa:2048','-nodes','-x509','-days','1','-subj','/CN=127.0.0.1','-keyout',key,'-out',cert],check=True,capture_output=True)
        server=subprocess.Popen(['node',str(ROOT/'tests/fixtures/oauth-ui.mjs'),key,cert,'notes'],stdout=subprocess.PIPE,text=True)
        try:
            origin=server.stdout.readline().strip()
            browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            context=browser.new_context(ignore_https_errors=True,viewport={'width':1024,'height':800},has_touch=True)
            page=context.new_page();errors=[]
            page.on('pageerror',lambda e:errors.append(str(e)))
            provider_calls=[]
            def provider(route):
                body=route.request.post_data_json
                if body.get('op')=='stream':
                    provider_calls.append(body)
                    evt=json.dumps({'choices':[{'delta':{'content':'**MindMap fixture reply**'},'finish_reason':'stop'}],'usage':{'prompt_tokens':12,'completion_tokens':4}})
                    route.fulfill(status=200,content_type='text/event-stream',body='data: '+evt+'\n\ndata: [DONE]\n\n')
                else:route.fulfill(json={'output':{'used':0,'limit':100000,'modelId':'fixture-stream'}})
            page.route('**/api/v1/chat',provider)
            page.goto(origin+'/signin');page.get_by_role('link',name='Google 登入').click();page.wait_for_url(origin+'/cloud/workspace')
            actor=page.evaluate(SEED)
            page.locator('#notesNav').evaluate('e=>e.click()')
            note=page.locator('#notesWorkspace');expect(note.locator('.note-head')).to_be_visible()
            page.evaluate('''()=>{window.mapLoadObserved=false;new MutationObserver(()=>{const root=document.querySelector('.mm-root'),loader=document.querySelector('#globalLoader');if(root&&loader&&!loader.hidden&&root.style.visibility==='hidden')window.mapLoadObserved=true}).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['hidden','style']})}''')
            note.locator('[data-action=create-note]').click();note.locator('.note-dialog input').fill('Map test');note.locator('.note-dialog button[type=submit]').click()
            canvas=note.locator('.mm-root');expect(canvas).to_be_visible();assert page.evaluate('mapLoadObserved')
            toggle=page.locator('#workspaceMapToggle')
            expect(page.locator('#workspaceMapName')).to_have_text('Map test')
            expect(canvas.locator('.mm-tools')).to_have_count(0)
            expect(toggle).to_have_attribute('aria-expanded','false')
            def manager(clear=False):
                if toggle.get_attribute('aria-expanded')!='true':
                    toggle.click()
                    expect(toggle).to_have_attribute('aria-expanded','true')
                if clear and canvas.get_by_role('button',name='取消選取',exact=True).is_visible():
                    canvas.get_by_role('button',name='取消選取',exact=True).click()
            # Global toolbar only; canvas consumes the complete workspace even
            # when the compact content-sized right sidebar overlays it.
            for width in (320,390,768,1024):
                page.set_viewport_size({'width':width,'height':800})
                expect(canvas).to_be_visible()
                manager()
                assert canvas.evaluate('''e=>{const b=e.getBoundingClientRect(),p=document.querySelector('#notesWorkspace').getBoundingClientRect(),v=e.querySelector('.mm-view').getBoundingClientRect(),s=e.querySelector('.mm-side').getBoundingClientRect(),t=document.querySelector('#globalToolbarRow').getBoundingClientRect();return Math.abs(b.top-p.top)<1&&Math.abs(b.bottom-p.bottom)<1&&Math.abs(b.left-p.left)<1&&Math.abs(b.right-p.right)<1&&Math.abs(v.width-b.width)<1&&Math.abs(v.height-b.height)<1&&s.width<=Math.min(230,b.width*.68)+1&&t.top<=b.top}'''),width
                expect(canvas.locator('.mm-side')).to_be_visible()
                expect(canvas.get_by_role('button',name='縮放還原')).to_be_visible()
                toggle.click();expect(toggle).to_have_attribute('aria-expanded','false')
                expect(canvas.locator('.mm-side')).to_be_hidden()
            manager()
            expect(canvas.locator('.mm-side button')).to_have_count(5)
            expect(canvas.locator('.mm-side button').first).to_have_text('建立節點')
            expect(canvas.get_by_role('button',name='聊天室',exact=True)).to_have_count(0)
            expect(canvas.get_by_role('button',name='附件',exact=True)).to_have_count(0)
            def root_creation(label):
                canvas.get_by_role('button',name='建立節點',exact=True).click()
                expect(canvas.locator('.mm-side button')).to_have_count(3)
                canvas.get_by_role('button',name=label,exact=True).click()
            # Second-level entries and return navigation use the same icon system.
            canvas.get_by_role('button',name='建立節點',exact=True).click()
            expect(canvas.locator('.mm-side button').nth(1)).to_have_text('聊天室')
            expect(canvas.locator('.mm-side button').nth(2)).to_have_text('附件')
            assert canvas.locator('.mm-side').evaluate("""e=>[...e.querySelectorAll('button')].every(b=>{const i=b.querySelector('svg'),r=i.getBoundingClientRect();return i.getAttribute('aria-hidden')==='true'&&r.width===20&&r.height===20&&getComputedStyle(i).stroke===getComputedStyle(b).color})""")
            canvas.get_by_role('button',name='聊天室',exact=True).click()
            expect(canvas.locator('.mm-side input')).to_be_visible()
            canvas.get_by_role('button',name='返回',exact=True).click()
            expect(canvas.locator('.mm-side button')).to_have_count(3)
            canvas.get_by_role('button',name='返回',exact=True).click()
            expect(canvas.locator('.mm-side button')).to_have_count(5)
            grid=canvas.get_by_role('button',name='背景格點')
            expect(grid).to_have_attribute('aria-pressed','true')
            grid.click();expect(canvas.locator('.mm-view')).to_have_attribute('data-no-grid','')
            vr=canvas.locator('.mm-view').bounding_box()
            page.mouse.click(vr['x']+20,vr['y']+20)
            expect(toggle).to_have_attribute('aria-expanded','false')
            expect(canvas.locator('.mm-side')).to_be_hidden()
            manager();expect(grid).to_have_attribute('aria-pressed','false')
            grid.click();expect(grid).to_have_attribute('aria-pressed','true')

            for lang,label in enumerate(('節點管理','Node management','Gestion des nœuds','ノード管理','Gestionar nodos','नोड प्रबंधन')):
                page.locator('#lang').evaluate("(e,i)=>{e.value=i;e.dispatchEvent(new Event('change',{bubbles:true}))}",str(lang))
                expect(toggle).to_have_accessible_name(label)
                expect(canvas.locator('.mm-side button').first).to_have_text(('建立節點','Create node','Créer un nœud','ノード作成','Crear nodo','नोड बनाएँ')[lang])
                expect(page.locator('#workspaceMapName')).to_have_text('Map test')
                assert canvas.locator('.mm-side').evaluate('e=>e.scrollWidth<=e.clientWidth+1')
            page.locator('#lang').evaluate("e=>{e.value='0';e.dispatchEvent(new Event('change',{bubbles:true}))}")
            vr=canvas.locator('.mm-view').bounding_box()
            page.mouse.move(vr['x']+40,vr['y']+80);page.mouse.wheel(0,-180)
            page.wait_for_function(r'()=>parseFloat(document.querySelector(".mm-layer").style.transform.match(/scale\(([^)]+)/)[1])>1.2')
            canvas.get_by_role('button',name='縮放還原').click()
            page.wait_for_function('()=>document.querySelector(".mm-layer").style.transform.endsWith("scale(1)")')
            root_creation('聊天室');canvas.locator('.mm-side input').fill('Node A');canvas.get_by_role('button',name='建立節點',exact=True).click()
            expect(canvas.locator('.mm-node')).to_have_count(1)
            expect(canvas.locator('.mm-node')).to_have_text('Node A')
            # Short press opens on desktop, right click selects, and touch
            # long press selects without opening on release.
            first_node=canvas.locator('.mm-node')
            toggle.click();expect(toggle).to_have_attribute('aria-expanded','false')
            first_node.click(button='right')
            expect(first_node).to_have_attribute('aria-pressed','true')
            expect(toggle).to_have_attribute('aria-expanded','true')
            canvas.get_by_role('button',name='取消選取',exact=True).click()
            toggle.click()
            box=first_node.bounding_box();x=box['x']+20;y=box['y']+25
            page.mouse.move(x,y);page.mouse.down()
            expect(toggle).to_have_attribute('aria-expanded','true')
            page.mouse.up()
            expect(page.locator('#chatWorkspace')).to_be_hidden()
            expect(first_node).to_have_attribute('aria-pressed','true')
            canvas.get_by_role('button',name='取消選取',exact=True).click();toggle.click()
            cdp=context.new_cdp_session(page)
            cdp.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':x,'y':y,'id':1}]})
            expect(toggle).to_have_attribute('aria-expanded','true')
            cdp.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]})
            expect(page.locator('#chatWorkspace')).to_be_hidden()
            expect(first_node).to_have_attribute('aria-pressed','true')
            first_node.tap()
            chat=page.frame_locator('#chatFrame')
            expect(page.locator('#chatWorkspace')).to_be_visible(timeout=15000)
            expect(chat.locator('body')).to_have_attribute('data-ready','true')
            expect(page.locator('#workspaceMapBack')).to_be_visible()
            expect(page.locator('#workspaceHistory')).to_be_hidden();expect(page.locator('#workspaceNewChat')).to_be_hidden()
            expect(page.locator('#workspaceChatName')).to_have_value('Node A')
            blocked=chat.locator('body').evaluate('''()=>window.clusterArtifactWeb({discover:true,remote:{sessionId:crypto.randomUUID(),taskId:crypto.randomUUID()}})''')
            assert blocked['error']['code']=='MINDMAP_ARTIFACT_SCOPE_REQUIRED'
            page.locator('#workspaceChatName').fill('Node A updated');page.locator('#workspaceChatName').press('Enter')
            chat.locator('#msg').fill('Note draft')
            page.locator('#logNav').evaluate('e=>e.click()');expect(page.locator('#logPage')).to_be_visible()
            page.locator('#notesNav').evaluate('e=>e.click()');expect(page.locator('#workspaceMapBack')).to_be_visible()
            expect(chat.locator('#msg')).to_have_value('Note draft')
            # Controlled provider response exercises the same Chat sender, UUID
            # contract, streaming parser, Markdown and persistence (not a real AI call).
            chat.locator('#send').click()
            expect(chat.locator('.msgrow').last).to_contain_text('MindMap fixture reply',timeout=15000)
            assert len(provider_calls)==1 and __import__('re').fullmatch(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}',provider_calls[0]['roomId'])
            page.go_back(wait_until='commit');expect(canvas).to_be_visible();expect(canvas.locator('.mm-node')).to_have_text('Node A updated')
            # Note rooms must never appear in the ordinary history index.
            names=page.evaluate('''async actor=>{const {openChatStore}=await import('/assets/chat/storage.mjs');const s=await openChatStore(actor);try{return (await s.summaries(null,100)).map(r=>r.title)}finally{s.close()}}''',actor)
            assert 'Node A updated' not in names and 'Paging fixture' in names,names
            # Left sidebar returns to the exact ordinary room (not the node).
            page.locator('#chatNav').evaluate('e=>e.click()')
            expect(page.locator('#workspaceHistory')).to_be_visible();expect(page.locator('#workspaceChatName')).to_have_value('Paging fixture')
            page.locator('#notesNav').evaluate('e=>e.click()');expect(canvas).to_be_visible()
            # Create a second node and use the shared selection and group-move mechanism.
            manager(clear=True)
            root_creation('聊天室');canvas.locator('.mm-side input').fill('Node B');canvas.get_by_role('button',name='建立節點',exact=True).click()
            expect(canvas.locator('.mm-node')).to_have_count(2)
            a=canvas.locator('.mm-node').filter(has_text='Node A updated')
            b=canvas.locator('.mm-node').filter(has_text='Node B')
            # Selected management no longer contains an inline name or directional buttons.
            expect(canvas.locator('.mm-side input')).to_have_count(0)
            for direction in ('←','→','↑','↓'):
                expect(canvas.get_by_role('button',name=direction,exact=True)).to_have_count(0)
            canvas.get_by_role('button',name='重新命名',exact=True).click()
            rename=canvas.locator('.mm-rename-dialog')
            expect(rename).to_be_visible();expect(rename.locator('input')).to_have_value('Node B')
            rename.locator('input').fill('Discard me');rename.get_by_role('button',name='取消').click()
            expect(b).to_have_text('Node B')
            canvas.get_by_role('button',name='重新命名',exact=True).click()
            rename.locator('input').fill('Node B revised');rename.get_by_role('button',name='儲存').click()
            expect(rename).to_be_hidden()
            b=canvas.locator('.mm-node').filter(has_text='Node B revised');expect(b).to_be_visible()
            # Drag the new node away from the overlapping original.
            def drag_node(target,dx,dy=0):
                box=target.bounding_box();x=box['x']+5;y=box['y']+25
                page.mouse.move(x,y);page.mouse.down();page.mouse.move(x+dx,y+dy,steps=5);page.mouse.up()
                expect(canvas).to_have_attribute('aria-busy','false')
            start=b.evaluate('e=>parseFloat(e.style.left)')
            drag_node(b,30)
            page.wait_for_function('x=>Array.from(document.querySelectorAll(".mm-node")).find(e=>e.textContent.includes("Node B revised")).style.left===x+"px"',arg=start+30)
            manager(clear=True)
            canvas.get_by_role('button',name='多選').click()
            a.click(position={'x':5,'y':30});b.click(position={'x':10,'y':30})
            expect(canvas.locator('.mm-side h3')).to_have_text('節點管理 · 2')
            expect(canvas.get_by_role('button',name='建立子節點',exact=True)).to_have_count(0)
            vr=canvas.locator('.mm-view').bounding_box()
            page.mouse.click(vr['x']+12,vr['y']+20)
            expect(toggle).to_have_attribute('aria-expanded','true')
            expect(canvas.locator('.mm-side h3')).to_have_text('節點管理 · 2')
            page.locator('#workspaceMapName').click()
            expect(toggle).to_have_attribute('aria-expanded','true')
            expect(canvas.locator('.mm-side h3')).to_have_text('節點管理 · 2')
            before=[a.evaluate('e=>parseFloat(e.style.left)'),b.evaluate('e=>parseFloat(e.style.left)')]
            drag_node(a,30)
            page.wait_for_function('(before)=>Array.from(document.querySelectorAll(".mm-node")).map(e=>parseFloat(e.style.left)).sort((a,b)=>a-b).every((v,i)=>v===before.slice().sort((a,b)=>a-b)[i]+30)',arg=before)
            canvas.get_by_role('button',name='連線',exact=True).click()
            expect(canvas.locator('.mm-edge path')).to_have_attribute('d',__import__('re').compile('M.*L'))
            # A second local tab sees graph commits without remounting its canvas.
            peer=context.new_page();peer.goto(origin+'/cloud/workspace')
            peer.locator('#notesNav').evaluate('e=>e.click()')
            peer.locator('.note-card').filter(has_text='Map test').click()
            peer_canvas=peer.locator('.mm-root')
            expect(peer_canvas.locator('.mm-node')).to_have_count(2)
            expect(peer_canvas.locator('.mm-edge path')).to_have_attribute('d',__import__('re').compile('M.*L'))
            page.bring_to_front()
            start_x=a.evaluate('e=>parseFloat(e.style.left)')
            box=a.bounding_box();page.mouse.move(box['x']+5,box['y']+25);page.mouse.down();edge_before=canvas.locator('.mm-edge path').get_attribute('d')
            page.mouse.move(box['x']+45,box['y']+40,steps=5)
            # The SVG endpoints follow the live cards BEFORE the write commits.
            edge_during=canvas.locator('.mm-edge path').get_attribute('d')
            assert edge_during!=edge_before
            def endpoints():
                return canvas.evaluate(r'''root=>{const ns=[...root.querySelectorAll(".mm-node")].map(n=>[parseFloat(n.style.left)+92,parseFloat(n.style.top)+36]);const coords=root.querySelector(".mm-edge path").getAttribute("d").match(/-?\d+(?:\.\d+)?/g).map(Number);return coords.length===4&&ns.every(n=>[[coords[0],coords[1]],[coords[2],coords[3]]].some(p=>n.every((x,i)=>Math.abs(x-p[i])<.1)))}''')
            assert endpoints()
            page.mouse.up()
            page.wait_for_function('x=>Array.from(document.querySelectorAll(".mm-node")).find(e=>e.textContent.includes("Node A updated")).style.left===x+"px"',arg=start_x+40)
            peer.wait_for_function('x=>Math.abs(parseFloat(Array.from(document.querySelectorAll(".mm-node")).find(e=>e.textContent.includes("Node A updated")).style.left)-x)<.1',arg=start_x+40)
            peer.close()

            manager(clear=True)
            # The file chooser uploads an independent Note-owned artifact.
            root_creation('附件')
            with page.expect_file_chooser() as chooser:
                canvas.get_by_role('button',name='上傳文件',exact=True).click()
            chooser.value.set_files({'name':'owned.md','mimeType':'text/markdown','buffer':b'# Uploaded note'})
            expect(canvas.locator('.mm-node')).to_have_count(3)
            expect(canvas.locator('.mm-node .attachment-badge')).to_have_text('MD')
            expect(canvas.get_by_role('button',name='⚙ 權限')).to_have_count(0)
            selected=canvas.locator('.mm-node[aria-pressed=true]')
            expect(selected).to_have_count(1)
            expect(selected).to_have_css('border-top-width','3px')
            page.wait_for_function('()=>{const e=document.querySelector(".mm-node[aria-pressed=true]"),u=document.querySelector(".mm-node[aria-pressed=false]");return e&&u&&getComputedStyle(e).backgroundColor!==getComputedStyle(u).backgroundColor}')
            # Selection fill is subtle across standard and custom palettes,
            # not a dark/inverted card. The foreground remains legible.
            palettes=page.evaluate(r'''()=>['#f7f4e6','#ffffff','#20232b','#000000','#7856b0','#ffff00','#808080'].map(c=>{const v=ClusterPalette.derive(c).vars,r=x=>x.match(/\d+/g).map(Number),a=r(v.panel),b=r(v['map-selected']),f=r(v['map-selected-fg']),l=x=>x.map(y=>y/255).map(y=>y<=.04045?y/12.92:((y+.055)/1.055)**2.4).reduce((s,y,i)=>s+y*[.2126,.7152,.0722][i],0);return {delta:Math.max(...a.map((x,i)=>Math.abs(x-b[i]))),contrast:(Math.max(l(b),l(f))+.05)/(Math.min(l(b),l(f))+.05)}})''')
            assert all(0<r['delta']<=35 and r['contrast']>=4.5 for r in palettes),palettes
            canvas.get_by_role('button',name='開啟',exact=True).click()
            expect(chat.locator('dialog.mdv:not(.pdfv)')).to_be_visible(timeout=10000)
            expect(chat.locator('dialog.mdv:not(.pdfv)')).to_contain_text('Uploaded note')
            expect(canvas).to_be_visible()
            expect(page.locator('#notesWorkspace')).to_have_attribute('inert','')
            expect(page.locator('#workspaceMapName')).to_have_text('Map test')
            expect(page.locator('#workspaceChatName')).to_be_hidden()
            expect(chat.locator('#workspace')).to_be_hidden()
            expect(chat.locator('.footer')).to_be_hidden()
            expect(chat.locator('body')).to_have_css('background-color','rgba(0, 0, 0, 0)')
            chat.locator('#mdv-mode').click()
            expect(chat.locator('#mdv-source')).to_have_value('# Uploaded note')
            chat.locator('#mdv-source').fill('# Uploaded note\n\nEdited')
            chat.locator('#mdv-save').click()
            expect(chat.locator('#mdv-status')).to_have_text('已儲存')
            expect(chat.locator('#mdv-save')).to_be_disabled()
            chat.locator('#mdv-mode').click()
            expect(chat.locator('#mdv-document')).to_contain_text('Edited')
            page.go_back(wait_until='commit')
            expect(page.locator('#chatWorkspace')).to_be_hidden()
            expect(canvas).to_be_visible()
            expect(page.locator('#notesWorkspace')).not_to_have_attribute('inert','')
            # Actual CommandCore read of the existing encrypted Chat and
            # attachment; note-owned files must inherit only the root policy.
            cli_reads=page.evaluate('''async actor=>{
              const {openDb}=await import('/assets/mind-map-note/loading.mjs');
              const {createGraphStore}=await import('/assets/mind-map-note/graph.mjs');
              const {openPermissionStorage}=await import('/assets/permission-registry/storage.mjs');
              const {createPermissionRegistry}=await import('/assets/permission-registry/index.mjs');
              const {createMindMapApi,noteResource,attachmentResource}=await import('/assets/mind-map-note/cli.mjs');
              const {createCommandCore}=await import('/assets/command-core/index.mjs');
              const note=JSON.parse(sessionStorage.getItem('cluster-o2:note-position:'+actor)).activeId,db=await openDb(),ps=await openPermissionStorage(),registry=createPermissionRegistry({store:ps,actorId:actor});
              const p={R:'A',W:'-',X:'-',D:'-'};
              try{const g=createGraphStore(db,actor,note),rows=(await g.list()).nodes,chat=rows.find(n=>n.name==='Node A updated'),file=rows.find(n=>n.type==='attachment');
                await registry.set(noteResource(note),p);await registry.set('fixture-mount',{R:'Q',W:'A',X:'-',D:'-'});
                const core=createCommandCore({actorId:actor,storage:localStorage,engine:{execute(){throw Error('wrong engine')}},approve:async()=> 'once',audit:()=>true,mindMapApi:createMindMapApi({actorId:actor,registry})});
                try{
                 const result=await core.execute('MindMap chat read --note '+note+' --id '+chat.id);
                 if(result.status!=='SUCCESS'||!result.result.messages.some(m=>m.text.includes('MindMap fixture reply')))throw Error(JSON.stringify(result));
                 const command='MindMap attachment read --note '+note+' --id '+file.id;
                 await registry.set(noteResource(note),{R:'-',W:'-',X:'-',D:'-'});
                 const denied=await core.execute(command);if(denied.error!=='RWXD_DENIED')throw Error(JSON.stringify(denied));
                 if(!file.ownedFile||file.fileVersion!==2||file.ref||file.chatId)throw Error('Upload must not reference a chat');
                 // A stale pre-upgrade node grant must not bypass the root.
                 await registry.set('mindmap-file:'+JSON.stringify(['upload',note,file.id]),p);
                 const stillDenied=await core.execute(command);if(stillDenied.error!=='RWXD_DENIED')throw Error(JSON.stringify(stillDenied));
                 await registry.set(noteResource(note),p);
                 const inherited=await core.execute('MindMap permission get --note '+note+' --id '+file.id);
                 if(inherited.status!=='SUCCESS'||inherited.result.policy!=='08')throw Error(JSON.stringify(inherited));
                 const allowed=await core.execute(command+' --offset 0 --length 5');if(allowed.status!=='SUCCESS'||atob(allowed.result.data)!=='# Upl'||allowed.result.next!==5)throw Error(JSON.stringify(allowed));
                 const encrypted=await new Promise((ok,no)=>{const q=db.transaction('map-file-data').objectStore('map-file-data').get([actor,note,file.id,0]);q.onsuccess=()=>ok(q.result);q.onerror=()=>no(q.error)});
                 if(!encrypted?.iv||!(encrypted.data instanceof ArrayBuffer)||new TextDecoder().decode(encrypted.data).includes('Uploaded note'))throw Error('Unencrypted file');
                 return true;
                }finally{core.dispose()}
              }finally{registry.dispose();ps.close();db.close()}
            }''',actor)
            assert cli_reads
            # Native download uses the uploaded file, not any Chat record.
            with page.expect_download() as dl:
                canvas.get_by_role('button',name='下載',exact=True).click()
            assert dl.value.suggested_filename=='owned.md' and Path(dl.value.path()).read_bytes()==b'# Uploaded note\n\nEdited'
            # Soft delete preserves the uploaded bytes in recycle; Chat originals stay intact.
            canvas.get_by_role('button',name='刪除',exact=True).click()
            canvas.get_by_role('button',name='確認刪除選取節點？',exact=True).click()
            expect(canvas.locator('.mm-node')).to_have_count(2)
            has_file=page.evaluate('''async actor=>{const {openChatStore}=await import('/assets/chat/storage.mjs');const s=await openChatStore(actor);try{let cursor;do{const p=await s.page('paging-fixture',cursor,20,false);for(const m of p.messages)for(const f of m.files)if(f.name==='old note.md')return (await s.file('paging-fixture',f)).data.includes(btoa('# Saved note'));cursor=p.older}while(cursor!==null);return false}finally{s.close()}}''',actor)
            assert has_file
            # Node-owned data survives soft delete and restore, and only a
            # permanent recycle purge removes its own ciphertext.
            final_revision=page.evaluate('''async actor=>{
              const L=await import('/assets/mind-map-note/loading.mjs'),G=await import('/assets/mind-map-note/graph.mjs');
              const {openChatStore}=await import('/assets/chat/storage.mjs');
              const db=await L.openDb(),store=await openChatStore(actor),note=JSON.parse(sessionStorage.getItem('cluster-o2:note-position:'+actor)).activeId;
              try{
                const trashed=(await G.recycleNodesPage(db,actor)).rows.find(n=>n.note===note&&n.ownedFile),g=G.createGraphStore(db,actor,note);
                if(!trashed)throw Error('missing uploaded node in trash');
                const count=()=>new Promise((ok,no)=>{const r=db.transaction('map-file-data').objectStore('map-file-data').count(IDBKeyRange.bound([actor,note,trashed.id],[actor,note,trashed.id,[]],true,true));r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
                if(await count()!==1)throw Error('soft deletion removed data');
                await g.restoreTrash((await g.info()).revision,trashed.id,trashed.deletedAt);
                const restored=await g.ownedChunks(trashed.id,store.mindMapFileCodec(note,trashed.id,trashed.fileVersion));
                if(await new Blob(restored.parts).text()!=='# Uploaded note\\n\\nEdited')throw Error('restore content mismatch');
                await g.mutate((await g.info()).revision,[{op:'delete',id:trashed.id}]);
                const entry=(await G.recycleNodesPage(db,actor)).rows.find(n=>n.id===trashed.id);
                await g.purgeTrash((await g.info()).revision,entry.id,entry.deletedAt);
                if(await count()!==0)throw Error('purged ciphertext remains');
                const revision=(await g.info()).revision,c=new BroadcastChannel('cluster-o2:mindmap:'+JSON.stringify([actor,note]));c.postMessage({revision});c.close();return revision;
              }finally{db.close();store.close()}
            }''',actor)
            expect(canvas).to_have_attribute('data-revision',str(final_revision))
            # Multi-file upload uses the actual shared Chat group presentation and dialog.
            manager(clear=True)
            root_creation('附件')
            canvas.locator('.mm-side input:not([type=file])').fill('My files')
            with page.expect_file_chooser() as chooser:
                canvas.get_by_role('button',name='上傳文件',exact=True).click()
            chooser.value.set_files([{'name':'alpha.md','mimeType':'text/markdown','buffer':b'# Alpha'}, {'name':'beta.md','mimeType':'text/markdown','buffer':b'# Beta'}])
            group=canvas.locator('.mm-attachment-group');expect(group).to_be_visible()
            expect(group.locator('strong')).to_have_text('My files');expect(group.locator('small')).to_contain_text('2 個檔案')
            expect(group.locator('.attachment-stack svg')).to_be_visible();expect(group.locator('.attachment-arrow svg')).to_be_visible()
            group_cli=page.evaluate('''async actor=>{
              const L=await import('/assets/mind-map-note/loading.mjs'),G=await import('/assets/mind-map-note/graph.mjs');
              const {openPermissionStorage}=await import('/assets/permission-registry/storage.mjs'),{createPermissionRegistry}=await import('/assets/permission-registry/index.mjs'),{createMindMapApi,attachmentResource,noteResource}=await import('/assets/mind-map-note/cli.mjs'),{createCommandCore}=await import('/assets/command-core/index.mjs');
              const note=JSON.parse(sessionStorage.getItem('cluster-o2:note-position:'+actor)).activeId,db=await L.openDb(),ps=await openPermissionStorage(),registry=createPermissionRegistry({store:ps,actorId:actor});
              let resourceQueries=0;const g=G.createGraphStore(db,actor,note),node=(await g.list()).nodes.find(n=>n.files?.length===2),core=createCommandCore({actorId:actor,storage:localStorage,engine:{execute(){throw Error('wrong engine')}},approve:async d=>{if(d.kind==='resource')resourceQueries++;return 'once'},audit:()=>true,mindMapApi:createMindMapApi({actorId:actor,registry})});
              try{
               if(node.ref||node.chatId||node.files[0].id===node.files[1].id)throw Error('invalid group identity');
               const cmd='MindMap attachment read --note '+note+' --id '+node.id+' --file '+node.files[1].id;
               await registry.set(noteResource(note),{R:'-',W:'-',X:'-',D:'-'});
               const denied=await core.execute(cmd);if(denied.error!=='RWXD_DENIED')throw Error(JSON.stringify(denied));
               const p={R:'A',W:'-',X:'-',D:'-'};await registry.set(noteResource(note),p);
               const got=await core.execute(cmd+' --offset 2 --length 4');if(got.status!=='SUCCESS'||atob(got.result.data)!=='Beta')throw Error(JSON.stringify(got));
               await registry.set(noteResource(note),{...p,R:'Q'});
               const queried=await core.execute(cmd+' --offset 2 --length 4');if(queried.status!=='SUCCESS'||resourceQueries!==1)throw Error('Expected a single note approval: '+JSON.stringify(queried)+' / '+resourceQueries);
               await registry.set(noteResource(note),p);
               return true;
              }finally{core.dispose();registry.dispose();ps.close();db.close()}
            }''',actor)
            assert group_cli
            # The chevron opens the same collection directly; selecting the node
            # and opening it from the drawer remains available.
            if toggle.get_attribute('aria-expanded')=='true':
                toggle.click();expect(toggle).to_have_attribute('aria-expanded','false')
            group.locator('.attachment-arrow').click()
            collection=chat.locator('.attachment-dialog:modal')
            expect(collection.locator('.attachment-title')).to_have_text('My files')
            expect(canvas).to_be_visible()
            expect(chat.locator('#workspace')).to_be_hidden()
            expect(page.locator('#workspaceMapName')).to_have_text('Map test')
            expect(collection.locator('.attachment-list .attachment-row')).to_have_count(2)
            collection.get_by_text('beta.md',exact=True).click()
            expect(chat.locator('#mdv-document')).to_contain_text('Beta')
            chat.locator('#mdv-mode').click()
            chat.locator('#mdv-source').fill('# Beta modified')
            chat.locator('#mdv-save').click()
            expect(chat.locator('#mdv-status')).to_have_text('已儲存')
            chat.locator('#mdv-close').click();expect(collection).to_be_visible()
            collection.get_by_role('button',name='關閉').click()
            expect(page.locator('#chatWorkspace')).to_be_hidden()
            # Verify compositor output, not merely computed transparent CSS.
            # A known non-white palette must be visible through the desktop frame.
            import base64
            original_palette=page.locator('#bg').input_value()
            for width,color in ((1440,'#f7f4e6'),(1280,'#26252e')):
                page.set_viewport_size({'width':width,'height':900})
                page.locator('#bg').evaluate("(e,c)=>{e.value=c;e.dispatchEvent(new Event('input',{bubbles:true}))}",color)
                expect(canvas).to_be_visible()
                page.wait_for_function("c=>getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()===c",arg=page.evaluate("c=>ClusterPalette.derive(c).vars.bg",color))
                group.click()
                expect(collection).to_be_visible()
                expect(chat.locator('html')).to_have_css('color-scheme','dark' if color=='#26252e' else 'light')
                page.wait_for_timeout(250)
                screenshot=base64.b64encode(page.screenshot()).decode('ascii')
                # Far outside the centered collection, the actual canvas
                # remains visible (the existing scrim may blur its grid).
                pixel=page.evaluate('''async data=>{const image=await createImageBitmap(new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:'image/png'})),canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);image.close();return [...ctx.getImageData(20,850,1,1).data].slice(0,3)}''',screenshot)
                expected=tuple(int(color[i:i+2],16) for i in (1,3,5))
                assert max(abs(a-b) for a,b in zip(pixel,expected))<30,(width,color,pixel)
                collection.get_by_role('button',name='關閉').click()
                expect(page.locator('#chatWorkspace')).to_be_hidden()
            page.locator('#bg').evaluate("(e,c)=>{e.value=c;e.dispatchEvent(new Event('input',{bubbles:true}))}",original_palette)
            page.set_viewport_size({'width':1024,'height':800})

            expect(canvas).to_be_visible()
            manager()
            with page.expect_download() as dl:
                canvas.get_by_role('button',name='下載',exact=True).click()
            import zipfile
            assert dl.value.suggested_filename=='My files.zip'
            with zipfile.ZipFile(dl.value.path()) as z:
                assert z.read('alpha.md')==b'# Alpha' and z.read('beta.md')==b'# Beta modified'
            canvas.get_by_role('button',name='刪除',exact=True).click()
            canvas.get_by_role('button',name='確認刪除選取節點？',exact=True).click()
            expect(canvas.locator('.mm-node')).to_have_count(2)
            # The same existing image and PDF viewers accept direct uploads.
            import base64
            from pdf_viewer_ui import fixture_pdf
            png=base64.b64decode(page.evaluate('''()=>{const c=document.createElement('canvas');c.width=c.height=32;c.getContext('2d').fillRect(0,0,32,32);return c.toDataURL().split(',')[1]}'''))
            for filename,mime,content,selector in (
              ('owned.png','image/png',png,'.civ-image img[data-ready]'),
              ('owned.pdf','application/pdf',fixture_pdf(),'.pdfv-sheet canvas')):
                manager(clear=True)
                root_creation('附件')
                with page.expect_file_chooser() as chooser:
                    canvas.get_by_role('button',name='上傳文件',exact=True).click()
                chooser.value.set_files({'name':filename,'mimeType':mime,'buffer':content})
                expect(canvas.locator('.mm-node')).to_have_count(3)
                canvas.get_by_role('button',name='開啟',exact=True).click()
                expect(chat.locator(selector).first).to_be_visible(timeout=15000)
                expect(canvas).to_be_visible()
                expect(chat.locator('#workspace')).to_be_hidden()
                page.go_back(wait_until='commit')
                expect(page.locator('#chatWorkspace')).to_be_hidden()
                expect(canvas).to_be_visible()
                with page.expect_download() as dl:
                    canvas.get_by_role('button',name='下載',exact=True).click()
                assert dl.value.suggested_filename==filename and Path(dl.value.path()).read_bytes()==content
                canvas.get_by_role('button',name='刪除',exact=True).click()
                canvas.get_by_role('button',name='確認刪除選取節點？',exact=True).click()
                expect(canvas.locator('.mm-node')).to_have_count(2)
            # Batch delete from the right manager, with explicit confirmation.
            manager(clear=True)
            canvas.get_by_role('button',name='多選').click()
            a=canvas.locator('.mm-node').filter(has_text='Node A updated')
            b=canvas.locator('.mm-node').filter(has_text='Node B revised')
            a.click(position={'x':5,'y':25});b.click(position={'x':170,'y':35})
            expect(canvas.locator('.mm-side h3')).to_have_text('節點管理 · 2')
            canvas.get_by_role('button',name='刪除',exact=True).click()
            canvas.get_by_role('button',name='確認刪除選取節點？',exact=True).click()
            expect(canvas.locator('.mm-node')).to_have_count(0)
            # Child management uses meaningful, equal-size SVGs, with no
            # Unicode glyphs in accessible labels. Both child types use the
            # existing creation flow and commit a directed edge atomically.
            manager(clear=True)
            root_creation('聊天室')
            canvas.locator('.mm-side input:not([type=file])').fill('Child parent')
            canvas.get_by_role('button',name='建立節點',exact=True).click()
            parent=canvas.locator('.mm-node').filter(has_text='Child parent')
            expect(parent).to_be_visible()
            expect(canvas.locator('.mm-side button').first).to_have_text('建立子節點')
            def assert_icons():
                assert canvas.locator('.mm-side').evaluate("""e=>{const buttons=[...e.querySelectorAll('button')],paths=buttons.map(b=>b.querySelector('svg path')?.getAttribute('d'));return buttons.length>0&&new Set(paths).size===buttons.length&&paths.every(Boolean)&&buttons.every(b=>{const i=b.querySelector('svg'),t=b.querySelector('.mm-action-label'),r=i.getBoundingClientRect(),q=t.getBoundingClientRect();return i.getAttribute('aria-hidden')==='true'&&r.width===20&&r.height===20&&q.left>=r.right&&getComputedStyle(i).stroke===getComputedStyle(b).color})}""")
            assert_icons()
            for width in (320,390,768,1280):
                page.set_viewport_size({'width':width,'height':800})
                for lang,label in enumerate(('建立子節點','Create child node','Créer un nœud enfant','子ノード作成','Crear nodo hijo','चाइल्ड नोड बनाएँ')):
                    page.locator('#lang').evaluate("(e,i)=>{e.value=i;e.dispatchEvent(new Event('change',{bubbles:true}))}",str(lang))
                    expect(canvas.locator('.mm-side button').first).to_have_text(label)
                    assert_icons()
                    assert canvas.locator('.mm-side').evaluate('e=>e.scrollWidth<=e.clientWidth+1')
            page.locator('#lang').evaluate("e=>{e.value='0';e.dispatchEvent(new Event('change',{bubbles:true}))}")
            page.set_viewport_size({'width':1024,'height':800})
            canvas.get_by_role('button',name='建立子節點',exact=True).click()
            expect(canvas.locator('.mm-side button')).to_have_count(3)
            expect(canvas.locator('.mm-side button').nth(1)).to_have_text('聊天節點')
            expect(canvas.locator('.mm-side button').nth(2)).to_have_text('附件節點')
            assert_icons()
            canvas.get_by_role('button',name='返回',exact=True).click()
            expect(canvas.locator('.mm-side button').first).to_have_text('建立子節點')
            canvas.get_by_role('button',name='建立子節點',exact=True).click()
            canvas.get_by_role('button',name='聊天節點',exact=True).click()
            canvas.locator('.mm-side input').fill('Child chat')
            canvas.get_by_role('button',name='建立節點',exact=True).click()
            child=canvas.locator('.mm-node').filter(has_text='Child chat')
            expect(child).to_be_visible()
            expect(canvas.locator('.mm-edge path')).to_have_attribute('d',__import__('re').compile('M.*L'))
            # Creating another child of the original parent does not replace
            # the first relation or create an unrelated root.
            toggle.click()
            parent.click(button='right')
            canvas.get_by_role('button',name='建立子節點',exact=True).click()
            canvas.get_by_role('button',name='附件節點',exact=True).click()
            with page.expect_file_chooser() as chooser:
                canvas.get_by_role('button',name='上傳文件',exact=True).click()
            chooser.value.set_files({'name':'child.md','mimeType':'text/markdown','buffer':b'# Child attachment'})
            attachment=canvas.locator('.mm-node').filter(has_text='child.md')
            expect(attachment).to_be_visible()
            expect(canvas.locator('.mm-edge path')).to_have_attribute('d',__import__('re').compile('M.*L.*M.*L'))
            assert_icons()
            # Inspect persisted relations, encrypted upload bytes and stable
            # chat identity rather than merely checking the painted edge.
            child_graph=page.evaluate("""async actor=>{
              const L=await import('/assets/mind-map-note/loading.mjs'),G=await import('/assets/mind-map-note/graph.mjs'),{openChatStore}=await import('/assets/chat/storage.mjs');
              const db=await L.openDb(),store=await openChatStore(actor),note=JSON.parse(sessionStorage.getItem('cluster-o2:note-position:'+actor)).activeId;
              try{const g=G.createGraphStore(db,actor,note),nodes=(await g.list()).nodes,p=nodes.find(n=>n.name==='Child parent'),c=nodes.find(n=>n.name==='Child chat'),a=nodes.find(n=>n.name==='child.md'),edges=(await g.relations({id:p.id})).edges;
                const bytes=await g.ownedChunks(a.id,store.mindMapFileCodec(note,a.id,a.fileVersion));
                return {count:nodes.length,linked:edges.length===2&&edges.every(e=>e.from===p.id)&&edges.some(e=>e.to===c.id)&&edges.some(e=>e.to===a.id),independent:!!c.chatId&&c.chatId!==p.chatId,content:await new Blob(bytes.parts).text(),positions:new Set([p,c,a].map(n=>n.x+','+n.y)).size};
              }finally{db.close();store.close()}
            }""",actor)
            assert child_graph=={'count':3,'linked':True,'independent':True,'content':'# Child attachment','positions':3},child_graph
            # A stale parent revision fails closed, without leaving an orphan.
            toggle.click();parent.click(button='right')
            canvas.get_by_role('button',name='建立子節點',exact=True).click()
            canvas.get_by_role('button',name='聊天節點',exact=True).click()
            canvas.locator('.mm-side input').fill('Stale child')
            page.evaluate("""async actor=>{const L=await import('/assets/mind-map-note/loading.mjs'),G=await import('/assets/mind-map-note/graph.mjs'),db=await L.openDb(),note=JSON.parse(sessionStorage.getItem('cluster-o2:note-position:'+actor)).activeId;try{const g=G.createGraphStore(db,actor,note),p=(await g.list()).nodes.find(n=>n.name==='Child parent');await g.mutate((await g.info()).revision,[{op:'move',id:p.id,x:p.x+1,y:p.y}])}finally{db.close()}}""",actor)
            canvas.get_by_role('button',name='建立節點',exact=True).click()
            expect(canvas.locator('.mm-status')).to_have_text('資料已變更，請重試')
            expect(canvas.locator('.mm-node').filter(has_text='Stale child')).to_have_count(0)
            expect(canvas).to_have_attribute('data-total-nodes','3')
            # Verified browser storage, actor isolation, transaction rollback,
            # separate graph edges, indexed viewport and bounded exact CLI.
            result=page.evaluate('''async actor=>{
              const {openDb,createProject}=await import('/assets/mind-map-note/loading.mjs');
              const {createGraphStore}=await import('/assets/mind-map-note/graph.mjs');
              const {openPermissionStorage}=await import('/assets/permission-registry/storage.mjs');
              const {createPermissionRegistry}=await import('/assets/permission-registry/index.mjs');
              const {createMindMapApi,noteResource}=await import('/assets/mind-map-note/cli.mjs');
              const {createCommandCore}=await import('/assets/command-core/index.mjs');
              const db=await openDb();const ps=await openPermissionStorage();const registry=createPermissionRegistry({store:ps,actorId:actor});
              const policy={R:'A',W:'A',X:'-',D:'A'},out={scale:[]};const ids=[];
              try{
                for(const count of [100,1000,10000]){
                  const note='stress-'+count;ids.push(note);
                  await createProject(db,{key:actor+'|'+note,accountId:actor,id:note,name:'Stress '+count,createdAt:Date.now(),revision:0});
                  const g=createGraphStore(db,actor,note);let rev=0;const start=performance.now();
                  for(let j=0;j<count;j+=100){
                    const r=await g.mutate(rev,Array.from({length:Math.min(100,count-j)},(_,i)=>{const n=j+i;return {op:'create',id:'n'+String(n).padStart(5,'0'),type:'chat',name:'Node '+n,x:(n%100)*300,y:Math.floor(n/100)*300}}));rev=r.revision;
                  }
                  const loadStart=performance.now();const v=await g.viewport({left:0,top:0,right:1000,bottom:750});
                  const firstMs=performance.now()-loadStart;
                  const moveStart=performance.now();const first=v.nodes.slice(0,4);
                  const changed=await g.mutate(rev,first.map(n=>({op:'move',id:n.id,x:n.x+5,y:n.y+5})));rev=changed.revision;
                  const zoomStart=performance.now();const zoom=await g.viewport({left:0,top:0,right:400,bottom:400});
                  out.scale.push({count,seedMs:Math.round(loadStart-start),firstMs:Math.round(firstMs),visible:v.nodes.length,moveMs:Math.round(performance.now()-moveStart),zoomMs:Math.round(performance.now()-zoomStart),zoomVisible:zoom.nodes.length,heapBytes:performance.memory?.usedJSHeapSize??null});
                  if(v.nodes.length>24||v.nodes.length===0||v.count!==count)throw Error('viewport failed');
                  const connect=await g.mutate(rev,[{op:'connect',id:'n00000',to:'n00001'}]);
                  let conflict=false;try{await g.mutate(rev,[{op:'rename',id:'n00000',name:'stale'}])}catch(e){conflict=e.code==='VERSION_CONFLICT'}if(!conflict)throw Error('stale write');
                  let rollback=false;try{await g.mutate(connect.revision,[{op:'rename',id:'n00000',name:'bad'},{op:'move',id:'missing',x:0,y:0}])}catch{rollback=(await g.read('n00000')).node.name==='Node 0'}if(!rollback)throw Error('partial write');
                  let isolated=false;try{await createGraphStore(db,'other actor',note).info()}catch(e){isolated=e.code==='NOTE_NOT_FOUND'}if(!isolated)throw Error('isolation');
                }
                const api=createMindMapApi({actorId:actor,registry}),core=createCommandCore({actorId:actor,storage:localStorage,engine:{execute(){throw Error('wrong engine')}},approve:async()=> 'once',audit:()=>true,mindMapApi:api});
                const note=ids[0];
                const denied=await core.execute('MindMap info --note '+note);
                if(denied.error!=='RWXD_DENIED')throw Error(JSON.stringify(denied));
                await registry.set(noteResource(note),policy);
                const info=await core.execute('MindMap info --note '+note);
                if(info.status!=='SUCCESS'||info.result.count!==100)throw Error(JSON.stringify(info));
                const tree=await core.execute('MindMap tree read --note '+note+' --limit 10');if(tree.result.nodes.length!==10||!tree.result.next)throw Error('cursor');
                const mutate=await core.execute('MindMap node move --note '+note+' --id n00000 --if-version '+info.result.revision+' --x 10 --y 20');
                if(mutate.status!=='SUCCESS')throw Error(JSON.stringify(mutate));
                const again=await core.execute('MindMap node move --note '+note+' --id n00000 --if-version '+info.result.revision+' --x 30 --y 40');
                if(again.error!=='VERSION_CONFLICT')throw Error(JSON.stringify(again));
                const noElevate=await core.execute('MindMap permission set --note '+note+' --policy 0F --confirm yes');
                if(noElevate.error!=='MINDMAP_OWNER_ONLY')throw Error(JSON.stringify(noElevate));
                core.dispose();out.cli=true;return out;
              }finally{registry.dispose();ps.close();db.close()}
            }''', actor)
            print(json.dumps(result),flush=True)
            page.locator('#workspaceNoteBack').click()
            page.locator('#logNav').evaluate('e=>e.click()')
            page.locator('#notesNav').evaluate('e=>e.click()')
            import time
            rendering=[]
            for count in (100,1000,10000):
                note.locator('.note-search').fill('Stress '+str(count))
                row=note.locator('.note-card').filter(has=page.get_by_text('Stress '+str(count),exact=True))
                expect(row).to_be_visible(timeout=10000)
                start=time.monotonic();row.click()
                expect(canvas).to_have_attribute('data-total-nodes',str(count),timeout=10000)
                expect(page.locator('#globalLoader')).to_be_hidden()
                visible=canvas.locator('.mm-node').count()
                first=round((time.monotonic()-start)*1000)
                start=time.monotonic();vr=canvas.locator('.mm-view').bounding_box();page.mouse.move(vr['x']+40,vr['y']+80);page.mouse.wheel(0,-180)
                page.wait_for_function(r'()=>parseFloat(document.querySelector(".mm-layer").style.transform.match(/scale\(([^)]+)/)[1])>1.2')
                zoom=round((time.monotonic()-start)*1000)
                target=canvas.locator('.mm-node').first
                box=target.bounding_box();x=box['x']+box['width']/2;y=box['y']+box['height']/2
                start=time.monotonic();page.mouse.move(x,y);page.mouse.down();page.mouse.move(x+24,y+12,steps=4);page.mouse.up()
                drag_ms=round((time.monotonic()-start)*1000)
                expect(canvas).to_have_attribute('aria-busy','false')
                if count==100:
                    # A browser touch simulation checks pinch anchoring; it is not physical-device evidence.
                    view=canvas.locator('.mm-view').bounding_box()
                    cdp=context.new_cdp_session(page);x=view['x']+40;y=view['y']+80
                    cdp.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':x,'y':y,'id':1},{'x':x+40,'y':y,'id':2}]})
                    for delta in (6,12,18):
                        cdp.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':x-delta,'y':y,'id':1},{'x':x+40+delta,'y':y,'id':2}]})
                    cdp.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]})
                    page.wait_for_function(r'()=>parseFloat(document.querySelector(".mm-layer").style.transform.match(/scale\(([^)]+)/)[1])>1.2')
                rendering.append({'count':count,'domNodes':visible,'initialUiMs':first,'zoomInputToTransformMs':zoom,'dragInputMs':drag_ms,'heapBytes':page.evaluate('performance.memory?.usedJSHeapSize??null')})
                assert 0<visible<=240
                page.locator('#workspaceNoteBack').click();expect(note.locator('.note-head')).to_be_visible()
            note.locator('.note-search').fill('')
            note.locator('.note-head-actions button').filter(has_text='權限統一').click()
            editor=page.locator('dialog.pp-note-editor')
            expect(editor).to_be_visible()
            expect(editor.locator('.pp-cards button')).to_have_count(4)
            editor.locator('.pp-cards button').nth(0).click()
            editor.get_by_role('button',name='存儲').click()
            expect(editor).to_have_count(0)
            saved_policy=page.evaluate('''async actor=>{const {openPermissionStorage}=await import('/assets/permission-registry/storage.mjs');const s=await openPermissionStorage();try{return await s.get(JSON.stringify([actor,'fixture-mount']))}finally{s.close()}}''',actor)
            assert saved_policy=={'R':'Q','W':'A','X':'-','D':'-'}
            page.locator('#wpsNav').evaluate('e=>e.click()')
            search=page.locator('#wpsHost input[data-id=search]')
            expect(search).to_be_visible(timeout=10000)
            search.fill('MindMap')
            expect(page.locator('#wpsHost [data-command="MindMap"]')).to_be_visible()
            expect(page.locator('#wpsHost [data-command="MindMap node create"]')).to_be_visible()
            print(json.dumps({'rendering':rendering}),flush=True)
            assert not errors,errors
            browser.close()
        finally:server.terminate();server.wait(timeout=10)
if __name__=='__main__': main()
