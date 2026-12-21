"""Actual Chromium and IndexedDB with seeded V14 data; mobile touch is emulated."""
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
VERSION14 = """async () => {
  const resp=await fetch('/api/v1/auth/session',{method:'POST'}), session=await resp.json();
  const account=session.output || session;
  const actor=JSON.stringify([account.kind||'google',account.id]);
  const request=r=>new Promise((res,rej)=>{r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});
  const opening=indexedDB.open('cluster-o2-chat-v1',1);
  opening.onupgradeneeded=()=>opening.result.createObjectStore('actors');
  const db=await request(opening), enc=new TextEncoder();
  const bin={name:'notes.bin',type:'application/octet-stream',size:4,data:'data:application/octet-stream;base64,AQL+AA=='};
  const seeded=Array.from({length:19},(_,i)=>({
    id:'room-'+i,customName:'Room '+i,time:new Date(Date.UTC(2026,11,i+1,9)).toISOString(),
    draft:'saved draft '+i, pending:i===0?[{...bin,name:'draft.bin'}]:[],
    bound:{model:'none',wps:false},usage:[['2026-12-18T10:00:00Z','fixture-model',7,8,0]],
    messages:[{role:'user',time:new Date(Date.UTC(2026,11,i+1,9)).toISOString(),
    text:i===0?'Unloaded **needle**':i%2?'Other':'Batch source',files:i===0?[bin]:[],favorite:i===0}],
    run:null, archivedRuns:[]
  }));
  const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const encrypt=async(id,val)=>{
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(id)},key,enc.encode(JSON.stringify(val)));
    return {iv,data};
  };
  const data=await encrypt(actor+':data',{chatId:'room-0',chats:seeded});
  const secret=await encrypt(actor+':credentials', [['room-0','SENSITIVE-TEST-DO-NOT-EXPORT'],['room-1','UNRELATED-SECRET']]);
  const tx=db.transaction('actors','readwrite'), s=tx.objectStore('actors');
  s.put(key,actor+':key');s.put(data,actor+':data');s.put(secret,actor+':credentials');
  await new Promise((res,rej)=>{tx.oncomplete=res;tx.onabort=rej});
  db.close();
  return actor;
}"""
SPY = """(() => {
  if (!location.pathname.startsWith('/assets/chat/')) return;
  window.historyReads=[];
  for (const [type,method] of [[IDBObjectStore,'get'],[IDBIndex,'openCursor']]) {
    const original=type.prototype[method];
    type.prototype[method]=function(...params) {
      historyReads.push([this.name,params[0]]);
      return original.apply(this,params);
    }
  }
})();"""


