"""Exercise actor isolation, room locks and atomic credentials in actual Chromium tabs."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import expect, sync_playwright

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
            context.route('**/api/v1/chat', lambda r:r.fulfill(json={'output':{'used':0,'limit':100000}}))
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

            # Both drafts were saved; closing one tab lets the other open it from History.
            first.close()
            second.locator('#workspaceHistory').click()
            candidate=fb.locator('.history-row').filter(has_text='Renamed room A')
            expect(candidate).to_be_visible()
            for _ in range(15):
                if not candidate.is_visible():
                    break
                candidate.click()
                if not fb.locator('#chatHistory').is_visible():
                    break
                second.wait_for_timeout(100)
            expect(fb.locator('#msg')).to_have_value('Browser tab one draft')
            assert not errors, errors
            browser.close()
        finally:
            server.terminate()
            server.wait()


if __name__ == '__main__':
    main()
    workspace_ui(Path(os.environ.get('CHROMIUM_PROJECT_ROOT', ROOT)))
