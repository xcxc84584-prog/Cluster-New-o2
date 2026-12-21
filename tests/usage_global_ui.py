"""Authenticated Chromium billing/migration regression; no real provider credentials."""
import csv
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

ROOT = Path(os.environ.get('CHROMIUM_PROJECT_ROOT', Path(__file__).resolve().parents[1]))

# Populate genuine v2 on-disk records without using V18's save code. The
# workspace's active pointer opens A; B is never opened by the chat UI.
SEED = """async () => {
 const reply=await fetch('/api/v1/auth/session',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.json());
 const account=reply.output;
 if(!account?.id)throw Error('No authenticated fixture account');
 const own=JSON.stringify([account.kind||'google',account.id]);
 const other=JSON.stringify(['google',crypto.randomUUID()]);
 const done=r=>new Promise((resolve,reject)=>{
  r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
 });
 const req=indexedDB.open('cluster-o2-chat-v1',2);
 req.onupgradeneeded=()=>{
  req.result.createObjectStore('actors'); req.result.createObjectStore('rooms');
  req.result.createObjectStore('history').createIndex('recent','order',{unique:true});
  req.result.createObjectStore('search');
 };
 const db=await done(req);
 try {
  for(const [actor, entries] of [[own,[
   ['a','Billing room A','2026-12-18T15:59:00.000Z','model-a',11,5,2],
   ['b','Billing room B','2026-12-18T16:00:00.000Z','model-b',23,7,null],
   ['c','Billing room C','2026-12-18T15:00:00.000Z','model-c',31,13,0],
  ]],[other,[['a','Private room','2026-12-18T16:00:00.000Z','private-model',999,999,999]]]]) {
   const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
   const seal=async(id,value)=>{
    const enc=new TextEncoder(),iv=crypto.getRandomValues(new Uint8Array(12));
    const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(id)},key,enc.encode(JSON.stringify(value)));
    return {iv,data};
   };
   const rows=await Promise.all(entries.map(async ([id,customName,time,model,input,output,cached])=>{
    const context=type=>JSON.stringify([type,actor,id]);
    return {id,body:await seal(context('room'),{id,customName,time,messages:[],bound:{model:'none'},usage:[[time,model,input,output,cached]]}),
     note:{...await seal(context('history'),{id,title:customName,time}),order:[actor,Date.parse(time),id]},
     terms:await seal(context('search'),[customName.toLowerCase()])};
   }));
   const pointer=await seal(actor+':current','a');
   const tx=db.transaction(['actors','rooms','history','search'],'readwrite');
   const committed=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
   tx.objectStore('actors').put(key,actor+':key');
   tx.objectStore('actors').put(pointer,actor+':current');
   for(const row of rows){
    const id=[actor,row.id];tx.objectStore('rooms').put(row.body,id);
    tx.objectStore('history').put(row.note,id);tx.objectStore('search').put(row.terms,id);
   }
   await committed;
  }
 }finally{db.close()}
}"""


