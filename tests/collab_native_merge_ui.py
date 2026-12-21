"""Actual Chromium OPFS native writable streams, IndexedDB and Web Locks.
Uses an isolated browser origin; never reads host mounts or real accounts.
"""
import functools
import http.server
import os
from pathlib import Path
import threading
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]/"backend/dist"
INIT = """async actor=>{
 const {createWps}=await import('/assets/wps/index.mjs');
 const {createCommandCore}=await import('/assets/command-core/index.mjs');
 const {digest}=await import('/assets/stream/core.mjs');
 window.sha=digest;
 const root=await navigator.storage.getDirectory();
 // OPFS has implicit access. This fixture uses a trusted mount facade only for
 // the permission query; actual file identity/read/write are browser-native.
 const mount={queryPermission:async()=> 'granted',getFileHandle:(...args)=>root.getFileHandle(...args),removeEntry:(...args)=>root.removeEntry(...args),isSameEntry:async other=>other===mount};
 window.handle=await root.getFileHandle('merge.md',{create:true});
 window.core=createCommandCore({actorId:actor,storage:localStorage,
  engine:createWps({permissions:{get:async()=>({R:'A',W:'A',X:'A',D:'A'})},
   mounts:{capability:async()=>({handle:mount,kind:'directory',revision:1})}}),
  approve:async()=> 'once',audit:()=>true,collabApi:async()=>({runtimeEnabled:true})});
 window.run=cmd=>core.execute('wps collab merge '+cmd,{owner:true});
 window.remote=(sid,cmd)=>core.execute('wps collab remote-'+cmd,{agentSession:sid,remoteTask:crypto.randomUUID(),remoteBudgetMs:60000,verifyRemote:async()=>true});
 window.remoteFile=async()=>{try{return await (await root.getFileHandle('remote.md')).getFile().then(f=>f.text())}catch(e){if(e.name==='NotFoundError')return null;throw e}};

 window.scope=' --resource fixture --path merge.md';
 window.read=async()=> (await handle.getFile()).text();
 window.put=async text=>{const w=await handle.createWritable();await w.write(text);await w.close()};
}"""

def main():
    handler=functools.partial(http.server.SimpleHTTPRequestHandler,directory=str(ROOT))
    with http.server.ThreadingHTTPServer(('127.0.0.1',0),handler) as server,sync_playwright() as p:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'),args=['--no-sandbox'])
        page=browser.new_page()
        page.route('**/merge-fixture.html',lambda route:route.fulfill(body='<!doctype html><title>Native merge</title>',content_type='text/html'))
        page.goto(f'http://127.0.0.1:{server.server_port}/merge-fixture.html')
        page.evaluate(INIT,'owner')
        plan=page.evaluate("""async()=>{
          await put('A\\nb\\nc\\n');
          const base='a\\nb\\nc\\n',proposal='a\\nb\\nC\\n';
          const r=await run('prepare'+scope+' --base "'+base+'" --base-sha256 '+sha(base)+' --data "'+proposal+'"');
          if(r.status!=='SUCCESS'||await read()!=='A\\nb\\nc\\n')throw Error(JSON.stringify(r));
          return r.result;
        }""")
        page.reload()
        page.evaluate(INIT,'other')
        denied=page.evaluate("(p)=>run('status'+scope+' --session '+p.session)",plan)
        assert denied['error']=='STREAM_SESSION_NOT_FOUND',denied
        page.reload()
        page.evaluate(INIT,'owner')
        verified=page.evaluate("""async p=>{
          const cmd='commit'+scope+' --session '+p.session+' --if-version '+p.base+' --sha256 '+p.sha256+' --idempotency-key browser-fixture';
          const first=await run(cmd);
          if(first.status!=='SUCCESS'||await read()!=='A\\nb\\nC\\n')throw Error(JSON.stringify(first));
          const second=await run(cmd);
          if(second.result?.state!=='COMMITTED')throw Error(JSON.stringify(second));
          const recovery=await run('reconcile'+scope+' --session '+p.session);
          return recovery.result?.verified===true;
        }""",plan)
        assert verified
        staged=page.evaluate('''async()=>{
          const sid=crypto.randomUUID(),scope=' --resource fixture --path remote.md',text='remote staged bytes',hash=sha(text);
          const opened=await remote(sid,'create open'+scope+' --size '+text.length+' --sha256 '+hash);
          if(opened.status!=='SUCCESS')throw Error(JSON.stringify(opened));
          const session=opened.result.session;
          const write=await remote(sid,'create write'+scope+' --session '+session+' --index 0 --offset 0 --sha256 '+hash+' --data '+btoa(text));
          if(write.status!=='SUCCESS'||await remoteFile()!==null)throw Error(JSON.stringify(write));
          return {sid,session,hash,text};
        }''')
        page.reload()
        page.evaluate(INIT,'owner')
        result=page.evaluate('''async p=>{
          const scope=' --resource fixture --path remote.md';
          const denied=await remote(crypto.randomUUID(),'create status'+scope+' --session '+p.session);
          if(denied.error!=='STREAM_SESSION_NOT_FOUND')throw Error(JSON.stringify(denied));
          const cmd='create commit'+scope+' --session '+p.session+' --sha256 '+p.hash+' --idempotency-key fixture-create';
          const published=await remote(p.sid,cmd);
          if(published.result?.state!=='COMMITTED'||await remoteFile()!==p.text)throw Error(JSON.stringify(published));
          const opened=await remote(p.sid,'delete open'+scope+' --if-version '+p.hash);
          if(opened.status!=='SUCCESS'||await remoteFile()!==p.text)throw Error(JSON.stringify(opened));
          const remove='delete commit'+scope+' --session '+opened.result.session+' --if-version '+p.hash+' --idempotency-key fixture-delete';
          const deleted=await remote(p.sid,remove);
          if(deleted.result?.state!=='COMMITTED'||await remoteFile()!==null)throw Error(JSON.stringify(deleted));
          return (await remote(p.sid,'delete reconcile'+scope+' --session '+opened.result.session)).result?.verified;
        }''',staged)
        assert result
        browser.close()

if __name__=='__main__':
    main()
