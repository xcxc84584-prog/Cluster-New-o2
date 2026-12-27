"""Exercise actor isolation, room locks and atomic credentials in actual Chromium tabs."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from explorer_navigation import expand_command_group

from chat_stream_ui import FIXTURE

ROOT = Path(__file__).resolve().parents[1]

ROOMS = """
async ([id, draft, credential]) => {
 const room={id, draft, time:new Date().toISOString(), messages:[], pending:[]};
 await window.store.save(room,{credential});
}
"""

class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def main():
    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=ROOT))
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            context = browser.new_context()
            a, b = context.new_page(), context.new_page()
            origin = f'http://127.0.0.1:{server.server_port}'
            for tab in (a, b):
                tab.goto(origin+'/modules/chat/')
                tab.evaluate("""async ()=>{
                  window.openStore=(await import('./storage.mjs')).openChatStore;
                  window.openTask=openStore('multi-tab-fixture');
                }""")
            for tab in (a, b):
                tab.evaluate('async ()=>{window.store=await window.openTask}')
            assert a.evaluate("async()=>Boolean(await store.claim('alpha',{create:true}))")
            assert b.evaluate("async()=>Boolean(await store.claim('beta',{create:true}))")
            a.evaluate(f"""args=>{{window.saveTask=({ROOMS})(args)}}""", ['alpha','draft A','test-key-A'])
            b.evaluate(ROOMS, ['beta','draft B','test-key-B'])
            a.evaluate('()=>window.saveTask')
            assert a.evaluate("async()=>(await store.read('alpha')).draft") == 'draft A'
            assert a.evaluate("async()=>(await store.read('beta')).draft") == 'draft B'
            assert b.evaluate("async()=>await store.claim('alpha')") is None

            # Same transaction revision patch, a missed notification, and no credentials in the reader.
            observed=b.evaluate("async()=>await store.observe('alpha')")
            assert observed['room']['_revision']==1 and 'credential' not in observed and 'draft' not in observed['room']
            a.evaluate("""async()=>{
              const prior=await store.read('alpha');
              const message={role:'assistant',text:'checkpoint',time:prior.time,files:[],_seq:0};
              await store.save({...prior,messages:[message],run:{id:'replica-tool',state:0,rows:[
                {id:'tool-1',op:'READ',state:'running',target:'fixture'}]}});
            }""")
            delta=b.evaluate("async()=>await store.observe('alpha',{since:1})")
            assert delta['delta'] and delta['messages'][0]['text']=='checkpoint'
            assert delta['room']['run']['rows'][0]['state']=='running'
            assert b.evaluate("async()=>await store.observe('alpha',{since:2})")['unchanged']
            full=b.evaluate("async()=>await store.observe('alpha',{since:0})")
            assert not full.get('delta') and full['messages'][0]['text']=='checkpoint'

            b.evaluate(ROOMS,['beta','draft B','test-key-B'])
            a.evaluate("""async()=>{
              const original=await store.read('alpha');
              await store.save({...original,draft:'background write'},{keepActive:true});
            }""")
            assert b.evaluate('()=>store.active()')=='beta'
            assert b.evaluate("()=>store.read('alpha')")['draft']=='background write'

            # Closing an editor releases only its room. Both keys survive independent writes.
            assert a.evaluate("""async()=>{
              const legacyAccess=await navigator.locks.request('cluster-o2-chat-writer:multi-tab-fixture',
                {ifAvailable:true}, lock=>Boolean(lock));
              return !legacyAccess;
            }""")
            assert b.evaluate("""async()=>{
              try { await store.remove(['beta','alpha']); return false; }
              catch(e) { return e.code==='CHAT_ROOM_BUSY'; }
            }""")
            assert b.evaluate("async()=>(await store.read('beta')).draft") == 'draft B'

            # Simultaneous data edits are still available on different rooms after a blocked delete.
            a.evaluate(ROOMS,['alpha','edited A','new-key-A'])
            other = context.new_page()
            other.goto(origin+'/modules/chat/')
            assert other.evaluate("""async()=>{
              const {openChatStore}=await import('./storage.mjs');
              const other=await openChatStore('other-fixture');
              try { return !await other.read('alpha') && !(await other.summaries()).length; }
              finally { other.close(); }
            }""")
            a.close()
            assert b.evaluate("""async()=>{
              let data;
              for(let n=0;n<50&&!data;n++){
                data=await store.claim('alpha');
                if(!data)await new Promise(r=>setTimeout(r,25));
              }
              return [data?.room?.draft, data?.credential];
            }""") == ['edited A', 'new-key-A']
            b.evaluate("async()=>await store.remove(['alpha'])")
            assert b.evaluate("async()=>await store.claim('alpha')") is None
            assert b.evaluate("""async()=>{
              try {
                await store.save({id:'alpha',draft:'stale version',time:new Date().toISOString()});
                return false;
              } catch(e) { return e.code==='CHAT_ROOM_NOT_OWNED'; }
            }""")
            b.evaluate("()=>store.release('beta')")
            assert b.evaluate("""async()=>{
              const data=await store.claim('beta');
              return data?.room?.draft==='draft B' && data?.credential==='test-key-B';
            }""")
            b.evaluate("()=>store.close()")
            browser.close()
    finally:
        server.shutdown()
        server.server_close()


def workspace_ui(project):
    # Request path uses the built, authenticated Worker fixture, not a standalone
    # iframe with mocked chat state. Only the Google callback and quota are fixtures.
    with TemporaryDirectory() as temp, sync_playwright() as p:
        key, cert = [str(Path(temp)/name) for name in ('key.pem', 'cert.pem')]
        subprocess.run(['openssl', 'req', '-newkey', 'rsa:2048', '-nodes', '-x509',
                        '-days', '1', '-subj', '/CN=127.0.0.1', '-keyout', key,
                        '-out', cert], check=True, capture_output=True)
        server = subprocess.Popen(['node', str(project/'tests/fixtures/oauth-ui.mjs'), key, cert],
                                  cwd=project, stdout=subprocess.PIPE, text=True)
        try:
            origin = server.stdout.readline().strip()
            assert origin.startswith('https://'), origin
            browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            context = browser.new_context(ignore_https_errors=True, viewport={'width':375,'height':780})
            fixture=FIXTURE.replace('  if(perf.quotaMode){','  perf.modelRequests=(perf.modelRequests||0)+1;\n  if(perf.quotaMode){')
            fixture=fixture.replace("     let packet='';",r'''     if(perf.toolAfterRelease){
      perf.toolAfterRelease=false;
      const tool={index:0,id:'detached-tool',function:{name:'wps',arguments:JSON.stringify({command:'wps direct system status'})}};
      out.enqueue(enc.encode(event({choices:[{delta:{tool_calls:[tool]},finish_reason:'tool_calls'}]})+'data: [DONE]\n\n'));
      finish();return;
     }
     let packet='';''')
            context.add_init_script(fixture)
            errors = []
            def open_chat(tab):
                tab.on('pageerror', lambda e:errors.append(str(e)))
                tab.locator('#explorerToggle').click()
                tab.locator('#chatNav').click(); tab.locator('#explorerToggle').click()
                frame = tab.frame_locator('#chatFrame')
                expect(frame.locator('body')).to_have_attribute('data-ready','true',timeout=10000)
                return frame
            def draft(tab, frame, name, note):
                tab.locator('#workspaceChatName').fill(name)
                tab.locator('#workspaceChatName').press('Enter')
                frame.locator('#msg').fill(note)
                tab.locator('#workspaceHistory').click()
                expect(frame.locator('.history-row').filter(has_text=name)).to_be_visible()
                frame.locator('#historyClose').click()
            first = context.new_page()
            first.goto(origin+'/signin')
            first.get_by_role('link',name='Google 登入').click()
            first.wait_for_url(origin+'/cloud/workspace')
            fa = open_chat(first)
            draft(first,fa,'Multi-tab room A','Browser tab one draft')
            title=first.locator('#workspaceChatName')
            title.fill('Renamed room A')
            title.evaluate('''input=>{
                const doc=input.ownerDocument.querySelector('#chatFrame').contentDocument,style=doc.documentElement.style;
                const palette=Object.fromEntries(['bg','fg','panel','hover','selected','control-border']
                   .map(k=>[k,style.getPropertyValue('--'+k)]));
                doc.defaultView.clusterChatTheme(2,palette);
                doc.defaultView.clusterChatTheme(0,palette);
            }''')
            expect(title).to_have_value('Renamed room A')
            title.press('Enter')

            second = context.new_page()
            second.goto(origin+'/cloud/workspace')
            fb = open_chat(second)
            expect(fb.locator('#msg')).to_have_value('')
            draft(second,fb,'Multi-tab room B','Browser tab two draft')
            expect(fa.locator('#msg')).to_have_value('Browser tab one draft')

            first.reload()
            expect(fa.locator('body')).to_have_attribute('data-ready','true',timeout=10000)
            expect(fa.locator('#msg')).to_have_value('Browser tab one draft')
            expect(first.locator('#workspaceChatName')).to_have_value('Renamed room A')
            expect(fb.locator('#msg')).to_have_value('Browser tab two draft')

            # Enter a currently owned room in another window without a second writer.
            second.locator('#workspaceHistory').click()
            candidate=fb.locator('.history-row').filter(has_text='Renamed room A')
            expect(candidate).to_be_visible()
            candidate.click()
            expect(fb.locator('body')).to_have_attribute('data-room-observer','')
            expect(second.locator('#workspaceChatName')).to_have_value('Renamed room A')
            expect(second.locator('#workspaceChatName')).to_have_js_property('readOnly',True)
            expect(fb.locator('#send')).to_be_visible()
            expect(fb.locator('#send')).to_have_attribute('data-mode','takeover')
            expect(fb.locator('#send')).to_have_attribute('aria-label','在此編輯')
            expect(fb.locator('#msg')).to_have_js_property('readOnly',True)
            expect(fb.locator('#msg')).to_have_value('')
            expect(fb.locator('#replicaBanner')).to_have_count(0)
            expect(fb.locator('#plus')).to_be_disabled()
            fb.locator('#msg').click()
            second.keyboard.type('must not type')
            second.keyboard.insert_text('must not insert')
            fb.locator('#msg').press('Enter')
            expect(fb.locator('#msg')).to_have_value('')
            expect(fb.locator('.msgrow')).to_have_count(0)
            # Keep an open operation on the writer: a failed handoff must not
            # steal its lock or lose the existing draft.
            first.locator('#workspaceHistory').click()
            fb.locator('#send').click()
            expect(fb.locator('#replicaStatus')).to_contain_text('無法接管',timeout=8000)
            expect(fb.locator('body')).to_have_attribute('data-room-observer','')
            expect(fa.locator('#msg')).to_have_value('Browser tab one draft')
            fa.locator('#historyClose').click()

            # Locked and normal composers keep the same single-line geometry.
            # Use the real global palette derivation, all languages and widths.
            for width in (320,375,768,1280):
                second.set_viewport_size({'width':width,'height':780})
                for lang in ('zh','en','fr','ja','es','hi'):
                    geometry=second.evaluate("""lang=>{
                        const doc=document.querySelector('#chatFrame').contentDocument;
                        doc.defaultView.clusterChatTheme(lang,ClusterPalette.derive('#7856b0').vars);
                        const m=doc.querySelector('#msg'),send=doc.querySelector('#send'),
                            hint=doc.querySelector('#replicaHint'),text=doc.querySelector('#replicaStatus'),
                            lock=doc.querySelector('#replicaLock'),rect=e=>e.getBoundingClientRect();
                        return [m.readOnly,m.placeholder.length>0,rect(m).height,
                            rect(send).width,rect(send).height,
                            rect(hint).left>=rect(m).left,rect(hint).right<=rect(m).right,
                            rect(lock).right<=rect(text).left,getComputedStyle(text).textOverflow,
                            doc.body.scrollWidth<=doc.defaultView.innerWidth];
                    }""",lang)
                    assert geometry==[True,True,46,46,46,True,True,True,'ellipsis',True],(
                        width,lang,geometry,fb.locator('.compose').evaluate('e=>[...e.querySelectorAll("textarea,#replicaHint,.composer-field,#send")].map(x=>[x.id,x.className,x.getBoundingClientRect().toJSON()])'))
            for color in ('#141414','#f5f5f5','#d6dadd','#d9e7ee','#dfe7d4','#e7e0ef','#f7f4e6','#efdadd','#100719','#7856b0'):
                contrast=second.evaluate(r"""async color=>{
                    let doc=document.querySelector('#chatFrame').contentDocument;
                    doc.defaultView.clusterChatTheme('zh',ClusterPalette.derive(color).vars);
                    const m=doc.querySelector('#msg'),hint=doc.querySelector('#replicaStatus');
                    // Allow the existing palette transition to settle.
                    await new Promise(r=>setTimeout(r,250));
                    const lum=s=>s.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>v/255)
                        .map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
                        .reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0);
                    const a=lum(getComputedStyle(hint).color),b=lum(getComputedStyle(m).backgroundColor);
                    return [(Math.max(a,b)+.05)/(Math.min(a,b)+.05),getComputedStyle(hint).color,getComputedStyle(m).backgroundColor];
                }""",color)
                assert contrast[0]>=4.5,(color,contrast)
            second.set_viewport_size({'width':375,'height':780})

            # Voluntary idle handoff: freeze/commit the previous draft, then
            # acquire the real Web Lock. The old editor becomes a reader.
            fb.locator('#send').click()
            expect(fb.locator('body')).not_to_have_attribute('data-room-observer','',timeout=8000)
            expect(fa.locator('body')).to_have_attribute('data-room-observer','')
            expect(fb.locator('#msg')).to_have_value('Browser tab one draft')
            expect(fb.locator('#msg')).to_be_focused()
            expect(fb.locator('#send')).to_have_attribute('data-mode','send')
            expect(fa.locator('#msg')).to_have_js_property('readOnly',True)
            # Race two observers for the same idle room.
            third=context.new_page();third.goto(origin+'/cloud/workspace')
            fc=open_chat(third)
            third.locator('#workspaceHistory').click()
            fc.locator('.history-row').filter(has_text='Renamed room A').click()
            expect(fc.locator('body')).to_have_attribute('data-room-observer','')
            fa.locator('#send').evaluate('e=>e.click()')
            fc.locator('#send').evaluate('e=>e.click()')
            expect(fa.locator('#send')).to_be_enabled(timeout=10000)
            expect(fc.locator('#send')).to_be_enabled(timeout=10000)
            owners=[f for f in (fa,fb,fc) if f.locator('body').get_attribute('data-room-observer') is None]
            assert len(owners)==1
            expect(owners[0].locator('#msg')).to_have_value('Browser tab one draft')
            third.close()
            if fa.locator('body').get_attribute('data-room-observer') is not None:
                fa.locator('#send').click()
                expect(fa.locator('body')).not_to_have_attribute('data-room-observer','',timeout=8000)
            expect(fb.locator('body')).to_have_attribute('data-room-observer','')
            expect(fa.locator('#msg')).to_have_value('Browser tab one draft')

            # Writer commits a room title and attachment, then sends text.
            first.locator('#workspaceChatName').fill('Synchronized room')
            first.locator('#workspaceChatName').press('Enter')
            expect(second.locator('#workspaceChatName')).to_have_value('Synchronized room')
            fa.locator('#attachInput').set_input_files({'name':'replica.txt','mimeType':'text/plain','buffer':b'local replica'})
            expect(fa.locator('#pending .attachment-hit')).to_contain_text('replica.txt')
            fa.locator('#send').click()
            expect(fb.locator('.message-attachments .attachment-hit')).to_contain_text('replica.txt')
            fb.locator('.message-attachments').dispatch_event('contextmenu',{'bubbles':True})
            expect(fb.locator('#messageOps')).to_be_visible()
            expect(fb.locator('#opGrid button').filter(has_text='刪除')).to_be_disabled()
            fb.locator('#opGrid button').filter(has_text='下載').click()
            fb.locator('#selection .commit').click()
            with second.expect_download() as native:
                fb.locator('#attachmentConfirm button').filter(has_text='下載').click()
            assert native.value.suggested_filename=='replica.txt'
            assert Path(native.value.path()).read_bytes()==b'local replica'
            expect(fb.locator('#send')).to_have_attribute('data-mode','takeover')
            fa.locator('#msg').fill('One model request only')
            fa.locator('#send').click()
            expect(fb.locator('.replica-stream')).to_contain_text('# Streaming fixture')
            expect(fb.locator('.runlog').last).to_be_visible()
            assert first.evaluate('streamFixture.modelRequests')==1
            assert second.evaluate('streamFixture.modelRequests||0')==0
            # A generating owner cannot be preempted by the UI.
            fb.locator('#send').click()
            expect(fb.locator('#replicaStatus')).to_contain_text('無法接管',timeout=8000)
            expect(fb.locator('body')).to_have_attribute('data-room-observer','')
            expect(fa.locator('#send')).to_have_attribute('data-mode','stop')
            assert first.evaluate('streamFixture.modelRequests')==1

            second.reload()
            expect(fb.locator('body')).to_have_attribute('data-room-observer','',timeout=10000)
            expect(fb.locator('.replica-stream')).to_contain_text('# Streaming fixture')
            first.locator('#explorerToggle').click()
            expand_command_group(first)
            first.locator('#logNav').click()
            first.locator('#explorerToggle').click()
            expect(fa.locator('body')).to_have_attribute('data-local-task-state','BACKGROUND')
            first.evaluate('streamFixture.release=true')
            expect(fb.locator('.msgrow:not(.self) .markdown')).to_contain_text('Completed tail')
            expect(fa.locator('body')).to_have_attribute('data-local-task-state','FINISHED')
            first.locator('#explorerToggle').click()
            first.locator('#chatNav').click()
            first.locator('#explorerToggle').click()
            expect(fa.locator('.msgrow:not(.self) .markdown')).to_contain_text('Completed tail')
            expect(fb.locator('.replica-stream')).to_have_count(0)
            # A BYOK response already admitted by the provider can finish in the
            # original room even after the writer switches to a different room.
            fa.locator('#plus').click()
            fa.locator('#tools button').nth(3).click()
            fa.locator('#tools button').nth(1).click()
            fa.locator('#modelPickerToggle').click()
            fa.locator('#modelOptions [data-mode=luna]').click()
            fa.locator('#key').fill('fixture-byok-no-real-key')
            fa.locator('#bind').click()
            expect(fa.locator('#bind')).to_be_enabled()
            expect(fa.locator('#binding')).to_contain_text('••••')
            fa.locator('#config [data-close=config]').first.click()
            first.evaluate("Object.assign(streamFixture,{header:'BYOK background fixture',deltas:0,release:false})")
            fa.locator('#msg').fill('Keep this answer in the original chat')
            fa.locator('#send').click()
            expect(fb.locator('.replica-stream')).to_contain_text('BYOK background fixture')
            first.locator('#workspaceNewChat').click()
            # With no detached banner, wait for the committed new room itself.
            expect(first.locator('#workspaceChatName')).to_have_value('')
            expect(fa.locator('.msgrow')).to_have_count(0)
            expect(fa.locator('#msg')).to_have_value('')
            expect(fa.locator('#send')).to_have_attribute('data-mode','send')
            expect(fa.locator('#send')).to_be_enabled()
            expect(fa.locator('#detachedTask,[data-background-continue]')).to_have_count(0)
            expect(fa.locator('.msgrow')).to_have_count(0)
            first.locator('#workspaceChatName').fill('New foreground room')
            first.locator('#workspaceChatName').press('Enter')
            fa.locator('#msg').fill('Different room draft')
            first.evaluate('streamFixture.release=true')
            expect(fb.locator('.msgrow:not(.self) .markdown').last).to_contain_text('Completed tail')
            expect(fa.locator('#detachedTask,[data-background-continue]')).to_have_count(0)
            expect(fa.locator('.msgrow')).to_have_count(0)
            expect(fa.locator('#msg')).to_have_value('Different room draft')
            assert first.evaluate('streamFixture.modelRequests')==2
            first.reload()
            expect(first.locator('#workspaceChatName')).to_have_value('New foreground room')
            expect(fa.locator('#msg')).to_have_value('Different room draft')
            first.locator('#workspaceHistory').click()
            fa.locator('.history-row').filter(has_text='Synchronized room').click()
            # restoreChat renders the transcript before switchChat finishes its
            # encrypted writes and the history dialog closes. A visible message
            # behind the still-modal history is not a usable composer.
            expect(fa.locator('#chatHistory')).to_be_hidden()
            expect(first.locator('#workspaceChatName')).to_have_value('Synchronized room')
            expect(fa.locator('body')).not_to_have_attribute('data-room-observer','')
            expect(fa.locator('#msg')).to_be_editable()
            expect(fa.locator('#send')).to_be_enabled()
            expect(fa.locator('#send')).to_have_attribute('data-mode','send')
            expect(fa.locator('.msgrow:not(.self) .markdown').last).to_contain_text('Completed tail')
            first.evaluate("Object.assign(streamFixture,{header:'Waiting for a tool',deltas:0,release:false,toolAfterRelease:true})")
            fa.locator('#msg').fill('Do not execute a tool from another room')
            expect(fa.locator('#msg')).to_have_value('Do not execute a tool from another room')
            fa.locator('#send').click()
            first.wait_for_function('()=>streamFixture.modelRequests===1',timeout=5000)
            expect(fb.locator('.replica-stream')).to_contain_text('Waiting for a tool')
            first.locator('#workspaceNewChat').click()
            # With no detached banner, wait for the committed new room itself.
            expect(first.locator('#workspaceChatName')).to_have_value('')
            expect(fa.locator('.msgrow')).to_have_count(0)
            expect(fa.locator('#msg')).to_have_value('')
            expect(fa.locator('#send')).to_have_attribute('data-mode','send')
            expect(fa.locator('#send')).to_be_enabled()
            expect(fa.locator('#detachedTask,[data-background-continue]')).to_have_count(0)
            first.evaluate('streamFixture.release=true')
            expect(fa.locator('#detachedTask,[data-background-continue]')).to_have_count(0)
            pending = fb.locator('.runlog[data-waiting-for-tool]')
            expect(pending).to_be_visible()
            expect(pending.locator('.runrow')).to_have_count(0)
            expect(pending.locator('.md-copy')).to_have_count(0)
            assert first.evaluate('streamFixture.modelRequests')==1  # do not repeat or continue without the room
            first.close()
            fb.locator('#send').click()
            expect(fb.locator('body')).not_to_have_attribute('data-room-observer','')
            expect(second.locator('#workspaceChatName')).to_have_js_property('readOnly',False)
            expect(fb.locator('#send')).to_be_visible()
            second.reload()
            expect(fb.locator('body')).to_have_attribute('data-ready','true')
            expect(pending.locator('.md-copy')).to_have_count(2)
            assert second.evaluate('streamFixture.modelRequests||0')==0
            second.evaluate("Object.assign(streamFixture,{header:'Resumed round',deltas:360,release:true})")
            pending.locator('.md-copy').first.click()
            expect(fb.locator('body')).to_have_attribute('data-local-task-state','FINISHED')
            expect(fb.locator('.msgrow:not(.self) .markdown').last).to_contain_text('Resumed round')
            assert second.evaluate('streamFixture.modelRequests')==1  # only round two
            # The independently saved draft is still intact.
            second.locator('#workspaceHistory').click()
            fb.locator('.history-row').filter(has_text='Multi-tab room B').click()
            expect(fb.locator('#msg')).to_have_value('Browser tab two draft')
            # Two BYOK rooms in the same document can execute simultaneously.
            # Cancellation of one detached task must not abort, repaint, or
            # write into the other room. The third foreground draft is isolated.
            second.locator('#workspaceNewChat').click()
            # With no detached banner, wait for the committed new room itself.
            expect(second.locator('#workspaceChatName')).to_have_value('')
            expect(fb.locator('.msgrow')).to_have_count(0)
            expect(fb.locator('#msg')).to_have_value('')
            expect(fb.locator('#send')).to_have_attribute('data-mode','send')
            expect(fb.locator('#send')).to_be_enabled()
            expect(fb.locator('#binding')).to_contain_text('••••')
            second.locator('#workspaceChatName').fill('Parallel task A')
            second.locator('#workspaceChatName').press('Enter')
            second.evaluate("Object.assign(streamFixture,{header:'Parallel A',deltas:0,release:false,toolAfterRelease:false})")
            baseline=second.evaluate('streamFixture.modelRequests||0')
            fb.locator('#msg').fill('Parallel request A')
            fb.locator('#send').click()
            expect(fb.locator('.msgrow:not(.self) .markdown')).to_contain_text('Parallel A')
            second.locator('#workspaceNewChat').click()
            # With no detached banner, wait for the committed new room itself.
            expect(second.locator('#workspaceChatName')).to_have_value('')
            expect(fb.locator('.msgrow')).to_have_count(0)
            expect(fb.locator('#msg')).to_have_value('')
            expect(fb.locator('#send')).to_have_attribute('data-mode','send')
            expect(fb.locator('#send')).to_be_enabled()
            expect(fb.locator('#detachedTask,[data-background-continue]')).to_have_count(0)
            second.locator('#workspaceChatName').fill('Parallel task B')
            second.locator('#workspaceChatName').press('Enter')
            second.evaluate("streamFixture.header='Parallel B'")
            fb.locator('#msg').fill('Parallel request B')
            fb.locator('#send').click()
            expect(fb.locator('.msgrow:not(.self) .markdown')).to_contain_text('Parallel B')
            assert second.evaluate('streamFixture.modelRequests')==baseline+2
            second.locator('#workspaceNewChat').click()
            # With no detached banner, wait for the committed new room itself.
            expect(second.locator('#workspaceChatName')).to_have_value('')
            expect(fb.locator('.msgrow')).to_have_count(0)
            expect(fb.locator('#msg')).to_have_value('')
            expect(fb.locator('#send')).to_have_attribute('data-mode','send')
            expect(fb.locator('#send')).to_be_enabled()
            expect(fb.locator('#detachedTask,[data-background-continue]')).to_have_count(0)
            second.locator('#workspaceChatName').fill('Independent foreground room')
            second.locator('#workspaceChatName').press('Enter')
            fb.locator('#msg').fill('Independent foreground draft')
            second.locator('#workspaceHistory').click()
            fb.locator('.history-row').filter(has_text='Parallel task A').click()
            expect(fb.locator('#chatHistory')).to_be_hidden()
            expect(second.locator('#workspaceChatName')).to_have_value('Parallel task A')
            expect(fb.locator('body')).to_have_attribute('data-room-observer','')
            fb.locator('[data-cancel-detached]').click()
            second.locator('#workspaceHistory').click()
            expect(fb.locator('.history-row').filter(has_text='Parallel task A')).to_have_attribute('data-task-status','STOPPED')
            fb.locator('.history-row').filter(has_text='Independent foreground room').click()
            expect(fb.locator('#chatHistory')).to_be_hidden()
            expect(fb.locator('#msg')).to_have_value('Independent foreground draft')
            expect(fb.locator('.msgrow')).to_have_count(0)
            second.evaluate('streamFixture.release=true')
            second.locator('#workspaceHistory').click()
            expect(fb.locator('.history-row').filter(has_text='Parallel task B')).to_have_attribute('data-task-status','COMPLETED',timeout=15000)
            fb.locator('.history-row').filter(has_text='Parallel task B').click()
            expect(fb.locator('.msgrow:not(.self) .markdown')).to_contain_text('Completed tail')
            expect(fb.locator('.msgrow:not(.self) .markdown')).not_to_contain_text('Parallel A')
            # A browser-resident tool is not automatically authorized by
            # navigation. The already billed round is durably checkpointed.
            expect(fb.locator('#send')).to_be_enabled()
            second.locator('#workspaceNewChat').click()
            # With no detached banner, wait for the committed new room itself.
            expect(second.locator('#workspaceChatName')).to_have_value('')
            expect(fb.locator('.msgrow')).to_have_count(0)
            expect(fb.locator('#msg')).to_have_value('')
            expect(fb.locator('#send')).to_have_attribute('data-mode','send')
            expect(fb.locator('#send')).to_be_enabled()
            expect(fb.locator('#binding')).to_contain_text('••••')
            second.locator('#workspaceChatName').fill('Background tool origin')
            second.locator('#workspaceChatName').press('Enter')
            second.evaluate("Object.assign(streamFixture,{header:'Background tool round',deltas:360,release:false,toolAfterRelease:true})")
            baseline=second.evaluate('streamFixture.modelRequests')
            fb.locator('#msg').fill('Checkpoint tools in the original room')
            fb.locator('#send').click()
            second.wait_for_function('(n)=>streamFixture.modelRequests===n+1',arg=baseline,timeout=15000)
            expect(fb.locator('.msgrow:not(.self) .markdown')).to_contain_text('Background tool round')
            second.locator('#workspaceNewChat').click()
            # With no detached banner, wait for the committed new room itself.
            expect(second.locator('#workspaceChatName')).to_have_value('')
            expect(fb.locator('.msgrow')).to_have_count(0)
            expect(fb.locator('#msg')).to_have_value('')
            expect(fb.locator('#send')).to_have_attribute('data-mode','send')
            expect(fb.locator('#send')).to_be_enabled()
            expect(fb.locator('#detachedTask,[data-background-continue]')).to_have_count(0)
            fb.locator('#msg').fill('Do not modify this draft')
            second.evaluate('streamFixture.release=true')
            second.locator('#workspaceHistory').click()
            expect(fb.locator('.history-row').filter(has_text='Background tool origin')).to_have_attribute('data-task-status','CHECKPOINTED',timeout=30000)
            assert second.evaluate('streamFixture.modelRequests')==baseline+1
            expect(fb.locator('#msg')).to_have_value('Do not modify this draft')
            fb.locator('.history-row').filter(has_text='Background tool origin').click()
            expect(fb.locator('#chatHistory')).to_be_hidden()
            waiting=fb.locator('.runlog[data-waiting-for-tool]')
            expect(waiting).to_be_visible()
            expect(waiting.locator('.runrow')).to_have_count(0)
            waiting.locator('.md-copy').first.click()
            expect(fb.locator('body')).to_have_attribute('data-local-task-state','FINISHED')
            assert second.evaluate('streamFixture.modelRequests')==baseline+2
            expect(fb.locator('.msgrow:not(.self) .markdown')).to_contain_text('Completed tail')
            fb.locator('.runhead').last.click()
            expect(fb.locator('.runrow')).to_have_count(1)
            assert not errors, errors
            browser.close()
        finally:
            server.terminate()
            server.wait()


if __name__ == '__main__':
    main()
    workspace_ui(Path(os.environ.get('CHROMIUM_PROJECT_ROOT', ROOT)))
