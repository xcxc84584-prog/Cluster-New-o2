"""Browser UI fixture only: room grant consent, one-time display, and revoke."""
import functools
import http.server
import os
from pathlib import Path
import threading

from playwright.sync_api import expect, sync_playwright

ROOT=Path(__file__).resolve().parents[1]
SHELL='''<html lang="zh-Hant"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/modules/wps/panel.css"><style>
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:8px;font:14px system-ui;--fg:#231a35;--bg:#f6e9ff;--border:#876caa;--muted:#5d4e6a;--selected:#52217f;--selected-fg:white;--selected-edge:#6f418a;--control-border:#876caa;--error:#912a2a;color:var(--fg);background:var(--bg)}
</style></head><body><main id="host"></main></body></html>'''
SETUP="""async()=>{
 const {createCommandCore}=await import('/modules/command-core/index.mjs');
 const {mountWpsPanel}=await import('/modules/wps/panel.mjs');
 const core=createCommandCore({actorId:'fixture',storage:localStorage,engine:{execute:async()=>({ok:true})}, approve:async()=> 'reject',audit:()=>true});
 let context={roomId:'room-1',title:'Design room',ttlSeconds:300};
 const rows=[{id:'session-1',channel:'channel-1',name:'Local fixture agent',online:true,expires_at:new Date(Date.now()+900000).toISOString()}];
 let requests=[], revokes=[], copies=[], metadata=[];
 Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>copies.push(value)}});
 const panel=mountWpsPanel(document.querySelector('#host'),{
  core,mounts:{list:async()=>[]},readLogs:()=>[],
  agent:{list:async()=>rows,settings:async()=>({session_minutes:60,task_seconds:360,json_mib:8})},
  artifactBindingContext:()=>context,listArtifactBindings:()=>metadata,
  issueArtifactBinding:async options=>{
   requests.push(options);
   const binding={binding_id:'binding-1',session_id:options.sessionId,channel:options.channel,room:options.roomId,expires_at:new Date(Date.now()+300000).toISOString()};
   metadata.push(binding);
   return {...binding,grant:'opaque-fixture-secret-not-logged'};
  },
  revokeArtifactBinding:async id=>{revokes.push(id);metadata=metadata.filter(row=>row.binding_id!==id);}
 });
 window.fixture={localize:i=>panel.setLanguage(i),receipts:()=>({requests,revokes,copies}),setContext:value=>{context=value;panel.refresh();}};
}"""


def main():
    handler=functools.partial(http.server.SimpleHTTPRequestHandler,directory=str(ROOT))
    with http.server.ThreadingHTTPServer(('127.0.0.1',0),handler) as server,sync_playwright() as p:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
        page=browser.new_page(viewport={'width':320,'height':710})
        page.route('**/binding-fixture.html',lambda route:route.fulfill(body=SHELL,content_type='text/html'))
        page.goto(f'http://127.0.0.1:{server.server_port}/binding-fixture.html')
        page.evaluate(SETUP)
        control=lambda key:page.locator(f'[data-id="{key}"]')
        page.locator('.wps-tabs [data-tab=settings]').click()
        expect(control('artifactSession').locator('option')).to_have_count(2)
        control('artifactSession').select_option('session-1')
        expect(control('artifactAsk')).to_be_enabled()
        control('artifactAsk').click()
        consent=control('artifactConsent')
        expect(consent).to_be_visible()
        expect(consent).to_contain_text('Design room')
        expect(consent).to_contain_text('Local fixture agent')
        expect(consent).to_contain_text('300')
        expect(consent).to_contain_text('artifact_cli')
        assert not page.evaluate('fixture.receipts().requests')
        control('artifactConsentCancel').click()
        expect(consent).to_be_hidden()
        assert not page.evaluate('fixture.receipts().requests')
        # Never bind a new room which replaced the confirmed one.
        control('artifactAsk').click()
        page.evaluate("fixture.setContext({roomId:'another',title:'Other room',ttlSeconds:300})")
        control('artifactConsentConfirm').click()
        expect(consent).to_be_hidden()
        assert not page.evaluate('fixture.receipts().requests')
        page.evaluate("fixture.setContext({roomId:'room-1',title:'Design room',ttlSeconds:300})")
        control('artifactAsk').click()
        control('artifactConsentConfirm').click()
        expect(control('artifactSecret')).to_be_visible()
        expect(control('artifactGrantValue')).to_have_attribute('type','password')
        expect(control('artifactGrantValue')).to_have_value('opaque-fixture-secret-not-logged')
        expect(control('artifactSecret')).to_contain_text('artifact_cli')
        assert page.evaluate('fixture.receipts().requests')==[{'sessionId':'session-1','channel':'channel-1','roomId':'room-1'}]
        assert not page.evaluate('fixture.receipts().copies')
        control('artifactReveal').click()
        expect(control('artifactGrantValue')).to_have_attribute('type','text')
        control('artifactCopy').click()
        assert page.evaluate('fixture.receipts().copies')==['opaque-fixture-secret-not-logged']
        control('artifactDone').click()
        expect(control('artifactSecret')).to_be_hidden()
        expect(control('artifactGrantValue')).to_have_value('')
        expect(control('artifactGrantValue')).to_have_attribute('type','password')
        expect(control('artifactBindingList')).to_contain_text('Design room')
        expect(control('artifactBindingList')).not_to_contain_text('opaque-fixture-secret-not-logged')
        assert page.evaluate('!Object.values(localStorage).some(v=>v.includes("opaque-fixture-secret-not-logged"))')
        for i in range(6):
            page.evaluate('i=>fixture.localize(i)',i)
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        control('artifactBindingList').locator('button').click()
        expect(consent).to_be_visible()
        assert not page.evaluate('fixture.receipts().revokes')
        control('artifactConsentConfirm').click()
        expect(consent).to_be_hidden()
        expect(control('artifactBindingList').locator('button')).to_have_count(0)
        assert page.evaluate('fixture.receipts().revokes')==['binding-1']
        page.evaluate('fixture.setContext(null)')
        expect(control('artifactAsk')).to_be_disabled()
        expect(control('artifactRoomNeeded')).to_be_visible()
        browser.close()


if __name__=='__main__':
    main()
