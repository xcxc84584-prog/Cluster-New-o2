"""V12 UI regression with mocked authenticated HTTP responses, real Chromium layout."""
import functools, http.server, os, pathlib, threading, json
from playwright.sync_api import sync_playwright, expect

ROOT=pathlib.Path(__file__).resolve().parents[1]
def main():
    handler=functools.partial(http.server.SimpleHTTPRequestHandler,directory=str(ROOT/'backend/dist'))
    with http.server.ThreadingHTTPServer(('127.0.0.1',0),handler) as server:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        with sync_playwright() as p:
            browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'),args=['--no-sandbox'])
            for width in (320,375,1280):
                page=browser.new_page(viewport={'width':width,'height':800})
                errors=[]
                page.on('pageerror',lambda e:errors.append(str(e)))
                page.on('dialog',lambda d:d.accept())
                system_record={'event_id':'system-only','timestamp_utc':'2026-12-19T01:00:00Z','category':'HTTP','severity':'ERROR','status':'ERROR','message':'Immutable system audit','actor_id':'fixture'}
                page.route('**/api/v1/**',lambda route:route.fulfill(json={'status':'OK','output':{'id':'fixture','name':'Fixture'} if route.request.url.endswith('/auth/session') else [system_record] if route.request.url.endswith('/log/system') else []}))
                page.add_init_script("""localStorage.setItem('cluster-o2:user-log:fixture',JSON.stringify({bodies:[{category:'HTTP',severity:'ERROR',status:'ERROR',message:'Fixture HTTP error',event_type:'REQUEST_END'},{category:'EC',severity:'INFO',status:'SUCCESS',message:'Fixture retained',event_type:'TEST'}],events:[{body:0,event_id:'err-id',timestamp_utc:'2026-12-19T01:00:00Z'},{body:1,event_id:'ok-id',timestamp_utc:'2026-12-19T01:01:00Z'}]}));""")
                page.goto(f'http://127.0.0.1:{server.server_port}/workspace.html')
                expect(page.locator('#rows')).to_contain_text('Fixture HTTP error')
                page.locator('#type').select_option('Type')
                expect(page.locator('#query')).to_be_hidden()
                expect(page.locator('#typeQuery')).to_be_visible()
                page.locator('#typeQuery').select_option('ERROR Log')
                expect(page.locator('#rows')).to_contain_text('Fixture HTTP error')
                expect(page.locator('#rows')).not_to_contain_text('Fixture retained')
                export_labels=['匯出','Export','Exporter','出力','Exportar','निर्यात']
                delete_labels=['刪除','Delete','Supprimer','削除','Eliminar','हटाएँ']
                for locale in range(6):
                    page.evaluate(f"document.getElementById('lang').value='{locale}';document.getElementById('lang').dispatchEvent(new Event('change'))")
                    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'), (width,locale)
                    assert page.locator('.listhead .tools').evaluate('e=>e.scrollWidth<=e.clientWidth'), (width,locale)
                    expect(page.locator('#export')).to_have_text(export_labels[locale])
                    expect(page.locator('#deleteResults')).to_have_text(delete_labels[locale])
                    expect(page.locator('#count')).to_have_text('1')
                    assert page.evaluate('''() => {
                      const [a,b]=['export','deleteResults'].map(id=>document.getElementById(id));
                      const x=a.getBoundingClientRect(),y=b.getBoundingClientRect();
                      return Math.abs(x.width-y.width)<1 && Math.abs(x.height-y.height)<1 && Math.abs(x.top-y.top)<1
                        && [a,b].every(e=>getComputedStyle(e).whiteSpace==='nowrap'&&e.scrollWidth<=e.clientWidth&&e.querySelector('svg'));
                    }'''),(width,locale)
                # Compare normal-state colors, not a button under the pointer after a layout change.
                page.mouse.move(0,0)
                for color in ('#141414','#f5f5f5','#7642a5'):
                    page.evaluate('(color)=>{document.getElementById("bg").value=color;document.getElementById("bg").dispatchEvent(new Event("input"));}',color)
                    # Colors are transitioned after changing the palette and removing hover.
                    page.wait_for_function('''() => {
                      const a=getComputedStyle(document.getElementById('export')),b=getComputedStyle(document.getElementById('deleteResults'));
                      return a.color===b.color&&a.backgroundColor===b.backgroundColor&&a.borderColor===b.borderColor;
                    }''')
                page.locator('#deleteResults').click()
                expect(page.locator('#logDeleteDialog')).to_be_visible()
                page.locator('#logDeleteConfirm').click()
                expect(page.locator('#rows')).not_to_contain_text('Fixture HTTP error')
                page.locator('#typeQuery').select_option('')
                expect(page.locator('#rows')).to_contain_text('Fixture retained')
                page.locator('#systemTab').click()
                expect(page.locator('#deleteResults')).to_be_hidden()
                expect(page.locator('#deleteResults')).to_be_disabled()
                expect(page.locator('#rows')).to_contain_text('Immutable system audit')
                expect(page.locator('#rows')).not_to_contain_text('Fixture retained')
                expect(page.locator('#export')).to_be_enabled()
                page.evaluate("document.getElementById('deleteResults').onclick()")
                expect(page.locator('#logDeleteDialog')).to_be_hidden()
                with page.expect_download() as download:
                    page.locator('#export').click()
                record=json.loads(download.value.path().read_text().strip())
                assert record['event_id']=='system-only'
                page.locator('#userTab').click()
                expect(page.locator('#deleteResults')).to_be_visible()
                expect(page.locator('#rows')).to_contain_text('Fixture retained')
                assert not errors,errors
                page.close()
            browser.close()
if __name__=='__main__':main()
