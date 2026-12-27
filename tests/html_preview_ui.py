"""Real Chromium: V4 toolbar, unsaved HTML rendering, sandbox and overflow hints.
Run after scripts/build.py (same assets that the Worker serves).
"""
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright, expect

ROOT=Path(__file__).resolve().parents[1]
SHELL='/assets/chat/html-preview-frame.html'
FIXTURE='/fixture-preview.html'

class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path==FIXTURE:
            data=b'<!doctype html><html><head><link rel="stylesheet" href="/assets/chat/code-editor.css"><style>:root{--bg:#141921;--surface:#1c2738;--soft:#283849;--line:#476181;--ink:#fff;--muted:#bbc7d7;--accent:#8eb9ff}body{margin:0}</style></head><body></body></html>'
            self.send_response(200)
            self.send_header('Content-Type','text/html')
            self.send_header('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'")
            self.send_header('Content-Length',str(len(data)))
            self.end_headers();self.wfile.write(data)
        else:
            super().do_GET()
    def end_headers(self):
        if self.path==SHELL:
            self.send_header('Content-Security-Policy',"sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src data:; frame-ancestors 'self'")
            self.send_header('X-Frame-Options','SAMEORIGIN')
        super().end_headers()

def main():
    server=ThreadingHTTPServer(('127.0.0.1',0),partial(Handler,directory=str(ROOT/'backend'/'dist')))
    Thread(target=server.serve_forever,daemon=True).start()
    base=f'http://127.0.0.1:{server.server_port}'
    try:
        with sync_playwright() as p:
            browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            page=browser.new_page(viewport={'width':360,'height':740},has_touch=True)
            requested=[]
            page.route('**/preview-network-probe',lambda route:(requested.append(route.request.url),route.abort()))
            page.goto(base+FIXTURE)
            original='<html><body><h1 id="heading">Original</h1></body></html>'
            name='very-long-preview-filename-'*5+'.html'
            assert page.evaluate('''async ({original,name})=>{
                const {createCodeEditor}=await import('/assets/chat/code-editor.mjs');
                const {EditorView}=await import('/assets/codemirror/core.mjs');
                window.EditorView=EditorView;window.saves=0;window.hostSecret='private';
                const bytes=new TextEncoder().encode(original);
                window.editor=createCodeEditor({language:'en',source:'mount'});
                return editor.open({file:{name,size:bytes.length,type:'text/html'},editable:true,source:'mount',io:{read:async()=>bytes,save:async()=>{window.saves++;throw Error('Unexpected save')}}});
            }''',{'original':original,'name':name})
            button=page.locator('#codev-html-preview')
            expect(button).to_be_visible()
            assert page.locator('.codev-top > *').nth(1).get_attribute('id')=='codev-html-preview'
            assert page.locator('dialog.codev').locator('header.codev-top,footer.codev-bottom').count()==2
            title=page.locator('#codev-title')
            expect(title).to_have_text(name)
            title.hover()
            expect(page.get_by_role('tooltip')).to_have_text(name)
            draft='''<!doctype html><html><body><h1 id="heading">Draft</h1>
            <script>document.querySelector('#heading').textContent='Rendered draft';
            try{document.body.dataset.secret=parent.parent.hostSecret||'unavailable'}catch(e){document.body.dataset.secret='blocked'}
            console.log('preview fixture');fetch('PREVIEW_PROBE').catch(()=>console.warn('network blocked'));</script></body></html>'''.replace('PREVIEW_PROBE',base+'/preview-network-probe')
            page.evaluate('''draft=>{const v=EditorView.findFromDOM(document.querySelector('.cm-editor'));v.dispatch({changes:{from:0,to:v.state.doc.length,insert:draft},selection:{anchor:5}})}''',draft)
            assert page.evaluate('editor.getSessionState().dirty')
            button.click();expect(button).to_have_attribute('aria-pressed','true')
            outer=page.frame_locator('.codev-preview-frame iframe')
            child=outer.frame_locator('iframe')
            expect(child.locator('#heading')).to_have_text('Rendered draft')
            expect(child.locator('body')).to_have_attribute('data-secret','blocked')
            assert page.locator('.codev-preview-frame iframe').get_attribute('sandbox')=='allow-scripts'
            page.locator('#codev-preview-console').click();expect(page.locator('.codev-preview-log')).to_contain_text('preview fixture')
            page.locator('#codev-preview-reload').click();expect(child.locator('#heading')).to_have_text('Rendered draft')
            assert requested==[]
            button.click();expect(button).to_have_attribute('aria-pressed','false')
            expect(page.locator('.codev-preview-frame iframe')).to_have_count(0)
            restored=page.evaluate('''()=>{const v=EditorView.findFromDOM(document.querySelector('.cm-editor'));return [v.state.doc.toString(),v.state.selection.main.anchor,editor.getSessionState().dirty,saves]}''')
            assert restored==[draft,5,True,0],restored
            page.locator('#codev-close').click();expect(page.locator('#codev-confirm')).to_be_visible()
            page.locator('#codev-discard').click();expect(page.locator('dialog.codev')).to_be_hidden()
            assert page.evaluate('''()=>editor.open({file:{name:'plain.txt',size:3,type:'text/plain'},io:{read:async()=>new TextEncoder().encode('hey')}})''')
            expect(button).to_be_hidden()
            browser.close()
    finally:
        server.shutdown();server.server_close()

if __name__=='__main__':
    main()
