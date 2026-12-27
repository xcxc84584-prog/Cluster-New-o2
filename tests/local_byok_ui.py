"""Real Chromium: personal-key model + local WPS continue during Worker outage.
All model calls are protocol fixtures; no real provider key or paid request."""
import os, json, subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright, expect
ROOT=Path(__file__).resolve().parents[1]

def main():
    with TemporaryDirectory() as temp,sync_playwright() as p:
        key,cert=[str(Path(temp)/n) for n in ('key.pem','cert.pem')]
        subprocess.run(['openssl','req','-newkey','rsa:2048','-nodes','-x509','-days','1','-subj','/CN=127.0.0.1','-keyout',key,'-out',cert],check=True,capture_output=True)
        server=subprocess.Popen(['node',str(ROOT/'tests/fixtures/oauth-ui.mjs'),key,cert,'local-byok'],stdout=subprocess.PIPE,text=True)
        try:
            origin=server.stdout.readline().strip()
            browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            context=browser.new_context(ignore_https_errors=True,viewport={'width':390,'height':800})
            page=context.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
            cloud_streams=[];direct=[];outage=False;cloud_sessions=[]
            def worker_model(route):
                body=route.request.post_data_json
                if body['op']=='verify':
                    route.fulfill(json={'output':{'modelId':body.get('modelId') or 'fixture-model','quota':{'used':0,'limit':100000}}});return
                if body['op']=='quota':
                    route.fulfill(json={'output':{'used':0,'limit':100000,'modelId':'gpt-6-luna','configured':True}});return
                cloud_streams.append(body);route.fulfill(status=503,json={'error':{'code':'CHAT_STORAGE_UNAVAILABLE'}})
            def session(route):
                if outage:
                    cloud_sessions.append(route.request.url);route.fulfill(status=503,json={'error':{'code':'CHAT_STORAGE_UNAVAILABLE'}})
                else:route.continue_()
            def provider(route):
                headers={'access-control-allow-origin':'*','access-control-allow-headers':'authorization,content-type','access-control-allow-methods':'POST,OPTIONS'}
                if route.request.method=='OPTIONS':route.fulfill(status=204,headers=headers);return
                body=route.request.post_data_json
                assert route.request.headers['authorization']=='Bearer fixture-personal-key'
                assert body['model']=='fixture-local-model' and body['store'] is False
                direct.append(body)
                output=[]
                if len(direct)==1:
                    output=[{'type':'function_call','id':'fc_fixture','call_id':'call_fixture','name':'wps','arguments':json.dumps({'command':'wps direct system status'})}]
                    events=[]
                elif len(direct)==2:
                    assert body['input'][-1]['type']=='function_call_output'
                    assert 'SUCCESS' in body['input'][-1]['output']
                    output=[{'type':'function_call','id':'fc_artifact','call_id':'call_artifact','name':'artifact_cli','arguments':json.dumps({'command':'artifact text create --name local.txt','content':None})}]
                    events=[]
                else:
                    assert body['input'][-1]['type']=='function_call_output'
                    assert json.loads(body['input'][-1]['output'])['status']=='SUCCESS'
                    events=[{'type':'response.output_text.delta','delta':'Local-first success'}]
                events.append({'type':'response.completed','response':{'status':'completed','model':'fixture-local-model','output':output,'usage':{'input_tokens':10,'output_tokens':2,'total_tokens':12}}})
                route.fulfill(status=200,headers=headers,content_type='text/event-stream',body=''.join('data: '+json.dumps(e)+'\n\n' for e in events))
            page.route('https://api.openai.com/**',provider)
            page.route('**/api/v1/chat',worker_model);page.route('**/api/v1/auth/session',session)
            page.goto(origin+'/signin');page.get_by_role('link',name='Google 登入').click();page.wait_for_url(origin+'/cloud/workspace')
            page.locator('#explorerToggle').click();page.locator('#chatNav').click();page.locator('#explorerToggle').click()
            f=page.frame_locator('#chatFrame');expect(f.locator('body')).to_have_attribute('data-ready','true',timeout=15000)
            page.evaluate('()=>{const l=document.querySelector("#lang");l.value="1";l.dispatchEvent(new Event("change"))}')
            f.locator('#plus').click();f.locator('#tools button').filter(has_text='Agent').click();f.locator('#tools button').filter(has_text='Model setup').click()
            f.locator('#modelPickerToggle').click();f.locator('#modelOptions [data-mode="custom"]').click()
            f.locator('#modelId').fill('fixture-local-model');f.locator('#key').fill('fixture-personal-key')
            f.locator('#bind').click();expect(f.locator('#status')).to_contain_text('Verified')
            f.locator('#config [data-close=config]').first.click()
            outage=True
            f.locator('#msg').fill('Local tool during Worker outage');f.locator('#send').click()
            expect(f.locator('.msgrow:not(.self)')).to_contain_text('Local-first success',timeout=15000)
            expect(f.locator('.runhead')).to_contain_text('Completed')
            assert len(direct)==3 and not cloud_streams and not cloud_sessions,(len(direct),cloud_streams,cloud_sessions)
            assert not errors,errors
            browser.close()
            print('Local BYOK: direct three-round WPS and Artifact during cloud outage, no cloud model or per-tool auth request')
        finally:
            server.terminate();server.wait(timeout=10)

if __name__=='__main__':main()
