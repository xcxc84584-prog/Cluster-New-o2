"""Chromium browser checks for isolated panel. OS pickers/handles are not simulated as real."""
import contextlib
import functools
import http.server
import os
import pathlib
import threading
from playwright.sync_api import expect, sync_playwright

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
              await r.set('otherRoot',{R:'A',W:'A',X:'A',D:'A'});
              await r.set('unmounted',{R:'A',W:'A',X:'A',D:'A'});
              const other=createPermissionRegistry({store:s,actorId:'other'});
              if((await other.list()).length!==0)throw Error('scope');
              const {mountPermissionPanel}=await import(base+'panel.mjs');
              const host=document.createElement('div');document.body.replaceChildren(host);
              window.panel=await mountPermissionPanel(host,{registry:r,picker:{showDirectoryPicker:async()=>null},mounts:{
                refresh:async()=>{},list:async()=>[{id:'file',kind:'file',name:'test.txt',state:'granted'},{id:'otherRoot',kind:'file',name:'other.txt',state:'lost'}],
                recover:async(ids,cb)=>{cb({total:1,completed:1,success:0,failed:1});return {failed:1};}
              }});
              window.registry=r;window.other=other;window.descendant=descendant;
            }""")
            page.add_script_tag(url='/ui/theme.js')
            mount=page.locator('[data-role=mount]')
            for width in (320,360,1280):
                page.set_viewport_size({'width':width,'height':800})
                for language, label in enumerate(('掛載','Mount','Monter','マウント','Montar','माउंट')):
                    page.evaluate('(i)=>panel.setLanguage(i)',language)
                    expect(mount).to_have_accessible_name(label)
                    assert mount.locator('svg[aria-hidden=true]').count()==1
                    assert mount.evaluate("""button=>{
                      const title=button.previousElementSibling.getBoundingClientRect(), b=button.getBoundingClientRect();
                      return title.right<=b.left && b.height>=44 &&
                        button.parentElement.scrollWidth<=button.parentElement.clientWidth;
                    }""")
            for color in ('#141414','#f5f5f5','#427bca','#817140'):
                page.evaluate('(color)=>ClusterPalette.apply(color)',color)
                assert mount.evaluate("""button=>{
                  const lum=color=>color.match(/[0-9.]+/g).slice(0,3).map(n=>Number(n)/255)
                    .map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4)
                    .reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
                  const contrast=(a,b)=>(Math.max(lum(a),lum(b))+.05)/(Math.min(lum(a),lum(b))+.05);
                  const s=getComputedStyle(button), panel=getComputedStyle(button.closest('section')).backgroundColor;
                  return s.backgroundColor!==panel && contrast(s.color,s.backgroundColor)>=4.5 &&
                    contrast(s.borderTopColor,panel)>=3 && contrast(s.borderTopColor,s.backgroundColor)>=3;
                }""")
            page.set_viewport_size({'width':360,'height':800})
            page.evaluate('()=>panel.setLanguage(0)')
            mount.press('Enter')
            expect(page.locator('[data-role=picker]')).to_be_visible()
            page.locator('[data-close=picker]').click()
            page.get_by_role('button',name='48').click()
            assert page.locator('[data-role=editor]').evaluate('(e)=>e.open')
            cards=page.locator('.pp-cards button')
            expect(cards).to_have_count(4)
            for width in (320,360,1280):
                page.set_viewport_size({'width':width,'height':800})
                for language in range(6):
                    page.evaluate('(i)=>panel.setLanguage(i)',language)
                    assert cards.evaluate_all("""buttons=>{
                      const boxes=buttons.map(b=>b.getBoundingClientRect());
                      return boxes.every(b=>Math.abs(b.width-boxes[0].width)<=1 &&
                        b.top===boxes[0].top && b.height===boxes[0].height) &&
                        buttons.every(b=>b.scrollWidth<=b.clientWidth && b.querySelector('svg[aria-hidden=true]') &&
                          b.querySelector('.pp-mode-caption').textContent===b.getAttribute('aria-label'));
                    }""")
            page.set_viewport_size({'width':360,'height':800})
            page.evaluate('()=>panel.setLanguage(0)')
            expected=('讀取 · 自動','讀取 · 拒絕','讀取 · 詢問')
            paths=set()
            for mode,label in zip(('2','0','1'),expected):
                expect(cards.first).to_have_attribute('data-mode',mode)
                expect(cards.first).to_have_accessible_name(label)
                paths.add(cards.first.locator('svg path').first.get_attribute('d'))
                cards.first.press('Enter')
            assert len(paths)==3
            expect(cards.first.locator('strong')).to_have_text('RA')
            assert page.locator('[data-role=cycle]').inner_text()=='QUERY'
            page.locator('[data-role=cycle]').click()
            page.locator('[data-role=save]').click()
            page.get_by_role('button',name='F0').wait_for()
            unify=page.locator('[data-role=unify]')
            restore=page.locator('[data-role=all]')
            a,b=unify.bounding_box(),restore.bounding_box()
            assert abs(a['width']-b['width'])<1 and abs(a['height']-b['height'])<1
            assert unify.locator('svg').count()==restore.locator('svg').count()==1
            unify.click()
            page.locator('[data-role=editor]').wait_for()
            assert page.locator('[data-role=hex]').inner_text()=='80'
            assert '(2)' in page.locator('[data-role=name]').inner_text()
            page.locator('[data-role=cycle]').click()
            page.locator('[data-role=save]').click()
            page.locator('[data-role=editor]').wait_for(state='hidden')
            page.get_by_role('button',name='F0').wait_for()
            assert page.evaluate('''async()=>{const a=await registry.get(descendant),b=await registry.get('otherRoot'),c=await registry.get('unmounted');return Object.values(a).every(x=>x==='Q')&&Object.values(b).every(x=>x==='Q')&&Object.values(c).every(x=>x==='A')&&(await other.list()).length===0}''')
            page.locator('[data-role=all]').click()
            page.locator('[data-role=progress]').wait_for()
            assert page.locator('[data-role=progress]').evaluate('(e)=>e.value===e.max')
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
            # A real DOM regression with controlled native capability state.
            page.evaluate('''async()=>{
              const {mountPermissionPanel}=await import('/modules/permission-registry/panel.mjs');
              const host=document.createElement('div');document.body.replaceChildren(host);
              let state='granted', enumerations=0, autoAttempts=0, listingError=false, refreshes=0, pause=false, finish=null, stale=0;
              const roots=()=>[{id:'root',name:'Folder',kind:'directory',state}];
              const mounts={refresh:async(opts)=>{refreshes++;if(pause){pause=false;await new Promise(r=>finish=r);finish=null;if(opts?.shouldContinue&&!opts.shouldContinue())stale++;}return roots();},list:async()=>roots(),children:async()=>{enumerations++;if(listingError)throw Error('interrupted iterator');if(state!=='granted')throw Error('permission lost');return Array.from({length:24},(_,i)=>({id:'child:'+JSON.stringify(['root','f'+i]),name:'file '+i,kind:'file',rootId:'root',state}));},recover:async(ids,cb,opts)=>{if(opts?.automatic){autoAttempts++;cb({total:1,completed:1,success:0,failed:1});return {failed:1};}state='granted';cb({total:1,completed:1,success:1,failed:0});return {failed:0};}};
              const registry={get:async()=>({R:'A',W:'Q',X:'-',D:'-'})};
              const attach=()=>mountPermissionPanel(host,{registry,mounts,viewKey:'test:permission-view'});
              let panel=await attach();
              window.fixture={setState:s=>state=s,setListingError:v=>listingError=v,hide:()=>{panel.savePosition();host.hidden=true;},show:()=>{host.hidden=false;panel.restorePosition();},refreshes:()=>refreshes,pause:()=>pause=true,paused:()=>!!finish,release:()=>finish(),stale:()=>stale,enumerations:()=>enumerations,autoAttempts:()=>autoAttempts,remount:async()=>{panel.dispose();panel=await attach();}};
            }''')
            page.get_by_role('button',name='展開資料夾 Folder').click()
            row=page.locator('.pp-row').filter(has_text='file 0')
            row.wait_for()
            before=page.evaluate('fixture.refreshes()')
            page.evaluate("fixture.hide();fixture.setListingError(true);window.dispatchEvent(new Event('focus'))")
            page.wait_for_timeout(100)
            assert page.evaluate('fixture.refreshes()')==before
            page.evaluate('fixture.show()')
            page.wait_for_function('(before)=>fixture.refreshes()>=before+2',arg=before)
            page.get_by_role('button',name='48').first.wait_for()
            assert page.locator('.pp-row').first.locator('.pp-permission-tab').get_attribute('data-state')=='granted'
            assert row.count()==1
            assert page.evaluate('fixture.autoAttempts()')==0
            page.evaluate('fixture.setListingError(false)')
            before=page.evaluate('fixture.refreshes()')
            page.evaluate("Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});document.dispatchEvent(new Event('visibilitychange'));window.dispatchEvent(new Event('focus'))")
            page.wait_for_timeout(100)
            assert page.evaluate('fixture.refreshes()')==before
            page.evaluate("delete document.visibilityState;document.dispatchEvent(new Event('visibilitychange'))")
            page.wait_for_function('(before)=>fixture.refreshes()>before',arg=before)
            page.get_by_role('button',name='48').first.wait_for()
            assert page.evaluate('fixture.autoAttempts()')==0
            before=page.evaluate('fixture.refreshes()')
            page.evaluate("fixture.pause();window.dispatchEvent(new Event('focus'))")
            page.wait_for_function('fixture.paused()')
            page.evaluate("fixture.hide();fixture.show();fixture.release()")
            page.wait_for_function('(before)=>fixture.refreshes()>=before+2',arg=before)
            assert page.evaluate('fixture.stale()')==1
            page.evaluate("window.originalRow=[...document.querySelectorAll('.pp-row')].find(e=>e.textContent.includes('file 0'));window.fixture.setState('recover');window.dispatchEvent(new Event('focus'))")
            page.get_by_role('button',name='恢復',exact=True).first.wait_for()
            assert page.evaluate("window.originalRow.isConnected && window.originalRow===document.querySelectorAll('.pp-row')[1]")
            assert page.evaluate('fixture.autoAttempts()')==1
            page.evaluate("window.dispatchEvent(new Event('focus'))")
            page.wait_for_timeout(150)
            assert page.evaluate('fixture.autoAttempts()')==1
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
            assert page.evaluate('fixture.autoAttempts()')==2
            page.get_by_role('button',name='恢復',exact=True).first.click()
            page.get_by_role('button',name='48').first.wait_for()
            assert row.count()==1
            browser.close()
        server.shutdown()
    print('Chromium panel and IndexedDB checks passed')
if __name__=='__main__':main()

