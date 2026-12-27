"""Chromium regression for chat and its modal scrim across the frame boundary."""
from base64 import b64encode
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright
from explorer_navigation import expand_command_group

ROOT = Path(__file__).resolve().parents[1]

PARENT_LAYOUT = """() => {
  const box = s => document.querySelector(s).getBoundingClientRect();
  const frame = box('#chatFrame'), header = box('body > header');
  return Math.abs(frame.top-header.bottom)<=1 && Math.abs(frame.bottom-innerHeight)<=1 &&
    Math.abs(frame.right-innerWidth)<=1 &&
    document.documentElement.scrollWidth<=innerWidth &&
    document.documentElement.scrollHeight<=innerHeight;
}"""

FRAME_LAYOUT = """() => {
  const box = s => document.querySelector(s).getBoundingClientRect();
  const top=box('.topbar'), content=box('#workspace'), footer=box('.footer'), send=box('#send');
  return top.bottom<=content.top && content.bottom<=footer.top &&
    footer.bottom<=innerHeight+1 && send.left>=0 && send.right<=innerWidth &&
    document.body.scrollWidth<=innerWidth;
}"""

SCRIM = """() => {
  const veil=document.querySelector('#chatOuterScrim'), outer=veil.getBoundingClientRect();
  const frame=document.querySelector('#chatFrame'), f=frame.getBoundingClientRect();
  const header=document.querySelector('body > header'), d=frame.contentDocument;
  const win=frame.contentWindow, inner=win.getComputedStyle(d.body,'::before');
  return outer.left===0 && outer.top===0 && outer.right===innerWidth &&
    outer.bottom===innerHeight && header.inert && document.querySelector('#sidebar').inert &&
    document.elementFromPoint(f.left+3,Math.max(1,f.top/2))===veil &&
    document.elementFromPoint(f.left+3,f.top+3)===frame &&
    inner.position==='fixed' && inner.inset==='0px' &&
    inner.backgroundColor==='rgba(0, 0, 0, 0)' &&
    getComputedStyle(veil).backgroundColor===inner.backgroundColor &&
    inner.backdropFilter==='blur(6px)' && getComputedStyle(veil).backdropFilter===inner.backdropFilter &&
    [...d.querySelectorAll('dialog:modal')].every(dialog=>{
      const native=win.getComputedStyle(dialog,'::backdrop');
      return native.backgroundColor==='rgba(0, 0, 0, 0)' && native.backdropFilter==='none';
    });
}"""

MODAL_BOX = """el=>{
  const r=el.getBoundingClientRect(), head=el.querySelector('header').getBoundingClientRect();
  return r.left>=0 && r.top>=0 && r.right<=innerWidth && r.bottom<=innerHeight &&
    head.top>=r.top && head.bottom<=r.bottom && el.scrollWidth<=el.clientWidth;
}"""


# Bright and high-frequency test patches reveal a tint or a compositing failure
# on either side of the iframe boundary, even if computed CSS looks correct.
PATCH = """el=>{
  const p=el.ownerDocument.createElement('div');
  p.dataset.blurFixture='';
  p.style.cssText='position:absolute;z-index:50;left:80px;top:6px;width:220px;height:34px;pointer-events:none;'+
    'background:linear-gradient(90deg,white 0 40%,transparent 40%),'+
    'repeating-linear-gradient(90deg,black 0 2px,white 2px 4px)';
  el.append(p);
}"""
DECODE = """async ({data,points})=>{
  const img=new Image();
  img.src='data:image/png;base64,'+data;
  await img.decode();
  const canvas=document.createElement('canvas');
  canvas.width=img.width; canvas.height=img.height;
  const ctx=canvas.getContext('2d');
  ctx.drawImage(img,0,0);
  return points.map(([x,y])=>ctx.getImageData(x,y,1,1).data[0]);
}"""


def check_blur(page, frame):
    page.locator('body > header').evaluate(PATCH)
    # Anchor the chat patch in the transcript; its toolbar now lives in the parent.
    frame.locator('#workspace').evaluate("el=>el.style.position='relative'")
    frame.locator('#workspace').evaluate(PATCH)
    patches = [page.locator('[data-blur-fixture]'), frame.locator('[data-blur-fixture]')]
    points = []
    for patch in patches:
        rect = patch.bounding_box()
        x, y = round(rect['x']), round(rect['y'] + rect['height']/2)
        points.extend([[x+40,y],[x+140,y],[x+142,y]])
    before = page.screenshot()
    page.locator('#workspaceHistory').click()
    expect(page.locator('#chatOuterScrim')).to_be_visible()
    during = page.screenshot()
    # Use a plain local document to decode the two screenshots, independent of app CSP.
    reader = page.context.new_page()
    try:
        def sample(png):
            return reader.evaluate(DECODE, {'points':points,'data':b64encode(png).decode()})
        a, b = sample(before), sample(during)
        for i in (0,3):
            assert a[i] >= 250 and b[i] >= 245, ('unexpected tint', a, b)
            assert abs(a[i+1]-a[i+2]) >= 200, ('fixture not visible', a)
            assert abs(b[i+1]-b[i+2]) <= 30, ('background was not blurred', b)
    finally:
        reader.close()
        for patch in patches:
            patch.evaluate('el=>el.remove()')
        frame.locator('.topbar').evaluate("el=>el.style.removeProperty('position')")


