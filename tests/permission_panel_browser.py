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
            browser.close()
        server.shutdown()
    print('Chromium panel and IndexedDB checks passed')
if __name__=='__main__':main()
