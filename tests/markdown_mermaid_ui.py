"""Real Chromium: sandboxed pinned Mermaid, render/source and blocked config."""
import functools
import os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from playwright.sync_api import expect, sync_playwright
ROOT=Path(__file__).resolve().parents[1]
class Handler(SimpleHTTPRequestHandler):
    def translate_path(self,path):
        if path=='/modules/mermaid/mermaid.min.js':
            return str(ROOT/'backend/node_modules/mermaid/dist/mermaid.min.js')
        return super().translate_path(path)
def main():
    with ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Handler,directory=ROOT)) as server,sync_playwright() as p:
        Thread(target=server.serve_forever,daemon=True).start()
        browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'),args=['--no-sandbox'])
        page=browser.new_page(viewport={'width':390,'height':844})
        origin=f'http://127.0.0.1:{server.server_port}'
        page.route(origin+'/fixture',lambda r:r.fulfill(content_type='text/html',body='<html lang="en"><link rel="stylesheet" href="/modules/chat/markdown-viewer.css"><main id="root"></main></html>'))
        outside=[]
        page.on('request',lambda r:outside.append(r.url) if r.url.startswith('https://invalid.example') else None)
        page.goto(origin+'/fixture')
        page.evaluate("""async()=>{
          const {renderMarkdown}=await import('/modules/chat/markdown-parser/task.mjs');
          renderMarkdown(document.querySelector('#root'),'```mermaid\\nflowchart TD\\n A[Start] --> B[Finish]\\n```\\n\\n```mermaid\\n%%{init: {"securityLevel":"loose"}}%%\\nflowchart TD\\n A --> B\\n```');
        }""")
        expect(page.locator('img.md-mermaid')).to_have_count(1,timeout=20000)
        page.wait_for_function("document.querySelector('img.md-mermaid').naturalWidth > 0")
        expect(page.locator('.md-diagram').nth(1)).to_contain_text('DIAGRAM_CONFIG_OR_SIZE')
        assert page.locator('iframe').count()==0
        page.locator('.md-diagram button').first.click()
        expect(page.locator('.md-diagram pre').first).to_be_visible()
        page.locator('.md-diagram button').first.click()
        expect(page.locator('img.md-mermaid')).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.set_viewport_size({'width':320,'height':780})
        fig=page.locator('.md-diagram').first
        zoom=fig.get_by_role('button', name='Zoom in')
        for _ in range(5): zoom.click()
        viewport=fig.locator('.md-diagram-viewport')
        assert viewport.evaluate("(v)=>v.scrollWidth > v.clientWidth")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        initial=viewport.evaluate("(v)=>{v.scrollLeft=0; return v.scrollLeft}")
        box=viewport.bounding_box()
        page.mouse.move(box['x']+100,box['y']+20)
        page.mouse.down()
        page.mouse.move(box['x']+20,box['y']+20,steps=5)
        page.mouse.up()
        assert viewport.evaluate("(v)=>v.scrollLeft")>initial
        fig.get_by_role('button',name='Fullscreen').click()
        expect(fig.locator('dialog')).to_be_visible()
        fig.get_by_role('button',name='Close',exact=True).click()
        expect(fig.locator('dialog')).not_to_be_visible()
        fig.get_by_role('button',name='Reset zoom').click()
        page.set_viewport_size({'width':2560,'height':1440})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert not outside
        viewer_checks(browser,origin)
        browser.close()
