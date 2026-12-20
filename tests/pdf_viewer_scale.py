"""Reproducible Chromium smoke timings; synthetic vector PDFs, not device benchmarks."""
import functools
import http.server
import json
import os
from pathlib import Path
import threading
from time import perf_counter

from playwright.sync_api import expect, sync_playwright

ROOT = Path(os.environ.get('PDF_FIXTURE_ROOT', Path(__file__).resolve().parents[1] / 'backend/dist'))

def pdf_fixture(count):
    ids = ' '.join(f'{i} 0 R' for i in range(6, 6+count))
    stream = b'BT /F1 15 Tf 24 350 Td (scale fixture) Tj ET'
    objects = [
        b'<< /Type /Catalog /Pages 2 0 R >>',
        f'<< /Type /Pages /Kids [{ids}] /Count {count} >>'.encode(),
        b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
        b'<< /Length '+str(len(stream)).encode()+b' >>\nstream\n'+stream+b'\nendstream',
        b'<< /Producer (fixture) >>',
    ] + [b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 420] /Resources << /Font << /F1 3 0 R >> >> /Contents 4 0 R >>']*count
    data = bytearray(b'%PDF-1.4\n')
    offsets=[]
    for i,obj in enumerate(objects,1):
        offsets.append(len(data))
        data.extend(f'{i} 0 obj\n'.encode()+obj+b'\nendobj\n')
    xref=len(data)
    data.extend(f'xref\n0 {len(objects)+1}\n0000000000 65535 f \n'.encode())
    for off in offsets:
        data.extend(f'{off:010d} 00000 n \n'.encode())
    data.extend(f'trailer\n<< /Size {len(objects)+1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n'.encode())
    return bytes(data)

def main():
    handler=functools.partial(http.server.SimpleHTTPRequestHandler,directory=str(ROOT))
    with http.server.ThreadingHTTPServer(('127.0.0.1',0),handler) as server,sync_playwright() as p:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
        for count in (100,500,1000,2000):
            page=browser.new_page(viewport={'width':390,'height':800})
            payload=pdf_fixture(count)
            page.route('**/scale.pdf',lambda r:r.fulfill(body=payload,content_type='application/pdf'))
            page.route('**/scale.html',lambda r:r.fulfill(body='<link rel="stylesheet" href="/assets/chat/markdown-viewer.css"><link rel="stylesheet" href="/assets/chat/pdf-viewer.css">',content_type='text/html'))
            page.goto(f'http://127.0.0.1:{server.server_port}/scale.html')
            page.evaluate("""async ()=>{
                const {createPdfViewer}=await import('/assets/chat/pdf-viewer.mjs');
                const blob=await (await fetch('/scale.pdf')).blob();
                window.viewer=createPdfViewer({getBlob:async()=>blob,download(){}});
                window.start=()=>viewer.open({name:'scale.pdf',size:blob.size});
            }""")
            now=perf_counter()
            page.evaluate('()=>start()')
            expect(page.locator('.pdfv-sheet canvas').first).to_be_visible()
            first=round((perf_counter()-now)*1000,1)
            current=page.locator('.pdfv-sheet canvas').count()
            assert current<12
            page.locator('[data-p=page]').fill(str(count))
            expect(page.locator(f'[data-page="{count}"] canvas')).to_be_visible()
            assert page.locator('.pdfv-sheet canvas').count()<12
            page.evaluate('()=>viewer.close()')
            expect(page.locator('.pdfv-sheet canvas')).to_have_count(0)
            print(json.dumps({'pages':count,'bytes':len(payload),'first_canvas_ms':first,'initial_canvas_count':current}),flush=True)
            page.close()
        browser.close()

if __name__=='__main__':
    main()
