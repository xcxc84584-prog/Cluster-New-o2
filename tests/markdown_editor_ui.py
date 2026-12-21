"""Native Chromium editor interactions; the keyboard visual viewport is simulated."""
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def main():
    with TemporaryDirectory() as temp, sync_playwright() as p:
        key, cert = [str(Path(temp) / file) for file in ('key.pem', 'cert.pem')]
        subprocess.run(['openssl', 'req', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1',
                        '-subj', '/CN=127.0.0.1', '-keyout', key, '-out', cert], check=True, capture_output=True)
        server = subprocess.Popen(['node', str(ROOT/'tests/fixtures/oauth-ui.mjs'), key, cert],
                                  stdout=subprocess.PIPE, text=True)
        try:
            origin = server.stdout.readline().strip()
            browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            context = browser.new_context(ignore_https_errors=True, viewport={'width':320, 'height':720},
                                          is_mobile=True, has_touch=True)
            page = context.new_page()
            page.route('**/api/v1/chat', lambda r: r.fulfill(json={'output':{'used':0, 'limit':100000}}))
            page.goto(origin+'/signin')
            page.get_by_role('link', name='Google 登入').click()
            page.wait_for_url(origin+'/cloud/workspace')
            page.locator('#explorerToggle').click()
            page.locator('#chatNav').click(); page.locator('#explorerToggle').click()
            f = page.frame_locator('#chatFrame')
            expect(f.locator('body')).to_have_attribute('data-ready','true')
            f.locator('#plus').click()
            f.locator('#tools button').nth(3).click()
            f.locator('#tools button').nth(1).click()
            f.locator('#modelPickerToggle').click();f.locator('#modelOptions [data-mode=none]').click()
            f.locator('#bind').click()
            expect(f.locator('#status')).not_to_have_text('')
            f.locator('#config [data-close=config]').first.click()
            f.locator('#plus').click()
            original = '# Source\n\n' + '\n'.join(f'* row {i}' for i in range(90))
            f.locator('#msg').fill(original)
            f.locator('#send').click()
            heading = f.locator('.self h1')
            expect(heading).to_have_text('Source')
            page.evaluate("""()=>{
              const mock=new EventTarget();mock.offsetTop=0;mock.height=visualViewport.height;
              Object.defineProperty(window,'visualViewport',{value:mock,configurable:true});
            }""")
            source = f.locator('#editText')
            edit = f.locator('#editDialog')

            def open_editor():
                for _ in range(10):
                    f.locator('.self .message').dispatch_event('contextmenu', {'bubbles':True})
                    if f.locator('#messageOps').is_visible():
                        break
                    page.wait_for_timeout(100)
                f.locator('#opGrid button').filter(has_text='編輯').click()
                expect(edit).to_be_visible()

            open_editor()
            expect(source).to_have_value(original)
            assert source.bounding_box()['height'] > 380
            assert edit.bounding_box()['width'] > 295
            old_y = [f.locator(sel).bounding_box()['y'] for sel in ('#editTitle','#editSave')]
            source.evaluate('el => el.scrollTop=el.scrollHeight')
            assert source.evaluate('el=>el.scrollTop') > 200
            assert old_y == [f.locator(sel).bounding_box()['y'] for sel in ('#editTitle','#editSave')]
            for sel in ('#editCancel','#editSave','#editDialog .close'):
                b = f.locator(sel).bounding_box()
                assert min(b['height'],b['width']) >= 44

            # Mimic a top-level visual viewport obscured by the keyboard while
            # the iframe retains its larger layout viewport.
            page.evaluate("""()=>{
              visualViewport.offsetTop=12;visualViewport.height=330;
              visualViewport.dispatchEvent(new Event('resize'));
            }""")
            r = edit.bounding_box()
            assert r['y'] >= 12 and r['y'] + r['height'] <= 342
            assert source.bounding_box()['height'] > 100
            source.fill('discarded')
            f.locator('#editCancel').click()
            expect(heading).to_have_text('Source')
            open_editor()
            expect(source).to_have_value(original)
            saved = '# Saved\n\n' + r'\[x_1 + x_2 + x_3 + x_4 + x_5 + x_6 + x_7 + x_8 + x_9 + x_{10}\]' + '\n\n' + (
                '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50">'
                '<title>Saved chart</title><circle cx="25" cy="25" r="15" fill="#9b27aa"/></svg>'
            )
            source.fill(saved)
            f.locator('#editSave').click()
            expect(heading).to_have_text('Saved')
            expect(f.locator('.self .md-math-block math')).to_have_count(1)
            equation = f.locator('.self .md-math-block')
            assert equation.evaluate('el=>el.scrollWidth>el.clientWidth')
            figure = f.get_by_role('img', name='Saved chart')
            expect(figure).to_be_visible()
            expect(figure).to_have_js_property('naturalWidth', 100)
            open_editor()
            expect(source).to_have_value(saved)
            for language in range(6):
                page.evaluate('(i)=>{const l=document.querySelector("#lang");l.value=i;l.dispatchEvent(new Event("change"))}', str(language))
                assert edit.evaluate('el=>el.scrollWidth<=el.clientWidth')
            page.keyboard.press('Escape')
            expect(edit).to_be_hidden()
            browser.close()
        finally:
            server.terminate()
            server.wait()


if __name__=='__main__':
    main()
