"""Real Chromium + Worker router; fixture persistence, no production secrets."""
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright, expect

ROOT=Path(__file__).resolve().parents[1]

def main():
    with TemporaryDirectory() as tmp, sync_playwright() as p:
        key,cert=[str(Path(tmp)/x) for x in ('key.pem','cert.pem')]
        subprocess.run(['openssl','req','-newkey','rsa:2048','-nodes','-x509','-days','1','-subj','/CN=127.0.0.1','-keyout',key,'-out',cert],check=True,capture_output=True)
        server=subprocess.Popen(['node',str(ROOT/'tests/fixtures/oauth-ui.mjs'),key,cert,'database'],stdout=subprocess.PIPE,text=True)
        try:
            origin=server.stdout.readline().strip()
            browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            ctx=browser.new_context(ignore_https_errors=True,viewport={'width':375,'height':740},reduced_motion='reduce')
            page=ctx.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
            page.goto(origin+'/database')
            login=page.locator('#databaseLogin');expect(login).to_be_visible()
            expect(page.locator('#rows .entry')).to_have_count(0)
            page.locator('#databasePassword').fill('incorrect')
            page.locator('#databaseLoginSubmit').click()
            expect(page.locator('#databaseLoginStatus')).not_to_be_empty()
            page.locator('#databasePassword').fill('fixture-database-admin-password')
            page.locator('#databaseLoginSubmit').click()
            expect(login).to_be_hidden()
            for control in ('#deleteResults','#userTab','#chatNav','#notesNav','#wpsNav','#lpsNav','#permissionNav'):
                expect(page.locator(control)).to_be_hidden()
            page.locator('#explorerToggle').click()
            expect(page.locator('#logNav')).to_be_visible()
            page.locator('#logNav').click(); page.locator('#explorerToggle').click()
            page.locator('#type').select_option('Plugin')
            page.locator('#query').fill('fixture')
            expect(page.locator('#rows .entry')).to_have_count(25)
            expect(page.locator('#metrics')).to_contain_text('62')
            first=page.locator('#rows .entry').first.get_attribute('data-event')
            # Reaching the bottom advances one bounded cursor window.
            with page.expect_request(lambda r:r.url.endswith('/api/v1/database/logs') and 'before' in r.post_data_json):
                page.locator('#rows').evaluate('el=>el.scrollTop=el.scrollHeight')
            expect(page.locator('#page')).to_have_text('2')
            expect(page.locator('#rows .entry')).to_have_count(25)
            assert page.locator('#rows').evaluate('el=>el.scrollTop')==0
            assert page.locator('#rows .entry').first.get_attribute('data-event')!=first
            page.locator('#prev').click()
            expect(page.locator('#page')).to_have_text('1')
            assert page.locator('#rows .entry').first.get_attribute('data-event')==first
            page.locator('#next').click()
            expect(page.locator('#page')).to_have_text('2')
            page.locator('#next').click()
            expect(page.locator('#rows .entry')).to_have_count(12)
            expect(page.locator('#next')).to_be_disabled()
            page.locator('#rows .entry').first.locator('summary').first.click()
            chain=page.locator('#rows .entry').first.locator('[data-chain]')
            chain.locator('summary').click()
            expect(chain.locator('.node')).to_have_count(25)
            # Query server-wide, not just current visible page, and export all batches.
            page.locator('#type').select_option('ALL')
            page.locator('#query').fill('Rare oldest fixture')
            expect(page.locator('#rows .entry')).to_have_count(1)
            expect(page.locator('#rows')).to_contain_text('Rare oldest fixture')
            with page.expect_download() as d:
                page.locator('#export').click()
            assert 'Rare oldest fixture' in d.value.path().read_text()
            page.locator('#type').select_option('Plugin')
            page.locator('#query').fill('fixture')
            expect(page.locator('#metrics')).to_contain_text('62')
            expect(page.locator('#refresh')).to_be_enabled()
            first=page.locator('#rows .entry').first.get_attribute('data-event')
            assert ctx.request.post(origin+'/__fixture/database-late-event').ok
            with page.expect_response(lambda r:r.url.endswith('/api/v1/database/logs') and
                                      'reconcile' in r.request.post_data_json) as delta:
                page.locator('#refresh').click()
            output=delta.value.json()['output']
            assert len(output['items'])==1 and len(output['order'])==25
            expect(page.locator('#rows')).to_contain_text('Late committed fixture')
            expect(page.locator('#metrics')).to_contain_text('63')
            assert page.locator('#rows .entry').first.get_attribute('data-event')==first
            assert len(set(output['order']))==25
            seen=set(output['order'])
            for number in (2,3):
                page.locator('#next').click()
                expect(page.locator('#page')).to_have_text(str(number))
                ids=set(page.locator('#rows .entry').evaluate_all('rows=>rows.map(row=>row.dataset.event)'))
                assert not seen.intersection(ids)
                seen.update(ids)
            assert len(seen)==63
            for width in (320,375,1280):
                page.set_viewport_size({'width':width,'height':740})
                for lang in range(6):
                    page.evaluate("""(lang)=>{const l=document.querySelector('#lang');l.value=String(lang);l.dispatchEvent(new Event('change'))}""",lang)
                    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'),(width,lang)
            # Real management UI, same session and Worker router with a fake provider.
            page.set_viewport_size({'width':375,'height':740})
            page.evaluate("""()=>{const l=document.querySelector('#lang');l.value='0';l.dispatchEvent(new Event('change'))}""")
            page.locator('#explorerToggle').click()
            page.locator('#databaseManagementNav').click()
            page.locator('#explorerToggle').click()
            management=page.locator('#databaseWorkspace')
            expect(management).to_be_visible()
            expect(management.locator('.db-card')).to_have_count(4)
            expect(management.locator('.db-cluster[data-cluster=DB00] summary')).to_contain_text('有狀態資料庫')
            expect(management.locator('.db-led')).to_have_count(5)
            expect(management.locator('.db-ring')).to_have_count(4)
            expect(management.locator('.db-overview>div')).to_have_count(3)
            expect(management.locator('.db-cluster[open]')).to_have_count(1)
            expect(management.locator('.db-cluster[open]')).to_have_attribute('data-cluster','DB01')
            expect(management.locator('[data-db-focus=addNode]')).to_be_disabled()
            second=management.locator('.db-cluster[data-cluster=DB02]')
            second.locator('summary').click()
            expect(second).to_have_attribute('open','')
            second.locator('summary').click()
            expect(second).not_to_have_attribute('open','')
            assert management.locator('.db-search').evaluate("e=>!e.closest('.db-scroll')")
            assert management.locator('.db-overview').evaluate("e=>!e.closest('.db-scroll')")
            first_node=management.locator('.db-cluster[data-cluster=DB01] .db-node').first
            expect(first_node.locator('.db-node-state')).to_contain_text('待驗證')
            first_node.locator('button').click()
            expect(first_node.locator('.db-node-state')).to_contain_text('連線正常')
            expect(first_node.locator('.db-node-state')).to_contain_text('結構已驗證')
            search=management.get_by_role('searchbox')
            search.fill('DB01-02')
            expect(management.locator('.db-node')).to_have_count(1)
            expect(management.locator('.db-node')).to_contain_text('驗證中')
            expect(management.locator('.db-cluster[open]')).to_have_count(1)
            search.fill('does not exist')
            expect(management.locator('.db-empty')).to_be_visible()
            search.fill('')
            for width,height in ((320,740),(390,844),(640,360),(1280,740)):
                page.set_viewport_size({'width':width,'height':height})
                for lang in range(6):
                    page.evaluate("lang=>{const l=document.querySelector('#lang');l.value=String(lang);l.dispatchEvent(new Event('change'))}", lang)
                    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'),('cluster',width,height,lang)
                    assert management.locator('.db-search-row').evaluate('e=>e.scrollWidth<=e.clientWidth'),(width,height,lang)
                    assert management.locator('.db-scroll').evaluate('e=>e.scrollWidth<=e.clientWidth && e.clientHeight>=50'),(width,height,lang)
            # DB00 has passive SQL measurements, unlike the original DB01 test.
            # All five metrics must use the full node width, not the status column.
            search.fill('DB00')
            db00=management.locator('.db-cluster[data-cluster=DB00] .db-node')
            observations=db00.locator('.db-node-observations')
            expect(observations.locator('dl>div')).to_have_count(5)
            expect(observations.locator('.db-figure-detail').first).to_have_text('(3/3)')
            expect(observations.locator('.db-figure-detail').last).to_have_text('(2/3)')
            for width,height in ((320,740),(375,740),(390,844),(640,360),(768,900),(1280,740),(1920,1080)):
                page.set_viewport_size({'width':width,'height':height})
                for lang in range(6):
                    page.evaluate("lang=>{const l=document.querySelector('#lang');l.value=String(lang);l.dispatchEvent(new Event('change'))}",lang)
                    bounds=observations.evaluate("""e=>{
                        const node=e.closest('.db-node'),metrics=e.querySelector('dl');
                        const n=node.getBoundingClientRect(),m=metrics.getBoundingClientRect();
                        const cells=[...metrics.children].map(c=>c.getBoundingClientRect());
                        const siblings=[...node.children].filter(c=>c!==e).map(c=>c.getBoundingClientRect());
                        return {full:m.width>=n.width-2&&m.left>=n.left-1&&m.right<=n.right+1,
                            below:siblings.every(c=>c.bottom<=m.top+1),
                            fits:[...metrics.children].every(c=>c.scrollWidth<=c.clientWidth+1),
                            rows:cells.map(c=>Math.round(c.top)),wide:m.width>=622};
                    }""")
                    assert bounds['full'] and bounds['below'] and bounds['fits'],(width,lang,bounds)
                    rows=bounds['rows']
                    assert len(set(rows))==(1 if bounds['wide'] else 2),(width,lang,bounds)
                    if not bounds['wide']:
                        assert rows[0]==rows[1] and rows[2]==rows[3]==rows[4],(width,lang,bounds)
                    assert management.locator('.db-scroll').evaluate('e=>e.scrollWidth<=e.clientWidth'),('DB00',width,lang)
            search.fill('')
            page.set_viewport_size({'width':375,'height':740})
            page.evaluate("()=>{const l=document.querySelector('#lang');l.value='0';l.dispatchEvent(new Event('change'))}")
            # Opening Charts starts an asynchronous all-cluster query. Capture and
            # finish it before waiting for the next metrics response, otherwise
            # the endpoint-only waiter below can accidentally capture this request.
            metrics_url='/api/v1/database/management-metrics'
            with page.expect_response(lambda r:r.url.endswith(metrics_url)) as initial:
                management.locator('.db-tabs button').last.click()
            assert initial.value.ok
            assert initial.value.request.post_data_json['cluster']=='all'
            assert initial.value.request.post_data_json['node']=='all'
            expect(management.locator('.db-chart>svg')).to_be_visible()
            expect(management.locator('.db-overview')).to_be_visible()
            expect(management.locator('.db-filters select')).to_have_count(4)
            expect(management.locator('select[data-db-focus=time] option[value="21600000"]')).to_have_count(1)
            expect(management.locator('select[data-db-focus=time] option[value="2592000000"]')).to_have_count(1)
            with page.expect_response(lambda r:r.url.endswith(metrics_url)) as selected:
                management.locator('select[data-db-focus=clusterNode]').select_option('DB01-01')
            assert selected.value.ok
            assert selected.value.request.post_data_json['cluster']=='DB01'
            assert selected.value.request.post_data_json['node']=='DB01-01'
            expect(management.locator('.db-chart>svg')).to_be_visible()
            management.get_by_role('button',name='柱狀圖').click()
            expect(management.locator('.db-chart>svg rect')).to_have_count(1)
            for width in (320,375,1280):
                page.set_viewport_size({'width':width,'height':740})
                for lang in range(6):
                    page.evaluate("""(lang)=>{const l=document.querySelector('#lang');l.value=String(lang);l.dispatchEvent(new Event('change'))}""",lang)
                    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'),('management',width,lang)
                    assert management.locator('.db-scroll').evaluate('e=>e.scrollWidth<=e.clientWidth'),(width,lang)
            for color in ('#ffffff','#000000','#6351aa','#ffc15a','#0e6e76'):
                page.evaluate("""color=>{const bg=document.querySelector('#bg');bg.value=color;bg.dispatchEvent(new Event('input'))}""",color)
                assert management.locator('.db-chart>svg').is_visible()
            page.locator('#settingsToggle').click()
            page.locator('#paletteOpen').click()
            presets=page.locator('#palGrid [data-preset]')
            expect(presets).to_have_count(9)
            for index in range(9):
                presets.nth(index).click()
                expect(presets.nth(index)).to_have_attribute('aria-pressed','true')
                assert management.locator('.db-chart>svg').is_visible()
            page.locator('#palClose').click()
            page.evaluate("""()=>{const l=document.querySelector('#lang');l.value='0';l.dispatchEvent(new Event('change'))}""")
            management.locator('.db-tabs button').nth(1).click()
            management.locator('.db-cardhead button').click()
            expect(management.locator('.db-card').last.locator('.db-node')).to_have_count(4)
            expect(management.locator('.db-cardhead').last).to_contain_text('3')
            management.get_by_role('tab').nth(3).click()
            expect(management.locator('.db-backup-row')).to_contain_text('DB01')
            expect(management.locator('.db-backup-actions button')).to_have_count(2)
            expect(management.locator('[data-db-focus=createBackup]')).to_be_disabled()
            expect(management.locator('[data-db-focus=restoreBackup]')).to_be_disabled()
            expect(management.locator('.db-backup-row')).to_contain_text('已擷取，待驗證')
            expect(management.locator('.db-backup-row')).to_contain_text('全量')
            for width,height in ((320,740),(640,360),(1280,740)):
                page.set_viewport_size({'width':width,'height':height})
                for lang in range(6):
                    page.evaluate("""lang=>{const l=document.querySelector('#lang');l.value=String(lang);l.dispatchEvent(new Event('change'))}""",lang)
                    assert management.locator('.db-scroll').evaluate('e=>e.scrollWidth<=e.clientWidth'),('backup',width,lang)
            management.get_by_role('tab').nth(3).press('ArrowRight')
            expect(management.get_by_role('tab').last).to_have_attribute('aria-selected','true')
            scope=management.locator('select[data-db-focus=module]')
            scope.select_option('execution')
            expect(management.locator('.db-chart .db-empty')).to_be_visible()
            expect(management.locator('select[data-db-focus=metric] option[value=roundTrips]')).to_have_count(1)
            page.evaluate("""()=>{const l=document.querySelector('#lang');l.value='0';l.dispatchEvent(new Event('change'))}""")
            page.locator('#explorerToggle').click()
            page.locator('#providerNav').click()
            page.locator('#explorerToggle').click()
            provider=page.locator('#providerWorkspace')
            parent=provider.get_by_role('button',name='Fixture Provider',exact=False)
            expect(parent).to_be_visible()
            parent.click()
            service=provider.get_by_role('button',name='Fixture Gateway',exact=False)
            expect(service).to_be_visible()
            expect(service).to_contain_text('0')
            service.click(button='right')
            expect(provider.get_by_role('dialog')).to_be_visible()
            expect(provider.get_by_role('dialog')).to_contain_text('Fixture region')
            provider.get_by_role('button',name='關閉',exact=True).click()
            bounds=service.bounding_box()
            page.mouse.move(bounds['x']+bounds['width']/2,bounds['y']+bounds['height']/2)
            page.mouse.down()
            expect(provider.get_by_role('dialog')).to_be_visible(timeout=2000)
            page.mouse.up()
            provider.get_by_role('button',name='關閉',exact=True).click()
            provider.get_by_role('searchbox').fill('Fixture Gateway')
            expect(parent).to_be_visible()
            page.locator('#explorerToggle').click()
            page.locator('#parameterNav').click()
            page.locator('#explorerToggle').click()
            parameters=page.locator('#parameterWorkspace')
            item=parameters.get_by_role('button',name='Fixture interval',exact=False)
            expect(item).to_contain_text('12')
            editor=parameters.get_by_role('dialog')
            with page.expect_download() as export_packet:
                parameters.get_by_role('button',name='下載參數表',exact=True).click()
            data=export_packet.value.path().read_text()
            assert 'fixture.interval' in data and 'browser-secret-canary' not in data
            with page.expect_file_chooser() as upload_packet:
                parameters.get_by_role('button',name='導入參數表',exact=True).click()
            upload_packet.value.set_files({'name':'parameters.json','mimeType':'application/json',
                'buffer':b'{"version":1,"items":[{"id":"fixture.interval","type":"integer","value":38}]}'})
            editor.get_by_role('button',name='套用',exact=True).click()
            expect(item).to_contain_text('38')
            expect(parameters.locator('.catalog-list input')).to_have_count(0)
            expect(parameters).not_to_contain_text('browser-secret-canary')
            item.click(button='right')
            editor=parameters.get_by_role('dialog')
            editor.locator('input').fill('24')
            editor.get_by_role('button',name='套用',exact=True).click()
            expect(item).to_contain_text('24')
            parameters.get_by_role('button',name='還原全部默認值',exact=True).click()
            editor.get_by_role('button',name='取消',exact=True).click()
            expect(item).to_contain_text('24')
            parameters.get_by_role('button',name='還原全部默認值',exact=True).click()
            editor.get_by_role('button',name='套用',exact=True).click()
            expect(item).to_contain_text('12')
            for width in (320,1280):
                page.set_viewport_size({'width':width,'height':740})
                for lang in range(6):
                    page.evaluate("""lang=>{const l=document.querySelector('#lang');l.value=String(lang);l.dispatchEvent(new Event('change'))}""",lang)
                    assert parameters.locator('.catalog-list').evaluate('e=>e.scrollWidth<=e.clientWidth'),(width,lang)
            page.locator('#explorerToggle').click()
            page.locator('#logNav').click()
            page.locator('#explorerToggle').click()
            expect(management).to_be_hidden()
            expect(page.locator('#logPage')).to_be_visible()
            page.locator('#toolbarToggle').click()
            expect(page.locator('#toolbarToggle')).to_have_attribute('aria-expanded','false')
            page.reload()
            expect(login).to_be_hidden()
            expect(page.locator('#toolbarToggle')).to_have_attribute('aria-expanded','false')
            page.locator('#toolbarToggle').click()
            page.locator('#settingsToggle').click()
            page.locator('#logout').click()
            expect(login).to_be_visible()
            expect(page.locator('#rows .entry')).to_have_count(0)
            assert not errors,errors
            browser.close()
        finally:
            server.terminate();server.wait(timeout=10)

if __name__=='__main__': main()
