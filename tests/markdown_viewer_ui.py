"""Real-browser Markdown plugin fixture; Chat persistence is covered separately."""
import functools
import json
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
from threading import Thread
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
CALCULUS = r"""
$$
f'(x) = \lim_{h\to 0}\frac{f(x+h)-f(x)}{h}
$$。

- **常數法則：**若 $f(x)=c$，則 $f'(x)=0$。

$$
""" + " + ".join([r"\frac{x^{n+1}}{n+1}"]*24) + "\n$$\n"
FULL = """el=>{
 const r=el.getBoundingClientRect(),v=el.ownerDocument.defaultView.visualViewport;
 return Math.abs(r.left-(v?.offsetLeft||0))<=1 && Math.abs(r.top-(v?.offsetTop||0))<=1 &&
  Math.abs(r.width-(v?.width||innerWidth))<=1 && Math.abs(r.height-(v?.height||innerHeight))<=1;
}"""
HTML = """<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/modules/chat/markdown-viewer.css">
<style>:root{--bg:#281c32;--ink:#fff;--surface:#342c43;--muted:#ccc;--soft:#473850;--line:#746182}
 body{margin:0;background:var(--bg);color:var(--ink);font:14px system-ui}
 dialog{background:var(--bg);color:var(--ink)}[hidden]{display:none!important}</style>
<button type="button" id="launch">Launch</button>
<script type="module">
import {createMarkdownViewer} from '/modules/chat/markdown-viewer.mjs';
import {renderMarkdown} from '/modules/chat/markdown-parser/task.mjs';
let last='# Heading\\\\n\\\\nNeedle needle\\\\n\\\\n- [x] completed\\\\n- [ ] pending\\\\n\\\\n~~old~~ then https://example.com/path_(ok). and docs@example.com.\\\\n\\\\n$x^2$\\\\n\\\\n|A|B|\\\\n|---|---|\\\\n|1|2|\\\\n<img src=x onerror=alert(1)>';
last=last.replaceAll(String.fromCharCode(92)+'n',String.fromCharCode(10));
last+=__CALCULUS__;
let file={name:'Plan.md',size:123,version:1}, allowEdit=true;
window.saved=[],window.downloads=[],window.fail=false;
window.viewer=createMarkdownViewer({renderMarkdown,language:'en',
 download:async f=>downloads.push([f.version,last]),
 save:async(f,text)=>{
  if(window.fail)throw Error('simulated');
  if(f.version!==file.version)throw Error('version');
  window.saved.push(text);last=text;
  file={...f,version:f.version+1,size:new TextEncoder().encode(text).length};
  return file;
 }});
document.querySelector('#launch').onclick=()=>viewer.open({file,text:last,editable:allowEdit});
window.makeReadOnly=()=>{allowEdit=false};
document.documentElement.dataset.ready='true';
</script>""".replace("__CALCULUS__",json.dumps(CALCULUS))


