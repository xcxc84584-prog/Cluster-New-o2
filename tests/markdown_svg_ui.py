"""Chromium coverage for static SVG in the production Markdown module."""
import functools
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
from threading import Thread
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
DIAGRAM = '''
<svg xmlns="http://www.w3.org/2000/svg" width="420" height="190" viewBox="0 0 420 190" onload="">
<title>資料流圖</title>
<defs><linearGradient id="grad"><stop offset="0%" stop-color="#f0c"/><stop offset="100%" stop-color="#12a"/></linearGradient></defs>
<rect x="3" y="5" width="200" height="80" fill="url(#grad)" rx="10"/>
<text x="20" y="34" style="fill:#fff;font-size:15px">輸入 → 轉換</text>
<foreignObject x="0" y="0" width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml">excluded</div></foreignObject>
<image href="https://invalid.example/diagram.png" width="10" height="10"/>
<style>rect { fill: red }</style>
</svg>
'''.strip()


def main():
    handler = functools.partial(SimpleHTTPRequestHandler, directory=ROOT)
    with ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as p:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
        page = browser.new_page(viewport={'width':320,'height':780})
        origin = f'http://127.0.0.1:{server.server_port}'
        remote = []
        page.on('request', lambda r: remote.append(r.url) if r.url.startswith('https://invalid.example/') else None)
        page.route(origin+'/fixture', lambda r: r.fulfill(content_type='text/html', body=
           '<!doctype html><meta charset="utf-8"><div id="output"></div>'))
        page.goto(origin+'/fixture')
        proof = page.evaluate("""async svg=>{
          const {renderMarkdown}=await import('/modules/chat/markdown-parser/task.mjs');
          const root=document.querySelector('#output');
          const data='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg).replace(/[(]/g,'%28').replace(/[)]/g,'%29');
          renderMarkdown(root,svg+'\\n\\n```svg\\n'+svg+'\\n```\\n\\n![Encoded diagram]('+data+')' +
            '\\n\\n```text\\n'+svg+'\\n```\\n\\n<svg viewBox="0 0 1 1">\\nText after unclosed SVG');
          const images=[...root.querySelectorAll('img.md-svg')];
          const parsed=images.map(img=>new DOMParser().parseFromString(decodeURIComponent(img.src.split(',').at(-1)), 'image/svg+xml'));
          return {alts:images.map(x=>x.alt), shapes:parsed.every(p=>p.querySelector('rect[fill="url(#grad)"]')&&p.querySelector('linearGradient stop')&&p.querySelector('text[fill="#fff"][font-size="15px"]')),
             staticOnly:parsed.every(p=>!p.querySelector('foreignObject,image,style,[onload],[style]')),
             unrelatedCode:root.querySelector('pre').textContent.includes('<svg'),
             trailingText:root.textContent.includes('Text after unclosed SVG')};
        }""",DIAGRAM)
        assert proof == {'alts':['資料流圖','資料流圖','Encoded diagram'],'shapes':True,
                         'staticOnly':True,'unrelatedCode':True,'trailingText':True},proof
        page.wait_for_function("()=>Array.from(document.images).every(i=>i.complete&&i.naturalWidth>0)")
        expect(page.locator('#output > img.md-svg')).to_have_count(2)
        assert remote == [],remote
        equation = r"""隨機向量 \(X\) 的共變異數矩陣：

\[
\Sigma=\mathbb{E}\!\left[(X-\mu)(X-\mu)^{\mathsf T}\right],
\qquad
\Sigma v_i=\lambda_i v_i,
\qquad
\lambda_i\ge 0
\]
其中 \(\mu=\mathbb{E}[X]\) 和 $\lambda_i$。
$$
\frac{x_1+y^2}{2}
$$
\[
\operatorname{tr}(\Sigma)=\sum_{i=1}^{p}\lambda_i.
\]
\[
r_i=\frac{\lambda_i}{\sum_{j=1}^{p}\lambda_j}.
\]
\[
R_k
=
\frac{\displaystyle\sum_{i=1}^{k}\lambda_i}
{\displaystyle\sum_{j=1}^{p}\lambda_j}.
\]
\[
\begin{bmatrix}1&2\\3&4\end{bmatrix}
\]
不支援的寫法 \(\unknown{x}\) 照原樣顯示。

\[
# Delimiter must not swallow this heading"""
        page.evaluate("""async source=>{
          const {renderMarkdown}=await import('/modules/chat/markdown-parser/task.mjs');
          const root=document.querySelector('#output');root.replaceChildren();
          renderMarkdown(root,source);
        }""",equation)
        expect(page.locator('math')).to_have_count(9)
        expect(page.locator('.md-math-block math')).to_have_count(6)
        expect(page.locator('.md-math-block').first.locator('mi[mathvariant=double-struck]').first).to_have_text('E')
        expect(page.locator('.md-math-block').first.locator('mi[mathvariant=sans-serif]')).to_have_text('T')
        expect(page.locator('.md-math-block').first.locator('mo[fence=true]')).to_have_count(2)
        expect(page.locator('mfrac')).to_have_count(3)
        expect(page.locator('.md-math-block').nth(2).locator('mi', has_text='tr')).to_have_count(1)
        expect(page.locator('.md-math-block').nth(4).locator('mfrac mstyle[displaystyle=true] munderover')).to_have_count(2)
        expect(page.locator('.md-math-block').nth(5).locator('mtable mtr')).to_have_count(2)
        expect(page.locator('code')).to_have_text(r"\(\unknown{x}\)")
        expect(page.locator('h1')).to_have_text('Delimiter must not swallow this heading')
        syntax = r"""$5, $10 and backslash-escaped \$12 remain text.
`$x$`

~~~
\[x_0\]
~~~

\\[
\sum_{i=1}^{p}\lambda_i
\\]

\(\href{https://invalid.example/nothing}{x}\)
"""
        page.evaluate("""async source=>{
          const {renderMarkdown}=await import('/modules/chat/markdown-parser/task.mjs');
          const root=document.querySelector('#output');root.replaceChildren();
          renderMarkdown(root,source);
        }""",syntax)
        expect(page.locator('.md-math-block math')).to_have_count(1)
        expect(page.locator('.md-math-block munderover')).to_have_count(1)
        expect(page.locator('#output')).to_contain_text('$5, $10')
        expect(page.locator('#output code').first).to_have_text('$x$')
        expect(page.locator('#output pre code')).to_have_text(r'\[x_0\]')
        expect(page.locator('#output a, #output [href], #output img')).to_have_count(0)
        assert remote == [],remote
        # Real parser / DOM clone regression: static text and MathML avoid
        # reparsing, while code-copy is rebound and media retains its own gate.
        result=page.evaluate(r"""async()=>{
          const {createMarkdownRenderCache}=await import('/modules/chat/loading.mjs');
          const {renderMarkdown}=await import('/modules/chat/markdown-parser/task.mjs');
          let parses=0,copied=null;
          Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:text=>{copied=text;}}});
          const cache=createMarkdownRenderCache({render:(root,source)=>{parses++;renderMarkdown(root,source)},
            bytes:1024*1024,entries:8,maxSourceChars:65536,maxNodes:1000});
          const root=document.querySelector('#output'),source='# Cache\n$x^2$\n```js\nconst x = 2;\n```';
          const r=(source,room='r',locale='en')=>{
            root.replaceChildren();document.documentElement.lang=locale;
            return cache.render(root,{room,seq:1,source,locale});
          };
          const first=r(source),second=r(source);
          root.querySelector('.md-copy').click();
          const math=root.querySelector('math')!==null;
          const changed=r('# Changed'),language=r('# Changed','r','fr'),otherRoom=r('# Changed','other','fr');
          const media='![Remote](https://invalid.example/not-loaded.png)';
          const mediaA=r(media),mediaB=r(media);
          cache.clear();const cleared=r(source);
          return {first,second,copied,math,changed,language,otherRoom,mediaA,mediaB,cleared,parses};
        }""")
        assert result == {'first':False,'second':True,'copied':'const x = 2;','math':True,
                          'changed':False,'language':False,'otherRoom':False,'mediaA':False,
                          'mediaB':False,'cleared':False,'parses':7},result
        assert remote == [],remote
        browser.close()


if __name__=='__main__':
    main()