def main():
    with TemporaryDirectory() as temp, sync_playwright() as p:
        key, cert = [str(Path(temp)/name) for name in ('key.pem', 'cert.pem')]
        subprocess.run(['openssl', 'req', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1',
                        '-subj', '/CN=127.0.0.1', '-keyout', key, '-out', cert],
                       check=True, capture_output=True)
        server = subprocess.Popen(['node', str(ROOT/'tests/fixtures/oauth-ui.mjs'), key, cert],
                                  stdout=subprocess.PIPE, text=True)
        try:
            origin = server.stdout.readline().strip()
            assert origin, 'OAuth fixture did not start'
            browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            ctx = browser.new_context(ignore_https_errors=True, viewport={'width': 1920, 'height': 1080},
                                      reduced_motion='reduce')
            page = ctx.new_page()
            errs = []
            page.on('pageerror', lambda e: errs.append(str(e)))
            page.route('**/api/v1/chat', lambda r: r.fulfill(json={'output': {'used':0,'limit':100000}}))
            page.goto(origin+'/signin')
            page.get_by_role('link', name='Google 登入').click()
            page.wait_for_url(origin+'/cloud/workspace')
            page.locator('#explorerToggle').click()
            page.locator('#chatNav').click(); page.locator('#explorerToggle').click()
            frame = page.frame_locator('#chatFrame')
            expect(page.locator('#chatWorkspace')).to_have_attribute('data-chat-state', 'ready')
            history = frame.locator('#chatHistory')
            veil = page.locator('#chatOuterScrim')
            body = frame.locator('body')
            expect(veil).to_be_hidden()
            assert page.evaluate(PARENT_LAYOUT), 'desktop frame must extend to the workspace right edge'
            check_blur(page, frame)
            expect(history).to_be_visible()
            expect(veil).to_be_visible()
            for w, h in [(1920,1080),(1366,768),(1024,600),(851,550),(850,550),(740,375),(375,740),(320,568)]:
                page.set_viewport_size({'width':w,'height':h})
                assert page.evaluate(PARENT_LAYOUT), (w,h,'workspace')
                assert body.evaluate(FRAME_LAYOUT), (w,h,'composer')
                assert history.evaluate(MODAL_BOX), (w,h,'dialog')
                assert page.evaluate(SCRIM), (w,h,'scrim and click blocking')
            frame.locator('#historyClose').press('Escape')
            expect(history).to_be_hidden()
            expect(veil).to_be_hidden()
            assert not page.locator('body > header').evaluate('el=>el.inert')
            expect(page.locator('#workspaceHistory')).to_be_focused()
            # Model setup is another native dialog; it uses the same scrim.
            page.evaluate('()=>{const l=document.querySelector("#lang");l.value="1";l.dispatchEvent(new Event("change"))}')
            frame.locator('#plus').click()
            frame.get_by_role('button', name='Agent', exact=True).click()
            frame.get_by_role('button', name='Model setup', exact=True).click()
            cfg = frame.locator('#config')
            expect(cfg).to_be_visible()
            expect(veil).to_be_visible()
            assert cfg.evaluate(MODAL_BOX)
            assert page.evaluate(SCRIM)
            cfg.locator('header button').click()
            expect(veil).to_be_hidden()
            # The global seam is a single keyboard/touch control, not another toolbar.
            seam=page.locator('#toolbarToggle')
            toolbar=page.locator('#globalToolbar')
            original=page.locator('body > header').bounding_box()['height']
            if page.locator('#explorerToggle').get_attribute('aria-expanded')!='true':
                page.locator('#explorerToggle').click()
            expect(page.locator('#explorerToggle')).to_have_attribute('aria-expanded','true')
            seam.click()
            expect(page.locator('#explorerToggle')).to_have_attribute('aria-expanded','false')
            expect(page.locator('#sidebarDivider')).to_be_hidden()
            assert page.locator('#sidebar').evaluate('el=>el.inert')
            expect(seam).to_have_attribute('aria-expanded','false')
            expect(toolbar).to_have_attribute('aria-hidden','true')
            assert toolbar.evaluate('el=>el.inert&&el.offsetHeight===0')
            assert page.locator('body > header').bounding_box()['height']<=10
            assert original>40 and page.evaluate(PARENT_LAYOUT)
            # Locale and palette changes must not restore the collapsed bar.
            for lang,label in enumerate(['展開工具欄','Expand toolbar','Déployer la barre d’outils','ツールバーを展開','Expandir barra de herramientas','टूलबार खोलें']):
                page.evaluate('''(lang)=>{const l=document.querySelector('#lang');l.value=String(lang);l.dispatchEvent(new Event('change'))}''',lang)
                expect(seam).to_have_accessible_name(label)
                expect(seam).to_have_attribute('aria-expanded','false')
            page.evaluate('''()=>{const l=document.querySelector('#lang');l.value='1';l.dispatchEvent(new Event('change'))}''')
            page.evaluate('''()=>{const bg=document.querySelector('#bg');bg.value='#284060';bg.dispatchEvent(new Event('input'))}''')
            expect(seam).to_have_attribute('aria-expanded','false')
            assert seam.evaluate("""el=>{const s=getComputedStyle(el);return s.backgroundColor==='rgba(0, 0, 0, 0)'&&s.borderTopWidth==='0px'&&s.boxShadow==='none'}""")
            for w,h in [(375,740),(740,375),(1366,768)]:
                page.set_viewport_size({'width':w,'height':h})
                assert page.evaluate(PARENT_LAYOUT)
                expect(seam).to_have_attribute('aria-expanded','false')
            expect(history).to_be_hidden()
            expect(page.locator('#workspaceHistory')).to_be_hidden()
            expect(seam).to_have_attribute('aria-expanded','false')
            # Exercise normal-motion reversal and show that the menu is not clipped afterward.
            page.emulate_media(reduced_motion='no-preference')
            for _ in range(3): seam.evaluate('el=>el.click()')
            expect(seam).to_have_attribute('aria-expanded','true')
            page.wait_for_function("()=>!document.querySelector('#globalToolbar').hasAttribute('data-transitioning')")
            assert page.evaluate(PARENT_LAYOUT)
            assert abs(page.locator('body > header').bounding_box()['height']-original)<=1
            page.locator('#settingsToggle').click()
            expect(page.locator('#settingsMenu')).to_be_visible()
            page.locator('#languageOpen').click()
            expect(page.locator('#languageDialog')).to_be_visible()
            page.locator('#languageClose').click()
            page.locator('#settingsToggle').click()
            page.locator('#paletteOpen').click()
            page.locator('#palGrid [data-preset]').last.click()
            page.locator('#palClose').click()
            expect(seam).to_have_attribute('aria-expanded','true')
            seam.click()
            page.wait_for_function("()=>document.querySelector('#globalToolbar').offsetHeight===0")
            page.reload()
            expect(seam).to_have_attribute('aria-expanded','false')
            assert toolbar.evaluate('el=>el.inert&&el.offsetHeight===0')
            seam.press('Enter')
            expect(seam).to_have_attribute('aria-expanded','true')
            page.wait_for_function("()=>!document.querySelector('#globalToolbar').hasAttribute('data-transitioning')")
            # Expanding after reload must not reopen Explorer; repeat at desktop width.
            expect(page.locator('#explorerToggle')).to_have_attribute('aria-expanded','false')
            page.locator('#explorerToggle').click()
            expect(page.locator('#explorerToggle')).to_have_attribute('aria-expanded','true')
            seam.click()
            expect(page.locator('#explorerToggle')).to_have_attribute('aria-expanded','false')
            expect(page.locator('#sidebarDivider')).to_be_hidden()
            seam.click()
            expect(page.locator('#explorerToggle')).to_have_attribute('aria-expanded','false')
            page.wait_for_function("()=>!document.querySelector('#globalToolbar').hasAttribute('data-transitioning')")
            # Leaving Chat restores the workspace chrome and the log page's normal scrolling.
            page.locator('#explorerToggle').click()
            expand_command_group(page)
            page.locator('#logNav').click(); page.locator('#explorerToggle').click()
            expect(page.locator('#logPage')).to_be_visible()
            assert page.locator('body').evaluate('el=>getComputedStyle(el).overflowY!=="hidden"')
            assert not errs, errs
            browser.close()
        finally:
            server.terminate()
            server.wait(timeout=10)


if __name__ == '__main__':
    main()
