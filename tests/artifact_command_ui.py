"""Browser fixture for Web commands: common registry, policy, payload and audit UI.

The callback below deliberately controls document storage; the full chat/Artifact
suite exercises durable writes. This test does not claim a live model call.
"""
import functools
import http.server
import os
from pathlib import Path
import threading
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SHELL = """<html lang="zh-Hant"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/modules/wps/panel.css"><style>
body{margin:8px;font:14px system-ui;--fg:#231a35;--bg:#f6e9ff;--border:#876caa;--muted:#5d4e6a;--selected:#52217f;--selected-fg:white;--selected-edge:#6f418a;--control-border:#876caa;--error:#912a2a;color:var(--fg);background:var(--bg)}
*{box-sizing:border-box} [hidden]{display:none!important} .wps-panel pre{overflow:auto}
</style></head><body><main id="host"></main></body></html>"""
SETUP = """async()=>{
 const {createCommandCore}=await import('/modules/command-core/index.mjs');
 const {mountWpsPanel}=await import('/modules/wps/panel.mjs');
 const {ARTIFACT_COMMANDS,TEXT_COMMANDS}=await import('/modules/artifact/registry.mjs');
 const {defaultPluginRegistry}=await import('/modules/plugin-core/registry.mjs');
 let panel, received, seq=0;
 const events=[],collabCalls=[];
 const note=event=>{events.unshift(event);panel?.refreshHistory();return true;};
 const core=createCommandCore({actorId:'fixture',storage:localStorage,engine:{execute:async()=>({ok:true})},
   approve:detail=>panel.authorization(detail),audit:note,verifyPluginSession:()=>true,collabApi:async(op,args)=>{collabCalls.push({op,args});return {runtimeEnabled:true,mergeEnabled:false,mode:'READ_ONLY'}}});
 panel=mountWpsPanel(document.querySelector('#host'),{core,mounts:{list:async()=>[]},readLogs:()=>events,
  executeArtifact:async({command,content,signal})=>{
   const commandPath=command.trim().split(/\\s+/).slice(0,3).join(' '), descriptor=[...ARTIFACT_COMMANDS,...TEXT_COMMANDS].find(c=>c.path===commandPath);
   if(!descriptor)throw Error('UNKNOWN');
   const operation_id='op-'+(++seq);
   const attrs={command:descriptor.path,source_channel:'web',artifact_id:'art_fixture'};
   received={command,content};
   let status='SUCCESS',error=null;
   try{
    const guard=await core.authorizeArtifact({commandId:descriptor.id,source:'web',roomId:'room-a',
      artifactId:'art_fixture',operationId:operation_id},{verify:()=>true,signal});
    guard();
   }catch(e){status=e.code==='COMMAND_DENIED'?'DENIED':'ERROR';error=e.code;}
   note({event_type:'ARTIFACT_END',operation_id,event_id:operation_id,timestamp_utc:new Date().toISOString(),task_id:'fixture-task',actor_id:'fixture',status,error_code:error,attributes:attrs});
   return {status,error};
  }});
 window.fixture={pluginCommands:()=>defaultPluginRegistry.commands,review:()=>{window.reviewResult=null;void core.authorizeArtifact({source:'chat',commandId:'artifact.pdf.review-page',
  roomId:'room-a',artifactId:'art_review',page:2,revision:4},{verify:()=>true}).then(g=>{window.reviewResult=g();});},localize:i=>panel.setLanguage(i),received:()=>received,collabCalls:()=>collabCalls,description:(locale)=>ARTIFACT_COMMANDS.find(x=>x.path==='artifact md commit').description[locale],textDescription:(locale)=>TEXT_COMMANDS.find(x=>x.path==='artifact text read-range').description[locale]};
}"""


