"""Authenticated Chromium integration with local JPG/PNG and download-only fixtures."""
import base64
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import json

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def main():
    with TemporaryDirectory() as temp, sync_playwright() as p:
        key, cert = [str(Path(temp)/x) for x in ('key.pem','cert.pem')]
        subprocess.run(['openssl','req','-newkey','rsa:2048','-nodes','-x509','-days','1',
                        '-subj','/CN=127.0.0.1','-keyout',key,'-out',cert],check=True,capture_output=True)
        server = subprocess.Popen(['node',str(ROOT/'tests/fixtures/oauth-ui.mjs'),key,cert],stdout=subprocess.PIPE,text=True)
        try:
            origin = server.stdout.readline().strip()
            browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            ctx = browser.new_context(ignore_https_errors=True, viewport={'width':320,'height':690}, has_touch=True,
                                      is_mobile=True, accept_downloads=True)
            ctx.add_init_script("""(()=>{
                if(location.pathname!=='/assets/chat/panel.html') return;
                window.fixtureMessageCommits=0;
                const put=IDBObjectStore.prototype.put;
                const tracked=new WeakSet();
                IDBObjectStore.prototype.put=function(...args){
                    if(this.name==='messagePages'&&this.transaction.db.name==='cluster-o2-chat-v1'&&!tracked.has(this.transaction)){
                        tracked.add(this.transaction);
                        this.transaction.addEventListener('complete',()=>fixtureMessageCommits++,{once:true});
                    }
                    return put.apply(this,args);
                };
            })()""")
            page = ctx.new_page()
            errors = []
            page.on('pageerror',lambda err:errors.append(str(err)))
            page.route('**/api/v1/chat',lambda r:r.fulfill(json={'output':{'used':0,'limit':100000}}))
            held = []
            page.route('**/assets/chat/image-viewer.mjs', lambda r:held.append(r))
            page.goto(origin+'/signin');page.get_by_role('link',name='Google 登入').click()
            page.wait_for_url(origin+'/cloud/workspace')
            page.locator('#explorerToggle').click()
            with page.expect_request('**/assets/chat/image-viewer.mjs'):
                page.locator('#chatNav').click(); page.locator('#explorerToggle').click()
            expect(page.locator('#chatStartup')).to_be_visible()
            expect(page.locator('#chatStartup svg')).to_be_visible()
            expect(page.locator('#chatFrame')).to_be_hidden()
            held.pop().continue_()
            f = page.frame_locator('#chatFrame')
            expect(f.locator('body')).to_have_attribute('data-ready','true')
            expect(page.locator('#chatStartup')).to_be_hidden()
            expect(page.locator('#chatFrame')).to_be_visible()
            page.unroute('**/assets/chat/image-viewer.mjs')
            if f.locator('#plus').get_attribute('aria-expanded')=='true':
                f.locator('#plus').tap()
            f.locator('#plus').tap()
            expect(f.locator('#plus')).to_have_attribute('aria-expanded','true')
            f.locator('#msg').tap()
            expect(f.locator('#plus')).to_have_attribute('aria-expanded','false')
            assert f.locator('#msg').evaluate('e=>e===e.ownerDocument.activeElement')

            def send_committed():
                # A send paints its row before the IndexedDB transaction finishes.
                # Wait for the actual commit before adding another attachment.
                before=f.locator('body').evaluate('el=>el.ownerDocument.defaultView.fixtureMessageCommits')
                f.locator('#send').tap()
                page.wait_for_function(
                    'n=>document.querySelector("#chatFrame").contentWindow.fixtureMessageCommits>n',arg=before)
            page.evaluate('()=>{const l=document.querySelector("#lang");l.value="1";l.dispatchEvent(new Event("change"))}')
            payloads = page.evaluate("""()=>['image/jpeg','image/png'].map(type=>{
                const c=document.createElement('canvas');c.width=200;c.height=120;
                const g=c.getContext('2d');g.fillStyle='#9d3b70';g.fillRect(0,0,200,120);
                return c.toDataURL(type).split(',')[1];
            })""")
            files = [{'name':name,'mimeType':mime,'buffer':base64.b64decode(data)}
                     for name,mime,data in zip(('Camera.JPG','Diagram.png'),('image/jpeg','image/png'),payloads)]
            files += [{'name':'Long-name-'+('report-'*12)+'.pdf','mimeType':'application/pdf','buffer':b'%PDF-fixture'},
                      {'name':'no-preview.svg','mimeType':'image/svg+xml','buffer':b'<svg xmlns="http://www.w3.org/2000/svg"/>'}]
            f.locator('#attachInput').set_input_files(files)
            expect(f.locator('#pending .attachment-group')).to_contain_text('4 files')
            # A desktop drag on the draft group must not open its modal.
            draft=f.locator('#pending .attachment-group').bounding_box()
            page.mouse.move(draft['x']+12,draft['y']+draft['height']/2)
            page.mouse.down()
            page.mouse.move(draft['x']+42,draft['y']+draft['height']/2,steps=4)
            page.mouse.up()
            expect(f.locator('.attachment-dialog')).to_be_hidden()
            f.locator('#pending .attachment-group').tap()
            expect(f.locator('.attachment-list .attachment-row')).to_have_count(4)
            dlg=f.locator('.attachment-dialog')
            add=dlg.get_by_role('button',name='Add attachments')
            with page.expect_file_chooser() as pick:
                add.tap()
            pick.value.set_files({'name':'Draft-extra.txt','mimeType':'text/plain','buffer':b'draft extra'})
            expect(dlg.locator('.attachment-summary')).to_contain_text('5 files')
            expect(f.locator('#pending .attachment-group')).to_contain_text('5 files')
            dlg.locator('.attachment-row').last.get_by_role('button',name='Remove draft attachment').tap()
            expect(dlg.locator('.attachment-summary')).to_contain_text('4 files')
            expect(f.locator('.attachment-list button[aria-label="View"]')).to_have_count(0)
            expect(f.locator('.attachment-list button.attachment-hit')).to_have_count(4)
            assert f.locator('.attachment-list button.attachment-button').evaluate_all('els=>els.every(e=>e.offsetHeight===44&&e.offsetWidth===44)')
            f.locator('.attachment-list .attachment-row').last.get_by_role('button',name='Remove draft attachment').tap()
            expect(f.locator('.attachment-list .attachment-row')).to_have_count(3)
            f.locator('.attachment-dialog').get_by_role('button',name='Close',exact=True).tap()
            f.locator('#msg').fill('Separate text bubble')
            send_committed()
            expect(f.locator('.message .markdown')).to_have_text('Separate text bubble')
            expect(f.locator('.message .attachment-card')).to_have_count(0)
            expect(f.locator('.message-content > .message + .message-attachments .attachment-group')).to_contain_text('3 files')
            assert f.locator('.message-attachments .attachment-group').evaluate("e=>getComputedStyle(e).backgroundColor==='rgba(0, 0, 0, 0)'")
            f.locator('.message-attachments .attachment-group').tap()
            expect(f.locator('.attachment-list .attachment-badge')).to_have_text(['JPG','PNG','PDF'])
            assert f.locator('.attachment-dialog').evaluate('e=>e.scrollWidth<=e.clientWidth')
            expect(f.locator('.attachment-list .attachment-row button')).to_have_count(3)
            expect(f.locator('.attachment-list').get_by_role('button',name='Download')).to_have_count(0)
            expect(f.locator('.attachment-list .attachment-row').last.locator('button.attachment-hit')).to_have_count(1)
            f.locator('.attachment-list .attachment-row').first.locator('button.attachment-hit').tap()
            viewer = f.get_by_role('dialog',name='Image viewer')
            expect(viewer).to_contain_text('Camera.JPG')
            expect(viewer.locator('.civ-stage button')).to_have_count(0)
            stage = viewer.locator('.civ-stage')
            expect(stage.locator('img[data-ready]')).to_have_attribute('alt','Camera.JPG')
            r = stage.bounding_box()
            cx, cy = r['x'] + r['width']/2, r['y'] + r['height']/2
            page.mouse.move(cx+78,cy)
            page.mouse.down()
            page.mouse.move(cx-76,cy+2,steps=5)
            page.mouse.up()
            expect(viewer).to_contain_text('Diagram.png')
            viewer.get_by_role('button',name='Close',exact=True).tap()
            expect(f.locator('.attachment-dialog')).to_be_visible()
            f.locator('.attachment-dialog').get_by_role('button',name='Close',exact=True).tap()
            f.locator('#attachInput').set_input_files(files[-2:-1])
            expect(f.locator('#pending .attachment-row')).to_have_count(1)
            send_committed()
            last=f.locator('.msgrow.self').last
            expect(last.locator('.message')).to_have_count(0)
            expect(last.locator('.message-attachments .attachment-row')).to_have_count(1)
            expect(last.locator('.attachment-row button.attachment-hit')).to_have_count(1)
            assert last.locator('.attachment-row').evaluate("e=>getComputedStyle(e).backgroundColor==='rgba(0, 0, 0, 0)'")
            for image in files[:2]:
                f.locator('#attachInput').set_input_files([image])
                # FileReader completes asynchronously before the composer can send.
                expect(f.locator('#pending .attachment-meta strong')).to_have_text(image['name'])
                send_committed()
                last=f.locator('.msgrow.self').last
                expect(last.locator('.attachment-image img')).to_have_attribute('alt',image['name'])
                expect(last.locator('.attachment-card, .attachment-badge')).to_have_count(0)
                last.locator('.attachment-image').tap()
                expect(viewer).to_contain_text(image['name'])
                expect(viewer.get_by_role('button',name='Download')).to_be_enabled()
                viewer.get_by_role('button',name='Close',exact=True).tap()
            # Document download is independent of the restorable Chat ZIP.
            md={'name':'測試.md','mimeType':'text/markdown','buffer':'# 原始內容\n'.encode()}
            f.locator('#attachInput').set_input_files([md])
            expect(f.locator('#pending .attachment-meta strong')).to_have_text(md['name'])
            send_committed()
            pdf_row=f.locator('.msgrow.self').nth(1).locator('.message-attachments')
            pdf_row.dispatch_event('contextmenu',{ 'bubbles':True })
            f.locator('#opGrid').get_by_role('button',name='Download',exact=True).click()
            f.locator('#selection .commit').click()
            expect(f.locator('#attachmentConfirm')).to_contain_text('Download the selected files?')
            with page.expect_download() as single:
                f.locator('#attachmentConfirm').get_by_role('button',name='Download',exact=True).click()
            assert single.value.suggested_filename==files[-2]['name']
            assert Path(single.value.path()).read_bytes()==files[-2]['buffer']

            f.locator('.msgrow.self').last.locator('.message-attachments').dispatch_event('contextmenu',{ 'bubbles':True })
            f.locator('#opGrid').get_by_role('button',name='Download',exact=True).click()
            f.locator('#selection .commit').click()
            with page.expect_download() as native_md:
                f.locator('#attachmentConfirm').get_by_role('button',name='Download',exact=True).click()
            assert native_md.value.suggested_filename==md['name']
            assert Path(native_md.value.path()).read_bytes()==md['buffer']

            f.locator('#tools').get_by_role('button',name='Chat',exact=True).evaluate('button=>button.click()')
            f.locator('#tools').get_by_role('button',name='Documents',exact=True).evaluate('button=>button.click()')
            expect(f.locator('#workspace .attachment-row')).to_have_count(3)
            expect(f.get_by_role('button',name='Select files',exact=True)).to_have_count(0)
            docs=f.locator('#workspace .attachment-hit')
            field=page.locator('#workspaceChatName')
            field.fill('no-such-document')
            expect(docs).to_have_count(0)
            field.fill(md['name'])
            expect(docs).to_contain_text(md['name'])
            field.fill('')
            expect(docs).to_have_count(3)
            cdp=ctx.new_cdp_session(page)
            bounds=docs.first.bounding_box()
            cdp.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':bounds['x']+24,'y':bounds['y']+19,'id':1}]})
            library_ops=f.locator('#messageOps')
            expect(library_ops).to_contain_text('File actions')
            expect(f.locator('#selection')).to_be_hidden()
            cdp.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]})
            expect(library_ops).to_have_attribute('data-modal-state','ACTIVE')
            library_ops.get_by_role('button',name='Download',exact=True).tap()
            expect(f.locator('#selection .commit')).to_have_text('Download (1)')
            f.locator('.file-choice').nth(1).locator('.pick').tap()
            expect(f.locator('#selection .commit')).to_have_text('Download (2)')
            f.locator('#selection').get_by_role('button',name='Cancel',exact=True).tap()
            expect(f.locator('#selection')).to_be_hidden()
            expect(f.locator('#tools').get_by_role('button',name='Documents',exact=True)).to_be_visible()
            docs.first.click(button='right')
            library_ops.get_by_role('button',name='Download',exact=True).click()
            f.locator('#selection').get_by_role('button',name='Select all',exact=True).click()
            expect(f.locator('#selection .commit')).to_have_text('Download (3)')
            f.locator('#selection .commit').click()
            expect(f.locator('#attachmentConfirm')).to_contain_text('Download the selected files?')
            f.locator('#attachmentConfirm').get_by_role('button',name='Cancel',exact=True).click()
            expect(f.locator('#selection .commit')).to_have_text('Download (3)')
            f.locator('#selection .commit').click()
            downloads=[]
            def record_download(event):
                downloads.append(event)
            page.on('download',record_download)
            f.locator('#attachmentConfirm').get_by_role('button',name='Download',exact=True).click()
            expect(f.locator('#attachmentConfirm')).to_be_hidden()
            for _ in range(200):
                if len(downloads)>=3: break
                page.wait_for_timeout(50)
            page.remove_listener('download',record_download)
            names=[d.suggested_filename for d in downloads]
            assert len(names)==3 and len(set(names))==3, names
            assert md['name'] in names and names.count('Cluster-Files.zip')==0
            for d in downloads:
                expected=md['buffer'] if d.suggested_filename==md['name'] else files[-2]['buffer']
                assert d.suggested_filename.lower().endswith(('.md','.pdf'))
                assert Path(d.path()).read_bytes()==expected

            docs.filter(has_text=md['name']).click(button='right')
            library_ops.get_by_role('button',name='Rename',exact=True).click()
            rename_file=f.locator('#attachmentRename')
            rename_file.get_by_role('textbox').fill('更新筆記.md')
            rename_file.get_by_role('button',name='Save',exact=True).tap()
            expect(rename_file).to_be_hidden()
            expect(docs.filter(has_text='更新筆記.md')).to_have_count(1)
            expect(docs.filter(has_text=md['name'])).to_have_count(0)
            docs.filter(has_text='更新筆記.md').click(button='right')
            library_ops.get_by_role('button',name='Download',exact=True).click()
            f.locator('#selection .commit').click()
            with page.expect_download() as renamed_download:
                f.locator('#attachmentConfirm').get_by_role('button',name='Download',exact=True).click()
            assert renamed_download.value.suggested_filename=='更新筆記.md'
            assert Path(renamed_download.value.path()).read_bytes()==md['buffer']
            expect(f.locator('#selection')).to_be_hidden()

            f.locator('#tools').get_by_role('button',name='Chat',exact=True).evaluate('button=>button.click()')
            f.locator('#tools').get_by_role('button',name='Back',exact=True).evaluate('button=>button.click()')
            f.locator('#tools').get_by_role('button',name='Files',exact=True).evaluate('button=>button.click()')
            with page.expect_download() as archive:
                f.locator('#tools').get_by_role('button',name='Export ZIP',exact=True).evaluate('button=>button.click()')
            with ZipFile(archive.value.path()) as zipped:
                assert zipped.namelist()==['cluster-chat.json']
                assert json.loads(zipped.read('cluster-chat.json'))['format']=='cluster-chat-v6'
            f.locator('#zipInput').set_input_files(archive.value.path())
            expect(f.locator('.message .markdown')).to_have_text(['Separate text bubble','Separate text bubble'])
            page.reload()
            expect(f.locator('.message-attachments .attachment-group')).to_have_count(2)
            expect(f.locator('.message-attachments .attachment-group').first).to_contain_text('3 files')
            expect(f.locator('.message-attachments .attachment-hit').filter(has_text='更新筆記.md')).to_have_count(2)
            expect(f.locator('.message .markdown')).to_have_text(['Separate text bubble','Separate text bubble'])
            # Hold a single entry, then try activating its modal before release.
            group=f.locator('.message-attachments .attachment-group').first
            group.tap()
            expect(f.locator(".attachment-dialog")).to_have_attribute("data-modal-state","ACTIVE")
            entry=f.locator('.attachment-list .attachment-hit').first
            box=entry.bounding_box()
            page.mouse.move(box['x']+20,box['y']+20)
            page.mouse.down()
            actions=f.locator('#messageOps')
            expect(actions).to_contain_text('File actions')
            assert actions.locator('.opgrid').evaluate('''el=>{
                const rows=new Map();
                for(const b of el.children){const y=b.offsetTop;rows.set(y,(rows.get(y)||0)+1)}
                return JSON.stringify([...rows.values()])==='[3,3]';
            }''')
            assert actions.get_by_role('button',name='Edit',exact=True).locator('svg path').get_attribute('d') != \
                actions.get_by_role('button',name='Rename',exact=True).locator('svg path').get_attribute('d')
            actions.get_by_role('button',name='Delete',exact=True).dispatch_event('click',{'detail':1})
            expect(f.locator('#attachmentConfirm')).to_be_hidden()
            page.mouse.up()
            expect(viewer).to_be_hidden()
            with page.expect_download() as scoped:
                actions.get_by_role('button',name='Download',exact=True).click()
            assert scoped.value.suggested_filename=='Camera.JPG'
            assert Path(scoped.value.path()).read_bytes()==files[0]['buffer']
            entry.click(button='right')
            actions.get_by_role('button',name='Favorite',exact=True).click()
            expect(actions).to_be_hidden()
            entry.click(button='right')
            expect(actions.get_by_role('button',name='Favorite')).to_have_attribute('aria-pressed','true')
            # Exercise the shared layout in the real dialog at phone width.
            assert actions.locator('.opgrid').evaluate('''async grid=>{
              const originals=[...grid.children];
              const frame=()=>new Promise(requestAnimationFrame);
              try{
                for(const sizes of [[1],[5],[3,3],[4,3],[4,4],[5,4],[5,5],[4,4,3],[5,5,5,4]]){
                  const count=sizes.reduce((a,b)=>a+b,0);
                  grid.replaceChildren(...Array.from({length:count},(_,i)=>originals[i%originals.length].cloneNode(true)));
                  await frame();await frame();
                  const rows=new Map(),boxes=[];
                  for(const b of grid.children){
                    const rect=b.getBoundingClientRect();
                    rows.set(rect.top,(rows.get(rect.top)||0)+1);boxes.push(rect);
                  }
                  if(JSON.stringify([...rows.values()])!==JSON.stringify(sizes))return false;
                  if(boxes.some(r=>Math.abs(r.width-boxes[0].width)>1||Math.abs(r.height-boxes[0].height)>1))return false;
                  if(boxes.some(r=>r.width<44||r.height<44))return false;
                }
                return true;
              }finally{grid.replaceChildren(...originals);await frame();}
            }''')
            actions.get_by_role('button',name='Rename').click()
            rename=f.locator('#attachmentRename')
            page.set_viewport_size({'width':320,'height':355})
            rename.get_by_role('textbox').fill('2'*96)
            assert rename.get_by_role('textbox').evaluate('e=>getComputedStyle(e).userSelect')=='text'
            assert rename.evaluate('''el=>{
              const d=el.getBoundingClientRect(),form=el.querySelector('form'),input=el.querySelector('input');
              const save=el.querySelector('button[type=submit]').getBoundingClientRect();
              return d.top>=0 && d.bottom<=innerHeight && input.getBoundingClientRect().right<=form.getBoundingClientRect().right
                && save.bottom<=d.bottom && el.scrollWidth<=el.clientWidth;
            }''')
            page.set_viewport_size({'width':320,'height':690})
            rename.get_by_role('textbox').fill('Portrait')
            rename.get_by_role('button',name='Save').click()
            expect(rename).to_be_hidden()
            expect(entry).to_contain_text('Portrait.JPG')
            entry.click(button='right')
            actions.get_by_role('button',name='Delete',exact=True).click()
            confirm=f.locator('#attachmentConfirm')
            expect(confirm).to_contain_text('Portrait.JPG')
            # Confirm labels must fit vertically even in the compact mobile viewport.
            assert confirm.evaluate('''el=>{
              const w=el.ownerDocument.defaultView;
              return w.getComputedStyle(el.querySelector('p')).userSelect==='none' &&
                [...el.querySelectorAll('.opgrid .tool')].every(b=>{
                  const span=b.querySelector('span'), box=b.getBoundingClientRect();
                  const range=el.ownerDocument.createRange();range.selectNodeContents(span);
                  const label=range.getBoundingClientRect(),icon=b.querySelector('svg').getBoundingClientRect();
                  return label.height>0 && label.top>=icon.bottom-1 && label.bottom<=box.bottom+1 &&
                    label.left>=box.left-1 && label.right<=box.right+1 &&
                    w.getComputedStyle(span).userSelect==='none';
                });
            }''')
            confirm.get_by_role('button',name='Delete',exact=True).click()
            expect(confirm).to_be_hidden()
            expect(f.locator('.attachment-list .attachment-row')).to_have_count(2)
            expect(group).to_contain_text('2 files')
            expect(f.locator('.message .markdown')).to_have_text(['Separate text bubble','Separate text bubble'])
            f.locator('.attachment-dialog').get_by_role('button',name='Close',exact=True).click()
            f.locator('#tools').get_by_role('button',name='Chat',exact=True).evaluate('button=>button.click()')
            f.locator('#tools').get_by_role('button',name='Favorites',exact=True).evaluate('button=>button.click()')
            expect(f.locator('#workspace .attachment-hit')).to_contain_text('Camera.JPG')
            field=page.locator('#workspaceChatName')
            field.fill('no-such-favorite')
            expect(f.locator('#workspace .attachment-hit')).to_have_count(0)
            field.fill('Camera')
            expect(f.locator('#workspace .attachment-hit')).to_contain_text('Camera.JPG')
            favorite=f.locator('#workspace .attachment-hit').first
            favorite.click(button='right')
            actions.get_by_role('button',name='Remove from favorites',exact=True).click()
            f.locator('#selection .commit').click()
            expect(confirm).to_contain_text('The originals in the conversation will be kept.')
            confirm.get_by_role('button',name='Remove from favorites',exact=True).click()
            expect(f.locator('#workspace .attachment-hit')).to_have_count(0)
            f.locator('#tools').get_by_role('button',name='Gallery',exact=True).tap()
            expect(f.locator('.gallery button img[alt="Camera.JPG"]').first).to_be_visible()
            field.fill('no-such-image')
            expect(f.locator('.gallery button')).to_have_count(0)
            field.fill('Camera')
            expect(f.locator('.gallery button img[alt="Camera.JPG"]').first).to_be_visible()
            f.locator('.gallery button').first.click(button='right')
            actions.get_by_role('button',name='Delete',exact=True).click()
            f.locator('#selection .commit').click()
            expect(confirm).to_contain_text('Confirm deletion?')
            confirm.get_by_role('button',name='Cancel',exact=True).click()
            f.locator('#selection').get_by_role('button',name='Cancel',exact=True).click()
            f.locator('#tools').get_by_role('button',name='Documents',exact=True).tap()
            f.locator('#workspace .attachment-hit').first.click(button='right')
            actions.get_by_role('button',name='Delete',exact=True).click()
            f.locator('#selection .commit').click()
            confirm.get_by_role('button',name='Delete',exact=True).click()
            expect(f.locator('#selection')).to_be_hidden()
            f.locator('#tools').get_by_role('button',name='Chat',exact=True).tap()
            expect(f.locator('.message .markdown')).to_have_text(['Separate text bubble','Separate text bubble'])
            expect(f.locator('.compose')).to_be_visible()
            f.locator('#msg').fill('x'*400)
            assert f.locator('.compose').evaluate('e=>e.scrollWidth===e.clientWidth && e.querySelector("textarea").getBoundingClientRect().right<=e.querySelector("#send").getBoundingClientRect().left')
            assert f.locator('body').evaluate('e=>e.scrollWidth<=e.clientWidth')

            # Append to the selected existing group, not the composer or another message.
            groups=f.locator('.message-attachments .attachment-group')
            expect(groups).to_have_count(1)
            other=f.locator('.message-attachments:not(:has(.attachment-group))')
            snapshot=lambda:other.evaluate_all('nodes=>nodes.map(n=>[n.textContent,[...n.querySelectorAll("img")].map(i=>i.alt)])')
            untouched=snapshot()
            assert untouched
            groups.first.tap()
            existing=dlg.locator('.attachment-list .attachment-meta strong').all_text_contents()
            close=dlg.get_by_role('button',name='Close',exact=True)
            for width in (320,1280):
                page.set_viewport_size({'width':width,'height':690})
                assert dlg.locator('.attachment-header-actions').evaluate('''el=>{
                  const [a,b]=el.children;
                  const s=getComputedStyle(a), t=getComputedStyle(b);
                  return a.offsetWidth===b.offsetWidth&&a.offsetHeight===b.offsetHeight&&a.offsetHeight>=44&&
                    s.backgroundColor===t.backgroundColor&&s.borderColor===t.borderColor&&s.color===t.color&&
                    el.closest('dialog').scrollWidth<=el.closest('dialog').clientWidth;
                }''')
            page.set_viewport_size({'width':320,'height':690})
            with page.expect_file_chooser() as pick:
                add.tap()
            pick.value.set_files({'name':'Too-large.bin','mimeType':'application/octet-stream','buffer':bytes(20*1024**2+1)})
            expect(dlg.get_by_role('status')).to_contain_text('20 MiB per file')
            expect(dlg.locator('.attachment-list .attachment-meta strong')).to_have_text(existing)
            with page.expect_file_chooser() as pick:
                add.tap()
            pick.value.set_files({'name':'Extra.txt','mimeType':'text/plain','buffer':b'attachment append persistence'})
            expect(dlg.locator('.attachment-list .attachment-meta strong')).to_have_text([*existing,'Extra.txt'])
            expect(dlg.locator('.attachment-summary')).to_contain_text(str(len(existing)+1)+' files')
            expect(groups.first).to_contain_text(str(len(existing)+1)+' files')
            assert snapshot()==untouched
            expect(f.locator('#pending .attachment-card')).to_have_count(0)
            close.tap()
            expect(groups.first).to_be_focused()
            page.reload()
            expect(groups.first).to_contain_text(str(len(existing)+1)+' files')
            groups.first.tap()
            expect(dlg.locator('.attachment-list .attachment-meta strong')).to_have_text([*existing,'Extra.txt'])
            dlg.locator('.attachment-hit').filter(has_text='Extra.txt').click(button='right')
            with page.expect_download() as appended:
                actions.get_by_role('button',name='Download',exact=True).click()
            assert Path(appended.value.path()).read_bytes()==b'attachment append persistence'
            assert not errors, errors
            browser.close()
        finally:
            server.terminate();server.wait()


if __name__=='__main__':
    main()
