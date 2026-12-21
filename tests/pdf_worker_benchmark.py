"""Actual Chromium and Typst WASM; no worker/WASM peak-memory claim."""
import functools
import http.server
import json
import os
from pathlib import Path
import threading

from playwright.sync_api import sync_playwright

ROOT=Path(os.environ.get('PDF_BENCH_ROOT',Path(__file__).resolve().parents[1]/'backend/dist'))
RUN=r'''async ({pages,baseline}) => {
 const {renderPdf}=await import('/assets/chat/pdf-render.mjs');
 const pdf=await import('/assets/pdfjs/pdf.min.mjs');
 pdf.GlobalWorkerOptions.workerSrc='/assets/pdfjs/pdf.worker.min.mjs';
 const assert=(ok,msg)=>{if(!ok)throw Error(msg)};
 Object.defineProperty(navigator,'deviceMemory',{configurable:true,value:16});
 assert(matchMedia('(pointer:fine)').matches,'Use desktop Chromium context');
 const NativeWorker=Worker,lifecycle={created:0,terminated:0};
 window.Worker=class extends NativeWorker {
  constructor(url,options){super(url,options);this.typst=String(url).endsWith('/artifact/pdf-worker.mjs');if(this.typst)lifecycle.created++}
  terminate(){if(this.typst)lifecycle.terminated++;return super.terminate()}
 };
 async function run(marker){
  const events=[],t=performance.now();let ready,compiled;
  const source=[marker,...Array.from({length:pages-1},(_,i)=>'#pagebreak()\n'+marker+' folio '+String(i+2))].join('\n');
  const result=await renderPdf({text:source,name:'worker-benchmark.pdf',format:'typst',guard(){},maxBytes:2*1024*1024,level:'L0',
    progress:(phase,done)=>{if(phase==='TYPST_COMPILE'&&done===2)ready=performance.now();if(phase==='TYPST_COMPILE'&&done===3)compiled=performance.now()},observePdf:e=>events.push(e)});
  const total=performance.now()-t;
  assert(result.pages===pages,'Incorrect PDF page count');
  if(!baseline)assert(Number.isSafeInteger(result.wasmLinearBytes)&&result.wasmLinearBytes>0,'Missing Worker WASM linear memory');
  assert(Number.isFinite(ready)&&Number.isFinite(compiled),'Missing actual worker stages');
  const outputBytes=result.bytes.byteLength;assert(outputBytes>0,'Empty PDF');
  const task=pdf.getDocument({data:result.bytes,isEvalSupported:false,enableXfa:false});
  try{
   const loaded=await task.promise;
   const output=(await (await loaded.getPage(1)).getTextContent()).items.map(i=>i.str).join('').replace(/\s/g,'');
   assert(output.includes(marker),'Own text missing');
   for(const other of ['COLDALPHA','WARMBRAVO','AFTERCHARLIE'])if(other!==marker)assert(!output.includes(other),'Cross-job source bleed');
  }finally{await task.destroy()}
  return {compile_ready_ms:ready-t,wasm_compile_ms:compiled-ready,compile_plus_structure_ms:total,wasm_linear_capacity_bytes:result.wasmLinearBytes??null,output_bytes:outputBytes,reused:events.includes('PDF_WORKER_REUSE')};
 }
 const cold=await run('COLDALPHA'),warm=await run('WARMBRAVO');
 assert(!cold.reused,'First request unexpectedly reused a Worker');
 if(baseline||pages!==1)return {pages,cold,warm_attempt:warm,lifecycle};
 assert(warm.reused&&lifecycle.created===1,'Persistent worker reuse not observed');
 const abort=new AbortController();let cancelled;
 try{await renderPdf({text:'Never publish this task',name:'cancel.pdf',format:'typst',guard(){},maxBytes:2*1024*1024,level:'L0',signal:abort.signal,
    progress:(phase,done)=>{if(phase==='TYPST_COMPILE'&&done===2)abort.abort()}})}catch(e){cancelled=e.artifactCode}
 assert(cancelled==='ARTIFACT_CANCELLED'&&lifecycle.terminated===1,'Active cancellation failed to terminate reused worker');
 const after=await run('AFTERCHARLIE');
 assert(!after.reused&&lifecycle.created===2,'Recovery did not create a clean worker');
 return {pages,cold,warm,after_cancel:after,cancelled,lifecycle};
}'''

class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_): pass

def main():
    handler=functools.partial(Handler,directory=str(ROOT))
    with http.server.ThreadingHTTPServer(('127.0.0.1',0),handler) as server,sync_playwright() as p:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
        for pages in map(int,os.environ.get('PDF_BENCH_PAGES','1').split(',')):
            assert 1<=pages<=500,'Fixture size outside tested range'
            page=browser.new_page()
            page.route('**/pdf-benchmark.html',lambda route: route.fulfill(body='<title>PDF benchmark</title>',content_type='text/html'))
            page.goto(f'http://127.0.0.1:{server.server_port}/pdf-benchmark.html')
            session=page.context.new_cdp_session(page)
            session.send('Performance.enable')
            def heap():
                return next((int(m['value']) for m in session.send('Performance.getMetrics')['metrics'] if m['name']=='JSHeapUsedSize'),None)
            before=heap()
            result=page.evaluate(RUN,{'pages':pages,'baseline':os.environ.get('PDF_BENCH_BASELINE')=='1'})
            result.update(browser=browser.version,page_thread_js_heap_before_bytes=before,page_thread_js_heap_after_bytes=heap(),
                          memory_scope='WASM linear capacity observed at job end, not live allocated bytes, Worker JS heap, overall RSS or process peak')
            print(json.dumps(result),flush=True)
            page.close()
        browser.close()

if __name__=='__main__': main()
