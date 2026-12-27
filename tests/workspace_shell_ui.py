"""V42: one Explorer toggle, adaptive split and overlay layouts, editable toolbar title."""
import os
import re
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from playwright.sync_api import expect, sync_playwright
from explorer_navigation import expand_command_group

ROOT = Path(__file__).resolve().parents[1]
LAYOUT = """() => {
 const panel=document.querySelector('#sidebar'),d=document.querySelector('#sidebarDivider');
 const content=document.querySelector('body>main:not([hidden])');
 const header=document.querySelector('body>header').getBoundingClientRect();
 const b=panel.getBoundingClientRect(),m=content.getBoundingClientRect(),edge=d.getBoundingClientRect();
 const w=document.documentElement.clientWidth;
 const overlay=document.body.hasAttribute('data-sidebar-overlay');
 const shade=document.querySelector('#sidebarDismiss'), s=shade.getBoundingClientRect();
 const roomOK=overlay
   ? (m.width===w && Math.abs(m.left)<1 && Math.abs(s.top-header.bottom)<1 &&
      getComputedStyle(shade).backgroundColor==='rgba(0, 0, 0, 0)' &&
      getComputedStyle(shade).backdropFilter==='none' &&
      document.elementFromPoint(w-12,header.bottom+80)===shade)
   : (m.left>=b.right && m.width>=420 && s.width===0);

 return !d.hidden && Math.abs(b.top-header.bottom)<1 && Math.abs(edge.top-header.bottom)<1 &&
 Math.abs(edge.left+4-b.right)<1 && roomOK && m.right<=w+1 &&
 Math.abs(header.width-w)<1 && !content.inert && document.documentElement.scrollWidth<=innerWidth;
}"""


