"""Actual PDF.js render in the built Worker assets, without remote dependencies."""
import functools
import http.server
import os
from pathlib import Path
import threading
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1] / 'backend/dist'

def fixture_pdf(first_y=350, first_text="First page"):
    objects = [
        b'<< /Type /Catalog /Pages 2 0 R >>',
        b'<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
        b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 420] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
        b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 420] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>',
        b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ]
    for text, y in [(first_text, first_y), ('Second page searchable', 350)]:
        stream = f'BT /F1 15 Tf 24 {y} Td ({text}) Tj ET'.encode()
        objects.append(b'<< /Length '+str(len(stream)).encode()+b' >>\nstream\n'+stream+b'\nendstream')
    data = b'%PDF-1.4\n'
    offsets = []
    for i, obj in enumerate(objects, 1):
        offsets.append(len(data))
        data += f'{i} 0 obj\n'.encode()+obj+b'\nendobj\n'
    xref = len(data)
    data += f'xref\n0 {len(objects)+1}\n0000000000 65535 f \n'.encode()
    data += b''.join(f'{n:010d} 00000 n \n'.encode() for n in offsets)
    return data+f'trailer\n<< /Size {len(objects)+1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n'.encode()

def check_page_zoom(browser, origin):
    context=browser.new_context(viewport={'width':375,'height':760},has_touch=True,is_mobile=True)
    page=context.new_page()
    styles='<meta name="viewport" content="width=device-width,initial-scale=1">'+''.join(
        f'<link rel="stylesheet" href="/assets/chat/{name}-viewer.css">' for name in ('markdown','pdf','image'))
    page.route('**/zoom-frame.html',lambda route:route.fulfill(body=styles,content_type='text/html'))
    page.route('**/zoom-fixture.html',lambda route:route.fulfill(content_type='text/html',body=(
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        '<style>body{margin:0}iframe{position:fixed;inset:0;width:100%;height:100%;border:0;touch-action:pan-x pan-y}</style>'
        '<iframe id="viewer-frame" src="/zoom-frame.html"></iframe>')))
    page.goto(origin+'/zoom-fixture.html')
    frame=page.frame(url=origin+'/zoom-frame.html')
    assert frame
    frame.evaluate("""async bytes=>{
      const [{createMarkdownViewer},{createPdfViewer},{createImageViewer}]=await Promise.all(
        ['markdown','pdf','image'].map(k=>import('/assets/chat/'+k+'-viewer.mjs')));
      const pdf=new Blob([Uint8Array.from(bytes)],{type:'application/pdf'});
      const c=document.createElement('canvas');c.width=c.height=300;c.getContext('2d').fillRect(0,0,300,300);
      const data=c.toDataURL(),image={name:'zoom.png',size:atob(data.split(',')[1]).length,type:'image/png',data};
      const md=createMarkdownViewer({renderMarkdown:(preview,text)=>{const p=document.createElement('p');p.textContent=text;preview.replaceChildren(p)}});
      const pv=createPdfViewer({getBlob:async()=>pdf,download:async()=>{}});
      const iv=createImageViewer({language:()=>'en',download(){}});
      window.openViewer=type=>type==='pdf' ? pv.open({name:'zoom.pdf',size:pdf.size}) :
        type==='image' ? iv.open([image]) : md.open({file:{name:'zoom.md',size:1200},text:'Readable paragraph. '.repeat(60)});
    }""",list(fixture_pdf()))
    cdp=context.new_cdp_session(page)
    def touch(kind, coords):
        cdp.send('Input.dispatchTouchEvent',{'type':kind,'touchPoints':[
            {'x':x,'y':y,'id':i} for i,(x,y) in enumerate(coords)]})
    for typ, selector, content in [('image','.civ','.civ-image img[data-ready]'),
                                  ('markdown','.mdv:not(.pdfv)','#mdv-preview p'),
                                  ('pdf','.pdfv','.pdfv-sheet canvas')]:
        cdp.send('Emulation.setPageScaleFactor',{'pageScaleFactor':1.25})
        page.wait_for_function('Math.abs(visualViewport.scale-1.25)<0.01')
        before=page.evaluate('visualViewport.scale')
        frame.evaluate('type=>openViewer(type)',typ)
        modal=frame.locator(selector)
        expect(modal.locator(content).first).to_be_visible()
        if typ=='image':
            expect(modal.locator('output')).to_have_text('100%')
        else:
            assert modal.get_attribute('data-viewer-scale') is None
        touch('touchStart',[(95,180),(155,180)])
        if typ=='pdf':
            frame.wait_for_selector('.pdfv-sheet .textLayer span',state='attached')
            frame.evaluate('''()=>{
              const modal=document.querySelector('.pdfv');
              window.pdfPinchSnapshot=()=>{
                const canvas=modal.querySelector('[data-page="1"] canvas');
                const box=s=>{const {x,y,width,height}=modal.querySelector(s).getBoundingClientRect();return [x,y,width,height]};
                return {canvas, scale:Number(modal.dataset.viewerScale||1), w:canvas?.getBoundingClientRect().width,
                    top:box('.mdv-header'),bottom:box('.mdv-tools')};
              };
              window.pdfBefore=pdfPinchSnapshot();
            }''')
            previous=1
            for x1,x2 in [(87,163),(78,172),(69,181),(62,190),(55,198)]:
                touch('touchMove',[(x1,190),(x2,190)])
                previous=frame.evaluate('''async last=>{
                  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
                  const current=pdfPinchSnapshot(), before=pdfBefore;
                  if(!current.canvas||current.canvas!==before.canvas||!current.canvas.width)throw Error('PDF canvas was cleared during pinch');
                  if(current.scale<=last||current.w<=before.w)throw Error('PDF content did not zoom continuously');
                  if(JSON.stringify(current.top)!==JSON.stringify(before.top)||
                     JSON.stringify(current.bottom)!==JSON.stringify(before.bottom))throw Error('PDF toolbar shifted while zooming');
                  return current.scale;
                }''',previous)
            # A pause with both fingers still down must not replace the painted page.
            frame.evaluate('''async()=>{
              await new Promise(resolve=>setTimeout(resolve,320));
              if(pdfPinchSnapshot().canvas!==pdfBefore.canvas)throw Error('Raster replaced before pinch ended');
            }''')
        else:
            touch('touchMove',[(55,190),(198,190)])
        touch('touchEnd',[])
        if typ=='pdf':
            frame.wait_for_function('pdfPinchSnapshot().canvas!==pdfBefore.canvas')
            frame.evaluate('''()=>{
              const canvas=pdfPinchSnapshot().canvas;
              if(!canvas.width||!canvas.height||canvas.width*canvas.height>4194304)throw Error('Invalid refined raster size');
              const text=document.querySelector('[data-page="1"] .textLayer');
              if(Math.abs(text.getBoundingClientRect().width-canvas.getBoundingClientRect().width)>1)throw Error('Text selection layer drifted');
            }''')
            touch('touchStart',[(60,185),(210,185)])
            touch('touchMove',[(86,185),(184,185)])
            touch('touchEnd',[])
            frame.wait_for_function('limit=>pdfPinchSnapshot().scale<limit',arg=previous)
        if typ=='image':
            expect(modal.locator('output')).not_to_have_text('100%')
        else:
            frame.wait_for_function("s=>Number(document.querySelector(s).dataset.viewerScale)>1.5",arg=selector)
        assert abs(page.evaluate('visualViewport.scale')-before)<.01,typ
        page.keyboard.press('Escape')
        expect(modal).to_be_hidden()
        assert abs(page.evaluate('visualViewport.scale')-before)<.01,typ
        frame.evaluate('type=>openViewer(type)',typ)
        expect(modal.locator(content).first).to_be_visible()
        if typ=='image':
            expect(modal.locator('output')).to_have_text('100%')
        else:
            assert modal.get_attribute('data-viewer-scale') is None
        page.keyboard.press('Escape')
        expect(modal).to_be_hidden()
    context.close()


