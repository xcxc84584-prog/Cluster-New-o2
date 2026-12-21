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
""" + " + ".join([r"\frac{x^{n+1}}{n+1}"]*24) + "\n$$\n\n$$\n" + r"\begin{bmatrix}" + " & ".join([r"\frac{x^{10}}{12345}"]*10) + chr(92)*2 + " & ".join(["y"]*10) + r"\end{bmatrix}" + "\n$$\n\nInline formula $"+ " + ".join([r"\frac{m^{n+1}}{123}"]*18) +"$ remains readable.\n"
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
last+=String.fromCharCode(10)+__OUTLINE_FIXTURE__;
let file={name:'A very long Markdown document name that must remain unchanged and truncate.md',size:123,version:1}, allowEdit=true;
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
</script>""".replace("__CALCULUS__",json.dumps(CALCULUS)).replace("__OUTLINE_FIXTURE__",json.dumps(
    "## Methods\n\nIntro.\n\n### Subsection\n\nContent.\n\n"
    "## 微積分基本定理：用非常長的章節標題測試段落換行時的文字對齊和縮排\n\n"
    + "\n\n".join(f"## Review section {i}" for i in range(1,22))))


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
            expect(page.locator('#mdv-title')).to_have_text('A very long Markdown document name that must remain unchanged and truncate.md')
            expect(page.locator('#mdv-preview h1')).to_have_text('Heading')
            assert dialog.evaluate(FULL)
            assert page.locator('#mdv-close').evaluate(
                'e=>e.offsetWidth===44&&e.offsetHeight===44&&getComputedStyle(e).borderRadius==="9px"')
            expect(page.locator('#mdv-preview .md-math-block').first.locator('math')).to_have_count(1)
            expect(page.locator('#mdv-preview .md-math-block')).to_have_count(3)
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
            page.wait_for_function(FULL, arg=dialog.element_handle())
            assert dialog.evaluate('''el=>{
              const box=s=>el.querySelector(s).getBoundingClientRect();
              const h=box('.mdv-header'),title=box('#mdv-title'),size=box('#mdv-size'),
                toc=box('#mdv-toc'),download=box('#mdv-download'),footer=box('.mdv-tools'),
                save=box('#mdv-save'),mode=box('#mdv-mode'),search=box('.mdv-search'),
                previous=box('#mdv-prev'),next=box('#mdv-next'),content=box('.mdv-main');
              const t=el.querySelector('#mdv-title');
              return Math.abs((title.left+title.right)-(h.left+h.right))<=1 &&
                t.scrollWidth>t.clientWidth && getComputedStyle(t).textOverflow==='ellipsis' &&
                toc.right<=title.left && title.right<=download.left && size.top>=title.bottom &&
                h.bottom===content.top && footer.top===content.bottom &&
                save.right<=mode.left && mode.right<=search.left && search.right<=previous.left &&
                previous.right<=next.left && next.right<=footer.right &&
                [save,mode,search,previous,next].every(x=>x.top===save.top);
            }''')
            wide=page.locator('.md-math-block').nth(1)
            expect(wide.locator('mfrac')).to_have_count(24)
            page.wait_for_function('''()=>{
              const e=document.querySelectorAll('.md-math-block')[1], parts=[...e.querySelectorAll('.mdv-math-part')];
              return new Set(parts.map(p=>Math.round(p.getBoundingClientRect().top))).size>2&&e.scrollWidth<=e.clientWidth+1;
            }''')
            matrix=page.locator('.md-math-block').nth(2)
            expect(matrix.locator('.mdv-math-part mtable mtr')).to_have_count(2)
            expect(matrix.locator('.mdv-math-part mtable mtd')).to_have_count(20)
            assert matrix.evaluate('e=>e.scrollWidth<=e.clientWidth+1')
            inline=page.locator('#mdv-document > div').filter(has_text='Inline formula')
            expect(inline.locator('.mdv-math-flow mfrac')).to_have_count(18)
            assert inline.evaluate('e=>e.scrollWidth<=e.clientWidth+1')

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
            outline=page.locator('#mdv-outline')
            expect(outline).to_have_attribute('aria-label','Outline')
            expect(outline).to_be_focused()
            expect(outline.locator('#mdv-outline-title,#mdv-outline-close')).to_have_count(0)
            jumps=outline.locator('.mdv-outline-jump')
            expect(jumps.first).to_have_text('Heading')
            methods=outline.get_by_role('button',name='Methods',exact=True).locator('xpath=preceding-sibling::button')
            expect(methods).to_have_attribute('aria-expanded','true')
            expect(outline.get_by_role('button',name='Subsection',exact=True)).to_be_visible()
            methods.click()
            expect(methods).to_have_attribute('aria-expanded','false')
            expect(outline.get_by_role('button',name='Subsection',exact=True)).to_be_hidden()
            page.locator('#mdv-toc').click()
            expect(page.locator('#mdv-toc')).to_be_focused()
            page.locator('#mdv-toc').click()
            expect(methods).to_have_attribute('aria-expanded','false')
            methods.click()
            jumps.get_by_text('Subsection',exact=True).click()
            expect(jumps.get_by_text('Subsection',exact=True)).to_have_attribute('aria-current','location')
            expect(outline).to_be_visible()
            for width,height in [(320,570),(390,844),(740,420)]:
                page.set_viewport_size({'width':width,'height':height})
                page.wait_for_function("""()=>{
                  const el=document.querySelector('#mdv-outline'), box=el.getBoundingClientRect();
                  const main=document.querySelector('.mdv-main').getBoundingClientRect();
                  const header=document.querySelector('.mdv-header').getBoundingClientRect();
                  const bottom=document.querySelector('.mdv-tools').getBoundingClientRect();
                  const article=document.querySelector('#mdv-preview'), text=article.getBoundingClientRect();
                  const list=el.querySelector('#mdv-outline-list');
                  return Math.abs(box.left-main.left)<=1&&box.width<=Math.min(main.width*.72,290)+1&&
                    Math.abs(box.top-header.bottom)<=1&&Math.abs(box.bottom-bottom.top)<=1&&
                    header.height>0&&bottom.height>0&&Math.abs(text.width-main.width)<=1&&
                    document.elementFromPoint(box.right+10,box.top+10)?.closest('#mdv-preview')===article&&
                    !article.inert&&list.scrollHeight>list.clientHeight&&list.scrollWidth<=list.clientWidth;
                }""")
            page.set_viewport_size({'width':320,'height':570})
            wrapped=jumps.filter(has_text='微積分基本定理')
            assert wrapped.evaluate('el=>el.offsetHeight>44&&el.scrollWidth<=el.clientWidth')
            wrapped.click()
            expect(outline).to_be_visible()
            expect(wrapped).to_have_attribute('aria-current','location')
            # Clicking document text or controls dismisses only the outline.
            page.locator('#mdv-preview').click(position={'x':310,'y':20})
            expect(outline).to_be_hidden()
            expect(dialog).to_be_visible()
            page.locator('#mdv-toc').click()
            list_scroll=outline.locator('#mdv-outline-list')
            list_scroll.evaluate('e=>e.scrollTop=e.scrollHeight')
            before=list_scroll.evaluate('e=>e.scrollTop')
            page.locator('#mdv-query').click()
            expect(page.locator('#mdv-query')).to_be_focused()
            expect(outline).to_be_hidden()
            page.locator('#mdv-query').fill('needle')
            page.locator('#mdv-next').click()
            expect(page.locator('#mdv-count')).to_have_text('1/2')
            page.locator('#mdv-toc').click()
            assert list_scroll.evaluate('e=>e.scrollTop')==before
            page.locator('#mdv-mode').click()
            expect(outline).to_be_hidden()
            expect(page.locator('#mdv-source')).to_be_visible()
            page.locator('#mdv-mode').click()
            # Escape remains an alternative to touching outside.
            page.locator('#mdv-toc').click()
            page.set_viewport_size({'width':1280,'height':800})
            page.locator('#mdv-preview').click(position={'x':40,'y':20})
            expect(outline).to_be_hidden()
            expect(dialog).to_be_visible()
            page.locator('#mdv-toc').click()
            page.keyboard.press('Escape')
            expect(outline).to_be_hidden()
            expect(dialog).to_be_visible()
            page.locator('#mdv-query').fill('')
            expect(page.locator('#mdv-count')).to_be_empty()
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
                expect(page.locator('#mdv-download')).to_have_accessible_name(label)
            page.set_viewport_size({'width':320,'height':280})
            page.wait_for_function("""()=>{
                const d=document.querySelector('dialog.mdv'),r=d.getBoundingClientRect();
                return d.scrollWidth<=d.clientWidth&&Math.abs(r.width-innerWidth)<=1&&Math.abs(r.bottom-innerHeight)<=1;
            }""")
            assert dialog.evaluate("""el=>{
                const buttons=[...el.querySelectorAll('.mdv-header button,.mdv-tools button')];
                return buttons.filter(b=>!b.hidden).every(b=>b.offsetWidth===44&&b.offsetHeight===44&&
                  getComputedStyle(b).borderRadius==='9px'&&b.querySelector('svg'))&&
                  el.querySelector('.mdv-search').offsetHeight===44;
            }""")
            page.set_viewport_size({'width':320,'height':500})
            page.locator('#mdv-toc').click()
            page.locator('#mdv-outline .mdv-outline-jump').get_by_text('New heading',exact=True).click()
            expect(page.locator('#mdv-outline')).to_be_visible()
            page.locator('#mdv-toc').click()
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
            expect(page.locator('#mdv-save')).to_be_disabled()
            page.locator('#mdv-close').click()
            expect(dialog).to_be_hidden()
            page.evaluate('''() => {
                viewer.setLanguage('en');
                const text='x'.repeat(3*1024*1024);
                viewer.open({file:{name:'Large.md',size:text.length,version:3},text,editable:true});
            }''')
            expect(dialog).to_be_visible()
            expect(source).to_be_visible()
            expect(source).not_to_be_editable()
            expect(page.locator('#mdv-preview')).to_be_hidden()
            expect(page.locator('#mdv-mode')).to_be_disabled()
            expect(page.locator('#mdv-toc')).to_be_disabled()
            expect(page.locator('#mdv-download')).to_be_enabled()
            expect(page.locator('#mdv-status')).to_contain_text('partial source preview')
            assert source.evaluate('e=>e.value.length') < 3*1024*1024
            browser.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__ == '__main__':
    main()

