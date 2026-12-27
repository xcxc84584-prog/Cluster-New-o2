"""Mind Map Note V2 through the authenticated Worker workspace (Chromium fixture)."""
import os
import re
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from chat_paging_ui import SEED
from workspace_shell_ui import LAYOUT

ROOT = Path(__file__).resolve().parents[1]


def main():
    with TemporaryDirectory() as temp, sync_playwright() as p:
        key, cert = (str(Path(temp)/part) for part in ('key.pem', 'cert.pem'))
        subprocess.run(['openssl', 'req', '-newkey', 'rsa:2048', '-nodes', '-x509',
                        '-days', '1', '-subj', '/CN=127.0.0.1', '-keyout', key,
                        '-out', cert], check=True, capture_output=True)
        server = subprocess.Popen(['node', str(ROOT/'tests/fixtures/oauth-ui.mjs'), key, cert, 'notes'],
                                  stdout=subprocess.PIPE, text=True)
        try:
            origin = server.stdout.readline().strip()
            browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            context = browser.new_context(ignore_https_errors=True, has_touch=True,
                                          viewport={'width':390, 'height':760}, reduced_motion='reduce')
            page = context.new_page()
            errors, requests = [], []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.on('request', lambda req: requests.append(req.url))
            page.route('**/api/v1/chat', lambda r: r.fulfill(json={'output':{'used':0,'limit':100000}}))
            page.goto(origin+'/signin')
            page.get_by_role('link', name='Google 登入').click()
            page.wait_for_url(origin+'/cloud/workspace')
            nav = page.locator('#notesNav')
            expect(nav).to_have_text('筆記')
            assert page.locator('#sidebar nav .navitem').evaluate_all('es=>es.map(e=>e.id)') == [
                'chatNav', 'notesNav', 'logNav', 'permissionNav', 'wpsNav', 'lpsNav']
            assert not any('/assets/mind-map-note/' in url for url in requests)
            page.evaluate(SEED)
            toggle = page.locator('#explorerToggle')
            toggle.tap()
            page.locator('#chatNav').click()
            toggle.tap()
            frame = page.frame_locator('#chatFrame')
            expect(frame.locator('body')).to_have_attribute('data-ready','true',timeout=10000)
            expect(frame.locator('.msgrow')).to_have_count(20)
            expect(frame.locator('#msg')).to_have_value('restored draft')
            frame.locator('#msg').fill('Draft survives Notes')
            workspace = frame.locator('#workspace')
            scroll = workspace.evaluate('''el=>{
                el.scrollTop=Math.max(100,(el.scrollHeight-el.clientHeight)/2);
                return el.scrollTop;
            }''')
            assert scroll > 60
            # Capture the real document identity, not only the iframe URL.
            frame.locator('body').evaluate("e=>e.dataset.noteRegressionIdentity='same-chat'")
            toggle.tap()
            nav.tap()
            note = page.locator('#notesWorkspace')
            expect(nav).to_have_attribute('aria-current','page')
            expect(note).to_have_attribute('data-note-mounted','true')
            expect(note).to_be_visible()
            expect(page.locator('#globalToolbar')).to_be_visible()
            expect(toggle).to_be_visible()
            expect(page.locator('#settingsToggle')).to_be_visible()
            expect(page.locator('#chatWorkspace')).to_be_hidden()
            expect(page.locator('#logPage')).to_be_hidden()
            for control in ('#workspaceHistory','#workspaceChatName','#workspaceNewChat'):
                expect(page.locator(control)).to_be_hidden()
            expect(note.locator('.note-head h2')).to_have_text('我的筆記')
            expect(note.locator('.note-empty')).to_be_visible()
            expect(note.locator('.note-head button[data-action=create-note]')).to_have_text('建立筆記')
            assert any('/assets/mind-map-note/index.mjs' in url for url in requests)
            for width in (320,390,768,900,1280):
                page.set_viewport_size({'width':width,'height':760})
                page.wait_for_function(LAYOUT)
                geometry = page.locator('#sidebar nav').evaluate('''e=>{
                    const byId=id=>e.querySelector('#'+id);
                    const icon=id=>byId(id).querySelector('svg');
                    const box=el=>el.getBoundingClientRect();
                    const a=icon('notesNav'),b=icon('chatNav');
                    return [box(a).width===box(b).width&&box(a).height===box(b).height,
                      getComputedStyle(a).strokeWidth===getComputedStyle(b).strokeWidth,
                      a.getAttribute('viewBox')===b.getAttribute('viewBox'),
                      Math.abs(box(a).left-box(b).left)<1,
                      Math.abs(box(byId('notesNav')).height-box(byId('chatNav')).height)<1,
                      getComputedStyle(a).stroke===getComputedStyle(byId('notesNav')).color];
                }''')
                assert all(geometry),(width,geometry)
                assert note.evaluate('e=>e.getBoundingClientRect().height>300')
                header=page.locator('body>header')
                expect(header).to_have_css('position','sticky')
                assert abs(header.bounding_box()['y'])<1
            for index, label in enumerate(('筆記','Notes','Notes','ノート','Notas','नोट्स')):
                page.evaluate('''i=>{const e=document.querySelector('#lang'); e.value=i;
                  e.dispatchEvent(new Event('change',{bubbles:true}));}''',str(index))
                expect(nav).to_have_text(label)
                expect(note.locator('.note-head h2')).to_have_text(('我的筆記','My notes','Mes notes','マイノート','Mis notas','मेरे नोट्स')[index])
            for color in ('#141414','#f5f5f5','#d6dadd','#d9e7ee','#dfe7d4','#e7e0ef','#f7f4e6','#efdadd','#100719','#7856b0'):
                vars = page.evaluate('''color=>{
                  const e=document.querySelector('#bg');e.value=color;e.dispatchEvent(new Event('input',{bubbles:true}));
                  return ClusterPalette.derive(color).vars;
                }''',color)
                expect(nav).to_have_css('background-color',vars['selected'])
                expect(note).to_have_css('background-color',vars['bg'])
                expect(nav.locator('svg')).to_have_css('stroke',vars['selected-fg'])
            # Wait for IndexedDB initialization before opening the creation dialog.
            page.wait_for_function("() => new Promise(resolve => { const r=indexedDB.open('cluster-o2-mind-map-note');r.onsuccess=()=>{r.result.close();resolve(true)};r.onerror=()=>resolve(false) })")
            # Create a project from the embedded Notes panel, not the global toolbar.
            page.locator('#lang').evaluate("e=>{e.value='0';e.dispatchEvent(new Event('change',{bubbles:true}))}")
            note.locator('.note-head button[data-action=create-note]').click()
            expect(note.locator('.note-warning')).not_to_have_attribute('open', '')
            expect(note.locator('.note-warning summary')).to_have_text('資料遺失風險')
            expect(note.locator('.note-warning')).to_have_css('border-top-width','0px')
            assert abs(note.locator('.note-warning summary').bounding_box()['x']-note.locator('.note-dialog input').bounding_box()['x'])<1
            assert note.locator('.note-warning summary svg').count()==1
            assert note.locator('.note-warning summary').evaluate("e=>getComputedStyle(e,'::after').content") in ('none','normal')
            expect(note.locator('.note-dialog')).to_have_accessible_name('建立筆記')
            note.locator('.note-warning summary').click()
            expect(note.locator('.note-warning')).to_have_attribute('open', '')
            expect(note.locator('.note-warning p')).to_contain_text('資料僅儲存於此裝置的瀏覽器')
            expect(note.locator('.note-warning p')).not_to_contain_text('後續版本')
            note.locator('.note-warning summary').click()
            expect(note.locator('.note-warning')).not_to_have_attribute('open', '')
            note.locator('.note-warning summary').click()
            expect(note.locator('.note-warning')).to_have_attribute('open', '')
            note.locator('.note-dialog input').fill('UI smoke note')
            note.locator('.note-dialog button[type=submit]').click()
            expect(page.locator('#workspaceMapName')).to_have_text('UI smoke note')
            expect(note.locator('.note-editor-blank')).to_be_visible()
            expect(page.locator('#globalToolbar')).to_be_visible()
            back=page.locator('#workspaceNoteBack')
            expect(back).to_be_visible()
            expect(back).to_have_accessible_name('返回筆記')
            expect(note.locator('.note-editor-head,.mm-tools')).to_have_count(0)
            assert back.evaluate("e=>e.previousElementSibling.id==='explorerToggle'&&e.textContent.trim()===''")
            assert back.evaluate("e=>e.getBoundingClientRect().width===e.previousElementSibling.getBoundingClientRect().width&&getComputedStyle(e).borderTopWidth==='0px'&&getComputedStyle(e.querySelector('svg')).stroke===getComputedStyle(e).color")
            # Six-language icon-only control, no navigation on palette/language updates.
            for i,label in enumerate(('返回筆記','Back to notes','Retour aux notes','ノートに戻る','Volver a notas','नोट्स पर वापस')):
                page.locator('#lang').evaluate("e=>{e.value='"+str(i)+"';e.dispatchEvent(new Event('change',{bubbles:true}))}")
                expect(back).to_have_accessible_name(label)
            page.locator('#lang').evaluate("e=>{e.value='0';e.dispatchEvent(new Event('change',{bubbles:true}))}")
            # Side navigation preserves the selected note (without keeping its DOM alive).
            page.locator('#logNav').evaluate('e=>e.click()')
            expect(back).to_be_hidden()
            expect(note).not_to_have_attribute('data-note-mounted','true')
            # Back outside Notes may consume its history entry, but must
            # neither change the current plugin nor erase the saved note.
            page.go_back(wait_until='commit')
            expect(page.locator('#logPage')).to_be_visible()
            nav.evaluate('e=>e.click()')
            expect(page.locator('#workspaceMapName')).to_have_text('UI smoke note')
            expect(back).to_be_visible()
            # Browser history traversal models the web route of native Android Back.
            page.go_back(wait_until='commit')
            expect(page).to_have_url(origin+'/cloud/workspace')
            expect(note.locator('.note-head')).to_be_visible()
            expect(back).to_be_hidden()
            expect(note.locator('.note-card')).to_have_count(1)
            # Lazy-mounted Notes receives the same style, including inner cards.
            page.evaluate("ClusterStyle.apply('starlight',{persist:false})")
            expect(note.locator('.note-grid')).to_have_css('background-image',re.compile(r'linear-gradient'))
            expect(note.locator('.note-card-icon').first).to_have_css('background-image',re.compile(r'linear-gradient'))
            expect(note.locator('button[data-action=create-note]')).to_have_css('background-image',re.compile(r'linear-gradient'))
            for selector,role in [('.note-grid','container'),('.note-card-icon','control'),
                                  ('.note-search','inset'),('button[data-action=create-note]','control')]:
                expect(note.locator(selector).first).to_have_css('background-color',page.evaluate(
                    "(role)=>getComputedStyle(document.documentElement).getPropertyValue('--tone-'+role).trim()",role))
            repository=note.locator('.note-local-storage')
            if repository.count() and repository.is_enabled():
                expect(repository).to_have_css('background-color',page.evaluate(
                    "()=>getComputedStyle(document.documentElement).getPropertyValue('--tone-control').trim()"))
            page.evaluate("ClusterStyle.apply('none',{persist:false})")
            expect(note.locator('.note-grid')).to_have_css('background-image','none')
            # The management view must also be remembered; no automatic reopen.
            page.locator('#logNav').evaluate('e=>e.click()')
            nav.evaluate('e=>e.click()')
            expect(note.locator('.note-card')).to_have_count(1)
            expect(back).to_be_hidden()
            note.locator('.note-search').fill('smoke')
            expect(note.locator('.note-card')).to_have_count(1)
            note.locator('.note-card').click()
            expect(back).to_be_visible()
            back.click()
            expect(back).to_be_hidden()
            expect(note.locator('.note-card')).to_have_count(1)
            expect(note.locator('.note-search')).to_have_value('smoke')
            note.locator('.note-search').fill('')
            expect(note.locator('.note-card')).to_have_count(1)
            expect(note.locator('.note-card .note-name')).to_have_text('UI smoke note')
            # Three equal action buttons remain a single row across locales and widths.
            sidebar_was_open=toggle.get_attribute("aria-expanded")=="true"
            if sidebar_was_open:
                toggle.click()
                expect(toggle).to_have_attribute("aria-expanded","false")
            for width in (320,390,768,1280):
                page.set_viewport_size({'width':width,'height':760})
                for lang in range(6):
                    page.locator('#lang').evaluate("(e,i)=>{e.value=i;e.dispatchEvent(new Event('change',{bubbles:true}))}",str(lang))
                    storage=note.locator('.note-local-storage')
                    expect(storage.locator('.note-storage-copy>span')).to_have_text(('導入存儲庫','Import repository','Importer le dépôt','保存先を取り込む','Importar repositorio','भंडार आयात करें')[lang])
                    assert note.locator('.note-title-row').evaluate('''e=>{const h=e.querySelector('h2').getBoundingClientRect(),b=e.querySelector('button').getBoundingClientRect(),r=e.getBoundingClientRect();return h.right<=b.left&&Math.abs(b.right-r.right)<1&&b.width>0&&e.scrollWidth<=e.clientWidth+1}'''),(width,lang)
                    actions=note.locator('.note-head-actions')
                    expect(actions.locator('button')).to_have_count(4)
                    expect(actions.locator('button').nth(2)).to_have_text(('本地備份','Local backup','Sauvegarde locale','ローカル保存','Copia local','स्थानीय बैकअप')[lang])
                    assert actions.evaluate('''e=>{
                      const r=e.getBoundingClientRect(),bs=[...e.children],a=bs.map(b=>b.getBoundingClientRect());
                      return a.every((x,i)=>Math.abs(x.top-a[0].top)<1&&Math.abs(x.width-a[0].width)<1&&
                        Math.abs(x.height-a[0].height)<1&&x.left>=r.left-.5&&x.right<=r.right+.5&&
                        (i===0||x.left>=a[i-1].right)&&bs[i].scrollWidth<=bs[i].clientWidth+1)
                    }'''),(width,lang)
                    note.locator('.note-permission').click()
                    edit=page.locator('dialog.pp-note-editor')
                    expect(edit.locator('.pp-note-name')).to_have_text('UI smoke note')
                    expect(edit.locator('.pp-note-header button')).to_have_count(1)
                    expect(edit.locator('.pp-hex')).to_be_visible()
                    assert edit.locator('.pp-note-header').evaluate('''e=>{
                      const a=[...e.children].map(n=>n.getBoundingClientRect()),r=e.getBoundingClientRect();
                      const close=e.querySelector('.pp-note-close'),c=close.getBoundingClientRect(),svg=close.querySelector('svg').getBoundingClientRect();
                      return a.length===4&&Math.abs(c.width-c.height)<.5&&Math.abs(c.right-r.right)<1&&Math.abs((svg.left+svg.right-c.left-c.right)/2)<.5&&Math.abs((svg.top+svg.bottom-c.top-c.bottom)/2)<.5&&a.every((x,i)=>x.left>=r.left-.5&&x.right<=r.right+.5&&
                        Math.abs((x.top+x.bottom)/2-(a[0].top+a[0].bottom)/2)<1&&
                        (i===0||x.left>=a[i-1].right)&&x.width>0)
                    }'''),(width,lang)
                    expect(edit.locator('.pp-cards button')).to_have_count(4)
                    edit.locator('.pp-save button').click()
                    expect(edit).to_have_count(0)
            page.locator('#lang').evaluate("e=>{e.value='0';e.dispatchEvent(new Event('change',{bubbles:true}))}")
            page.set_viewport_size({'width':390,'height':760})
            note.locator('.note-permission').click()
            edit=page.locator('dialog.pp-note-editor')
            expect(edit.locator('.pp-hex')).to_have_text('00')
            edit.locator('.pp-cards button').first.click()
            assert edit.locator('.pp-hex').inner_text()!='00'
            edit.get_by_role('button',name='關閉').click()
            expect(edit).to_have_count(0)
            note.locator('.note-permission').click()
            expect(edit.locator('.pp-hex')).to_have_text('00')
            edit.locator('.pp-cards button').first.click()
            code=edit.locator('.pp-hex').inner_text()
            assert code!='00'
            edit.locator('.pp-save button').click()
            expect(edit).to_have_count(0)
            note.locator('.note-permission').click()
            expect(edit.locator('.pp-hex')).to_have_text(code)
            edit.locator('.pp-save button').click()
            expect(edit).to_have_count(0)
            page.set_viewport_size({'width':1280,'height':760})
            if sidebar_was_open:
                toggle.click()
                expect(toggle).to_have_attribute('aria-expanded','true')
            # A canceled create must not persist a project.
            note.locator('.note-head button[data-action=create-note]').click()
            expect(note.locator('.note-warning')).not_to_have_attribute('open', '')
            note.locator('.note-dialog input').fill('Discarded note')
            note.locator('.note-dialog button[type=button]').click()
            expect(note.locator('.note-card')).to_have_count(1)
            # Project names must be rendered as text, never interpreted as HTML.
            note.locator('.note-head button[data-action=create-note]').click()
            note.locator('.note-dialog input').fill('<img src=x onerror=alert(1)>')
            note.locator('.note-dialog button[type=submit]').click()
            expect(page.locator('#workspaceMapName')).to_have_text('<img src=x onerror=alert(1)>')
            assert note.locator('img').count()==0
            page.locator('#workspaceNoteBack').click()
            expect(note.locator('.note-card')).to_have_count(2)
            # A second tab on the same browser profile sees newly created projects.
            second=context.new_page()
            # The context already shares the authenticated session cookie. Opening
            # /signin redirects to the workspace instead of offering Google login.
            # Notes is restored from the same account's saved workspace view.
            second.goto(origin+'/cloud/workspace')
            second.wait_for_url(origin+'/cloud/workspace')
            expect(second.locator('#notesNav')).to_have_attribute('aria-current','page')
            expect(second.locator('#notesWorkspace')).to_have_attribute('data-note-mounted','true')
            expect(second.locator('#notesWorkspace .note-card')).to_have_count(2,timeout=10000)
            other=second.locator('#notesWorkspace')
            other.locator('.note-head button[data-action=create-note]').click()
            other.locator('.note-dialog input').fill('From another tab')
            note.locator('.note-head button[data-action=create-note]').click()
            note.locator('.note-dialog input').fill('From first tab')
            # Real IDB writes must preserve both independent drafts.
            # Repeat submit and cancel during a pending write cannot duplicate or fake rollback.
            assert note.locator('.note-dialog form').evaluate('''f=>{
                f.requestSubmit();f.requestSubmit();
                const d=f.closest('dialog');
                const event=new Event('cancel',{cancelable:true});
                d.dispatchEvent(event);
                return f.querySelector('input').readOnly&&f.querySelector('button[type=button]').disabled&&event.defaultPrevented;
            }''')
            other.locator('.note-dialog button[type=submit]').click()
            expect(page.locator('#workspaceMapName')).to_have_text('From first tab')
            expect(second.locator('#workspaceMapName')).to_have_text('From another tab')
            page.locator('#workspaceNoteBack').click()
            second.locator('#workspaceNoteBack').click()
            for view in (note,other):
                expect(view.locator('.note-card')).to_have_count(4)
                expect(view.locator('.note-card').filter(has_text='From first tab')).to_have_count(1)
                expect(view.locator('.note-card').filter(has_text='From another tab')).to_have_count(1)
            # Navigate immediately after starting another save: a committed
            # record must still notify its peer after the view is disposed.
            other.locator('.note-head button[data-action=create-note]').click()
            other.locator('.note-dialog input').fill('Committed during navigation')
            second.evaluate("()=>{document.querySelector('#notesWorkspace form').requestSubmit();document.querySelector('#logNav').onclick(new Event('click'))}")
            expect(other).to_be_hidden()
            expect(note.locator('.note-card').filter(has_text='Committed during navigation')).to_have_count(1)
            expect(note.locator('.note-card')).to_have_count(5)
            second.close()
            # Restore original viewport; keep the same room and live frame when switching back.
            page.set_viewport_size({'width':390,'height':760})
            page.locator('#chatNav').tap()
            expect(note).to_be_hidden()
            expect(note).not_to_have_attribute('data-note-mounted','true')
            toggle.tap()
            expect(frame.locator('body')).to_have_attribute('data-note-regression-identity','same-chat')
            expect(frame.locator('#msg')).to_have_value('Draft survives Notes')
            expect(frame.locator('.msgrow')).to_have_count(20)
            assert abs(workspace.evaluate('el=>el.scrollTop')-scroll)<=4
            # Repeat and reload: the same registry resumes Notes, without adding content.
            toggle.tap()
            nav.tap()
            expect(note).to_have_attribute('data-note-mounted','true')
            page.reload()
            expect(note).to_have_attribute('data-note-mounted','true',timeout=10000)
            expect(note).to_be_visible()
            expect(nav).to_have_attribute('aria-current','page')
            expect(note.locator('.note-head')).to_be_visible()
            expect(note.locator('.note-card')).to_have_count(5)
            note.locator('.note-card').filter(has_text='UI smoke note').click()
            expect(back).to_be_visible()
            page.reload()
            expect(page.locator('#workspaceMapName')).to_have_text('UI smoke note')
            expect(back).to_be_visible()
            back.click()
            expect(note.locator('.note-card')).to_have_count(5)
            expect(back).to_be_hidden()
            toolbar=page.locator('#toolbarToggle')
            toolbar.click()
            expect(toolbar).to_have_attribute('aria-expanded','false')
            expect(note).to_have_attribute('data-note-mounted','true')
            toolbar.click()
            expect(toolbar).to_have_attribute('aria-expanded','true')
            expect(toggle).to_be_visible()
            expect(page.locator('#settingsToggle')).to_be_visible()
            # Rapid switching cannot mount a disposed view after the async import.
            page.evaluate("""()=>{document.querySelector('#chatNav').click();
              document.querySelector('#notesNav').click();document.querySelector('#logNav').click()}""")
            expect(page.locator('#logPage')).to_be_visible()
            expect(note).to_be_hidden()
            expect(note).not_to_have_attribute('data-note-mounted','true')
            # Legacy duplicate IDs must not abort transactional migration.
            legacy_key=page.evaluate('''async()=>{
                const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('cluster-o2-mind-map-note');
                    r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
                const rows=await new Promise((resolve,reject)=>{const r=db.transaction('projects').objectStore('projects').getAll();
                    r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});db.close();
                const key='cluster-o2:mind-map-notes:v1:'+rows[0].accountId;
                const item={id:'legacy-note-id',name:'Migrated note'};
                localStorage.setItem(key,JSON.stringify([item,item]));
                return key;
            }''')
            nav.evaluate('e=>e.click()')
            expect(note.locator('.note-card').filter(has_text='Migrated note')).to_have_count(1)
            expect(note.locator('.note-card')).to_have_count(6)
            assert page.evaluate('k=>localStorage.getItem(k)',legacy_key) is None
            page.reload()
            expect(note.locator('.note-card')).to_have_count(6)
            # Actual authenticated visitor flow in the same browser profile.
            page.locator('#settingsToggle').click()
            page.locator('#logout').click()
            page.wait_for_url(origin+'/signin')
            page.locator('a[href="#guest"]').click()
            page.locator('#guest .primaryAction').click()
            page.wait_for_url(origin+'/cloud/workspace')
            expect(page.locator('#profile')).to_contain_text('visitor(1)')
            nav.evaluate('e=>e.click()')
            expect(note.locator('.note-empty')).to_be_visible()
            expect(note.locator('.note-card')).to_have_count(0)
            note.locator('.note-head button[data-action=create-note]').click()
            note.locator('.note-dialog input').fill('Visitor only')
            note.locator('.note-dialog button[type=submit]').click()
            expect(page.locator('#workspaceMapName')).to_have_text('Visitor only')
            page.locator('#settingsToggle').click()
            page.locator('#logout').click()
            page.wait_for_url(origin+'/signin')
            page.get_by_role('link',name='Google 登入').click()
            page.wait_for_url(origin+'/cloud/workspace')
            expect(note.locator('.note-card')).to_have_count(6)
            expect(note.locator('.note-card').filter(has_text='Visitor only')).to_have_count(0)
            # Reference UI: one group, separators, search, and real note actions.
            search=note.locator('.note-search')
            expect(search).to_have_attribute('placeholder','搜尋筆記專案…')
            assert note.locator('.note-card').first.evaluate('e=>Math.abs(e.getBoundingClientRect().width-e.parentElement.clientWidth)<2')
            search.fill('MIGRATED')
            expect(note.locator('.note-card')).to_have_count(1)
            expect(note.locator('.note-card .note-name')).to_have_text('Migrated note')
            search.fill('no such note')
            expect(note.locator('.note-empty')).to_have_text('沒有符合的筆記')
            search.fill('')
            expect(note.locator('.note-card')).to_have_count(6)
            peer=context.new_page()
            peer.goto(origin+'/cloud/workspace')
            expect(peer.locator('#notesWorkspace .note-card .note-name').filter(has_text='Migrated note')).to_have_count(1)
            # Hold a real pointer (the shared Chat Modal Interaction Guard).
            card=note.locator('.note-card').filter(has_text='Migrated note')
            card.scroll_into_view_if_needed()
            box=card.bounding_box()
            page.mouse.move(box['x']+box['width']/2,box['y']+box['height']/2)
            page.mouse.down()
            manage=note.locator('.note-manage')
            expect(manage).to_be_visible()
            expect(manage).to_have_attribute('data-modal-state','WAIT_RELEASE')
            page.mouse.up()
            expect(manage).to_have_attribute('data-modal-state','ACTIVE')
            expect(manage.locator('.note-manage-head')).to_contain_text('筆記管理')
            expect(manage.locator('.note-op')).to_have_count(2)
            expect(manage.locator('.note-op').nth(0)).to_have_text('刪除')
            expect(manage.locator('.note-op').nth(1)).to_have_text('重新命名')
            expect(note.locator('.note-editor')).to_have_count(0)
            manage.locator('.note-op').nth(1).click()
            expect(note.locator('.note-dialog')).to_have_accessible_name('重新命名')
            expect(note.locator('.note-warning')).to_be_hidden()
            expect(note.locator('.note-dialog input')).to_have_value('Migrated note')
            note.locator('.note-dialog input').fill('Renamed note')
            note.locator('.note-dialog button[type=submit]').click()
            expect(note.locator('.note-card .note-name').filter(has_text='Renamed note')).to_have_count(1)
            expect(note.locator('.note-card .note-name').filter(has_text='Migrated note')).to_have_count(0)
            # Same-account tab observes rename, then rejects a stale rename.
            peer_note=peer.locator('#notesWorkspace')
            expect(peer_note.locator('.note-card .note-name').filter(has_text='Renamed note')).to_have_count(1)
            card=note.locator('.note-card').filter(has_text='Renamed note')
            card.click(button='right')
            manage.locator('.note-op').nth(1).click()
            note.locator('.note-dialog input').fill('Stale attempt')
            peer_note.locator('.note-card').filter(has_text='Renamed note').click(button='right')
            peer_note.locator('.note-op').nth(1).click()
            peer_note.locator('.note-dialog input').fill('Peer renamed note')
            peer_note.locator('.note-dialog button[type=submit]').click()
            expect(peer_note.locator('.note-card .note-name').filter(has_text='Peer renamed note')).to_have_count(1)
            note.locator('.note-dialog button[type=submit]').click()
            expect(note.locator('.note-dialog .note-warning-error')).to_have_text('筆記已在其他分頁變更，請重新選取。')
            note.locator('.note-dialog button[type=button]').click()
            expect(note.locator('.note-card .note-name').filter(has_text='Peer renamed note')).to_have_count(1)
            expect(note.locator('.note-card .note-name').filter(has_text='Stale attempt')).to_have_count(0)
            # Touch hold uses the same policy and suppresses click-through.
            card=note.locator('.note-card').filter(has_text='Peer renamed note')
            card.scroll_into_view_if_needed()
            box=card.bounding_box();x=box['x']+box['width']/2;y=box['y']+box['height']/2
            cdp=context.new_cdp_session(page)
            cdp.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':x,'y':y}]})
            expect(manage).to_be_visible()
            expect(manage).to_have_attribute('data-modal-state','WAIT_RELEASE')
            cdp.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]})
            expect(manage).to_have_attribute('data-modal-state','ACTIVE')
            manage.locator('.note-manage-close').click()
            expect(note.locator('.note-editor')).to_have_count(0)
            # Cancel must keep the selected row; confirmation removes it only.
            card.click(button='right')
            expect(manage).to_be_visible()
            manage.locator('.note-op').nth(0).click()
            confirmation=note.locator('.note-delete')
            expect(confirmation.locator('.note-delete-name')).to_have_text('Peer renamed note')
            confirmation.locator('menu button').nth(0).click()
            expect(card).to_be_visible()
            card.click(button='right')
            manage.locator('.note-op').nth(0).click()
            # A note deleted in a peer while its editor is suspended must
            # fall back to the list, not show stale metadata on resumption.
            peer_note.locator('.note-card').filter(has_text='Peer renamed note').click()
            expect(peer.locator('#workspaceMapName')).to_have_text('Peer renamed note')
            peer.locator('#logNav').evaluate('e=>e.click()')
            confirmation.locator('menu button').nth(1).click()
            expect(note.locator('.note-card')).to_have_count(5)
            peer.locator('#notesNav').evaluate('e=>e.click()')
            expect(peer.locator('#notesWorkspace .note-card')).to_have_count(5)
            expect(peer.locator('#workspaceNoteBack')).to_be_hidden()
            peer.close()
            # A retained legacy record must not resurrect an explicitly deleted note.
            page.evaluate('''key=>localStorage.setItem(key,JSON.stringify([{id:'legacy-note-id',name:'Migrated note'}]))''',legacy_key)
            page.reload()
            expect(note.locator('.note-card')).to_have_count(5)
            expect(note.locator('.note-card .note-name').filter(has_text='Migrated note')).to_have_count(0)
            # All six management labels stay in two aligned, borderless buttons
            # at the narrowest supported viewport; no fixed-theme colors.
            page.set_viewport_size({'width':320,'height':760})
            words=(('筆記管理','刪除','重新命名'),('Note management','Delete','Rename'),
                   ('Gestion des notes','Supprimer','Renommer'),('ノート管理','削除','名前を変更'),
                   ('Gestionar notas','Eliminar','Renombrar'),('नोट प्रबंधन','हटाएँ','नाम बदलें'))
            for index,(title,delete,rename) in enumerate(words):
                page.locator('#lang').evaluate("e=>{e.value='"+str(index)+"';e.dispatchEvent(new Event('change',{bubbles:true}))}")
                note.locator('.note-card').first.click(button='right')
                expect(manage.locator('#note-manage-title')).to_have_text(title)
                expect(manage.locator('.note-op').nth(0)).to_have_text(delete)
                expect(manage.locator('.note-op').nth(1)).to_have_text(rename)
                assert manage.locator('.note-op').evaluate_all('''es=>{
                    const [a,b]=es.map(e=>e.getBoundingClientRect());
                    return Math.abs(a.width-b.width)<1&&Math.abs(a.height-b.height)<1&&Math.abs(a.top-b.top)<1;
                }''')
                manage.locator('.note-manage-close').click()
            page.locator('#lang').evaluate("e=>{e.value='0';e.dispatchEvent(new Event('change',{bubbles:true}))}")
            # A separate browser profile acts as a distinct local storage
            # boundary even with exactly the same authenticated Google account.
            fresh=browser.new_context(ignore_https_errors=True,viewport={'width':390,'height':760})
            fresh_page=fresh.new_page()
            fresh_page.goto(origin+'/signin')
            fresh_page.get_by_role('link',name='Google 登入').click()
            fresh_page.wait_for_url(origin+'/cloud/workspace')
            fresh_page.locator('#notesNav').evaluate('e=>e.click()')
            expect(fresh_page.locator('#notesWorkspace .note-empty')).to_be_visible()
            expect(fresh_page.locator('#notesWorkspace .note-card')).to_have_count(0)
            expect(note.locator('.note-card')).to_have_count(5)
            fresh.close()
            assert not errors, errors
            browser.close()
        finally:
            server.terminate()
            server.wait(timeout=10)


if __name__ == '__main__':
    main()
