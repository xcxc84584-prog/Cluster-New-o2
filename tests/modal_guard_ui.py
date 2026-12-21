"""Native dialog, real Chromium pointer events, CSS animation and stacked modal."""
import functools
import http.server
import os
from pathlib import Path
import threading

from playwright.sync_api import expect, sync_playwright

ROOT=Path(__file__).resolve().parents[1]/'backend/dist'
HTML="""<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
 #lower,#upper{min-width:160px}
 #upper[open]{animation:appear .3s ease}
 @keyframes appear{from{opacity:.2}to{opacity:1}}
 #row{touch-action:pan-y}
</style>
<button id="under">Open list</button>
<dialog id="lower"><button id="row">Hold row</button><button id="lower-action">Lower action</button></dialog>
<dialog id="upper"><button id="danger">Confirm</button><button id="close">Close</button></dialog>
<script type="module">
 import {createModalInteraction} from '/assets/chat/modal-interaction.mjs';
 const q=id=>document.getElementById(id);
 const guard=createModalInteraction();
 window.counts={short:0,lower:0,confirmed:0,base:0};
 q('under').onclick=()=>{counts.base++;guard.open(q('lower'))};
 q('row').onclick=()=>counts.short++;
 guard.bind(q('row'),{hold:()=>guard.open(q('upper'))});
 q('lower-action').onclick=()=>counts.lower++;
 q('danger').onclick=()=>guard.process(q('upper'),async()=>{counts.confirmed++;await window.completeOperation});
 q('close').onclick=()=>q('upper').close();
 window.completeOperation=new Promise(resolve=>{window.done=resolve});
 document.documentElement.dataset.ready='true';
</script>
"""

def main():
    handler=functools.partial(http.server.SimpleHTTPRequestHandler,directory=str(ROOT))
    with http.server.ThreadingHTTPServer(('127.0.0.1',0),handler) as server,sync_playwright() as p:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
        page=browser.new_page(viewport={'width':360,'height':640})
        page.route('**/modal-guard-fixture.html',lambda route:route.fulfill(body=HTML,content_type='text/html'))
        page.goto(f'http://127.0.0.1:{server.server_port}/modal-guard-fixture.html')
        expect(page.locator('html')).to_have_attribute('data-ready','true')
        page.locator('#under').click()
        row=page.locator('#row').bounding_box()
        page.mouse.move(row['x']+10,row['y']+10)
        page.mouse.down()
        page.mouse.move(row['x']+38,row['y']+10,steps=4)
        page.mouse.up()
        assert page.evaluate('counts.short')==0
        expect(page.locator('#upper')).to_be_hidden()
        page.mouse.move(row['x']+10,row['y']+10)
        page.mouse.down()
        upper=page.locator('#upper')
        expect(upper).to_be_visible()
        # Keyboard/synthetic activations cannot bypass the opening animation or original hold.
        page.locator('#danger').dispatch_event('click')
        page.evaluate("Promise.allSettled(document.querySelector('#upper').getAnimations().map(a=>a.finished))")
        page.locator('#danger').dispatch_event('click')
        page.locator('#lower-action').dispatch_event('click')
        assert page.evaluate('counts')=={'short':0,'lower':0,'confirmed':0,'base':1}
        page.mouse.up()
        page.locator('#danger').click()
        page.locator('#danger').dispatch_event('click')
        page.keyboard.press('Escape')
        expect(upper).to_be_visible()
        assert page.evaluate('counts.confirmed')==1
        page.evaluate('done()')
        page.locator('#close').click()
        expect(upper).to_be_hidden()
        expect(page.locator('#lower')).to_be_visible()
        page.locator('#lower-action').click()
        assert page.evaluate('counts')=={'short':0,'lower':1,'confirmed':1,'base':1}
        browser.close()

if __name__=='__main__':
    main()