def main():
    handler = functools.partial(SimpleHTTPRequestHandler, directory=ROOT)
    server = ThreadingHTTPServer(('127.0.0.1',0), handler)
    Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            page = browser.new_page(viewport={'width':1280,'height':800})
            page.route('**/markdown-fixture', lambda r:r.fulfill(content_type='text/html',body=HTML))
            page.goto(f'http://127.0.0.1:{server.server_port}/markdown-fixture')
            expect(page.locator('html')).to_have_attribute('data-ready','true')
            page.locator('#launch').click()
            dialog=page.locator('dialog.mdv')
            expect(dialog).to_be_visible()
            expect(page.locator('#mdv-title')).to_have_text('Plan.md')
            expect(page.locator('#mdv-preview h1')).to_have_text('Heading')
            assert dialog.evaluate(FULL)
            assert page.locator('#mdv-close').evaluate(
                'e=>e.offsetWidth===44&&e.offsetHeight===44&&getComputedStyle(e).borderRadius==="0px"')
            expect(page.locator('#mdv-preview math')).to_have_count(5)
            expect(page.locator('#mdv-preview .md-math-block')).to_have_count(2)
            expect(page.locator('#mdv-preview .md-math-punctuation')).to_have_text('。')
            expect(page.locator('#mdv-preview strong')).to_have_text('常數法則：')
            expect(page.locator('#mdv-preview .md-math-block').first.locator('mfrac')).to_have_count(1)
            expect(page.locator('#mdv-preview .md-math-block').first.locator('munder')).to_have_count(1)
            assert page.evaluate("""async()=>{
             const faces=await document.fonts.load('18px "STIX Two Math"');
             return faces.length===1&&faces[0].status==='loaded';
            }"""), 'licensed local math font must load'
            assert page.locator('.md-math-block').first.evaluate(
                """e=>{const a=e.getBoundingClientRect(),b=e.firstElementChild.getBoundingClientRect();
                return Math.abs((a.left+a.right)-(b.left+b.right))<=3;}""")
            page.set_viewport_size({'width':320,'height':570})
            assert dialog.evaluate(FULL)
            wide=page.locator('.md-math-block').last
            assert wide.evaluate("e=>e.scrollWidth>e.clientWidth&&e.firstElementChild.getBoundingClientRect().left>=e.getBoundingClientRect().left-1")
            assert wide.evaluate("e=>{e.scrollLeft=e.scrollWidth;return e.scrollLeft>0}")
            page.set_viewport_size({'width':1280,'height':800})
            expect(page.locator('#mdv-preview table')).to_have_count(1)
            expect(page.locator('#mdv-preview img')).to_have_count(0)
            expect(page.locator('#mdv-preview del')).to_have_text('old')
            tasks=page.locator('#mdv-preview input[type=checkbox]')
            expect(tasks).to_have_count(2)
            expect(tasks.first).to_be_checked()
            expect(tasks.first).to_be_disabled()
            expect(tasks.last).not_to_be_checked()
            expect(page.get_by_role('link',name='https://example.com/path_(ok)')).to_have_attribute('href','https://example.com/path_(ok)')
            expect(page.get_by_role('link',name='docs@example.com')).to_have_attribute('href','mailto:docs@example.com')
            page.locator('#mdv-toc').click()
            expect(page.locator('#mdv-outline button')).to_have_text('Heading')
            page.locator('#mdv-query').fill('needle')
            expect(page.locator('#mdv-preview mark')).to_have_count(2)
            page.locator('#mdv-next').click()
            expect(page.locator('#mdv-count')).to_have_text('1/2')
            page.locator('#mdv-mode').click()
            source=page.locator('#mdv-source')
            expect(source).to_be_visible()
            source.fill('# New heading\n\nRevised content')
            page.evaluate('window.fail=true')
            page.locator('#mdv-save').click()
            expect(page.locator('#mdv-status')).to_contain_text('Could not save')
            expect(source).to_have_value('# New heading\n\nRevised content')
            page.evaluate('window.fail=false')
            page.locator('#mdv-save').click()
            expect(page.locator('#mdv-status')).to_have_text('Saved')
            page.locator('#mdv-mode').click()
            expect(page.locator('#mdv-preview h1')).to_have_text('New heading')
            page.locator('#mdv-download').click()
            assert page.evaluate('window.downloads') == [[2,'# New heading\n\nRevised content']]
            for lang, label in enumerate(['下載','Download','Télécharger','ダウンロード','Descargar','डाउनलोड']):
                page.evaluate('(lang)=>viewer.setLanguage(lang)',lang)
                expect(page.locator('#mdv-download')).to_have_text(label)
            page.set_viewport_size({'width':320,'height':500})
            assert dialog.evaluate('e=>e.scrollWidth<=e.clientWidth && e.getBoundingClientRect().bottom<=innerHeight')
            page.locator('#mdv-outline button').click()
            expect(page.locator('#mdv-outline')).to_be_hidden()
            page.locator('#mdv-mode').click()
            source.fill('# Draft')
            page.locator('#mdv-close').click()
            expect(page.locator('#mdv-confirm')).to_be_visible()
            page.locator('#mdv-keep').click()
            expect(source).to_have_value('# Draft')
            page.locator('#mdv-close').click()
            page.locator('#mdv-discard').click()
            expect(dialog).to_be_hidden()
            page.evaluate('makeReadOnly()')
            page.locator('#launch').click()
            page.locator('#mdv-mode').click()
            expect(source).to_have_value('# New heading\n\nRevised content')
            expect(source).not_to_be_editable()
            expect(page.locator('#mdv-save')).to_be_hidden()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__ == '__main__':
    main()

