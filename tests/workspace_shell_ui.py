"""Exercise V42 chrome using the built workspace in real Chromium."""
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
LAYOUT = """() => {
  const box=id=>document.getElementById(id).getBoundingClientRect();
  const panel=box('sidebar'), edge=box('sidebarEdge'), join=box('sidebarJunction');
  const header=document.querySelector('body>header').getBoundingClientRect();
  const {clientWidth:w}=document.documentElement;
  const main=document.querySelector('body>main:not([hidden])').getBoundingClientRect();
  const open=document.body.hasAttribute('data-sidebar-open');
  return Math.abs(edge.top-header.bottom)<1 && Math.abs(join.bottom-edge.top)<1 &&
    Math.abs(join.left-edge.left)<1 && (!open||Math.abs(panel.right-edge.left)<1) &&
    (innerWidth<900||!open||main.left>=edge.right-1) &&
    main.right<=w+1 && header.left===0 && Math.abs(header.right-w)<1;
}"""


# set_viewport_size can return before the next resize event updates the rail.
# Assert the same width after that event, from the usable viewport rather than
# assuming that every browser reserves zero pixels for its scrollbar.
DEFAULT_WIDTH = """() => {
  const w=document.documentElement.clientWidth;
  const expected=Math.min(360,Math.max(200,w*.32+95));
  return Math.abs(document.getElementById('sidebar').getBoundingClientRect().width-expected)<=1;
}"""


