"""Real Chromium, local Worker fixture; model responses are injected protocol fixtures."""
import os, json, subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright, expect
ROOT=Path(__file__).resolve().parents[1]

def main():
    with TemporaryDirectory() as temp, sync_playwright() as p:
        key,cert=[str(Path(temp)/n) for n in ('key.pem','cert.pem')]
        subprocess.run(['openssl','req','-newkey','rsa:2048','-nodes','-x509','-days','1','-subj','/CN=127.0.0.1','-keyout',key,'-out',cert],check=True,capture_output=True)
        server=subprocess.Popen(['node',str(ROOT/'tests/fixtures/oauth-ui.mjs'),key,cert],stdout=subprocess.PIPE,text=True)
        try:
            origin=server.stdout.readline().strip()
            browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            context=browser.new_context(ignore_https_errors=True,viewport={'width':375,'height':800})
            page=context.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
            stream_requests=[]
            def model(route):
                body=route.request.post_data_json
                if body['op']=='quota':
                    route.fulfill(json={'output':{'used':0,'limit':100000,'modelId':'gpt-6-luna','configured':True}});return
                if body['op']=='verify':
                    route.fulfill(json={'output':{'modelId':body.get('modelId') or 'fixture-model','quota':{'used':0,'limit':100000}}});return
                if body['op']=='cancel':
                    route.fulfill(json={'output':{'cancelled':True}});return
                stream_requests.append(body)
                assert body['tools'] is True
                if len(stream_requests)==1:
                    calls=[{'index':i,'id':f'fixture-call-{i}','function':{'name':'wps','arguments':json.dumps({'command':command})}}
                        for i,command in enumerate(('wps direct system status','wps collab runtime status'))]
                    events=[{'choices':[{'delta':{'tool_calls':calls},'finish_reason':'tool_calls'}]},{'usage':{'prompt_tokens':8,'completion_tokens':2},'choices':[]}]
                elif len(stream_requests)==2:
                    assert [m['role'] for m in body['messages'][-2:]]==['tool','tool']
                    assert all('SUCCESS' in m['content'] for m in body['messages'][-2:])
                    assert 'runtimeEnabled' in body['messages'][-1]['content']
                    assert 'agentMergeEnabled' in body['messages'][-1]['content']
                    events=[{'choices':[{'delta':{'content':'# Answer\n**Safe** $x^2$\n<script>alert(1)</script>'},'finish_reason':'stop'}]},{'usage':{'prompt_tokens':12,'completion_tokens':4,'prompt_tokens_details':{'cached_tokens':2}},'choices':[]}]
                else:
                    route.fulfill(status=200,content_type='text/event-stream',body='data: '+json.dumps({'choices':[{'delta':{'content':'Partial recovery fixture'}}]})+'\n\n');return
                route.fulfill(status=200,content_type='text/event-stream',body=''.join('data: '+json.dumps(e)+'\n\n' for e in events)+'data: [DONE]\n\n')
            page.route('**/api/v1/chat',model)
            page.goto(origin+'/signin');page.get_by_role('link',name='Google 登入').click()
            page.wait_for_url(origin+'/cloud/workspace')
            page.locator('#explorerToggle').click();expect(page.locator('#sidebar nav a').first).to_have_attribute('id','chatNav');page.locator('#chatNav').click(); page.locator('#explorerToggle').click()
            f=page.frame_locator('#chatFrame');expect(f.locator('body')).to_have_attribute('data-ready','true',timeout=10000)
            def choose_model(mode):
                f.locator('#modelPickerToggle').click()
                expect(f.locator('#modelPicker')).to_be_visible()
                expect(f.locator('#modelOptions [role=option]')).to_have_count(5)
                f.locator(f'#modelOptions [data-mode="{mode}"]').click()
                expect(f.locator('#modelPicker')).to_be_hidden()
                expect(f.locator('#model')).to_have_value(mode)
            # Default is the web-provided Luna; explicit no-model mode still works.
            f.locator('#plus').click();f.locator('#tools button').nth(3).click()
            f.locator('#tools button').nth(1).click()
            expect(f.locator('#model')).to_have_value('web')
            expect(f.locator('#binding')).to_contain_text('gpt-6-luna')
            choose_model('none');f.locator('#bind').click()
            expect(f.locator('#status')).not_to_have_text('')
            f.locator('#config [data-close=config]').first.click()
            f.locator('#plus').click()
            f.locator('#msg').fill('# User\n**Markdown**');f.locator('#send').click()
            expect(f.locator('.self h1')).to_have_text('User')
            assert not stream_requests
            f.locator('#msg').fill('draft content')
            # wait for encrypted persisted draft to finish writing
            page.wait_for_timeout(600);page.reload()
            expect(f.locator('body')).to_have_attribute('data-ready','true',timeout=10000)
            expect(f.locator('#msg')).to_have_value('draft content')
            page.locator('#workspaceChatName').fill('Manual title');page.locator('#workspaceChatName').press('Enter')
            # UI navigation and six languages/contrast via the global palette event.
            for width in (320,375,1280):
                page.set_viewport_size({'width':width,'height':800})
                for lang in range(6):
                    page.evaluate('(i)=>{const l=document.querySelector("#lang");l.value=i;l.dispatchEvent(new Event("change"))}',str(lang))
                    assert f.locator('body').evaluate('el=>el.scrollWidth<=innerWidth')
                    assert f.locator('.topbar').evaluate('el=>el.scrollWidth<=el.clientWidth')
                for color in ('#000000','#ffffff','#7856b0','#eeee88'):
                    page.evaluate('(v)=>{const b=document.querySelector("#bg");b.value=v;b.dispatchEvent(new Event("input"))}',color)
                    assert f.locator('body').evaluate('el=>el.scrollWidth<=innerWidth')
                    assert page.evaluate('()=>{const doc=document.querySelector("#chatFrame").contentDocument;return getComputedStyle(doc.body).backgroundColor===getComputedStyle(document.body).backgroundColor}')
            page.evaluate('()=>{const l=document.querySelector("#lang");l.value="1";l.dispatchEvent(new Event("change"))}')
            f.locator('#plus').click();f.locator('#tools button').filter(has_text='Agent').click()
            f.locator('#tools button').filter(has_text='Model setup').click()
            expect(f.locator('#config input[type=checkbox]')).to_have_count(0)
            expect(f.locator('#config')).not_to_contain_text('WPS')
            choose_model('sol')
            expect(f.locator('#modelIdRow')).to_be_hidden()
            expect(f.locator('#key')).to_be_visible()
            choose_model('custom')
            expect(f.locator('#modelId')).to_be_visible()
            f.locator('#modelId').fill('fixture-custom')
            f.locator('#key').fill('fixture-custom-key')
            expect(f.locator('#bind')).to_be_enabled()
            for level in range(9):
                f.locator('#profileLevel').fill(str(level))
                expect(f.locator('#profileDisplay')).to_have_text('∞' if level==8 else f'L{level}')
            f.locator('#profileLevel').fill('3')
            choose_model('web');f.locator('#bind').click()
            expect(f.locator('#status')).to_contain_text('Verified')
            f.locator('#config [data-close=config]').first.click()
            watcher=context.new_page()
            watcher.goto(origin+'/cloud/workspace')
            watch=watcher.frame_locator('#chatFrame')
            expect(watch.locator('body')).to_have_attribute('data-ready','true',timeout=10000)
            watcher.locator('#workspaceHistory').click()
            watch.locator('.history-row').filter(has_text='Manual title').click()
            expect(watch.locator('body')).to_have_attribute('data-room-observer','')
            # Hold the real browser-to-Worker permission verification, not the
            # tool UI. Both tabs must display the real WPS running transition.
            held=[]
            def hold_verify(route):
                if len(stream_requests)==1 and not held: held.append(route)
                else: route.continue_()
            page.route('**/api/v1/auth/session',hold_verify)
            f.locator('#msg').fill('WPS status');f.locator('#send').click()
            expect(watch.locator('.runrow.running')).to_contain_text('USE')
            assert held
            held[0].continue_()
            expect(f.locator('.msgrow:not(.self) h1')).to_have_text('Answer',timeout=15000)
            expect(watch.locator('.msgrow:not(.self) h1')).to_have_text('Answer',timeout=15000)
            if not watch.locator('.runrow').is_visible():
                watch.locator('.runhead').click()
            expect(watch.locator('.runrow.done')).to_contain_text('✓')
            watcher.close()
            expect(f.locator('.msgrow:not(.self) math')).to_have_count(1)
            expect(f.locator('.msgrow:not(.self) script')).to_have_count(0)
            expect(f.locator('.runhead')).to_contain_text('Completed')
            f.locator('.runhead').click();expect(f.locator('.runrow')).to_have_count(2);expect(f.locator('.runrow').first).to_contain_text('USE')
            assert len(stream_requests)==2
            expect(page.locator('#workspaceChatName')).to_have_value('Manual title')
            # View switching preserves title and draft; history tags are AND intersections.
            f.locator('#msg').fill('retained draft')
            if f.locator('#plus').get_attribute('aria-expanded')=='false':
                f.locator('#plus').click()
            f.locator('#tools button').filter(has_text='Back').click()
            f.locator('#tools button').filter(has_text='Chat').click()
            f.locator('#tools button').filter(has_text='Gallery').click()
            expect(f.locator('#msg')).to_be_hidden()
            field=page.locator('#workspaceChatName')
            expect(field).to_have_attribute('type','search')
            expect(field).to_have_attribute('placeholder','Search keywords')
            expect(f.locator('#chatLocalBar')).to_be_hidden()
            expect(page.locator('#workspaceHistory')).to_be_hidden()
            field.fill('gallery-keyword')
            library_buttons=f.locator('#tools')
            library_buttons.get_by_role('button',name='Documents',exact=True).click()
            expect(field).to_have_value('')
            field.fill('docs-keyword')
            library_buttons.get_by_role('button',name='Favorites',exact=True).click()
            expect(field).to_have_value('')
            field.fill('favorites-keyword')
            library_buttons.get_by_role('button',name='Gallery',exact=True).click()
            expect(field).to_have_value('gallery-keyword')
            library_buttons.get_by_role('button',name='Documents',exact=True).click()
            expect(field).to_have_value('docs-keyword')
            library_buttons.get_by_role('button',name='Favorites',exact=True).click()
            expect(field).to_have_value('favorites-keyword')
            library_buttons.get_by_role('button',name='Chat',exact=True).click()
            expect(field).to_have_attribute('type','text')
            expect(field).to_have_value('Manual title')
            expect(f.locator('#msg')).to_have_value('retained draft')
            page.locator('#workspaceHistory').click()
            f.locator('#historyQuery').fill('Manual title');f.locator('#historyAdd').click()
            expect(f.locator('#historyList button')).to_have_count(1)
            f.locator('#historyQuery').fill('not present');f.locator('#historyAdd').click()
            expect(f.locator('#historyList')).to_contain_text('No matching chats')
            f.locator('#historyTags button').last.click()
            expect(f.locator('#historyList button')).to_have_count(1)
            f.locator('#historyClose').click()
            f.locator('#msg').fill('interrupt fixture');f.locator('#send').click()
            expect(f.locator('#notice')).to_contain_text('Model API error',timeout=10000)
            assert len(stream_requests)==3
            page.wait_for_timeout(500)
            page.reload()
            expect(f.locator('body')).to_have_attribute('data-ready','true',timeout=10000)
            expect(f.locator('.msgrow:not(.self)').last).to_contain_text('Partial recovery fixture')
            assert len(stream_requests)==3
            # V17: defaults are set only by explicitly saving; reopening old rooms is isolated.
            def model_setup():
                if f.locator('#plus').get_attribute('aria-expanded')=='true':
                    f.locator('#plus').click()
                f.locator('#plus').click()
                f.locator('#tools button').filter(has_text='Agent').click()
                f.locator('#tools button').filter(has_text='Model setup').click()
            page.locator('#workspaceNewChat').click()
            expect(page.locator('#workspaceChatName')).not_to_have_value('Manual title')
            model_setup()
            choose_model('luna')
            f.locator('#key').fill('fixture-byok-key')
            f.locator('#profileLevel').fill('2')
            expect(f.locator('#profileDisplay')).to_have_text('L2')
            f.locator('#bind').click()
            expect(f.locator('#status')).to_contain_text('Verified')
            expect(f.locator('#key')).to_have_value('')
            f.locator('#config [data-close=config]').first.click()
            page.locator('#workspaceNewChat').click()
            model_setup()
            expect(f.locator('#model')).to_have_value('luna')
            expect(f.locator('#profileLevel')).to_have_value('2')
            expect(f.locator('#key')).to_have_value('')
            expect(f.locator('#binding')).to_contain_text('••••')
            expect(f.locator('#bind')).to_be_enabled()
            choose_model('none')
            expect(f.locator('#profileRow')).to_be_hidden()
            f.locator('#bind').click()
            expect(f.locator('#status')).to_contain_text('Verified')
            f.locator('#config [data-close=config]').first.click()
            f.locator('#msg').fill('No remote reply')
            f.locator('#send').click()
            expect(f.locator('.self').last).to_contain_text('No remote reply')
            page.wait_for_timeout(500)
            page.reload()
            expect(f.locator('body')).to_have_attribute('data-ready','true',timeout=10000)
            model_setup()
            expect(f.locator('#model')).to_have_value('none')
            expect(f.locator('#profileRow')).to_be_hidden()
            choose_model('luna')
            expect(f.locator('#bind')).to_be_enabled()
            expect(f.locator('#profileLevel')).to_have_value('2')
            f.locator('#config [data-close=config]').first.click()
            page.locator('#workspaceHistory').click()
            f.locator('#historyQuery').fill('Manual title');f.locator('#historyAdd').click()
            f.locator('#historyList button').first.click()
            expect(page.locator('#workspaceChatName')).to_have_value('Manual title')
            model_setup()
            expect(f.locator('#model')).to_have_value('web')
            expect(f.locator('#profileLevel')).to_have_value('3')
            assert len(stream_requests)==3
            assert not errors,errors
            browser.close()
        finally: server.terminate();server.wait()
if __name__=='__main__':main()
