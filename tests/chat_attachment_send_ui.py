"""Real Chromium and IndexedDB through the Chat composer, with controlled model SSE.
Provider payload validation is separately covered by backend/test/chat-attachments.test.mjs.
"""
import base64
import json
import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aMkAAAAASUVORK5CYII=')

def main():
    with TemporaryDirectory() as temp, sync_playwright() as p:
        key, cert = [str(Path(temp)/n) for n in ('key.pem','cert.pem')]
        subprocess.run(['openssl','req','-newkey','rsa:2048','-nodes','-x509','-days','1',
                        '-subj','/CN=127.0.0.1','-keyout',key,'-out',cert],check=True,capture_output=True)
        server = subprocess.Popen(['node',str(ROOT/'tests/fixtures/oauth-ui.mjs'),key,cert],
                                  stdout=subprocess.PIPE,text=True)
        try:
            origin = server.stdout.readline().strip()
            browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            context = browser.new_context(ignore_https_errors=True,viewport={'width':375,'height':800})
            requests=[]; mode=['success']; errors=[]
            def model(route):
                b=route.request.post_data_json
                if b['op']=='verify':
                    route.fulfill(json={'output':{'modelId':b.get('modelId') or 'gpt-6-luna'}});return
                if b['op']!='stream':
                    route.fulfill(json={'output':{'used':0,'limit':100000,'modelId':'gpt-6-luna','cancelled':True}});return
                requests.append(b)
                if mode[0]=='failed':
                    route.fulfill(status=422,json={'error':{'code':'CHAT_MODEL_ATTACHMENT_UNSUPPORTED'}});return
                if mode[0]=='unknown':
                    route.abort();return
                event={'choices':[{'delta':{'content':'Attachment fixture read'},'finish_reason':'stop'}],
                       'usage':{'prompt_tokens':3,'completion_tokens':2}}
                route.fulfill(content_type='text/event-stream',body='data: '+json.dumps(event)+'\n\ndata: [DONE]\n\n')
            context.route('**/api/v1/chat', model)
            page=context.new_page();page.on('pageerror',lambda e:errors.append(str(e)))
            page.goto(origin+'/signin');page.get_by_role('link',name='Google 登入').click()
            page.wait_for_url(origin+'/cloud/workspace')
            page.locator('#explorerToggle').click();page.locator('#chatNav').click();page.locator('#explorerToggle').click()
            f=page.frame_locator('#chatFrame')
            expect(f.locator('body')).to_have_attribute('data-ready','true')
            page.evaluate('()=>{const l=document.querySelector("#lang");l.value="1";l.dispatchEvent(new Event("change"))}')
            f.locator('#plus').click();f.locator('#tools button').filter(has_text='Agent').click()
            f.locator('#tools button').filter(has_text='Model setup').click()
            f.locator('#modelPickerToggle').click();f.locator('#modelOptions [data-mode="luna"]').click()
            f.locator('#key').fill('fixture-attachment-personal-key');f.locator('#bind').click()
            expect(f.locator('#status')).to_contain_text('Verified')
            f.locator('#config [data-close=config]').first.click()
            files=[{'name':'code.cpp','mimeType':'text/plain','buffer':b'int main() { return 0; }'},
                   {'name':'sky.png','mimeType':'image/png','buffer':PNG}]
            def select(values):
                f.locator('#attachInput').set_input_files(values)
                expect(f.locator('#send')).to_be_enabled()
                expect(f.locator('#pending')).not_to_be_empty()
            def wait_requests(count):
                for _ in range(200):
                    if len(requests)>=count: break
                    page.wait_for_timeout(50)
                assert len(requests)==count,len(requests)
            def last_user():
                return [m for m in requests[-1]['messages'] if m['role']=='user'][-1]['content']
            # Invalid batch is all-or-nothing. No upload auto-starts the Agent.
            f.locator('#attachInput').set_input_files([files[0],{'name':'huge.txt','mimeType':'text/plain','buffer':b'x'*(20*1024*1024+1)}])
            expect(f.locator('#notice')).to_contain_text('Attachment size or count limit exceeded')
            expect(f.locator('#pending')).to_be_empty()
            assert not requests
            select(files);page.wait_for_timeout(250);assert not requests
            # Reload persists pending data and personal key. No hidden model call.
            page.reload();expect(f.locator('body')).to_have_attribute('data-ready','true')
            expect(f.locator('#pending')).not_to_be_empty();expect(f.locator('#msg')).to_have_value('')
            assert not requests
            f.locator('#send').evaluate('e=>{e.click();e.click()}')
            expect(f.locator('.runhead').last).to_contain_text('Completed',timeout=12000)
            assert len(requests)==1
            expect(f.locator('.msgrow.self')).to_have_count(1)
            expect(f.locator('.msgrow.self .message')).to_have_count(0)
            parts=last_user();assert [x['type'] for x in parts]==['input_file','input_image']
            assert base64.b64decode(parts[0]['file_data'].split(',')[1])==files[0]['buffer']
            assert base64.b64decode(parts[1]['image_url'].split(',')[1])==PNG
            assert requests[-1]['key']=='fixture-attachment-personal-key'
            # Text + attachment same user message, one request and one stable task.
            select([{'name':'new.txt','mimeType':'text/plain','buffer':b'fresh'}])
            f.locator('#msg').fill('Read it')
            f.locator('#send').click();wait_requests(2)
            expect(f.locator('.runhead').last).to_contain_text('Completed')
            assert len(requests)==2 and last_user()[0]=={'type':'input_text','text':'Read it'}
            expect(f.locator('.msgrow.self')).to_have_count(2)
            # Plain text remains plain text; historical inputs retain native files.
            f.locator('#msg').fill('Next')
            f.locator('#send').click();wait_requests(3);expect(f.locator('.runhead').last).to_contain_text('Completed')
            assert len(requests)==3 and last_user()=='Next'
            # Known failure can retry the same committed user message after reload,
            # with a different explicit task identity and the exact stored bytes.
            mode[0]='failed';select([{'name':'retry.md','mimeType':'text/markdown','buffer':b'# preserve'}])
            f.locator('#send').click()
            expect(f.locator('.rundiag').last).to_contain_text('CHAT_MODEL_ATTACHMENT_UNSUPPORTED')
            assert len(requests)==4
            failed_id=requests[-1]['taskId'];failed_parts=last_user()
            expect(f.locator('.msgrow.self')).to_have_count(4)
            page.reload();expect(f.locator('body')).to_have_attribute('data-ready','true')
            expect(f.locator('[data-retry-attachment]')).to_be_visible()
            assert len(requests)==4
            mode[0]='success';f.locator('[data-retry-attachment]').click();wait_requests(5)
            expect(f.locator('.runhead').last).to_contain_text('Completed')
            assert len(requests)==5 and last_user()==failed_parts and requests[-1]['taskId']!=failed_id
            expect(f.locator('.msgrow.self')).to_have_count(4)
            # Unsupported local file never contacts model; previous attachments
            # remain intact. Explicit retry stays unavailable in the shared web mode.
            select([{'name':'unsupported.zip','mimeType':'application/zip','buffer':b'PK'}])
            f.locator('#send').click()
            expect(f.locator('.rundiag').last).to_contain_text('CHAT_ATTACHMENT_FORMAT_UNSUPPORTED')
            assert len(requests)==5
            expect(f.locator('.msgrow.self')).to_have_count(5)
            # Another tab can observe (not mutate) the same persisted messages.
            watcher=context.new_page();watcher.goto(origin+'/cloud/workspace')
            watch=watcher.frame_locator('#chatFrame')
            expect(watch.locator('body')).to_have_attribute('data-ready','true')
            watcher.locator('#workspaceHistory').click()
            watch.locator('.history-row').first.click()
            expect(watch.locator('body')).to_have_attribute('data-room-observer','')
            expect(watch.locator('.msgrow.self')).to_have_count(5)
            expect(watch.locator('[data-retry-attachment]')).to_have_count(0)
            assert len(requests)==5
            watcher.close()
            # Failed local-only attachment does not turn the rest of the chat into
            # an implicit retry loop.
            f.locator('#msg').fill('Continue without failed file')
            f.locator('#send').click();wait_requests(6)
            expect(f.locator('.runhead').last).to_contain_text('Completed')
            assert last_user()=='Continue without failed file'
            assert 'unsupported.zip' not in json.dumps(requests[-1]['messages'])
            assert not errors,errors
            print('PASS: pure/mixed/multiple/plain attachment send; no auto-send; atomic invalid batch; double click; reload and same-message retry; unsupported preflight; observer lock.')
            browser.close()
        finally:
            server.terminate();server.wait(timeout=10)
if __name__=='__main__':
    main()