def main():
    with TemporaryDirectory() as temp, sync_playwright() as p:
        key, cert = (str(Path(temp)/part) for part in ('key.pem', 'cert.pem'))
        subprocess.run(['openssl','req','-newkey','rsa:2048','-nodes','-x509','-days','1','-subj',
                        '/CN=127.0.0.1','-keyout',key,'-out',cert],check=True,capture_output=True)
        server=subprocess.Popen(['node',str(ROOT/'tests/fixtures/oauth-ui.mjs'),key,cert],
                                stdout=subprocess.PIPE,text=True)
        try:
            origin=server.stdout.readline().strip()
            browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            ctx=browser.new_context(ignore_https_errors=True, has_touch=True,
                                    viewport={'width':390,'height':760}, reduced_motion='reduce')
            page=ctx.new_page()
            errors=[]
            page.on('pageerror',lambda e:errors.append(str(e)))
            page.route('**/api/v1/chat',lambda r:r.fulfill(json={'output':{'used':0,'limit':100000}}))
            page.goto(origin+'/signin')
            page.get_by_role('link',name='Google 登入').click()
            page.wait_for_url(origin+'/cloud/workspace')
            edge=page.locator('#sidebarEdge')
            drawer=page.locator('#sidebar')
            seam=page.locator('#toolbarToggle')
            shade=page.locator('#navShade')
            history=page.locator('#workspaceHistory')
            search=page.locator('#workspaceChatSearch')
            explorer=page.locator('#explorerToggle')
            new=page.locator('#workspaceNewChat')
            settings=page.locator('#settingsToggle')
            expect(page.locator('#navToggle')).to_have_count(0)
            expect(page.locator('#globalToolbar')).to_have_attribute('data-shell-version','V42')
            for control in [history,search,new]:
                expect(control).to_be_hidden()
            expect(explorer).to_be_visible()
            explorer.tap()
            expect(explorer).to_have_attribute('aria-expanded','true')
            expect(shade).to_have_css('backdrop-filter','none')
            expect(shade).to_have_css('background-color','rgba(0, 0, 0, 0)')
            drawer.locator('.brand-name').tap()
            expect(explorer).to_have_attribute('aria-expanded','true')
            shade.tap(position={'x':25,'y':80})
            expect(explorer).to_have_attribute('aria-expanded','false')
            for width in (320,390,768,899,900,1280,1920):
                page.set_viewport_size({'width':width,'height':760})
                edge_size=edge.bounding_box()
                # Tap near the top and bottom, not just the central arrow.
                edge.tap(position={'x':7,'y':28})
                expect(edge).to_have_attribute('aria-expanded','true')
                page.wait_for_function(DEFAULT_WIDTH)
                assert page.evaluate(LAYOUT), width
                if width<900:
                    expect(shade).to_be_visible()
                    assert shade.bounding_box()['y']==edge.bounding_box()['y']
                    assert page.locator('#logPage').evaluate('el=>el.inert')
                else:
                    expect(shade).to_be_hidden()
                    assert not page.locator('#logPage').evaluate('el=>el.inert')
                edge.tap(position={'x':7,'y':edge_size['height']-15})
                expect(edge).to_have_attribute('aria-expanded','false')
            page.set_viewport_size({'width':1280,'height':750})
            settings_right=settings.bounding_box()['x']
            edge.press('Enter')
            expect(edge).to_have_attribute('aria-expanded','true')
            initial=drawer.bounding_box()['width']
            hit=edge.bounding_box()
            x,y=hit['x']+5,hit['y']+40
            page.mouse.move(x,y); page.mouse.down(); page.mouse.move(x+60,y)
            page.mouse.up()
            assert drawer.bounding_box()['width']==initial, 'movement before hold is not a drag'
            page.mouse.move(x,y); page.mouse.down()
            expect(page.locator('body')).to_have_attribute('data-sidebar-drag','')
            page.mouse.move(x+115,y,steps=4)
            assert drawer.bounding_box()['width']>initial+100
            assert page.evaluate(LAYOUT)
            page.mouse.up()
            desktop=drawer.bounding_box()['width']
            seam.click()
            assert page.evaluate(LAYOUT)
            expect(edge).to_have_attribute('aria-expanded','false')
            edge.press('Enter')
            expect(edge).to_have_attribute('aria-expanded','true')
            assert page.evaluate(LAYOUT)
            seam.click()
            expect(edge).to_have_attribute('aria-expanded','false')
            edge.press('Enter')
            page.set_viewport_size({'width':390,'height':760})
            page.wait_for_function(DEFAULT_WIDTH)
            page.wait_for_function(LAYOUT)
            # True Chromium touch events exercise capture/cancel, not synthetic clicks.
            cdp=ctx.new_cdp_session(page)
            x=int(edge.bounding_box()['x']+6); y=int(edge.bounding_box()['y']+30)
            cdp.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':x,'y':y}]})
            expect(page.locator('body')).to_have_attribute('data-sidebar-drag','')
            cdp.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':x+45,'y':y}]})
            cdp.send('Input.dispatchTouchEvent',{'type':'touchCancel','touchPoints':[]})
            page.wait_for_function(DEFAULT_WIDTH)
            expect(page.locator('body')).not_to_have_attribute('data-sidebar-drag','')
            cdp.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':x,'y':y}]})
            expect(page.locator('body')).to_have_attribute('data-sidebar-drag','')
            cdp.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':x+40,'y':y}]})
            cdp.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]})
            mobile=drawer.bounding_box()['width']
            assert mobile>250
            page.reload()
            edge.press('Enter')
            assert abs(drawer.bounding_box()['width']-mobile)<=1
            page.set_viewport_size({'width':1280,'height':750})
            page.wait_for_function(
                "expected=>Math.abs(document.getElementById('sidebar').getBoundingClientRect().width-expected)<=1",
                arg=desktop)
            page.locator('#chatNav').click()
            expect(history).to_be_visible()
            expect(search).to_be_visible()
            expect(explorer).to_have_attribute('aria-expanded','true')
            explorer.click()
            expect(new).to_be_visible()
            assert abs(settings.bounding_box()['x']-settings_right)<1
            f=page.frame_locator('#chatFrame')
            title=f.locator('#chatName')
            expect(title).to_be_visible()
            for width in (320,375,740,1280):
                page.set_viewport_size({'width':width,'height':740})
                assert search.evaluate('el=>{let r=el.getBoundingClientRect();return Math.abs((r.left+r.right)/2-innerWidth/2)<=1}')
                order=[x.bounding_box() for x in [explorer,history,search,new,settings]]
                assert all(a['x']+a['width']<=b['x'] for a,b in zip(order,order[1:]))
                for button in [explorer,history,new,settings]:
                    expect(button).to_have_css('border-top-width','0px')
                assert title.evaluate("el=>getComputedStyle(el).textOverflow==='ellipsis'")
                assert page.evaluate(LAYOUT)
            for lang,label in enumerate(['聊天歷史','Chat history','Historique des discussions','チャット履歴','Historial de chats','चैट इतिहास']):
                settings.click();page.locator('#languageOpen').click()
                page.locator(f'[data-lang-choice="{lang}"]').click()
                expect(history).to_have_accessible_name(label)
            title.fill('V42 workspace title');title.press('Enter')
            history.click()
            expect(f.locator('#chatHistory')).to_be_visible()
            expect(f.locator('#historyList')).to_contain_text('V42 workspace title')
            f.locator('#historyClose').click()
            expect(history).to_be_focused()
            search.fill('V42 workspace title');search.press('Enter')
            expect(f.locator('#chatHistory')).to_be_visible()
            expect(f.locator('#historyTags')).to_contain_text('V42 workspace title')
            expect(f.locator('#historyList')).to_contain_text('V42 workspace title')
            f.locator('#historyClose').click()
            expect(search).to_be_focused()
            new.click()
            expect(title).to_have_value('')
            edge.click()
            page.locator('#logNav').click()
            expect(explorer).to_have_attribute('aria-expanded','true')
            page.locator('#loadStatus').click()
            expect(explorer).to_have_attribute('aria-expanded','false')
            for control in [history,search,new]:
                expect(control).to_be_hidden()
            assert not errors,errors
            browser.close()
        finally:
            server.terminate()
            server.wait(timeout=10)


if __name__=='__main__':
    main()
