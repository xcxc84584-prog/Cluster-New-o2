"""Chromium regression for bursty provider text and viewport stability.

The OAuth/browser workspace is real; the provider is a controlled ReadableStream
so that the test can scroll before allowing a sequence of further SSE bursts.
"""
import os
from pathlib import Path
import subprocess
from time import perf_counter
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = r"""(() => {
 const perf={release:false,deltas:0,writes:0,packets:0};
 window.streamFixture=perf;
 const originalFetch=window.fetch.bind(window);
 const put=IDBObjectStore.prototype.put;
 IDBObjectStore.prototype.put=function(...args){
  if(this.name==='rooms') window.top.streamFixture.writes++;
  return put.apply(this,args);
 };
 window.fetch=(input,init)=>{
  if(typeof input!=='string'||!input.endsWith('/api/v1/chat'))return originalFetch(input,init);
  const body=JSON.parse(init.body);
  if(body.op!=='stream')return Promise.resolve(Response.json({output:{used:0,limit:100000,modelId:'fixture-stream'}}));
  if(perf.quotaMode){
   (perf.quotaTasks||=[]).push({task:body.taskId,room:body.roomId,history:body.messages});
   if(perf.quotaMode==='reject'){perf.quotaMode='retry';return Promise.resolve(Response.json({error:{code:'DAILY_QUOTA_EXCEEDED'}},{status:429}));}
   if(perf.quotaMode==='retry'){
    const event=JSON.stringify({choices:[{delta:{content:'Retry succeeded'},finish_reason:'stop'}]});
    return Promise.resolve(new Response('data: '+event+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}}));
   }
  }
  if(perf.noDeltaHold){
   perf.started=(perf.started||0)+1;
   return Promise.resolve(new Response(new ReadableStream({
    start(out){init.signal.addEventListener('abort',()=>{try{out.error(init.signal.reason)}catch{}},{once:true});}
   }),{headers:{'Content-Type':'text/event-stream'}}));
  }
  const enc=new TextEncoder();
  let timer;
  const stream=new ReadableStream({
   start(out){
    const event=chunk=>'data: '+JSON.stringify(chunk)+'\n\n';
    const delta=content=>event({choices:[{delta:{content}}]});
    out.enqueue(enc.encode(delta(perf.header||'# Streaming fixture\n\n')));
    const finish=()=>{clearInterval(timer);out.close()};
    init.signal.addEventListener('abort',()=>{clearInterval(timer);try{out.error(init.signal.reason)}catch{}},{once:true});
    timer=setInterval(()=>{
     if(!perf.release)return;
     let packet='';
     for(let n=0;n<12&&perf.deltas<360;n++){
      ++perf.deltas;
      packet+=delta('row-'+perf.deltas+' alpha beta gamma delta epsilon. '+(perf.deltas%8===0?'\n\n':''));
     }
     if(perf.deltas>=360){
      packet+=delta('\n\nCompleted tail: $x^2$.');
      packet+=event({choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:33,completion_tokens:44}});
      packet+='data: [DONE]\n\n';
     }
     out.enqueue(enc.encode(packet));perf.packets++;
     if(perf.deltas>=360)finish();
    },22);
   },
   cancel(){clearInterval(timer)}
  });
  return Promise.resolve(new Response(stream,{headers:{'content-type':'text/event-stream'}}));
 };
})();"""