def main():
    with TemporaryDirectory() as temp, sync_playwright() as p:
        key, cert = [str(Path(temp)/x) for x in ('key.pem','cert.pem')]
        subprocess.run(['openssl','req','-newkey','rsa:2048','-nodes','-x509','-days','1',
                        '-subj','/CN=127.0.0.1','-keyout',key,'-out',cert], check=True,capture_output=True)
        server = subprocess.Popen(['node',str(ROOT/'tests/fixtures/oauth-ui.mjs'),key,cert],stdout=subprocess.PIPE,text=True)
        try:
            origin = server.stdout.readline().strip()
            browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            context = browser.new_context(ignore_https_errors=True, viewport={'width':375,'height':740},
                                          is_mobile=True, has_touch=True, accept_downloads=True)
            context.add_init_script(SPY)
            page = context.new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.route('**/api/v1/chat', lambda r: r.fulfill(json={'output':{'used':0,'limit':100000}}))
            page.goto(origin+'/signin')
            page.get_by_role('link',name='Google 登入').click()
            page.wait_for_url(origin+'/cloud/workspace')
            actor = page.evaluate(VERSION14)
            page.locator('#explorerToggle').click()
            page.locator('#chatNav').click(); page.locator('#explorerToggle').click()
            iframe = page.frame_locator('#chatFrame')
            first_body = iframe.locator('body')
            expect(first_body).to_have_attribute('data-ready','true',timeout=10000)
            # The legacy snapshot read is required just once. Normal reload does not decrypt all rooms.
            expect(iframe.locator('#msg')).to_have_value('saved draft 0')
            expect(page.locator('#workspaceChatName')).to_have_value('Room 0')
            page.reload()
            expect(first_body).to_have_attribute('data-ready','true',timeout=10000)
            expect(iframe.locator('#msg')).to_have_value('saved draft 0')
            assert first_body.evaluate("()=>historyReads.filter(([name])=>name==='rooms').length") == 1

            page.evaluate('()=>{const l=document.querySelector("#lang");l.value="1";l.dispatchEvent(new Event("change"))}')
            page.locator('#workspaceHistory').tap()
            items = iframe.locator('.history-row')
            expect(items).to_have_count(6)
            assert first_body.evaluate("()=>historyReads.filter(([name])=>name==='recent').length") == 1
            assert first_body.evaluate("()=>historyReads.filter(([name])=>name==='rooms').length") == 1
            box = iframe.locator('#historyList')
            assert box.evaluate('el=>el.scrollHeight>el.clientHeight')
            iframe.locator('#historyClose').evaluate("async e=>Promise.all(e.closest('dialog').getAnimations().map(a=>a.finished))")
            row = items.first
            title_rect, date_rect = [row.locator(selector).bounding_box() for selector in ('strong','time')]
            assert title_rect['x'] < date_rect['x']
            assert abs(title_rect['y'] + title_rect['height']/2 - date_rect['y'] - date_rect['height']/2) <= 1
            expect(iframe.locator('#historyHint')).to_have_text('Tap to open · Hold to manage')
            # Rename an inactive room in place, without opening it or reading its payload.
            payload_reads=first_body.evaluate("()=>historyReads.filter(([name])=>name==='fileBodies'||name==='messagePages').length")
            row.press('Shift+F10')
            iframe.locator('#historyRename').tap()
            iframe.locator('#historyRenameInput').fill('Renamed other room')
            iframe.locator('#historyRenameSave').tap()
            expect(row).to_contain_text('Renamed other room')
            expect(page.locator('#workspaceChatName')).to_have_value('Room 0')
            assert first_body.evaluate("()=>historyReads.filter(([name])=>name==='fileBodies'||name==='messagePages').length") == payload_reads
            search_y = iframe.locator('.history-search').bounding_box()['y']
            box.evaluate('el=>el.scrollTop=el.scrollHeight')
            expect(items).to_have_count(12)
            assert iframe.locator('.history-search').bounding_box()['y'] == search_y
            assert len(set(items.evaluate_all('xs=>xs.map(e=>e.dataset.room)'))) == 12

            # True browser touch-event emulation: a drag must neither open the room nor open Manage.
            client = context.new_cdp_session(page)
            b = box.bounding_box()
            x, y = round(b['x']+b['width']/2), round(b['y']+b['height']*.7)
            def touch(kind, points):
                client.send('Input.dispatchTouchEvent',{'type':kind,'touchPoints':points})
            touch('touchStart',[{'x':x,'y':y}])
            for dy in range(16,130,18):
                touch('touchMove',[{'x':x,'y':y-dy}])
            page.wait_for_timeout(510)
            touch('touchEnd',[])
            expect(iframe.locator('#historyManage')).to_be_hidden()
            expect(iframe.locator('#chatHistory')).to_be_visible()

            # A matching room not in page 1/2 is found by attachment name and message text.
            iframe.locator('#historyQuery').fill('needle')
            expect(items).to_have_count(1)
            expect(items).to_contain_text('Room 0')
            for q in ('notes.bin','needle'):
                iframe.locator('#historyQuery').fill(q)
                iframe.locator('#historyAdd').tap()
            expect(items).to_have_count(1)
            expect(items).to_contain_text('Room 0')
            # Six locales, active palette and 320px layout for the fixed modal.
            for width in (320, 375, 1280):
                page.set_viewport_size({'width':width,'height':740})
                for loc in range(6):
                    page.evaluate('(i)=>{const l=document.querySelector("#lang");l.value=i;l.dispatchEvent(new Event("change"))}',str(loc))
                    assert iframe.locator('#chatHistory').evaluate('e=>e.scrollWidth<=e.clientWidth')
                    assert box.evaluate('e=>e.scrollWidth<=e.clientWidth')
            page.set_viewport_size({'width':375,'height':740})
            page.evaluate('()=>{const l=document.querySelector("#lang");l.value="1";l.dispatchEvent(new Event("change"))}')
            page.evaluate('()=>{const b=document.querySelector("#bg");b.value="#2f1748";b.dispatchEvent(new Event("input"))}')
            assert iframe.locator('#chatHistory').evaluate('e=>getComputedStyle(e).backgroundColor===getComputedStyle(document.body).backgroundColor')

            b = items.first.bounding_box()
            touch('touchStart',[{'x':round(b['x']+30),'y':round(b['y']+25)}])
            page.wait_for_timeout(560)
            touch('touchEnd',[])
            expect(iframe.locator('#historyManage')).to_be_visible()
            manage = iframe.locator('#historyManage')
            expect(manage.locator('.history-actions > button')).to_have_count(3)
            for width in (320, 375, 1280):
                page.set_viewport_size({'width':width,'height':740})
                for loc in range(6):
                    page.evaluate('(i)=>{const l=document.querySelector("#lang");l.value=i;l.dispatchEvent(new Event("change"))}',str(loc))
                    assert manage.evaluate("""element => {
                      const buttons = [...element.querySelectorAll('.history-actions > button')];
                      const bounds = buttons.map(button=>button.getBoundingClientRect());
                      return element.scrollWidth <= element.clientWidth &&
                        bounds.every(b=>Math.abs(b.width-bounds[0].width)<=1 && b.top===bounds[0].top && b.height>=44) &&
                        buttons.every(button=>{
                          const css=getComputedStyle(button),icon=button.querySelector('svg');
                          return css.borderTopWidth==='0px' && css.boxShadow==='none' &&
                            css.backgroundColor==='rgba(0, 0, 0, 0)' &&
                            css.flexDirection==='column' && getComputedStyle(icon).width==='24px';
                        });
                    }""")
            page.set_viewport_size({'width':375,'height':740})
            page.evaluate('()=>{const l=document.querySelector("#lang");l.value="1";l.dispatchEvent(new Event("change"))}')
            iframe.locator('#historyRename').tap()
            iframe.locator('#historyRenameInput').fill('Renamed active room')
            iframe.locator('#historyRenameSave').tap()
            expect(items.first).to_contain_text('Renamed active room')
            expect(page.locator('#workspaceChatName')).to_have_value('Renamed active room')
            items.first.press('Shift+F10')
            iframe.locator('#historyDownload').tap()
            expect(iframe.locator('#historyCount')).to_have_text('1 selected')
            iframe.locator('#historyCommit').tap()
            expect(iframe.locator('#historyConfirm')).to_be_visible()
            iframe.locator('#historyNo').tap()
            expect(iframe.locator('#historyCount')).to_have_text('1 selected')
            iframe.locator('#historyCommit').tap()
            with page.expect_download() as event:
                iframe.locator('#historyYes').tap()
            archive = event.value
            assert archive.suggested_filename == 'Cluster-Chat-History.zip'
            with ZipFile(archive.path()) as z:
                assert z.testzip() is None
                assert any(name.endswith('-notes.bin') and z.read(name)==b'\x01\x02\xfe\x00' for name in z.namelist())
                assert any(name.endswith('-draft.bin') for name in z.namelist())
                assert any(b'Unloaded **needle**' in z.read(name) for name in z.namelist() if name.endswith('.md'))
                assert b'SENSITIVE-TEST-DO-NOT-EXPORT' not in b''.join(z.read(name) for name in z.namelist())

            # Select a search-scoped set larger than six. Deselect-all and scrolling preserve state.
            for _ in range(2): iframe.locator('#historyTags button').first.tap()
            iframe.locator('#historyQuery').fill('Batch source')
            iframe.locator('#historyAdd').tap()
            expect(items).to_have_count(6)
            items.first.press('Shift+F10')
            iframe.locator('#historyDelete').tap()
            iframe.locator('#historyAll').tap()
            expect(iframe.locator('#historyCount')).to_have_text('9 selected')
            iframe.locator('#historyAll').tap()
            expect(iframe.locator('#historyCount')).to_have_text('0 selected')
            iframe.locator('#historyAll').tap()
            # Wait for its asynchronous IDB cursor; paging is intentionally
            # suspended while the selection is being computed.
            expect(iframe.locator('#historyCount')).to_have_text('9 selected')
            if items.count() < 9:
                box.evaluate('el=>el.scrollTop=0')
                box.evaluate('el=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>{el.scrollTop=el.scrollHeight;r()})))')
            expect(items).to_have_count(9)
            expect(iframe.locator('.history-row[aria-pressed=true]')).to_have_count(9)
            num = iframe.locator('#historyBatch').bounding_box()['y']
            box.evaluate('el=>el.scrollTop=0')
            assert iframe.locator('#historyBatch').bounding_box()['y'] == num
            iframe.locator('#historyCommit').tap()
            iframe.locator('#historyNo').tap()
            expect(items).to_have_count(9)
            # Inject a quota/write failure after a delete is queued; the transaction must roll it back.
            first_body.evaluate("""()=>{
              const original=IDBObjectStore.prototype.delete; let n=0;
              IDBObjectStore.prototype.delete=function(key) {
                if (++n===2) { IDBObjectStore.prototype.delete=original; throw new DOMException('fixture','QuotaExceededError'); }
                return original.call(this,key);
              };
            }""")
            iframe.locator('#historyCommit').tap()
            iframe.locator('#historyYes').tap()
            expect(iframe.locator('#historyStatus')).to_have_text('Unable to complete the operation.')
            expect(items).to_have_count(9)
            expect(iframe.locator('#historyCount')).to_have_text('9 selected')
            iframe.locator('#historyCommit').tap()
            iframe.locator('#historyYes').tap()
            expect(box).to_have_text('No matching chats')
            expect(iframe.locator('#historyStatus')).to_have_text('Chats deleted')
            iframe.locator('#historyTags button').first.tap()
            expect(items).to_have_count(6)
            assert items.first.get_attribute('data-room') == 'room-17'
            iframe.locator('#historyType').select_option('time')
            iframe.locator('#historyEnd').fill('2026-12-01')
            iframe.locator('#historyAdd').tap()
            expect(items).to_have_count(1)
            items.first.tap()
            expect(iframe.locator('#chatHistory')).to_be_hidden()
            expect(iframe.locator('#msg')).to_have_value('saved draft 0')
            assert first_body.evaluate("()=>historyReads.filter(([name])=>name==='rooms').length") >= 2
            # Deleted room payload/search/summary keys are absent; other rooms and old credential record stay intact.
            counts = page.evaluate("""async actor=>{
              const read=r=>new Promise((res,rej)=>{r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});
              const db=await read(indexedDB.open('cluster-o2-chat-v1'));
              const result=await Promise.all(['rooms','history','search','messagePages','fileBodies'].map(async name=>{
                const s=db.transaction(name).objectStore(name);
                const range=IDBKeyRange.bound([actor],[actor,[]],true,true);
                return read(s.count(range));
              }));
              const s=db.transaction('actors').objectStore('actors');
              const [legacy,cred]=await Promise.all([read(s.get(actor+':data')),read(s.get(actor+':credentials'))]);
              db.close();return [result,Boolean(legacy),Boolean(cred)];
            }""", actor)
            assert counts == [[10,10,0,10,2],False,True], counts
            assert page.evaluate("""async actor=>{
                const {openChatStore}=await import('/assets/chat/storage.mjs');
                const different=await openChatStore(actor+'-unrelated-fixture');
                try { return !await different.read('room-0') && (await different.summaries()).length===0; }
                finally { different.close(); }
            }""", actor)
            events = page.evaluate("()=>Object.keys(localStorage).filter(k=>k.startsWith('cluster-o2:user-log:')).map(k=>localStorage[k]).join('')")
            assert all('chat.history.'+op in events for op in ('rename','delete','download'))
            assert 'notes.bin' not in events and 'needle' not in events
            page.reload()
            expect(first_body).to_have_attribute('data-ready','true',timeout=10000)
            expect(page.locator('#workspaceChatName')).to_have_value('Renamed active room')
            assert not errors, errors
            browser.close()
        finally:
            server.terminate()
            server.wait()


if __name__ == '__main__':
    main()
