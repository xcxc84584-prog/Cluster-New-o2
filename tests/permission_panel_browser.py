"""Chromium browser checks for isolated panel. OS pickers/handles are not simulated as real."""
import contextlib
import functools
import http.server
import os
import pathlib
import threading
from playwright.sync_api import sync_playwright

ROOT=pathlib.Path(__file__).resolve().parents[1]

def main():
    handler=functools.partial(http.server.SimpleHTTPRequestHandler,directory=str(ROOT))
    with http.server.ThreadingHTTPServer(('127.0.0.1',0),handler) as server:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        with sync_playwright() as p:
            browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH'),args=['--no-sandbox'])
            page=browser.new_page(viewport={'width':360,'height':800})
            page.goto(f'http://127.0.0.1:{server.server_port}/modules/permission-registry/sandbox.html')
            page.wait_for_selector('.permission-panel')
            page.evaluate("""async()=>{
              const base='/modules/permission-registry/';
              const {openPermissionStorage}=await import(base+'storage.mjs');
              const {createPermissionRegistry}=await import(base+'index.mjs');
              let s=await openPermissionStorage();
              let r=createPermissionRegistry({store:s,actorId:'browser-test'});
              await r.set('file',{R:'A',W:'Q',X:'-',D:'-'});
              s.close();s=await openPermissionStorage();r=createPermissionRegistry({store:s,actorId:'browser-test'});
              if((await r.operation('file','R')).permission!=='RA'||(await r.list()).length!==1)throw Error('persistence');
              const {childId}=await import(base+'resource-id.mjs');
              const descendant=childId('file','child');
              await r.set(descendant,{R:'Q',W:'A',X:'-',D:'-'});
              await r.setCascade('file',{R:'A',W:'-',X:'-',D:'-'});
              const inherited=await r.get(descendant);
              if(inherited.R!=='Q'||inherited.W!=='-')throw Error('cascade');
              await r.set('file',{R:'A',W:'Q',X:'-',D:'-'});
              const other=createPermissionRegistry({store:s,actorId:'other'});
              if((await other.list()).length!==0)throw Error('scope');
              const {mountPermissionPanel}=await import(base+'panel.mjs');
              const host=document.createElement('div');document.body.replaceChildren(host);
              await mountPermissionPanel(host,{registry:r,mounts:{
                refresh:async()=>{},list:async()=>[{id:'file',kind:'file',name:'test.txt',state:'granted'}],
                recover:async(ids,cb)=>{cb({total:1,completed:1,success:0,failed:1});return {failed:1};}
              }});
            }""")
            page.get_by_role('button',name='RA WQ').click()
            assert page.locator('[data-role=editor]').evaluate('(e)=>e.open')
            cards=page.locator('.pp-cards button')
            for i in range(4):
                b=cards.nth(i).bounding_box()
                assert abs(b['width']-b['height'])<2,b
            page.locator('[data-role=cycle]').click()
            page.locator('[data-role=save]').click()
            page.get_by_role('button',name='RQ WQ XQ DQ').wait_for()
            page.locator('[data-role=all]').click()
            page.locator('[data-role=progress]').wait_for()
            assert page.locator('[data-role=progress]').evaluate('(e)=>e.value===e.max')
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
            # A real DOM regression with controlled native capability state.
            page.evaluate('''async()=>{
              const {mountPermissionPanel}=await import('/modules/permission-registry/panel.mjs');
              const host=document.createElement('div');document.body.replaceChildren(host);
              let state='granted', enumerations=0;
              const roots=()=>[{id:'root',name:'Folder',kind:'directory',state}];
              const mounts={refresh:async()=>{},list:async()=>roots(),children:async()=>{enumerations++;if(state!=='granted')throw Error('permission lost');return Array.from({length:24},(_,i)=>({id:'child:'+JSON.stringify(['root','f'+i]),name:'file '+i,kind:'file',rootId:'root',state}));},recover:async(ids,cb)=>{state='granted';cb({total:1,completed:1,success:1,failed:0});return {failed:0};}};
              const registry={get:async()=>({R:'A',W:'Q',X:'-',D:'-'})};
              const attach=()=>mountPermissionPanel(host,{registry,mounts,viewKey:'test:permission-view'});
              let panel=await attach();
              window.fixture={setState:s=>state=s,enumerations:()=>enumerations,remount:async()=>{panel.dispose();panel=await attach();}};
            }''')
            page.get_by_role('button',name='展開資料夾 Folder').click()
            row=page.locator('.pp-row').filter(has_text='file 0')
            row.wait_for()
            page.evaluate("window.originalRow=[...document.querySelectorAll('.pp-row')].find(e=>e.textContent.includes('file 0'));window.fixture.setState('recover');window.dispatchEvent(new Event('focus'))")
            page.get_by_role('button',name='恢復',exact=True).first.wait_for()
            assert page.evaluate("window.originalRow.isConnected && window.originalRow===document.querySelectorAll('.pp-row')[1]")
            before=page.evaluate('fixture.enumerations()')
            page.get_by_role('button',name='收合資料夾 Folder').click()
            page.get_by_role('button',name='展開資料夾 Folder').click()
            assert page.evaluate('fixture.enumerations()')==before
            page.locator('[data-role=search]').fill('file')
            page.evaluate('window.scrollTo(0,350)')
            page.wait_for_timeout(250)
            page.evaluate('fixture.remount()')
            row.wait_for()
            assert page.locator('[data-role=search]').input_value()=='file'
            page.wait_for_timeout(150)
            assert page.evaluate('window.scrollY')>200
            page.get_by_role('button',name='恢復',exact=True).first.click()
            page.get_by_role('button',name='RA WQ').first.wait_for()
            assert row.count()==1
            browser.close()
        server.shutdown()
    print('Chromium panel and IndexedDB checks passed')
if __name__=='__main__':main()

