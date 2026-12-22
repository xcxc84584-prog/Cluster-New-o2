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
            note.locator('[data-action=create-note]').click();note.locator('.note-dialog input').fill('Map test');note.locator('.note-dialog button[type=submit]').click()
            canvas=note.locator('.mm-root');expect(canvas).to_be_visible()
            canvas.get_by_role('button',name='＋ 聊天室').click();canvas.locator('.mm-side input').fill('Node A');canvas.get_by_role('button',name='＋ 建立節點').click()
            expect(canvas.locator('.mm-node')).to_have_count(1)
            expect(canvas.locator('.mm-node')).to_have_text('Node A')
            canvas.get_by_role('button',name='↗ 開啟').click()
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
            canvas.get_by_role('button',name='＋ 聊天室').click();canvas.locator('.mm-side input').fill('Node B');canvas.get_by_role('button',name='＋ 建立節點').click()
            expect(canvas.locator('.mm-node')).to_have_count(2)
            canvas.get_by_role('button',name='移動 →').click()
            # Actual pointer multi-selection, batch move and edge creation.
            canvas.get_by_role('button',name='多選').click()
            a=canvas.locator('.mm-node').filter(has_text='Node A updated')
            b=canvas.locator('.mm-node').filter(has_text='Node B')
            a.click(position={'x':5,'y':30})
            expect(canvas.locator('.mm-side h3')).to_have_text('節點管理 · 2')
            before=[a.evaluate('e=>parseFloat(e.style.left)'),b.evaluate('e=>parseFloat(e.style.left)')]
            canvas.get_by_role('button',name='移動 →').click()
            page.wait_for_function('(before)=>Array.from(document.querySelectorAll(".mm-node")).map(e=>parseFloat(e.style.left)).sort((a,b)=>a-b).every((v,i)=>v===before.slice().sort((a,b)=>a-b)[i]+30)',arg=before)
            canvas.get_by_role('button',name='↔ 連線').click()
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
            box=a.bounding_box();page.mouse.move(box['x']+5,box['y']+25);page.mouse.down();page.mouse.move(box['x']+45,box['y']+40,steps=5);page.mouse.up()
            page.wait_for_function('x=>Array.from(document.querySelectorAll(".mm-node")).find(e=>e.textContent.includes("Node A updated")).style.left===x+"px"',arg=start_x+40)
            peer.wait_for_function('x=>Math.abs(parseFloat(Array.from(document.querySelectorAll(".mm-node")).find(e=>e.textContent.includes("Node A updated")).style.left)-x)<.1',arg=start_x+40)
            peer.close()

            canvas.get_by_role('button',name='× 取消選取').click()
            canvas.get_by_role('button',name='多選').click()
            # Attachment picker traverses room/message metadata without reading the body.
            canvas.get_by_role('button',name='＋ 附件').click()
            canvas.get_by_role('button',name='＋ 建立節點').click()
            pick=page.locator('dialog.log-pop:modal')
            pick.get_by_role('button',name='Paging fixture').click()
            pick.get_by_role('button',name='下一頁').click()
            pick.get_by_role('button',name='下一頁').last.click()
            pick.get_by_role('button',name='old note.md').click()
            expect(canvas.locator('.mm-node')).to_have_count(3)
            expect(canvas.locator('.mm-node .attachment-badge')).to_have_text('MD')
            canvas.get_by_role('button',name='↗ 開啟').click()
            expect(chat.locator('dialog.mdv:not(.pdfv)')).to_be_visible(timeout=10000)
            expect(chat.locator('dialog.mdv:not(.pdfv)')).to_contain_text('Saved note')
            page.go_back(wait_until='commit')
            expect(canvas).to_be_visible()
            # Actual CommandCore read of the existing encrypted Chat and
            # attachment; source RWXD must be granted separately.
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
                 const denied=await core.execute(command);if(denied.error!=='RWXD_DENIED')throw Error(JSON.stringify(denied));
                 await registry.set(attachmentResource(file.ref),p);
                 const allowed=await core.execute(command+' --offset 0 --length 5');if(allowed.status!=='SUCCESS'||atob(allowed.result.data)!=='# Sav'||allowed.result.next!==5)throw Error(JSON.stringify(allowed));return true;
                }finally{core.dispose()}
              }finally{registry.dispose();ps.close();db.close()}
            }''',actor)
            assert cli_reads
            # Delete only graph reference; encrypted original remains available.
            canvas.get_by_role('button',name='− 刪除').click()
            canvas.get_by_role('button',name='− 確認刪除選取節點？').click()
            expect(canvas.locator('.mm-node')).to_have_count(2)
            has_file=page.evaluate('''async actor=>{const {openChatStore}=await import('/assets/chat/storage.mjs');const s=await openChatStore(actor);try{let cursor;do{const p=await s.page('paging-fixture',cursor,20,false);for(const m of p.messages)for(const f of m.files)if(f.name==='old note.md')return (await s.file('paging-fixture',f)).data.includes(btoa('# Saved note'));cursor=p.older}while(cursor!==null);return false}finally{s.close()}}''',actor)
            assert has_file
            # Batch delete from the right manager, with explicit confirmation.
            canvas.get_by_role('button',name='多選').click()
            a=canvas.locator('.mm-node').filter(has_text='Node A updated')
            b=canvas.locator('.mm-node').filter(has_text='Node B')
            a.click(position={'x':5,'y':25});b.click(position={'x':170,'y':35})
            expect(canvas.locator('.mm-side h3')).to_have_text('節點管理 · 2')
            canvas.get_by_role('button',name='− 刪除').click()
            canvas.get_by_role('button',name='− 確認刪除選取節點？').click()
            expect(canvas.locator('.mm-node')).to_have_count(0)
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
                visible=canvas.locator('.mm-node').count()
                first=round((time.monotonic()-start)*1000)
                start=time.monotonic();canvas.get_by_role('button',name='＋',exact=True).click()
                page.wait_for_function('()=>document.querySelector(".mm-layer").style.transform.includes("scale(1.2)")')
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
