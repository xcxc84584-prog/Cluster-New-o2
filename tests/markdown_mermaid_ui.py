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
        assert not outside
        browser.close()
if __name__=='__main__':main()