def main():
    with TemporaryDirectory() as temp, sync_playwright() as p:
        key, cert = [str(Path(temp)/x) for x in ('key.pem','cert.pem')]
        subprocess.run(['openssl','req','-newkey','rsa:2048','-nodes','-x509','-days','1',
                        '-subj','/CN=127.0.0.1','-keyout',key,'-out',cert],check=True,capture_output=True)
        server = subprocess.Popen(['node',str(ROOT/'tests/fixtures/oauth-ui.mjs'),key,cert],
                                  stdout=subprocess.PIPE,text=True)
        try:
            origin = server.stdout.readline().strip()
            browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            context = browser.new_context(ignore_https_errors=True,viewport={'width':375,'height':720},
                                          is_mobile=True,has_touch=True)
            context.add_init_script(FIXTURE)
            page = context.new_page()
            errors = []
            page.on('pageerror',lambda e:errors.append(str(e)))
            page.goto(origin+'/signin')
            page.get_by_role('link',name='Google 登入').click()
            page.wait_for_url(origin+'/cloud/workspace')
            page.locator('#explorerToggle').click();page.locator('#chatNav').click(); page.locator('#explorerToggle').click()
            f = page.frame_locator('#chatFrame')
            expect(f.locator('body')).to_have_attribute('data-ready','true')
            # Exercise actual browser IndexedDB persistence and OPFS publication, not a native picker.
            stage = """async (step) => {
              const {transfer}=await import('/assets/stream/session.mjs');
              const {digest,encode}=await import('/assets/stream/core.mjs');
              const root=await navigator.storage.getDirectory();
              const file=async()=>root.getFileHandle('stream.md',{create:true});
              const source=new TextEncoder().encode('Markdown 測試'.repeat(111000));
              const ctx={file,scope:['fixture','stream.md'],verify:async()=>{},progress:()=>{},markMutation:()=>{}};
              if(step==='write'){
                const {session,chunkBytes}=await transfer('open',{size:source.length,sha256:digest(source),'if-version':digest('')},ctx);
                sessionStorage.setItem('streamId',session);
                const receipts=[];
                for(let index=0,offset=0;offset<source.length;index++,offset+=chunkBytes){
                  const bytes=source.subarray(offset,offset+chunkBytes);
                  const ack=await transfer('write',{session,index,offset,sha256:digest(bytes),data:encode(bytes)},ctx);
                  receipts.push(ack.ack);
                }
                return {bytes:source.length,receipts};
              }
              const session=sessionStorage.getItem('streamId');
              const args={session,'idempotency-key':'op'};
              try{await transfer('status',args,{...ctx,scope:['other']});return 'scope leak'}catch(e){if(e.code!=='STREAM_SESSION_NOT_FOUND')throw e}
              await transfer('resume',args,ctx);
              await transfer('commit',args,ctx);
              await transfer('commit',args,ctx);
              await transfer('close',args,ctx);
              const result=await (await file()).getFile();
              return {bytes:result.size,identical:digest(new Uint8Array(await result.arrayBuffer()))===digest(source)};
            }"""
            started=perf_counter()
            written=page.evaluate(stage,'write')
            assert written['receipts']==['DURABLE','DURABLE']
            assert written['bytes']==len('Markdown 測試'.encode())*111000
            stream_id=page.evaluate("sessionStorage.getItem('streamId')")
            assert stream_id
            recovery = context.new_page()
            # /signin may redirect after a restored login. Seed the ID before
            # any page script, then recover from a stable same-origin document.
            recovery.add_init_script(f"sessionStorage.setItem('streamId', {stream_id!r})")
            recovery.goto(origin+'/__fixture/client-callback?stream-recovery=1')
            recovery.reload()
            assert recovery.evaluate(stage,'read') == {'bytes':written['bytes'],'identical':True}
            print(f"IDB → reload → OPFS: {written['bytes']} bytes; {perf_counter()-started:.3f}s")
            # Real OPFS temporary writer underneath the WPS mount adapter;
            # the permission adapter is controlled, not a native picker test.
            auto = recovery.evaluate("""async()=>{
              const {createWps}=await import('/assets/wps/index.mjs');
              const {parse}=await import('/assets/command-core/registry.mjs');
              const {digest,scan}=await import('/assets/stream/core.mjs');
              const origin=await navigator.storage.getDirectory();
              const path='large-autowrite.md';
              const original='a'.repeat(8*1024*1024+1);
              const file=await origin.getFileHandle(path,{create:true});
              const writer=await file.createWritable();await writer.write(original);await writer.close();
              const dir={kind:'directory',queryPermission:async()=> 'granted',
                getFileHandle:(...args)=>origin.getFileHandle(...args)};
              const wps=createWps({permissions:{get:async()=>({R:'A',W:'A'})},
                mounts:{capability:async()=>({handle:dir,kind:'directory',revision:1})}});
              const op=parse('md file append --resource root --path '+path+' --data tail --if-version '+digest(original),8,{internal:true});
              let cancel=false,mutations=0,chunkCount=0;
              const ctx={settings:{limitMiB:8},guard:()=>{if(cancel)throw new DOMException('fixture','AbortError')},
                markMutation:()=>mutations++};
              let code=null;
              try{await wps.execute(op,{...ctx,progress:phase=>{if(phase==='REASSEMBLING')cancel=true}})}
              catch(e){code=e.code}
              cancel=false;
              const intact=await scan(await file.getFile(),{verify:async()=>{}})===digest(original);
              const t=performance.now();
              const result=await wps.execute(op,{...ctx,progress:phase=>{if(phase==='REASSEMBLING')chunkCount++}});
              const ms=performance.now()-t;
              const identical=await scan(await file.getFile(),{verify:async()=>{}})===digest(original+'tail');
              await origin.removeEntry(path);
              return {code,intact,mode:result.mode,bytes:result.totalBytes,mutations,chunkCount,identical,ms};
            }""")
            assert auto['code']=='CANCELLED' and auto['intact']
            assert auto['mode']=='STREAM' and auto['bytes']==8*1024*1024+5
            assert auto['mutations']==1 and auto['chunkCount']==9 and auto['identical']
            print(f"Mounted Markdown auto append via OPFS: {auto['bytes']} bytes, {auto['chunkCount']} chunks; {auto['ms']:.1f}ms")
            journal = """async step=>{
              const {createWps}=await import('/assets/wps/index.mjs');
              const {parse}=await import('/assets/command-core/registry.mjs');
              const {digest,scan}=await import('/assets/stream/core.mjs');
              const root=await navigator.storage.getDirectory(),path='journal-resume.md';
              const original='m'.repeat(8*1024*1024+1);
              const handle=await root.getFileHandle(path,{create:step==='stage'});
              if(step==='stage'){const w=await handle.createWritable();await w.write(original);await w.close();}
              const dir={kind:'directory',queryPermission:async()=> 'granted',getFileHandle:(...a)=>root.getFileHandle(...a)};
              const wps=createWps({permissions:{get:async()=>({R:'A',W:'A'})},
                mounts:{capability:async()=>({handle:dir,kind:'directory',revision:1})}});
              const spec=parse('md file append --resource root --path '+path+' --data tail --if-version '+digest(original),8,{internal:true});
              const chunks=[],put=IDBObjectStore.prototype.put;
              IDBObjectStore.prototype.put=function(value,key){
                if(typeof key==='string'&&/^md-[a-f0-9]+[/][0-9]+$/.test(key))chunks.push(Number(key.split('/').at(-1)));
                return put.call(this,value,key);
              };
              let interrupt=false,mutations=0,code=null,first=null,replay=null;
              const ctx={actorId:'browser-journal-fixture',settings:{limitMiB:8},
                guard:()=>{if(interrupt)throw new DOMException('simulated tab loss','AbortError')},
                markMutation:()=>mutations++,progress:phase=>{if(step==='stage'&&phase==='TRANSFERRING')interrupt=true}};
              try{
                try{first=await wps.execute(spec,ctx)}catch(e){code=e.code;}
                if(step==='resume')replay=await wps.execute(spec,ctx);
                const textHash=await scan(await handle.getFile(),{verify:async()=>{}});
                return {chunks,mutations,code,first,replay,
                        identical:textHash===digest(step==='stage'?original:original+'tail')};
              }finally{IDBObjectStore.prototype.put=put;}
            }"""
            interrupted=recovery.evaluate(journal,'stage')
            assert interrupted['code']=='CANCELLED' and interrupted['chunks']==[0], interrupted
            assert interrupted['mutations']==0 and interrupted['identical']
            recovery.reload()
            resumed=recovery.evaluate(journal,'resume')
            assert resumed['code'] is None and resumed['chunks']==list(range(1,9))
            assert resumed['first']['written'] and resumed['replay']['replayed']
            assert resumed['mutations']==1 and resumed['identical']
            print('Automatic Markdown reload: reused first durable chunk, persisted 8 missing, published once')
            recovery.close()
            f.locator('#msg').fill('# Earlier message\n\n'+'\n\n'.join(
                f'Paragraph {i}. This is intentional scrolling space.' for i in range(55)))
            f.locator('#send').tap()
            answer = f.locator('.msgrow:not(.self) .markdown')
            expect(answer).to_contain_text('# Streaming fixture')
            workspace = f.locator('#workspace')
            workspace.evaluate("""w=>{
              const user=w.querySelector('.self');
              const response=w.querySelector('.msgrow:not(.self)');
              w.scrollTop=52;
              window.bench={user,response,top:w.scrollTop,removed:0,paint:0};
              window.benchObserver=new MutationObserver(list=>{
                for(const r of list){
                  if(r.type==='characterData'&&response.contains(r.target))window.bench.paint++;
                  if(Array.from(r.removedNodes).some(n=>n===user||n===response))window.bench.removed++;
                }
              });
              window.benchObserver.observe(w,{subtree:true,childList:true,characterData:true});
            }""")
            assert workspace.evaluate('w=>w.scrollHeight-w.clientHeight-w.scrollTop > 300')
            page.evaluate('()=>{streamFixture.release=true}')
            expect(answer.locator('h1')).to_have_text('Streaming fixture',timeout=15000)
            expect(answer.locator('math')).to_have_count(1)
            expect(answer).to_contain_text('row-360')
            expect(f.locator('#send')).to_have_attribute('aria-label','送出')
            data = workspace.evaluate("""w=>({
              sameUser:w.querySelector('.self')===bench.user,
              sameAnswer:w.querySelector('.msgrow:not(.self)')===bench.response,
              top:w.scrollTop,before:bench.top,removed:bench.removed,paint:bench.paint,
              ...top.streamFixture
            })""")
            assert data['sameUser'] and data['sameAnswer'] and not data['removed'],data
            assert abs(data['before']-data['top'])<=2,data
            assert data['deltas']==360 and 0<data['paint']<=data['packets']+3,data
            assert data['writes']<18,data
            page.reload()
            expect(f.locator('body')).to_have_attribute('data-ready','true')
            expect(f.locator('.msgrow:not(.self) h1')).to_have_text('Streaming fixture')
            expect(f.locator('.msgrow:not(.self) .markdown')).to_contain_text('Completed tail:')
            # An orderly stop finalizes the already displayed Markdown locally.
            page.evaluate("()=>{streamFixture.header='# Partial kept';}")
            f.locator('#msg').fill('Request to stop')
            f.locator('#send').tap()
            partial=f.locator('.msgrow:not(.self) .markdown').last
            expect(partial).to_contain_text('# Partial kept')
            expect(f.locator('#send')).to_have_attribute('aria-label','停止')
            writes=page.evaluate('()=>streamFixture.writes')
            f.locator('#send').tap()
            expect(partial.locator('h1')).to_have_text('Partial kept')
            expect(f.locator('#notice')).to_contain_text('生成已停止')
            page.wait_for_function('(count)=>streamFixture.writes>=count+2',arg=writes)
            page.reload()
            expect(f.locator('body')).to_have_attribute('data-ready','true')
            expect(f.locator('.msgrow:not(.self) h1').last).to_have_text('Partial kept')
            page.evaluate("()=>{streamFixture.quotaMode='reject'}")
            prompt = 'Task stopped by quota'
            f.locator('#msg').fill(prompt)
            f.locator('#send').tap()
            expect(f.locator('#notice')).to_have_text('剩餘Token額度不足以完成任務')
            quota_copy = {
                'en':'Not enough tokens left to complete the task.',
                'fr':'Solde de jetons insuffisant pour terminer la tâche.',
                'ja':'タスクを完了するための残りトークンが不足しています。',
                'es':'No quedan suficientes tokens para completar la tarea.',
                'hi':'कार्य पूरा करने के लिए पर्याप्त टोकन शेष नहीं हैं।',
                'zh':'剩餘Token額度不足以完成任務',
            }
            for language, message in quota_copy.items():
                f.locator('body').evaluate('''(body,lang)=>{
                  const win=body.ownerDocument.defaultView,root=body.ownerDocument.documentElement;
                  const vars=Object.fromEntries(['bg','fg','panel','hover','selected','control-border']
                    .map(k=>[k,root.style.getPropertyValue('--'+k)]));
                  win.clusterChatTheme(lang,vars);
                }''',language)
                expect(f.locator('#notice')).to_have_text(message)
                expect(f.locator('#notice')).not_to_contain_text('DAILY_QUOTA_EXCEEDED')
            expect(f.locator('#send')).to_have_attribute('aria-label','送出')
            f.locator('#msg').fill('Short retry in same room')
            f.locator('#send').tap()
            expect(f.locator('.msgrow:not(.self) .markdown').last).to_have_text('Retry succeeded')
            expect(f.locator('#notice')).to_be_empty()
            expect(f.locator('#workspace')).to_contain_text(prompt)
            first, second = page.evaluate('()=>streamFixture.quotaTasks')
            assert first['room'] == second['room'] and first['task'] != second['task']
            assert not any(prompt in m['content'] for m in second['history'])
            print('Mobile Chromium: quota warning, retained history, fresh task and successful resend')
            # A rejected request or an explicit stop before the first text
            # delta has no assistant row. Its activity belongs to its user
            # prompt, not the transcript tail. Exercise repeated stops, then
            # the next completed answer and an actual IndexedDB reload.
            def assert_run_order(root):
                return root.evaluate("""w=>{
                  const rows=[...w.children],find=text=>rows.find(e=>e.classList.contains('self')&&e.querySelector('.markdown')?.textContent===text);
                  const stops=['Task stopped by quota','Early stop 1','Early stop 2'];
                  for(const text of stops){const user=find(text),run=user?.nextElementSibling;
                    if(!run?.classList.contains('runlog')||!run.querySelector('.runhead').textContent.includes('已停止'))return false;
                    if(!run.nextElementSibling?.classList.contains('self'))return false;
                  }
                  const last=find('After interrupted tasks'),run=last?.nextElementSibling;
                  return !!run?.classList.contains('runlog')&&run.querySelector('.runhead').textContent.includes('已完成')&&
                    run.nextElementSibling===w.lastElementChild&&w.lastElementChild.classList.contains('msgrow')&&
                    w.lastElementChild.querySelector('.markdown')?.textContent==='Retry succeeded';
                }""")
            page.evaluate("Object.assign(streamFixture,{quotaMode:'',noDeltaHold:true,started:0})")
            for n in (1,2):
                f.locator('#msg').fill('Early stop '+str(n))
                f.locator('#send').tap()
                page.wait_for_function('n=>streamFixture.started===n',arg=n)
                expect(f.locator('#send')).to_have_attribute('aria-label','停止')
                f.locator('#send').tap()
                expect(f.locator('#notice')).to_contain_text('生成已停止')
                expect(f.locator('#send')).to_have_attribute('aria-label','送出')
            page.evaluate("Object.assign(streamFixture,{noDeltaHold:false,quotaMode:'retry'})")
            f.locator('#msg').fill('After interrupted tasks')
            f.locator('#send').tap()
            expect(f.locator('.msgrow:not(.self) .markdown').last).to_have_text('Retry succeeded')
            expect(f.locator('#send')).to_have_attribute('aria-label','送出')
            expect(f.locator('.runlog').last.locator('.runhead')).to_contain_text('已完成')
            assert assert_run_order(workspace),workspace.evaluate("w=>[...w.children].map(e=>[e.className,e.textContent.slice(0,80)])")
            page.reload()
            expect(f.locator('body')).to_have_attribute('data-ready','true')
            assert assert_run_order(workspace),workspace.evaluate("w=>[...w.children].map(e=>[e.className,e.textContent.slice(0,80)])")
            print('Early interruptions: three stopped activities anchored in sequence, including reload')

            # Real virtual transcript: unmount the active assistant row while
            # the controlled provider continues; return after completion.
            page.evaluate(r"""async()=>{
              const actor=(await (await fetch('/api/v1/auth/session',{method:'POST'})).json()).output;
              const {openChatStore}=await import('/assets/chat/storage.mjs');
              const s=await openChatStore(JSON.stringify([actor.kind||'google',actor.id]));
              const id='virtual-stream-fixture',time=new Date().toISOString();
              try{
                await s.claim(id,{create:true});
                await s.save({id,time,customName:'Virtual stream fixture',bound:{model:'web'},
                 messages:Array.from({length:65},(_,i)=>({role:'user',text:'History '+i+(i%7===0?'\n'+('Long variable row. '.repeat(40)):''),time,files:[],favorite:false,...([1,45,64].includes(i)?{modelTaskId:'interrupted-'+i}:{})})),
                 archivedRuns:[1,45,64,999].map(i=>({id:'interrupted-'+i,chat:id,state:2,tokens:null,rows:[]})),
                 pending:[],favoriteFiles:[],draft:''},{keepActive:true});
              }finally{s.close();}
            }""")
            page.locator('#workspaceHistory').click()
            f.locator('.history-row[data-room="virtual-stream-fixture"]').click()
            expect(f.locator('.msgrow')).to_have_count(20)
            expect(f.locator('.runlog[data-run-id="interrupted-45"]')).to_have_count(1)
            expect(f.locator('.runlog[data-run-id="interrupted-64"]')).to_have_count(1)
            expect(f.locator('.runlog[data-run-id="interrupted-1"]')).to_have_count(0)
            expect(f.locator('.runlog[data-run-id="interrupted-999"]')).to_have_count(0)
            workspace.evaluate('w=>w.scrollTop=0')
            expect(f.locator('.msgrow')).to_have_count(40)
            workspace.evaluate('w=>w.scrollTop=0')
            expect(workspace).to_have_attribute('data-virtual','')
            # The third batch has 60 of 65 messages. Load the final five
            # before asserting the first prompt's activity is mounted.
            older=f.locator('.older-messages:not(.newer-messages)')
            workspace.evaluate("w=>{const b=w.querySelector('.older-messages:not(.newer-messages)');if(b&&!b.disabled)b.click()}")
            expect(older).to_have_count(0)
            workspace.evaluate('w=>w.scrollTop=0')
            expect(f.locator('.msgrow').first).to_contain_text('History 0')
            expect(f.locator('.runlog[data-run-id="interrupted-1"]')).to_have_count(1)
            expect(f.locator('.runlog[data-run-id="interrupted-64"]')).to_have_count(0)
            assert workspace.evaluate('''w=>[...w.querySelectorAll('.runlog')].every(r=>r.dataset.anchorSide==='after'&&r.previousElementSibling?.classList.contains('self')&&r.previousElementSibling.textContent.includes('History '+r.dataset.runId.split('-').at(-1)))''')
            workspace.evaluate('w=>w.scrollTop=w.scrollHeight')
            expect(f.locator('.msgrow').last).to_contain_text('History 64')
            expect(f.locator('.runlog[data-run-id="interrupted-64"]')).to_have_count(1)
            expect(f.locator('.runlog[data-run-id="interrupted-1"]')).to_have_count(0)
            expect(f.locator('.runlog[data-run-id="interrupted-999"]')).to_have_count(0)
            page.evaluate(r"Object.assign(streamFixture,{quotaMode:'',header:'# Virtual continuation\n\n',deltas:0,release:false})")
            f.locator('#msg').fill('Continue while offscreen')
            f.locator('#send').tap()
            expect(f.locator('.msgrow:not(.self) .markdown')).to_contain_text('Virtual continuation')
            workspace.evaluate('w=>w.scrollTop=0')
            expect(f.locator('.msgrow:not(.self)')).to_have_count(0)
            assert 20<=f.locator('.msgrow').count()<=40
            page.evaluate('streamFixture.release=true')
            expect(f.locator('body')).to_have_attribute('data-local-task-state','FINISHED',timeout=20000)
            workspace.evaluate('w=>w.scrollTop=w.scrollHeight')
            expect(f.locator('.msgrow:not(.self) h1')).to_have_text('Virtual continuation')
            expect(f.locator('.msgrow:not(.self) .markdown')).to_contain_text('row-360')
            expect(f.locator('.msgrow:not(.self) math')).to_have_count(1)
            assert 20<=f.locator('.msgrow').count()<=40
            assert not errors,errors
            print(f"{data['deltas']} deltas, {data['paint']} text paints, {data['writes']} room writes, scroll preserved")
            browser.close()
        finally:
            server.terminate();server.wait()


if __name__=='__main__':
    main()