def viewer_checks(browser,origin):
    c=browser.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True)
    page=c.new_page()
    page.route(origin+'/viewer',lambda r:r.fulfill(content_type='text/html',body=
        '<html lang="en" style="--bg:#fff;--ink:#111;--surface:#eee;--line:#ccc"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/modules/chat/markdown-viewer.css"><main></main></html>'))
    calls=[]
    page.on('request',lambda r:calls.append(r.url) if '/diagram-frame.html' in r.url else None)
    page.goto(origin+'/viewer')
    page.evaluate("""async()=>{
        const {renderMarkdown}=await import('/modules/chat/markdown-parser/task.mjs');
        const {createMarkdownViewer}=await import('/modules/chat/markdown-viewer.mjs');
        window.viewer=createMarkdownViewer({renderMarkdown});
        window.raw=['# Heading','~~~mermaid','flowchart LR','A[Start] --> B[Finish]','~~~',
          '| a | b |','| --- | --- |','| c | d |',...Array(70).fill('One line of ordinary document text.')].join('\\n');
        window.show=()=>viewer.open({text:raw,file:{name:'sample.md',size:raw.length}});
        show();
    }""")
    page.wait_for_function("document.querySelector('img.md-mermaid')?.naturalWidth > 0")
    expect(page.locator('#mdv-preview .md-mermaid-inline img')).to_have_count(1)
    expect(page.locator('#mdv-preview .md-diagram-controls, #mdv-preview .md-diagram-viewport, #mdv-preview button')).to_have_count(0)
    assert len(calls)==1
    assert page.locator('#mdv-preview img').evaluate("(el)=>el.getBoundingClientRect().width <= el.parentElement.clientWidth")
    original=page.locator('#mdv-preview img').get_attribute('src')
    page.evaluate("document.documentElement.style.cssText='--bg:#151923;--ink:#f4fbff;--surface:#223;--line:#445'")
    page.wait_for_function("(old)=>document.querySelector('img.md-mermaid').getAttribute('src')!==old",arg=original)
    assert len(calls)==2
    page.locator('#mdv-mode').click()
    expect(page.locator('#mdv-source')).to_have_value(page.evaluate('raw'))
    page.locator('#mdv-mode').click()
    before=page.evaluate("""()=>{
      const layer=document.querySelector('#mdv-document'), doc=document.querySelector('#mdv-preview');
      doc.scrollTop=150; window.diagram=doc.querySelector('img');window.h=layer.querySelector('h1');
      return {width:layer.offsetWidth,font:getComputedStyle(layer).fontSize,
          header:document.querySelector('.mdv-header').getBoundingClientRect().toJSON()};
    }""")
    client=c.new_cdp_session(page)
    def touch(kind,points):
        client.send('Input.dispatchTouchEvent',{'type':kind,'touchPoints':[
            {'x':x,'y':y,'id':i} for i,(x,y) in enumerate(points)]})
    page.evaluate("""()=>{window.pointAt=(x,y)=>{const r=document.querySelector('#mdv-document').getBoundingClientRect(),
       s=+document.querySelector('.mdv').dataset.viewerScale||1;return [(x-r.x)/s,(y-r.y)/s]}}""")
    anchor=page.evaluate("pointAt(180,330)")
    touch('touchStart',[(145,330),(215,330)])
    touch('touchMove',[(90,360),(230,360)])
    touch('touchEnd',[])
    page.wait_for_function("+document.querySelector('.mdv').dataset.viewerScale>1.5")
    assert all(abs(a-b)<3 for a,b in zip(anchor,page.evaluate("pointAt(160,360)")))
    snapshot=page.evaluate("""()=>{
      const layer=document.querySelector('#mdv-document'), doc=document.querySelector('#mdv-preview');
      return {width:layer.offsetWidth,font:getComputedStyle(layer).fontSize,
        header:document.querySelector('.mdv-header').getBoundingClientRect().toJSON(),
        left:doc.scrollLeft,top:doc.scrollTop,same:doc.querySelector('img')===diagram&&layer.querySelector('h1')===h};
    }""")
    assert all(snapshot[k]==v for k,v in before.items()) and snapshot['same']
    assert len(calls)==2
    touch('touchStart',[(210,390)])
    touch('touchMove',[(150,300)])
    touch('touchEnd',[])
    assert page.locator('#mdv-preview').evaluate('(e)=>e.scrollTop')>snapshot['top']
    assert page.locator('#mdv-preview').evaluate('(e)=>e.scrollLeft')>snapshot['left']
    page.locator('#mdv-close').click()
    page.evaluate('show()')
    page.wait_for_function("document.querySelector('img.md-mermaid')?.naturalWidth > 0")
    assert len(calls)==2 # Same source and palette recovered from cache.
    assert page.evaluate("!document.querySelector('.mdv').hasAttribute('data-viewer-scale')")
    assert page.locator('#mdv-preview').evaluate('(e)=>e.scrollTop===0 && e.scrollLeft===0')
    # Actual Chromium wheel event with desktop-sized layout.
    page.set_viewport_size({'width':1280,'height':800})
    page.mouse.move(300,350)
    page.keyboard.down('Control')
    page.mouse.wheel(0,-260)
    page.keyboard.up('Control')
    page.wait_for_function("+document.querySelector('.mdv').dataset.viewerScale>1.5")
    c.close()

if __name__=='__main__':main()