def main():
    with TemporaryDirectory() as temp, sync_playwright() as p:
        key, cert = [str(Path(temp)/name) for name in ('key.pem', 'cert.pem')]
        subprocess.run(['openssl','req','-newkey','rsa:2048','-nodes','-x509',
                        '-days','1','-subj','/CN=127.0.0.1','-keyout',key,'-out',cert],
                       check=True,capture_output=True)
        server = subprocess.Popen(['node',str(ROOT/'tests/fixtures/oauth-ui.mjs'),key,cert],
                                  cwd=ROOT,stdout=subprocess.PIPE,text=True)
        try:
            origin = server.stdout.readline().strip()
            assert origin.startswith('https://'), origin
            browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            context = browser.new_context(ignore_https_errors=True,viewport={'width':375,'height':800})
            page = context.new_page()
            errors = []
            page.on('pageerror',lambda error:errors.append(str(error)))
            page.goto(origin+'/signin')
            page.get_by_role('link',name='Google 登入').click()
            page.wait_for_url(origin+'/cloud/workspace')
            page.evaluate(SEED)
            page.evaluate('''()=>{
              const lang=document.querySelector('#lang');lang.value='1';lang.dispatchEvent(new Event('change'));
            }''')
            page.locator('#explorerToggle').click()
            page.locator('#chatNav').click(); page.locator('#explorerToggle').click()
            f = page.frame_locator('#chatFrame')
            expect(f.locator('body')).to_have_attribute('data-ready','true',timeout=10000)
            expect(page.locator('#workspaceChatName')).to_have_value('Billing room A')

            def usage():
                if f.locator('#plus').get_attribute('aria-expanded') == 'true':
                    f.locator('#plus').click()
                f.locator('#plus').click()
                if not f.locator('#tools button').filter(has_text='Usage').count():
                    f.locator('#tools button').filter(has_text='Agent').click()
                f.locator('#tools button').filter(has_text='Usage').click()

            def bill():
                with page.expect_download() as result:
                    f.locator('#billDownload').click()
                with result.value.path().open(encoding='utf-8-sig',newline='') as handle:
                    return list(csv.DictReader(handle))

            def all_usage():
                expect(f.locator('#rangeStatus')).to_contain_text('Matching records: 3')
                expect(f.locator('#stats strong').nth(0)).to_have_text('65')
                expect(f.locator('#stats strong').nth(1)).to_have_text('25')
                rows = bill()
                assert {row['Model']: (row['Input Token'],row['Output Token'],row['Cached Token'])
                        for row in rows} == {'model-a': ('11','5','2'), 'model-b': ('23','7',''), 'model-c': ('31','13','0')}, rows
                assert next(row for row in rows if row['Model']=='model-b')['Cache Hit Rate']=='—'

            def remove_room(room_name):
                page.locator('#workspaceHistory').click()
                unopened=f.locator('.history-row').filter(has_text=room_name)
                unopened.click(button='right')
                f.locator('#historyDelete').click()
                f.locator('#historyCommit').click()
                f.locator('#historyYes').click()
                expect(unopened).to_have_count(0)
                expect(f.locator('.history-row').filter(has_text='Billing room A')).to_be_visible()
                f.locator('#historyClose').click()

            # Delete a room while the ledger still needs to backfill its V17 usage.
            remove_room('Billing room C')
            f.locator('#plus').click()
            f.locator('#tools button').get_by_text('Enter: send',exact=True).click()
            expect(f.locator('#tools button').get_by_text('Enter: new line',exact=True)).to_be_visible()
            f.locator('#msg').fill('Line one')
            f.locator('#msg').press('Enter')
            expect(f.locator('#msg')).to_have_value('Line one\n')
            f.locator('#tools button').get_by_text('Enter: new line',exact=True).click()
            expect(f.locator('#tools button').get_by_text('Enter: send',exact=True)).to_be_visible()
            f.locator('#msg').press('Enter')
            expect(f.locator('.self')).to_contain_text('Line one')
            expect(f.locator('#msg')).to_have_value('')
            usage()
            all_usage()
            # 16:00 UTC is the next day in UTC+08; the other room is just one minute older.
            f.locator('#rangeStart').fill('2026-12-19')
            f.locator('#rangeEnd').fill('2026-12-19')
            expect(f.locator('#rangeStatus')).to_contain_text('Matching records: 1')
            assert [row['Model'] for row in bill()] == ['model-b']
            f.locator('#rangeStart').fill('2026-12-20')
            expect(f.locator('#billDownload')).to_be_disabled()
            f.locator('#rangeReset').click()
            f.locator('#usage [data-close=usage]').click()

            remove_room('Billing room B')
            usage()
            all_usage()
            page.reload()
            expect(f.locator('body')).to_have_attribute('data-ready','true',timeout=10000)
            usage()
            all_usage()
            assert not errors, errors
            browser.close()
        finally:
            server.terminate()
            server.wait()


if __name__=='__main__':
    main()