def main():
    with TemporaryDirectory() as temp, sync_playwright() as p:
        key, cert=(str(Path(temp)/part) for part in ('key.pem','cert.pem'))
        subprocess.run(['openssl','req','-newkey','rsa:2048','-nodes','-x509','-days','1','-subj',
                        '/CN=127.0.0.1','-keyout',key,'-out',cert],check=True,capture_output=True)
        server=subprocess.Popen(['node',str(ROOT/'tests/fixtures/oauth-ui.mjs'),key,cert],
                                stdout=subprocess.PIPE,text=True)
        try:
            origin=server.stdout.readline().strip()
            browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            ctx=browser.new_context(ignore_https_errors=True,has_touch=True,
                                    viewport={'width':390,'height':760},reduced_motion='reduce')
            page=ctx.new_page()
            errors=[]
            page.on('pageerror',lambda e:errors.append(str(e)))
            page.route('**/api/v1/chat',lambda r:r.fulfill(json={'output':{'used':0,'limit':100000}}))
            page.goto(origin+'/signin')
            page.get_by_role('link',name='Google 登入').click()
            page.wait_for_url(origin+'/cloud/workspace')
            toggle=page.locator('#explorerToggle')
            panel=page.locator('#sidebar')
            divider=page.locator('#sidebarDivider')
            title=page.locator('#workspaceChatName')
            history=page.locator('#workspaceHistory')
            new=page.locator('#workspaceNewChat')
            settings=page.locator('#settingsToggle')
            expect(page.locator('#sidebarEdge,#navShade,#workspaceChatSearch')).to_have_count(0)
            # Built-in commands are grouped under one collapsed Explorer item.
            command_toggle=page.locator('#commandToggle')
            command_items=page.locator('#commandItems')
            toggle.tap()
            expect(command_toggle).to_have_accessible_name('命令與權限')
            expect(command_toggle).to_have_attribute('aria-expanded','false')
            expect(command_items).to_be_hidden()
            expect(command_toggle).to_have_attribute('data-current','')
            expect(page.locator('#logNav')).to_have_attribute('aria-current','page')
            assert page.locator('#sidebar nav > *:not([hidden])').evaluate_all('nodes=>nodes.map(node=>node.id)') == [
                'chatNav','notesNav','commandNavGroup','extensionNavGroup']
            assert command_items.locator(':scope > a').evaluate_all('nodes=>nodes.map(node=>node.id)') == [
                'logNav','permissionNav','wpsNav','lpsNav']
            # Same theme and indentation as the Extension disclosure; each row stays in its bounds.
            for width in (320,390,768,1280):
                page.set_viewport_size({'width':width,'height':760})
                expand_command_group(page)
                assert page.locator('#commandItems .navitem').evaluate_all("""rows=>rows.every(row=>{
                    const b=row.getBoundingClientRect(),i=row.querySelector('svg').getBoundingClientRect(),t=row.querySelector('span').getBoundingClientRect();
                    return getComputedStyle(row).borderBottomWidth==='1px'&&i.width===18&&i.height===18&&t.left>=i.right&&t.right<=b.right&&row.scrollWidth<=row.clientWidth;
                })""")
                assert page.evaluate("""()=>{
                    const box=s=>document.querySelector(s).getBoundingClientRect();
                    return Math.abs(box('#commandToggle svg').left-box('#extensionToggle svg').left)<=1&&Math.abs(box('#commandToggle span').left-box('#extensionToggle span').left)<=1;
                }""")
                command_toggle.press('Enter')
                expect(command_items).to_be_hidden()
                expect(page.locator('#logPage')).to_be_visible()
            # Collapsing the active group keeps the active route and visible theme highlight.
            palette=page.evaluate("ClusterPalette.derive(document.getElementById('bg').value).vars")
            expect(command_toggle).to_have_css('background-color',palette['selected'])
            expect(command_toggle).to_have_css('color',palette['selected-fg'])
            toggle.tap()
            page.set_viewport_size({'width':390,'height':760})
            for item in (history,title,new):expect(item).to_be_hidden()
            assert toggle.bounding_box()['x'] < settings.bounding_box()['x']
            overlay=page.locator('body[data-sidebar-overlay]')
            dismiss=page.locator('#sidebarDismiss')
            for width in (320,390,768,769,899,900,1280,1920):
                page.set_viewport_size({'width':width,'height':760})
                toggle.tap()
                expect(toggle).to_have_attribute('aria-expanded','true')
                page.wait_for_function(LAYOUT)
                before=panel.bounding_box()['width']
                divider.click()
                expect(toggle).to_have_attribute('aria-expanded','true')
                assert panel.bounding_box()['width']==before
                if width<=768:
                    expect(overlay).to_have_count(1)
                    # This tap hits the transparent dismiss layer, not the Log action below it.
                    click=page.locator('#add').bounding_box()
                    page.touchscreen.tap(click['x']+click['width']/2,click['y']+click['height']/2)
                    expect(toggle).to_have_attribute('aria-expanded','false')
                    expect(page.locator('#logAddDialog')).to_be_hidden()
                    expect(dismiss).to_be_hidden()
                else:
                    expect(overlay).to_have_count(0)
                    page.locator('#loadStatus').click()
                    expect(toggle).to_have_attribute('aria-expanded','true')
                    toggle.press('Enter')
                expect(divider).to_be_hidden()
            page.set_viewport_size({'width':1280,'height':750})
            toggle.press('Enter')
            page.wait_for_function(LAYOUT)
            before=panel.bounding_box()['width']
            hit=divider.bounding_box()
            x,y=hit['x']+4,hit['y']+40
            page.mouse.move(x,y);page.mouse.down();page.mouse.move(x+90,y,steps=3);page.mouse.up()
            desktop=panel.bounding_box()['width']
            assert desktop>=before+80
            page.wait_for_function(LAYOUT)
            page.set_viewport_size({'width':390,'height':760})
            page.wait_for_function(LAYOUT)
            hit=divider.bounding_box();x,y=int(hit['x']+4),int(hit['y']+50)
            before=panel.bounding_box()['width']
            cdp=ctx.new_cdp_session(page)
            cdp.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':x,'y':y}]})
            cdp.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':x-25,'y':y}]})
            cdp.send('Input.dispatchTouchEvent',{'type':'touchCancel','touchPoints':[]})
            expect(page.locator('body')).not_to_have_attribute('data-sidebar-drag','')
            assert panel.bounding_box()['width']==before
            # Navigation inside the overlay keeps Explorer open.
            page.locator('#chatNav').click()
            expect(toggle).to_have_attribute('aria-expanded','true')
            f=page.frame_locator('#chatFrame')
            expect(f.locator('body')).to_have_attribute('data-ready','true')
            expect(f.locator('#chatLocalBar')).to_be_hidden()
            page.wait_for_function(LAYOUT)
            divider.press('Escape')
            expect(toggle).to_be_focused()
            expect(toggle).to_have_attribute('aria-expanded','false')
            f.locator('#msg').fill('Draft survives layout changes')
            # Style changes are paint-only across the same live Chat iframe.
            initial_palette=page.locator('#bg').input_value()
            frame_handle=page.locator('#chatFrame').element_handle()
            chat_doc=frame_handle.content_frame()
            chat_doc.evaluate("window.__appearance_test_marker = true")
            settings.click();page.locator('#paletteOpen').click()
            page.locator('#appearanceStyleTab').click()
            page.locator('#appearanceStyle-starlight').click()
            expect(f.locator('html')).to_have_attribute('data-cluster-style','starlight')
            expect(f.locator('canvas[data-cluster-starlight]')).to_be_visible()
            expect(page.locator('canvas[data-cluster-starlight]')).to_be_hidden()
            expect(f.locator('#composerCard')).to_have_css('box-shadow', re.compile(r'22px'))
            expect(page.locator('#sidebar')).to_have_css('background-image',re.compile(r'linear-gradient'))
            expect(page.locator('#chatNav')).to_have_css('background-image',re.compile(r'linear-gradient'))
            expect(page.locator('#workspaceChatName')).to_have_css('background-image',re.compile(r'linear-gradient'))
            expect(page.locator('#settingsMenu')).to_have_css('background-image',re.compile(r'linear-gradient'))
            assert chat_doc.evaluate("""()=>getComputedStyle(document.documentElement).getPropertyValue('--starlight-nebula').trim()""")==page.evaluate(
                """()=>getComputedStyle(document.documentElement).getPropertyValue('--starlight-nebula').trim()""")
            for selector,role in [('#sidebar','container'),('#chatNav','selected'),
                                  ('#workspaceChatName','control'),('#settingsMenu','floating')]:
                expect(page.locator(selector)).to_have_css('background-color',page.evaluate(
                    "(role)=>getComputedStyle(document.documentElement).getPropertyValue('--tone-'+role).trim()",role))
            for selector,role in [('#composerCard','floating'),('#modelPicker','floating'),
                                  ('#chatHistory','floating'),('#usage','floating'),('#config','floating'),
                                  ('.tool-shell .tools','container')]:
                expect(f.locator(selector)).to_have_css('background-color',chat_doc.evaluate(
                    "(role)=>getComputedStyle(document.documentElement).getPropertyValue('--tone-'+role).trim()",role))
            # Saving a profile has paint-only synchronization, without changing the palette.
            page.locator('#appearanceStyle-starlight').click(button='right')
            expect(page.locator('#styleToneDialog')).to_be_visible()
            page.locator('#styleTone-hue').fill('90')
            page.locator('#styleTone-glow').fill('40')
            page.locator('#styleToneSave').click()
            expect(f.locator('html')).to_have_css('--tone-glow-strength','40%')
            assert page.locator('#bg').input_value()==initial_palette
            assert chat_doc.evaluate("window.__appearance_test_marker") is True
            expect(f.locator('#composerCard')).not_to_have_attribute('data-starlight','running')
            page.locator('#appearancePaletteTab').click()
            page.locator('[data-preset="1"]').click()
            expect(f.locator('html')).to_have_attribute('data-cluster-style','starlight')
            expect(f.locator('body')).to_have_css('background-color','rgb(245, 245, 245)')
            page.locator('#appearanceStyleTab').click()
            page.locator('#appearanceStyle-none').click()
            expect(f.locator('html')).to_have_attribute('data-cluster-style','none')
            expect(f.locator('canvas[data-cluster-starlight]')).to_have_count(0)
            assert chat_doc.evaluate("window.__appearance_test_marker") is True
            page.locator('#appearancePaletteTab').click()
            page.evaluate('color=>apply(rgb(color))',initial_palette)
            page.locator('#palClose').click()
            expect(f.locator('#msg')).to_have_value('Draft survives layout changes')

            toggle.tap()
            page.wait_for_function(LAYOUT)
            for width in (320,375,740,1280):
                page.set_viewport_size({'width':width,'height':740})
                page.wait_for_function(LAYOUT)
                controls=[c.bounding_box() for c in (toggle,history,title,new,settings)]
                assert all(a['x']+a['width']<=b['x'] for a,b in zip(controls,controls[1:]))
                expect(title).to_have_css('text-overflow','ellipsis')
                assert title.evaluate('el=>Math.abs(el.getBoundingClientRect().left+el.offsetWidth/2-document.documentElement.clientWidth/2)<=1')
            assert abs(panel.bounding_box()['width']-desktop)<=1
            expect(f.locator('#msg')).to_have_value('Draft survives layout changes')
            long_name='V42 workspace title '+('long name '*18).strip()
            title.fill(long_name);title.press('Enter')
            expect(title).to_have_value(long_name)
            expect(title).to_have_attribute('title',long_name)
            toggle.click()
            for lang,label in enumerate(['聊天歷史','Chat history','Historique des discussions','チャット履歴','Historial de chats','चैट इतिहास']):
                settings.click();page.locator('#languageOpen').click()
                page.locator(f'[data-lang-choice="{lang}"]').click()
                expect(history).to_have_accessible_name(label)
                page.set_viewport_size({'width':320,'height':760})
                toggle.tap()
                expect(command_toggle).to_have_accessible_name(['命令與權限','Commands & permissions','Commandes et droits','コマンドと権限','Comandos y permisos','कमांड और अनुमतियाँ'][lang])
                expect(command_toggle).not_to_have_attribute('data-current','')
                assert command_toggle.evaluate('e=>e.scrollWidth<=e.clientWidth')
                expand_command_group(page)
                assert command_items.locator(':scope > a').evaluate_all('rows=>rows.every(e=>e.scrollWidth<=e.clientWidth)')
                command_toggle.tap()
                expect(command_items).to_be_hidden()
                toggle.tap()
                page.set_viewport_size({'width':1280,'height':740})
            history.click()
            expect(f.locator('#chatHistory')).to_be_visible()
            expect(f.locator('#historyList')).to_contain_text('V42 workspace title')
            expect(f.locator('#historyQuery')).to_be_visible()
            f.locator('#historyClose').click()
            expect(history).to_be_focused()
            new.click()
            expect(title).to_have_value('')
            toggle.click()
            expand_command_group(page)
            page.locator('#logNav').click()
            expect(command_toggle).to_have_attribute('data-current','')
            expect(page.locator('#logNav')).to_have_attribute('aria-current','page')
            expect(toggle).to_have_attribute('aria-expanded','true')
            for item in (history,title,new):expect(item).to_be_hidden()
            # Resizing the Explorer itself can trigger fallback at the same viewport width.
            page.set_viewport_size({'width':800,'height':760})
            page.wait_for_function(LAYOUT)
            expect(overlay).to_have_count(0)
            divider.press('ArrowRight')
            divider.press('ArrowRight')
            page.wait_for_function(LAYOUT)
            expect(overlay).to_have_count(1)
            divider.press('ArrowLeft')
            divider.press('ArrowLeft')
            page.wait_for_function(LAYOUT)
            expect(overlay).to_have_count(0)
            # Actual log cards, selected scope, and navigation respond to style only.
            page.evaluate("ClusterStyle.apply('starlight',{persist:false})")
            expect(page.locator('#logPage .metrics>div').first).to_have_css('background-image',re.compile(r'linear-gradient'))
            expect(page.locator('#logPage .logs')).to_have_css('background-image',re.compile(r'linear-gradient'))
            expect(page.locator('#userTab')).to_have_css('background-image',re.compile(r'linear-gradient'))
            expect(page.locator('#userTab')).to_have_css('background-color',page.evaluate(
                "()=>getComputedStyle(document.documentElement).getPropertyValue('--tone-selected').trim()"))
            page.evaluate("ClusterStyle.apply('none',{persist:false})")
            expect(page.locator('#logPage .logs')).to_have_css('background-image','none')
            assert not errors,errors
            browser.close()
        finally:
            server.terminate()
            server.wait(timeout=10)


if __name__=='__main__':
    main()