def main():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler,directory=str(ROOT))
    with http.server.ThreadingHTTPServer(('127.0.0.1',0),handler) as server,sync_playwright() as p:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
        page=browser.new_page(viewport={'width':360,'height':740})
        shell='<meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{--bg:#242130;--ink:#fafafa;--surface:#303040;--line:#777;--muted:#ddd}</style><link rel="stylesheet" href="/assets/chat/markdown-viewer.css"><link rel="stylesheet" href="/assets/chat/pdf-viewer.css">'
        page.route('**/fixture.html',lambda route:route.fulfill(body=shell,content_type='text/html'))
        page.goto(f'http://127.0.0.1:{server.server_port}/fixture.html')
        page.evaluate('''async bytes=>{
          const {createPdfViewer}=await import('/assets/chat/pdf-viewer.mjs');
          const blob=new Blob([Uint8Array.from(bytes)],{type:'application/pdf'});
          window.rangeReads=0;window.viewer=createPdfViewer({getBlob:async()=>{throw Error('Unexpected full-file read')},getRange:()=>async(begin,end)=>{window.rangeReads++;return new Uint8Array(await blob.slice(begin,end).arrayBuffer())},download:async()=>{}});
          await viewer.open({name:'fixture.pdf',size:blob.size});
        }''',list(fixture_pdf()))
        expect(page.locator('.pdfv-sheet')).to_have_count(2)
        expect(page.locator('.pdfv-sheet canvas').first).to_be_visible()
        expect(page.locator('.pdfv-text').first).to_contain_text('First page')
        assert page.evaluate('rangeReads')>0
        page.locator('[data-p=page]').fill('2')
        expect(page.locator('[data-page="2"] canvas')).to_be_in_viewport()
        page.locator('[data-p=settings]').click()
        page.locator('[data-p=palette]').check()
        expect(page.locator('.pdfv')).to_have_class('mdv pdfv pdfv-colored')
        expect(page.locator('[data-page="2"] canvas')).to_be_in_viewport()
        page.locator('[data-p=query]').fill('searchable')
        expect(page.locator('[data-p=count]')).to_have_text('1/1')
        page.locator('[data-p=close]').click()
        expect(page.locator('.pdfv')).not_to_be_visible()
        outcomes = page.evaluate('''async () => {
          const {createPdfViewer}=await import('/assets/chat/pdf-viewer.mjs');
          const file={name:'broken.pdf',size:64};
          const openOnce=async options=>{
            const reader=createPdfViewer({...options,download:async()=>{}});
            try{return (await reader.open(file)).status;}
            finally{reader.dispose();}
          };
          const broken=await openOnce({getBlob:async()=>new Blob([new Uint8Array(64)])});
          const denied=await openOnce({getRange:()=>async()=>{throw Error('READ_DENIED')}});
          const engine=await openOnce({getBlob:async()=>new Blob(),engine:async()=>{throw Error('ENGINE_FAILED')}});
          const controller=new AbortController();
          const delayed=Promise.withResolvers();
          const reader=createPdfViewer({getBlob:async()=>new Blob(),engine:()=>delayed.promise,download:async()=>{}});
          const pending=reader.open(file,{signal:controller.signal});
          controller.abort();
          // Abort must settle even if the engine never resolves.
          const closed=(await pending).status;
          const open=reader.getDialog().open;
          reader.dispose();
          return {broken,denied,engine,closed,open};
        }''')
        assert outcomes == {'broken':'FAILED','denied':'FAILED','engine':'FAILED','closed':'CANCELLED','open':False}
        repair = page.evaluate('''async ([bad,fixed,joined])=>{
          const {analyzePdf}=await import('/assets/chat/pdf-analysis.mjs');
          const {assessPdfRepair}=await import('/assets/artifact/pdf-quality.mjs');
          const read=async bytes=>(await analyzePdf(Uint8Array.from(bytes),{allText:true,level:'L3'})).quality;
          const before=await read(bad),after=await read(fixed),mergedWords=await read(joined);
          return {before:before.status,after:after.status,issues:before.issueTotals,
            rejection:assessPdfRepair(before,after),contentRejection:assessPdfRepair(before,mergedWords),
            sameText:before.textFingerprint===after.textFingerprint};
        }''',[list(fixture_pdf(first_y=415)),list(fixture_pdf()),list(fixture_pdf(first_text='Firstpage'))])
        assert repair['before']=='REVIEW_REQUIRED' and repair['issues']['TEXT_OUTSIDE_PAGE']==1, repair
        assert repair['after']=='NO_HEURISTIC_ISSUES' and repair['sameText'] and repair['rejection'] is None, repair
        assert repair['contentRejection']=='PDF_REPAIR_CONTENT_CHANGED', repair
        # PDF.js creates an actual JPEG from the bounded byte-range adapter.
        visual = page.evaluate('''async src=>{
          const {reviewPdfPage}=await import('/assets/chat/pdf-review-page.mjs');
          const bytes=Uint8Array.from(src);let reads=0;
          const image=await reviewPdfPage({size:bytes.length,page:2,guard:()=>{},read:async(a,b)=>{reads++;return bytes.subarray(a,b)}});
          return {prefix:image.slice(0,4),chars:image.length,reads};
        }''',list(fixture_pdf()))
        assert visual['prefix']=='/9j/' and 1000<visual['chars']<=260000 and visual['reads']>0, visual
        bounds = page.evaluate('''async src=>{
          const {reviewPdfPage}=await import('/assets/chat/pdf-review-page.mjs');
          const bytes=Uint8Array.from(src);let reads=0;
          const ctrl=new AbortController();ctrl.abort();
          const read=async(a,b)=>{reads++;return bytes.subarray(a,b)};
          const result=async(options)=>{try{await reviewPdfPage({size:bytes.length,page:1,guard:()=>{},read,...options});return 'UNEXPECTED_SUCCESS'}catch(e){return e.artifactCode}};
          const cancelled=await result({signal:ctrl.signal}),badPage=await result({page:0}),badSize=await result({size:0});
          return {cancelled,badPage,badSize,reads};
        }''',list(fixture_pdf()))
        assert bounds=={'cancelled':'ARTIFACT_CANCELLED','badPage':'PDF_VISION_PAGE_UNAVAILABLE','badSize':'PDF_VISION_PAGE_UNAVAILABLE','reads':0}, bounds
        # Exercise the production Typst WASM browser worker, its packaged CJK font,
        # PDF.js validation, and the actual viewer with generated searchable text.
        result=page.evaluate("""async()=>{
          const {renderPdf}=await import('/assets/chat/pdf-render.mjs');
          const result=await renderPdf({text:'# 學習筆記\\n\\nEnglish PDF composition. 中文內容。',name:'生成.pdf',maxBytes:2000000,guard:()=>{}});
          const blob=new Blob([result.bytes],{type:'application/pdf'});
          const {createPdfViewer}=await import('/assets/chat/pdf-viewer.mjs');
          window.generated=createPdfViewer({getBlob:async()=>blob,download:async()=>{}});
          await generated.open({name:'生成.pdf',size:blob.size});
          return {pages:result.pages,size:blob.size,quality:result.quality};
        }""")
        assert result['pages']==1 and result['size']>1000
        assert result['quality']['rasterPages']==[1] and result['quality']['textFingerprint']
        example=page.evaluate('''async bytes=>{const {analyzeExample}=await import('/assets/chat/pdf-analysis.mjs');return analyzeExample({bytes:Uint8Array.from(bytes),name:'example.pdf',guard:()=>{}})}''',list(fixture_pdf()))
        assert example['kind']=='pdf' and example['rasterPages']==[1,2] and example['features']['bodyPt']==15
        expect(page.locator('.pdfv:visible .pdfv-text')).to_contain_text('English PDF composition.')
        expect(page.locator('.pdfv:visible .pdfv-text')).to_contain_text('學習筆記')
        # Native Typst supports equations and custom layout in the same sandbox.
        native=page.evaluate("""async()=>{
          const {renderPdf}=await import('/assets/chat/pdf-render.mjs');
          const result=await renderPdf({text:'= Native Typst\\n\\n$ integral_0^1 x dif x = 1/2 $\\n\\n#rect(width: 50pt, height: 15pt, fill: blue)',name:'math.pdf',format:'typst',style:'ref-ams',maxBytes:2000000,guard:()=>{}});
          return {pages:result.pages,engine:result.engine,size:result.bytes.length};
        }""")
        assert native['pages']==1 and native['engine']=='typst-wasm' and native['size']>1000
        # Real encrypted IndexedDB, >8 MiB, cross-block range, interrupted stage,
        # manifest reload and room deletion. Use deterministic bytes independent
        # of the compiler size so the large-object path is always exercised.
        streamed=page.evaluate("""async()=>{
          const {openChatStore}=await import('/assets/chat/storage.mjs');
          const {scan}=await import('/assets/stream/core.mjs');
          const actor='pdf-stream-test',room='stream-room';
          const store=await openChatStore(actor);await store.claim(room,{create:true});
          const artifacts=store.artifactStore(room), bytes=new Uint8Array(9*1024*1024+17);
          for(let i=0;i<bytes.length;i++)bytes[i]=i%251;
          const blob=new Blob([bytes]),sha256=await scan(blob,{verify:()=>{}});
          const stream=await artifacts.binary.stage(blob,sha256);
          const meta={stream,size:blob.size,sha256};
          await artifacts.save({schema:1,docs:[{kind:'pdf',commit:meta}],receipts:[]});
          await artifacts.binary.stage(blob,sha256); // simulate orphan before manifest commit
          const state=await artifacts.load();const part=await artifacts.binary.read(state.docs[0].commit,1024*1024-8,32);
          const opened=await artifacts.binary.open(meta);
          const get=r=>new Promise((a,b)=>{r.onsuccess=()=>a(r.result);r.onerror=b});
          const db=await get(indexedDB.open('cluster-o2-chat-v1'));
          const count=await get(db.transaction('artifactStreams').objectStore('artifactStreams').count());
          const hash=await scan(opened,{verify:()=>{}});
          await artifacts.save({schema:1,docs:[],receipts:[]});
          const remaining=await get(db.transaction('artifactChunks').objectStore('artifactChunks').count());
          db.close();store.close();
          return {match:part.every((v,i)=>v===bytes[1024*1024-8+i]),hash:hash===sha256,count,remaining};
        }""")
        assert streamed=={'match':True,'hash':True,'count':1,'remaining':0},streamed
        result=page.evaluate('''async raw=>{
          const {analyzePdf}=await import('/assets/chat/pdf-analysis.mjs');
          const bytes=Uint8Array.from(raw);
          const full=await analyzePdf(bytes,{retainBytes:true,allText:true,level:'L6'});
          const timerMs=17013, schedule=window.setTimeout;
          let deadline,partial,code,cancelled;
          window.setTimeout=(fn,delay,...args)=>{
            if(delay===timerMs){deadline=fn;return schedule(()=>{},80000)}
            return schedule(fn,delay,...args);
          };
          try{
            await analyzePdf(bytes,{retainBytes:true,allText:true,level:'L6',budgetMs:timerMs,
             progress:(_,n)=>{if(n===1)deadline()}});
          }catch(e){code=e.artifactCode;partial=e.quality}
          finally{window.setTimeout=schedule}
          const ctrl=new AbortController();
          try{
            await analyzePdf(bytes,{retainBytes:true,level:'L6',signal:ctrl.signal,
             progress:(_,n)=>{if(n===1)ctrl.abort()}});
          }catch(e){cancelled=e.artifactCode}
          return {full:full.quality,partial,code,cancelled};
        }''',list(fixture_pdf()))
        assert result['full']['coverage']['raster']=='COMPLETE'
        assert result['code']=='PDF_ANALYSIS_TIMEOUT'
        assert result['partial']['completion']=='TIMED_OUT'
        assert result['partial']['status']=='INCOMPLETE'
        assert result['partial']['scope']['completedRasterPages']==1
        assert result['partial']['scope']['plannedRasterPages']==2
        assert result['partial']['coverage']['raster']=='PARTIAL'
        assert 'textFingerprint' not in result['partial']
        assert result['cancelled']=='ARTIFACT_CANCELLED'
        check_page_zoom(browser,f'http://127.0.0.1:{server.server_port}')
        browser.close()
if __name__=='__main__':
    main()
