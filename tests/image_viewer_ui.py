"""Headless Chromium + CDP multi-touch for the local image viewer."""
import functools
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def main():
    handler = functools.partial(SimpleHTTPRequestHandler, directory=ROOT)
    with ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as playwright:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = playwright.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
        context = browser.new_context(viewport={'width': 375, 'height': 760}, has_touch=True, is_mobile=True)
        page = context.new_page()
        origin = 'http://127.0.0.1:' + str(server.server_port)
        page.route(origin+'/viewer-fixture', lambda route: route.fulfill(content_type='text/html',body="""
          <!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
          <link rel="stylesheet" href="/modules/chat/image-viewer.css">
          <div id="files"><button id="show">Show</button></div>"""))
        page.goto(origin+'/viewer-fixture')
        assert page.evaluate("""async () => {
          const {createImageViewer,isViewableImage,supportsImage}=await import('/modules/chat/image-viewer.mjs');
          const c=document.createElement('canvas');c.width=c.height=450;
          c.getContext('2d').fillRect(50,70,260,190);
          const record=(name,type,data)=>({name,type,data,size:atob(data.split(',')[1]).length});
          const jpg=record('one.jpg','image/jpeg',c.toDataURL('image/jpeg'));
          const png=record('two.png','image/png',c.toDataURL('image/png'));
          const svg=record('three.png','image/png','data:image/png;base64,'+btoa('<svg xmlns="http://www.w3.org/2000/svg" />'));
          const remote={name:'outside.png',type:'image/png',data:'https://invalid.example/image.png',size:100};
          const tooLarge=atob(png.data.split(',')[1]).split('');
          tooLarge[16]=String.fromCharCode(127);
          const bomb=record('large.png','image/png','data:image/png;base64,'+btoa(tooLarge.join('')));
          window.viewer=createImageViewer({language:()=>window.locale||'en',download(){}});
          document.querySelector('#show').onclick=()=>viewer.open([jpg,svg,png],0);
          return isViewableImage(jpg) && isViewableImage(png) && !isViewableImage(svg) && !isViewableImage(bomb)
              && !isViewableImage({...jpg,size:33}) && !supportsImage(remote) && !viewer.open([svg],0);
        }""")
        page.locator('#show').tap()
        stage = page.locator('.civ-stage')
        expect(page.locator('.civ-image img[data-ready]')).to_have_attribute('alt','one.jpg')
        expect(stage.locator('button')).to_have_count(0)
        assert page.locator('.civ button').evaluate_all("bs=>bs.every(b=>b.offsetWidth===44&&b.offsetHeight===44)")
        # Exercise the touch buttons before mixing Playwright's gesture stream
        # with low-level CDP multi-touch input.
        page.locator('[data-civ=plus]').tap()
        expect(page.locator('.civ output')).not_to_have_text('100%')
        page.locator('[data-civ=fit]').tap()
        expect(page.locator('.civ output')).to_have_text('100%')
        cdp = context.new_cdp_session(page)
        r = stage.bounding_box()
        x, y = int(r['width']/2+r['x']), int(r['height']/2+r['y'])

        def touch(event, *coords):
            cdp.send('Input.dispatchTouchEvent', {
                'type':event, 'touchPoints':[{'x':a,'y':b,'id':j} for j,(a,b) in enumerate(coords)]
            })

        touch('touchStart',(x+100,y))
        touch('touchMove',(x-95,y+5))
        touch('touchEnd')
        expect(page.locator('.civ-image img[data-ready]')).to_have_attribute('alt','two.png')
        touch('touchStart',(x-95,y))
        touch('touchMove',(x+100,y))
        touch('touchEnd')
        expect(page.locator('.civ-image img[data-ready]')).to_have_attribute('alt','one.jpg')
        touch('touchStart',(x+100,y))
        touch('touchMove',(x-95,y))
        touch('touchEnd')
        expect(page.locator('.civ-image img[data-ready]')).to_have_attribute('alt','two.png')
        touch('touchStart',(x-35,y),(x+35,y))
        touch('touchMove',(x-85,y),(x+85,y))
        before = page.locator('.civ-image img').evaluate("el=>{const m=new DOMMatrix(getComputedStyle(el).transform);return [m.a,m.e,m.f]}")
        touch('touchMove',(x-55,y+27),(x+115,y+27))
        page.wait_for_function("()=>new DOMMatrix(getComputedStyle(document.querySelector('.civ-image img')).transform).e > 20")
        after = page.locator('.civ-image img').evaluate("el=>{const m=new DOMMatrix(getComputedStyle(el).transform);return [m.a,m.e,m.f]}")
        touch('touchEnd')
        assert before[0] > 2 and abs(after[0]-before[0]) < .03, (before,after)
        assert after[1] >= before[1]+27 and after[2] >= before[2]+24, (before,after)
        expect(page.locator('.civ-header strong')).to_have_text('two.png')
        # CDP and Playwright can retain different touch-gesture state after a
        # pinch. Activate this independent check with a mouse click.
        page.locator('[data-civ=fit]').click()
        expect(page.locator('.civ output')).to_have_text('100%')
        for loc,title in [('zh','圖片檢視器'),('en','Image viewer'),('fr','Visionneuse'),('ja','画像ビューア'),('es','Visor de imágenes'),('hi','चित्र दर्शक')]:
            page.evaluate("loc=>{window.locale=loc;viewer.localize()}",loc)
            expect(page.locator('.civ')).to_have_attribute('aria-label',title)
        page.keyboard.press('Escape')
        expect(page.locator('.civ')).to_be_hidden()
        expect(page.locator('#show')).to_be_focused()
        # A derived preview does not trigger original loading until zoom or
        # download; zoom promotion preserves exact native download bytes.
        page.evaluate("""async()=>{
          viewer.dispose();
          const {createImageViewer}=await import('/modules/chat/image-viewer.mjs');
          const c=document.createElement('canvas');c.width=c.height=1400;
          c.getContext('2d').fillRect(0,0,1400,1400);
          const data=c.toDataURL('image/png'),raw=atob(data.split(',')[1]);
          const f={name:'original.png',type:'image/png',data,size:raw.length};
          const thumb=document.createElement('canvas');thumb.width=thumb.height=256;
          const previewBlob=await new Promise(ok=>thumb.toBlob(ok));
          window.previewLoads=0;window.originalLoads=0;window.downloadedBytes=0;
          window.originalSize=f.size;
          window.viewer=createImageViewer({language:()=> 'en',
            preview:async()=>{previewLoads++;return previewBlob;},
            load:async()=>{originalLoads++;return f;},
            download:b=>{downloadedBytes=b.size;}});
          document.querySelector('#show').onclick=()=>viewer.open([f],0);
        }""")
        page.locator('#show').click()
        expect(page.locator('.civ-image img[data-ready]')).to_be_visible()
        assert page.evaluate('()=>[previewLoads,originalLoads]') == [1,0]
        page.locator('[data-civ=plus]').click()
        page.wait_for_function("()=>document.querySelector('.civ-image img').naturalWidth===1400")
        assert page.evaluate('()=>originalLoads') == 1
        page.locator('[data-civ=download]').click()
        page.wait_for_function('()=>downloadedBytes===originalSize')
        assert page.evaluate("""async()=>{
          const {resizeThumbnailOffThread}=await import('/modules/chat/loading.mjs');
          const c=document.createElement('canvas');c.width=1400;c.height=700;
          const f={name:'worker.png',data:c.toDataURL('image/png')};
          const Native=window.Worker;let workers=0,closed=0;
          window.Worker=class extends Native{
           constructor(...args){super(...args);workers++;}
           terminate(){closed++;return super.terminate();}
          };
          try{
           const result=await resizeThumbnailOffThread(f,256);
           const bitmap=await createImageBitmap(result);
           const ok=bitmap.width===256&&bitmap.height===128;bitmap.close();
           return ok&&workers===1&&closed===1&&f.data.startsWith('data:image/png;');
          }finally{window.Worker=Native;}
        }""")
        browser.close()


if __name__ == '__main__':
    main()