def main():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as p:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
        page = browser.new_page(accept_downloads=True, viewport={'width':360,'height':740})
        page.route('**/artifact-fixture.html', lambda route: route.fulfill(body=SHELL,content_type='text/html'))
        page.goto(f'http://127.0.0.1:{server.server_port}/artifact-fixture.html')
        page.evaluate(SETUP)
        row = lambda path: page.locator('[data-command="'+path+'"]')
        control = lambda name: page.locator('[data-id="'+name+'"]')
        expect(row('artifact md')).to_have_count(0)
        def expand(path):
            b = row(path).locator('.wps-name')
            if b.get_attribute('aria-expanded') == 'false':
                b.click()
        expand('pdf')
        expand('pdf file')
        expect(row('pdf file read')).to_be_visible()
        expect(row('pdf').locator('.wps-mode')).to_have_count(0)
        expand('artifact')
        expand('artifact md')
        expand('wps')
        expand('wps direct')
        expand('wps direct file')
        expand('md')
        expand('md file')
        expand('md fold')
        expand('md document')
        expect(page.locator('[data-command^="artifact md "]')).to_have_count(9)
        expect(row('wps direct file read')).to_be_visible()
        expect(page.locator('[data-command^="md "] .wps-mode')).to_have_count(12)
        expect(row('wps stream')).to_be_visible()
        expect(page.get_by_text('Stream (s)',exact=True)).to_have_count(1)
        expect(page.get_by_text('Collab (c)',exact=True)).to_have_count(1)
        expect(row('wps collab').locator('.wps-mode')).to_have_text('AUTO')
        expect(control('tree').get_by_text('Not implemented',exact=True)).to_have_count(0)
        control('search').fill('Collab (c)')
        expect(row('wps collab')).to_be_visible()
        expect(page.get_by_text('Collab (c)',exact=True)).to_have_count(1)
        control('search').fill('wps collab merge commit')
        row('wps collab merge commit').locator('.wps-mode').click()
        expect(control('choices').locator('button')).to_have_count(3)
        control('choices').locator('button').filter(has_text='AUTO').click()
        control('save').first.click()
        expect(row('wps collab merge commit').locator('.wps-mode')).to_have_text('AUTO')
        row('wps collab merge commit').locator('.wps-mode').click()
        control('choices').locator('button').filter(has_text='QUERY').click()
        control('save').first.click()
        expect(row('wps collab merge commit').locator('.wps-mode')).to_have_text('QUERY')
        control('search').fill('md document search')
        expect(row('md document search')).to_be_visible()
        expect(row('md file append')).to_have_count(0)
        control('refresh').click()
        expect(row('md file')).to_have_count(0)
        page.reload()
        page.evaluate(SETUP)
        expect(row('md file')).to_have_count(0)
        expand('md')
        expand('md file')
        expand('wps')
        expand('wps direct')
        expand('wps direct file')
        row('md file append').locator('.wps-mode').click()
        expect(control('editpath')).to_contain_text('wps direct file append')
        control('choices').locator('button').filter(has_text='DENY').click()
        control('save').first.click()
        expect(row('md file append').locator('.wps-mode')).to_have_text('DENY')
        expect(row('wps direct file append').locator('.wps-mode')).to_have_text('DENY')

        for i, locale in enumerate(('zh','en','fr','ja','es','hi')):
            page.evaluate('i=>fixture.localize(i)',i)
            desc=page.evaluate('l=>fixture.description(l)',locale)
            control('search').fill(desc)
            expect(page.locator('[data-command^="artifact md "]')).to_have_count(1)
            expect(row('artifact md commit')).to_contain_text(desc)
        page.evaluate('fixture.localize(1)')
        control('search').fill('artifact md')
        expect(page.locator('[data-command^="artifact md "]')).to_have_count(9)
        control('refresh').click()
        expect(row('artifact md')).to_have_count(0)
        expand('artifact')
        expand('artifact md')
        page.reload()
        page.evaluate(SETUP)
        expect(row('artifact md write')).to_be_visible()
        page.evaluate('fixture.localize(1)')
        row('artifact md').locator('.wps-name').click()
        expect(page.locator('[data-command^="artifact md "]')).to_have_count(0)
        row('artifact md').locator('.wps-name').click()
        row('artifact md write').locator('.wps-name').click()
        expect(page.locator('.wps-usage')).to_contain_text('--content-ref')
        with page.expect_download() as request:
            control('download').click()
        exported = Path(request.value.path()).read_text()
        assert all('artifact md '+x in exported for x in ('create','write','append','read','inspect','validate','commit','export','delete'))
        assert 'wps direct file read' in exported
        assert '## wps stream resume' in exported
        assert '## wps collab runtime run' in exported
        assert '## wps collab runtime stop' in exported
        assert '## artifact pdf review-page' in exported and 'Chat only · explicit permission policy' in exported
        assert '## md document patch' in exported
        assert '## md file append' in exported and 'Internal only · '+chr(96)+'wps direct file append' in exported
        row('artifact md write').locator('.wps-mode').click()
        control('choices').locator('button').filter(has_text='QUERY').click()
        control('save').first.click()
        expect(row('artifact md write').locator('.wps-mode')).to_have_text('QUERY')
        control('state').select_option('QUERY')
        expect(page.locator('[data-command^="artifact md "]')).to_have_count(1)
        control('state').select_option('')
        page.locator('.wps-cli summary').click()
        control('input').fill('artifact md write --id art_fixture')
        expect(control('payload')).to_be_visible()
        expect(control('mounts')).to_be_hidden()
        control('payload').fill('# Private test content')
        control('run').click()
        expect(control('auth')).to_contain_text('room-a')
        expect(control('auth')).not_to_contain_text('Private test content')
        control('once').click()
        expect(control('output')).to_contain_text('SUCCESS')
        assert page.evaluate('fixture.received().command.endsWith("--content-ref content_inline")')
        assert page.evaluate('fixture.received().content')=='# Private test content'
        control('input').fill('wps collab runtime create --prompt "test collaboration" --budget 12000')
        control('run').click()
        expect(control('auth')).to_contain_text('12000')
        expect(control('always')).to_be_hidden()
        assert page.evaluate('fixture.collabCalls().length')==0
        control('once').click()
        expect(control('output')).to_contain_text('"runtimeEnabled": true')
        assert page.evaluate('fixture.collabCalls()[0].op')=='create'
        control('input').fill('wps collab factor inspect')
        control('run').click()
        expect(control('output')).to_contain_text('"runtimeEnabled": true')
        page.wait_for_function('fixture.collabCalls().length>=2')
        assert page.evaluate('fixture.collabCalls()[1].op')=='status'
        page.locator('.wps-tabs [data-tab=logs]').click()
        control('logsearch').fill('art_fixture')
        record = page.locator('.wps-record')
        expect(record).to_have_count(1)
        record.locator('summary').click()
        expect(record.locator('pre')).to_contain_text('"source_channel": "web"')
        expect(record.locator('pre')).not_to_contain_text('Private test content')
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        page.evaluate('fixture.localize(1); fixture.review()')
        expect(control('auth')).to_contain_text('Send only this page image to the current AI model, not the PDF.')
        expect(control('auth')).to_contain_text('2 / 4')
        expect(control('always')).to_be_hidden()
        control('once').click()
        page.wait_for_function('reviewResult === true')
        page.locator('.wps-tabs [data-tab=tree]').click()
        control('search').fill('artifact pdf review-page')
        row('artifact pdf review-page').locator('.wps-mode').click()
        expect(control('choices').locator('button')).to_have_count(3)
        control('choices').locator('button').filter(has_text='AUTO').click()
        expect(control('consentWarning')).to_contain_text('without asking per page')
        control('save').first.click()
        expect(row('artifact pdf review-page').locator('.wps-mode')).to_have_text('AUTO')
        page.evaluate('fixture.review()')
        page.wait_for_function('reviewResult === true')
        expect(control('auth')).to_be_hidden()
        # Text uses the same registry, localized search, permissions and gateway.
        control('search').fill('artifact text')
        expect(page.locator('[data-command^="artifact text "]')).to_have_count(11)
        actions=('create','write','append','read','read-range','inspect','patch','validate','commit','export','delete')
        for action in actions:
            expect(row('artifact text '+action).locator('.wps-mode')).to_have_text('AUTO')
            assert '## artifact text '+action in exported
        for i, locale in enumerate(('zh','en','fr','ja','es','hi')):
            page.evaluate('i=>fixture.localize(i)',i)
            description=page.evaluate('l=>fixture.textDescription(l)',locale)
            control('search').fill(description)
            expect(row('artifact text read-range')).to_contain_text(description)
        page.evaluate('fixture.localize(1)')
        control('search').fill('artifact text patch')
        row('artifact text patch').locator('.wps-mode').click()
        control('choices').locator('button').filter(has_text='DENY').click()
        control('save').first.click()
        expect(row('artifact text patch').locator('.wps-mode')).to_have_text('DENY')
        control('input').fill('artifact text patch --id art_fixture --offset 0 --delete-length 0')
        expect(control('payload')).to_be_visible()
        expect(control('mounts')).to_be_hidden()
        control('payload').fill('native text')
        control('run').click()
        expect(control('output')).to_contain_text('DENIED')
        row('artifact text patch').locator('.wps-mode').click()
        control('choices').locator('button').filter(has_text='QUERY').click()
        control('save').first.click()
        control('run').click()
        expect(control('auth')).to_contain_text('room-a')
        control('once').click()
        expect(control('output')).to_contain_text('SUCCESS')
        assert page.evaluate('fixture.received().content')=='native text'

        # Imagine/Web are registry-backed leaves; tests use the real command core
        # and gateway, without a production model or search-provider credential.
        control('refresh').click()
        for root in ('imagine', 'web'):
            expect(row(root)).to_be_visible()
            expect(page.locator('[data-command^="'+root+' "]')).to_have_count(0)
        expand('imagine')
        expect(page.locator('[data-command^="imagine "]')).to_have_count(7)
        expand('web')
        for branch in ('web http','web provider','web model_server'):
            expand(branch)
        specs=page.evaluate('fixture.pluginCommands()')
        assert len(specs)==22
        for spec in specs:
            expect(row(spec['path'])).to_have_count(1)
            assert ('## '+spec['path']+'\n') in exported
        page.reload()
        page.evaluate(SETUP)
        expect(row('imagine inspect')).to_be_visible()
        expect(row('web model_server test')).to_be_visible()
        for i,locale in enumerate(('zh','en','fr','ja','es','hi')):
            page.evaluate('i=>fixture.localize(i)',i)
            description=next(c for c in specs if c['id']=='web.model_server.list')['description'][locale]
            control('search').fill(description)
            expect(row('web model_server list')).to_contain_text(description)
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        page.set_viewport_size({'width':1280,'height':800})
        page.evaluate("()=>{document.body.style.setProperty('--bg','#242124');document.body.style.setProperty('--fg','#f8efed')}")
        page.evaluate('fixture.localize(1)')
        control('search').fill('web http post')
        expect(row('web http post').locator('.wps-mode')).to_have_text('QUERY')
        row('web http post').locator('.wps-mode').click()
        expect(control('choices').locator('button').filter(has_text='AUTO')).to_be_disabled()
        control('close').click()
        if not page.locator('.wps-cli').evaluate('(e)=>e.open'):
            page.locator('.wps-cli summary').click()
        control('input').fill('web model_server list')
        expect(control('mounts')).to_be_hidden()
        control('run').click()
        expect(control('output')).to_contain_text('"status": "SUCCESS"')
        expect(control('output')).to_contain_text('"action": "model_server.list"')
        control('input').fill('imagine inspect --source-ref unknown')
        control('run').click()
        expect(control('output')).to_contain_text('IMAGINE_SOURCE_NOT_FOUND')
        control('input').fill('web search --query example')
        control('run').click()
        expect(control('output')).to_contain_text('WEB_SEARCH_PROVIDER_UNAVAILABLE')
        control('search').fill('web model_server list')
        row('web model_server list').locator('.wps-mode').click()
        control('choices').locator('button').filter(has_text='DENY').click()
        control('save').first.click()
        expect(row('web model_server list').locator('.wps-mode')).to_have_text('DENY')
        expect(control('editor')).to_be_hidden()
        control('input').fill('web model_server list')
        expect(control('run')).to_be_enabled()
        control('run').click()
        expect(control('output')).to_contain_text('COMMAND_DENIED')
        row('web model_server list').locator('.wps-mode').click()
        control('choices').locator('button').filter(has_text='QUERY').click()
        control('save').first.click()
        expect(row('web model_server list').locator('.wps-mode')).to_have_text('QUERY')
        expect(control('editor')).to_be_hidden()
        control('run').click()
        expect(control('auth')).to_contain_text('web model_server list')
        expect(control('always')).to_be_hidden()
        control('once').click()
        expect(control('output')).to_contain_text('"status": "SUCCESS"')
        control('input').fill('web http post --url https://example.com --body-ref body')
        expect(control('payload')).to_be_visible()
        control('payload').fill('{"body":{"x":1}}')
        control('run').click()
        expect(control('auth')).to_contain_text('https://example.com')
        expect(control('always')).to_be_hidden()
        control('rejectX').click()
        expect(control('output')).to_contain_text('COMMAND_DENIED')
        browser.close()


if __name__ == '__main__':
    main()

