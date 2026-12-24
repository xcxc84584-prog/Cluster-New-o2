"""Real Chromium + encrypted IndexedDB; provider responses are fixtures, not live."""
import base64
import hashlib
import json
import os
import re
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright, expect

ROOT=Path(__file__).resolve().parents[1]
FIRST='# Generated document\n\n| A | B |\n|---|---|\n| 1 | 2 |\n'
LAST='\n## Second section\n\nMath: $x^2$ and retained source.\n'
FULL=FIRST+LAST
TEXT_FIRST='A'*65534+'😀<script>window.textViewerExecuted=true</script>'
TEXT_LAST='\n native text attachment\n'
TEXT_FULL=TEXT_FIRST+TEXT_LAST

def main():
    with TemporaryDirectory() as tmp, sync_playwright() as p:
        paths=[str(Path(tmp)/name) for name in ('key.pem','cert.pem')]
        subprocess.run(['openssl','req','-newkey','rsa:2048','-nodes','-x509','-days','1',
                        '-subj','/CN=127.0.0.1','-keyout',paths[0],'-out',paths[1]],
                       check=True,capture_output=True)
        server=subprocess.Popen(['node',str(ROOT/'tests/fixtures/oauth-ui.mjs'),*paths],
                                stdout=subprocess.PIPE,text=True)
        try:
            origin=server.stdout.readline().strip()
            assert origin
            # The fixture uses a one-day self-signed certificate. Chromium's
            # dedicated module workers do not reliably inherit the context's
            # ignore_https_errors setting for their own module/fetch requests.
            # Trust ONLY the ephemeral fixture certificate SPKI at launch.
            pub=subprocess.check_output(['openssl','x509','-in',paths[1],'-pubkey','-noout'])
            der=subprocess.check_output(['openssl','pkey','-pubin','-outform','DER'],input=pub)
            spki=base64.b64encode(hashlib.sha256(der).digest()).decode()
            browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'),
                                      args=['--ignore-certificate-errors-spki-list='+spki])
            context=browser.new_context(ignore_https_errors=True,accept_downloads=True,
                viewport={'width': 375,'height': 790})
            page=context.new_page(); errors=[]; failures=[]; results=[]
            page.on('pageerror',lambda e:errors.append(str(e)))
            browser_diagnostics=[]
            page.on('console',lambda m:browser_diagnostics.append(m.text) if m.type in ('error','warning') else None)
            page.on('requestfailed',lambda r:browser_diagnostics.append(str(r.failure)+' '+r.url))
            page.on('response',lambda r:browser_diagnostics.append(str(r.status)+' '+r.url) if r.status>=400 else None)
            def model(route):
                try:
                    b=route.request.post_data_json
                    if b['op']!='stream':
                        route.fulfill(json={'output':{'used':0,'limit':100000}})
                        return
                    last_user=max(i for i,x in enumerate(b['messages']) if x['role']=='user')
                    text_mode='Generate a Text attachment.' in str(b['messages'][last_user]['content'])
                    vals=[json.loads(x['content']) for x in b['messages'][last_user+1:] if x['role']=='tool']
                    results[:]=vals
                    assert b['tools'] is True
                    assert all(x['status']=='SUCCESS' for x in vals), vals
                    ident=vals[0]['artifact_id'] if vals else None
                    cmds=[
                        ('artifact md create --name "Design Notes.md"',None),
                        (f'artifact md write --id {ident} --content-ref content_inline',FIRST),
                        (f'artifact md append --id {ident} --content-ref content_inline',LAST),
                        (f'artifact md validate --id {ident}',None),
                        (f'artifact md commit --id {ident}',None),
                        (f'artifact md export --id {ident} --target chat',None),
                    ]
                    if text_mode:
                        cmds=[
                            ('artifact text create --name native.html',None),
                            (f'artifact text write --id {ident} --content-ref content_inline',TEXT_FIRST),
                            (f'artifact text append --id {ident} --content-ref content_inline',TEXT_LAST),
                            (f'artifact text validate --id {ident}',None),
                            (f'artifact text commit --id {ident}',None),
                            (f'artifact text export --id {ident} --target chat',None),
                        ]
                    i=len(vals)
                    if i<len(cmds):
                        command,content=cmds[i]
                        delta={'tool_calls':[{'index':0,'id':f'artifact-{"text" if text_mode else "md"}-{i}','function':
                            {'name':'artifact_cli','arguments':json.dumps({'command':command,'content':content})}}]}
                        finish='tool_calls'
                    else:
                        delta={'content':'The Text file is attached.' if text_mode else 'The Markdown file is attached.'}
                        finish='stop'
                    data={'choices':[{'delta':delta,'finish_reason':finish}]}
                    route.fulfill(content_type='text/event-stream',body='data: '+json.dumps(data)+'\n\ndata: [DONE]\n\n')
                except Exception as e:
                    failures.append(repr(e))
                    route.fulfill(status=500,json={'error':{'code':'FIXTURE_FAILED'}})
            page.route('**/api/v1/chat',model)
            page.goto(origin+'/signin')
            page.get_by_role('link',name='Google 登入').click()
            page.wait_for_url(origin+'/cloud/workspace')
            page.locator('#explorerToggle').click(); page.locator('#chatNav').click(); page.locator('#explorerToggle').click()
            page.evaluate('()=>{const l=document.querySelector("#lang");l.value="1";l.dispatchEvent(new Event("change"))}')
            f=page.frame_locator('#chatFrame')
            expect(f.locator('body')).to_have_attribute('data-ready','true')
            # Reproduce a real permission initialization race: opening WPS starts
            # the shared module import; a Chat Artifact call arrives before that
            # import completes. Hold only the module response, not auth or policy.
            pending_module=[]
            page.route('**/assets/permission-host.mjs',lambda route:pending_module.append(route))
            page.evaluate("()=>{document.querySelector('#wpsNav').click();document.querySelector('#chatNav').click()}")
            for _ in range(100):
                if pending_module: break
                page.wait_for_timeout(20)
            assert len(pending_module)==1, 'permission import not observed'
            page.evaluate("""()=>{
              const w=document.querySelector('#chatFrame').contentWindow;
              window.artifactInitResult=null;
              window.artifactInitCall=w.clusterArtifactWeb({command:'artifact pdf template register-text --name Notes --text "# Study notes"'}).then(r=>(window.artifactInitResult=r));
            }""")
            page.wait_for_timeout(250)
            # The call must join the pending authority initializer, not fail
            # prematurely or bypass authorization.
            early=page.evaluate('window.artifactInitResult')
            pending_module[0].continue_()
            page.unroute('**/assets/permission-host.mjs')
            assert early is None, ('permission initialization returned prematurely',early)
            registered=page.evaluate('window.artifactInitCall')
            assert registered['status']=='SUCCESS', registered
            template_id=registered['template']['id']
            prompt=f.locator('body').evaluate("""(el,id)=>el.ownerDocument.defaultView.clusterArtifactWeb({command:'artifact pdf template use --template-id '+id})""",template_id)
            assert prompt['content']=='# Study notes'
            upload=f.locator('body').evaluate("""(el,id)=>{const w=el.ownerDocument.defaultView;return w.clusterArtifactWeb({command:'artifact pdf template register-upload --template-id '+id,uploads:[new w.File([new Uint8Array([1,2,3])],'example.bin')]})}""",template_id)
            assert upload['status']=='SUCCESS' and len(upload['template']['files'])==2, upload
            catalog=f.locator('body').evaluate("""el=>el.ownerDocument.defaultView.clusterArtifactWeb({command:'artifact pdf reference list'})""")
            assert catalog['status']=='SUCCESS' and len(catalog['references'])==5
            f.locator('#msg').fill('Generate a Markdown attachment.')
            f.locator('#send').click()
            card=f.locator('.msgrow:not(.self) .attachment-card')
            expect(card).to_contain_text('Design Notes.md',timeout=25000)
            expect(card.locator('.attachment-badge')).to_have_text('MD')
            # Commit can publish the attachment before export and the final model turn finish.
            # Wait for the final provider response to be rendered, not merely the card.
            expect(f.get_by_text('The Markdown file is attached.', exact=True)).to_be_visible(timeout=25000)
            assert len(results)==6, (results,failures)
            ident=results[0]['artifact_id']
            assert results[-1]['version']==1 and results[-1]['size']==len(FULL.encode())
            expect(card.get_by_role('button')).to_have_count(1)
            expect(card.get_by_role('button',name='Download')).to_have_count(0)
            card.locator('button.attachment-hit').click()
            viewer=f.locator('dialog.mdv:not(.pdfv)')
            expect(viewer).to_be_visible()
            with page.expect_download() as original:
                f.locator('#mdv-download').click()
            assert Path(original.value.path()).read_bytes()==FULL.encode()
            expect(page.locator('body')).to_have_attribute('data-chat-document','')
            frame_box=page.locator('#chatFrame').bounding_box()
            box=viewer.bounding_box()
            assert frame_box==box=={'x':0,'y':0,'width':375,'height':790},(frame_box,box)
            page.set_viewport_size({'width':1366,'height':768})
            page.wait_for_function("""()=>{
                const f=document.querySelector('#chatFrame');
                const v=f.contentDocument.querySelector('.mdv').getBoundingClientRect();
                return f.getBoundingClientRect().top===0&&v.x===0&&v.y===0&&v.width===innerWidth&&v.height===innerHeight;
            }""")
            page.set_viewport_size({'width':375,'height':790})
            expect(f.locator('#mdv-preview h1')).to_have_text('Generated document')
            expect(f.locator('#mdv-preview math')).to_have_count(1)
            f.locator('#mdv-toc').click()
            outline=f.locator('#mdv-outline')
            expect(outline).to_be_visible()
            outline.get_by_role('button',name='Second section',exact=True).click()
            expect(outline).to_be_visible()
            expect(outline.get_by_role('button',name='Second section',exact=True)).to_have_attribute('aria-current','location')
            f.locator('#mdv-toc').click()
            expect(outline).to_be_hidden()
            expect(viewer).to_be_visible()
            expect(f.locator('#mdv-toc svg path')).to_have_attribute('d','M9 5h12M9 12h12M9 19h12M3 5h2M3 12h2M3 19h2')
            f.locator('#mdv-mode').click()
            expect(f.locator('#mdv-source')).to_have_value(FULL)
            edited=FULL+'\nEdited through the attachment viewer.\n'
            f.locator('#mdv-source').fill(edited)
            f.locator('#mdv-save').click()
            expect(f.locator('#mdv-save')).to_be_disabled(timeout=20000)
            # Confirm that Save actually finished, not just disabled in flight.
            expect(f.locator('#mdv-status')).to_have_text('Saved',timeout=20000)
            with page.expect_download() as updated:
                f.locator('#mdv-download').click()
            assert Path(updated.value.path()).read_bytes()==edited.encode()
            f.locator('#mdv-close').click()
            expect(page.locator('body')).not_to_have_attribute('data-chat-document','')
            assert page.locator('#chatFrame').bounding_box()['y']>0
            # After closing a document, the Explorer and Chat begin below
            # the actual header, with the release/brand row not hidden by it.
            drawer = page.locator('#sidebar')
            page.locator('#explorerToggle').click()
            expect(drawer).to_have_class(re.compile(r'\bopen\b'))
            for width, height in ((375,790),(320,600),(1366,768),(375,790)):
                page.set_viewport_size({'width':width,'height':height})
                page.wait_for_function("""()=>{
                    const h=document.querySelector('body > header').getBoundingClientRect();
                    const aside=document.querySelector('#sidebar').getBoundingClientRect();
                    const brand=document.querySelector('#sidebar .sidebrand').getBoundingClientRect();
                    const chat=document.querySelector('#chatFrame').getBoundingClientRect();
                    const hit=document.elementFromPoint(aside.left+18,(brand.top+brand.bottom)/2);
                    const narrow=innerWidth<600;
                    const overlay=document.body.hasAttribute('data-sidebar-overlay');
                    const layoutOK=narrow ? overlay&&Math.abs(chat.left)<=1 : !overlay&&chat.left>=aside.right-1;
                    return Math.abs(aside.left)<=1&&Math.abs(aside.top-h.bottom)<=1&&
                        layoutOK&&Math.abs(chat.right-innerWidth)<=1&&brand.top>=aside.top-1&&
                        Boolean(hit?.closest('.sidebrand'));
                }""",timeout=5000)
            expect(drawer.locator('[aria-current=page]')).to_have_attribute('id','chatNav')
            page.locator('#explorerToggle').click()
            expect(drawer).not_to_have_class(re.compile(r'\bopen\b'))
            page.reload()
            expect(card).to_contain_text('Design Notes.md')
            card.locator('button.attachment-hit').click()
            expect(viewer).to_be_visible()
            with page.expect_download() as final_download:
                f.locator('#mdv-download').click()
            f.locator('#mdv-close').click()
            assert Path(final_download.value.path()).read_bytes()==edited.encode()
            twin=context.new_page()
            twin.route('**/api/v1/chat',model)
            twin.goto(origin+'/cloud/workspace')
            other=twin.frame_locator('#chatFrame')
            expect(other.locator('body')).to_have_attribute('data-ready','true')
            isolated=other.locator('body').evaluate(
                "(el, id)=>el.ownerDocument.defaultView.clusterArtifactWeb({command:'artifact md inspect --id '+id})", ident)
            assert isolated['error']['code']=='ARTIFACT_NOT_FOUND', isolated
            expect(card).to_contain_text('Design Notes.md')
            twin.close()
            generated=f.locator('body').evaluate("""async el=>{
              const w=el.ownerDocument.defaultView;
              const run=(command,content)=>w.clusterArtifactWeb({command,content});
              const c=await run('artifact pdf create --name Typst.pdf --format typst --style ref-ams');
              if(c.status!=='SUCCESS')return c;
              const arg=' --id '+c.artifact_id;
              const v=await run('artifact pdf compose'+arg+' --content-ref content_inline','= 學習筆記\\n\\n$ x^2 $');
              if(v.status!=='SUCCESS')return v;
              const r=await run('artifact pdf render'+arg);if(r.status!=='SUCCESS')return r;
              const commit=await run('artifact pdf commit'+arg);if(commit.status!=='SUCCESS')return commit;
              return run('artifact pdf export'+arg+' --target chat');
            }""")
            assert generated['status']=='SUCCESS' and generated['artifact']['engine']=='typst-wasm', (generated, browser_diagnostics[-20:], errors)
            pdfcard=f.locator('.attachment-card').filter(has_text='Typst.pdf')
            expect(pdfcard).to_be_visible()
            pdfcard.locator('button.attachment-hit').click()
            expect(f.locator('.pdfv:visible .pdfv-text')).to_contain_text('學習筆記')
            f.locator('.pdfv [data-p=close]').click()
            # Real Chat/Agent tool fixture produces a native HTML source file,
            # larger than the Direct limit; preview remains literal and bounded.
            f.locator('#msg').fill('Generate a Text attachment.')
            f.locator('#send').click()
            expect(f.get_by_text('The Text file is attached.',exact=True)).to_be_visible(timeout=25000)
            assert len(results)==6 and results[-1]['artifact']['mime_type']=='text/html', (results,failures)
            assert results[-1]['size']==len(TEXT_FULL.encode()) and results[-1]['sha256']==hashlib.sha256(TEXT_FULL.encode()).hexdigest()
            tcard=f.locator('.attachment-card').filter(has_text='native.html')
            expect(tcard).to_be_visible()
            tcard.locator('button.attachment-hit').click()
            cv=f.locator('dialog.codev')
            expect(cv).to_be_visible()
            expect(cv.locator('.cm-content')).to_contain_text('native text attachment',timeout=15000)
            cv.locator('#codev-search').fill('window.textViewerExecuted')
            expect(cv.locator('#codev-match-count')).to_have_text('1/1',timeout=10000)
            cv.locator('#codev-next').click()
            expect(cv.locator('.cm-content')).to_contain_text('😀',timeout=10000)
            expect(cv.locator('.cm-content')).to_contain_text('<script>window.textViewerExecuted=true</script>')
            expect(cv.locator('script')).to_have_count(0)
            assert f.locator('body').evaluate('e=>e.ownerDocument.defaultView.textViewerExecuted===undefined')
            with page.expect_download() as text_download:
                cv.locator('#codev-download').click()
            assert text_download.value.suggested_filename=='native.html'
            assert Path(text_download.value.path()).read_bytes()==TEXT_FULL.encode()
            cv.locator('#codev-close').click()
            expect(cv).to_be_hidden()
            page.reload()
            expect(tcard).to_be_visible()
            tcard.locator('button.attachment-hit').click()
            expect(cv).to_be_visible()
            expect(cv.locator('.cm-content')).to_contain_text('native text attachment',timeout=15000)
            cv.locator('#codev-close').click()
            expect(cv).to_be_hidden()
            assert not errors and not failures, (errors,failures)
            # Neither original nor edited document bodies go in unified logs.
            audit=page.evaluate("()=>Object.keys(localStorage).filter(k=>k.startsWith('cluster-o2:user-log:')).map(k=>localStorage.getItem(k)).join('')")
            assert 'ARTIFACT_END' in audit and 'artifact md commit' in audit
            assert 'retained source' not in audit and 'Edited through' not in audit
            browser.close()
        finally:
            server.terminate();server.wait(timeout=10)


if __name__=='__main__':
    main()
