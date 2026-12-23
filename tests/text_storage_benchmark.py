"""Local encrypted IndexedDB Artifact CLI benchmark (not a cloud/device test).
Run after scripts/build.py; optional CHROMIUM_EXECUTABLE.
Report nearest-rank percentiles, ciphertext I/O and JS heap observations.
Five samples are descriptive only; p95/p99 equal the max at this sample count.
"""
import functools
import http.server
import json
import os
from pathlib import Path
import threading
from playwright.sync_api import sync_playwright

ROOT=Path(os.environ.get('O2_TEST_DIST',str(Path(__file__).resolve().parents[1]/'backend/dist')))
SAMPLES=5
SIZES=(1024,65536,1048576,4194304,8388608,16777216)

def main():
    handler=functools.partial(http.server.SimpleHTTPRequestHandler,directory=str(ROOT))
    with http.server.ThreadingHTTPServer(('127.0.0.1',0),handler) as server,sync_playwright() as p:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'),args=['--enable-precise-memory-info'])
        page=browser.new_page()
        page.route('**/text-bench.html',lambda route:route.fulfill(body='<!doctype html><title>Text storage benchmark</title>',content_type='text/html'))
        page.goto(f'http://127.0.0.1:{server.server_port}/text-bench.html')
        page.evaluate("""async()=>{
          const {openChatStore}=await import('/assets/chat/storage.mjs');
          window.store=await openChatStore('text-benchmark');
          window.cliModule=await import('/assets/artifact/cli.mjs');
          window.reset=()=>({docReads:0,docWrites:0,chunkReads:0,chunkWrites:0,cipherReadBytes:0,cipherWriteBytes:0});
          window.io=reset();
          const artifact=(name,key)=>name==='artifactDocuments'||name==='artifactTextChunks'||name==='actors'&&typeof key==='string'&&key.startsWith('["artifact.v1",');
          const get=IDBObjectStore.prototype.get,put=IDBObjectStore.prototype.put;
          IDBObjectStore.prototype.get=function(...args){
            const r=get.apply(this,args);if(this.name==='artifactDocuments')io.docReads++;if(this.name==='artifactTextChunks')io.chunkReads++;
            if(artifact(this.name,args[0]))r.addEventListener('success',()=>{io.cipherReadBytes+=r.result?.data?.byteLength??0});return r
          };
          IDBObjectStore.prototype.put=function(...args){
            if(this.name==='artifactDocuments')io.docWrites++;if(this.name==='artifactTextChunks')io.chunkWrites++;
            if(artifact(this.name,args[1]))io.cipherWriteBytes+=args[0]?.data?.byteLength??0;return put.apply(this,args)
          };
          window.measure=async fn=>{io=reset();const start=performance.now(),heapBefore=performance.memory?.usedJSHeapSize??null;
            const result=await fn();const elapsed=performance.now()-start,heapAfter=performance.memory?.usedJSHeapSize??null;
            if(result.status!=='SUCCESS')throw Error(JSON.stringify(result).slice(0,500));
            return {result,ms:elapsed,io:{...io},heapBefore,heapAfter}
          };
          window.summary=rows=>{const times=rows.map(r=>r.ms).sort((a,b)=>a-b),p=q=>times[Math.ceil(times.length*q)-1];
            return {samples:rows.length,p50_ms:p(.5),p95_ms:p(.95),p99_ms:p(.99),max_document_reads:Math.max(...rows.map(r=>r.io.docReads)),
             max_chunk_reads:Math.max(...rows.map(r=>r.io.chunkReads)),max_chunk_writes:Math.max(...rows.map(r=>r.io.chunkWrites)),
             max_cipher_read_bytes:Math.max(...rows.map(r=>r.io.cipherReadBytes)),max_cipher_write_bytes:Math.max(...rows.map(r=>r.io.cipherWriteBytes)),
             observed_js_heap_bytes:Math.max(...rows.flatMap(r=>[r.heapBefore??0,r.heapAfter??0]))}
          }
        }""")
        results=[]
        for size in SIZES:
            row=page.evaluate("""async ({size,samples})=>{
              const room='size-'+size;await store.claim(room,{create:true,waitMs:3000});
              const cli=cliModule.createArtifactCli({actorId:'text-benchmark',roomId:room,store:store.artifactStore(room),authorize:async()=>true,audit:async()=>true});
              const run=(cmd,content)=>cli.run({source:'web',command:'artifact text '+cmd,content});
              const created=await run('create --name benchmark.txt');if(created.status!=='SUCCESS')throw Error(JSON.stringify(created));
              const id=created.artifact_id,blocks=[];
              for(let offset=0;offset<size;offset+=65536){
                const length=Math.min(65536,size-offset),prefix=(offset/65536).toString(16).padStart(8,'0')+':';
                blocks.push((prefix+'A'.repeat(length)).slice(0,length))
              }
              const baseline=blocks.join(''),writes=[],ranges=[],inspects=[];
              // Two full writes per size (different first byte), plus five bounded
              // reads/metadata calls. Avoid retaining full write payloads in results.
              for(let i=0;i<2;i++){
                const body=String(i)+baseline.slice(1),r=await measure(()=>run('write --id '+id+' --content-ref content_inline',body));
                if(r.result.size!==size)throw Error('size mismatch');writes.push({...r,result:null})
              }
              const offset=Math.floor(size/2),length=Math.min(4096,size-offset);
              for(let i=0;i<samples;i++){
                const r=await measure(()=>run('read-range --id '+id+' --offset '+offset+' --length '+length));
                if(r.result.content.length!==length||r.io.docReads!==1||r.io.chunkReads>2)throw Error('unbounded range '+JSON.stringify(r.io));
                ranges.push({...r,result:null});
                const meta=await measure(()=>run('inspect --id '+id));if(meta.io.chunkReads!==0)throw Error('inspect read content');inspects.push({...meta,result:null})
              }
              const result={size_bytes:size,write:summary(writes),range:summary(ranges),inspect:summary(inspects)};
              await store.remove([room]);return result
            }""",{"size":size,"samples":SAMPLES})
            results.append(row)
            print(json.dumps(row,ensure_ascii=False),flush=True)
        print(json.dumps({"environment":"local Chromium encrypted IndexedDB; synthetic ASCII corpus; no cloud traffic","sample_note":"write n=2, range/inspect n=5; nearest rank, not production tail latency; observed JS heap is not peak process memory","sizes":results,"not_measured":["CPU p95","whole process peak","hash CPU instrumentation","Neon","Cloudflare","physical mobile"]}),flush=True)
        browser.close()

if __name__=='__main__':
    main()
