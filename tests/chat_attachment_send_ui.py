"""Real Chromium and IndexedDB through the Chat composer, with controlled model SSE.
Provider payload validation is separately covered by backend/test/chat-attachments.test.mjs.
"""
import base64
import json
import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aMkAAAAASUVORK5CYII=')

def main():
    with TemporaryDirectory() as temp, sync_playwright() as p:
        key, cert = [str(Path(temp)/n) for n in ('key.pem','cert.pem')]
        subprocess.run(['openssl','req','-newkey','rsa:2048','-nodes','-x509','-days','1',
                        '-subj','/CN=127.0.0.1','-keyout',key,'-out',cert],check=True,capture_output=True)
        server = subprocess.Popen(['node',str(ROOT/'tests/fixtures/oauth-ui.mjs'),key,cert],
                                  stdout=subprocess.PIPE,text=True)
        try:
            origin = server.stdout.readline().strip()
            browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            context = browser.new_context(ignore_https_errors=True,viewport={'width':375,'height':800})
            requests=[]; non_stream_ops=[]; mode=['success']; errors=[]
            def model(route):
                b=route.request.post_data_json
                if b['op']=='verify':
                    route.fulfill(json={'output':{'modelId':b.get('modelId') or 'gpt-6-luna'}});return
                if b['op']!='stream':
                    non_stream_ops.append(b['op'])
                    route.fulfill(json={'output':{'used':0,'limit':100000,'modelId':'gpt-6-luna','cancelled':True}});return
                requests.append(b)
                if mode[0]=='failed':
                    route.fulfill(status=422,json={'error':{'code':'CHAT_MODEL_ATTACHMENT_UNSUPPORTED'}});return
                if mode[0]=='unknown':
                    route.abort();return
                event={'choices':[{'delta':{'content':'Attachment fixture read'},'finish_reason':'stop'}],
                       'usage':{'prompt_tokens':3,'completion_tokens':2}}
                route.fulfill(content_type='text/event-stream',body='data: '+json.dumps(event)+'\n\ndata: [DONE]\n\n')
            context.route('**/api/v1/chat', model)
            page=context.new_page();page.on('pageerror',lambda e:errors.append(str(e)))
            page.goto(origin+'/signin');page.get_by_role('link',name='Google 登入').click()
            page.wait_for_url(origin+'/cloud/workspace')
            page.locator('#explorerToggle').click();page.locator('#chatNav').click();page.locator('#explorerToggle').click()
            f=page.frame_locator('#chatFrame')
            expect(f.locator('body')).to_have_attribute('data-ready','true')
            page.evaluate('()=>{const l=document.querySelector("#lang");l.value="1";l.dispatchEvent(new Event("change"))}')
            f.locator('#plus').click();f.locator('#tools button').filter(has_text='Agent').click()
            f.locator('#tools button').filter(has_text='Model setup').click()
            f.locator('#modelPickerToggle').click();f.locator('#modelOptions [data-mode="luna"]').click()
            f.locator('#key').fill('fixture-attachment-personal-key');f.locator('#bind').click()
            expect(f.locator('#status')).to_contain_text('Verified')
            f.locator('#config [data-close=config]').first.click()
            files=[{'name':'code.cpp','mimeType':'text/plain','buffer':b'int main() { return 0; }'},
                   {'name':'sky.png','mimeType':'image/png','buffer':PNG}]
            def select(values):
                # The native file picker is user-accessible only after the room
                # transition/previous run has finished. set_input_files bypasses
                # that UI gate, so wait for the same observable readiness first.
                expect(f.locator('#send')).to_have_attribute('data-mode','send')
                expect(f.locator('#send')).to_be_enabled()
                f.locator('#attachInput').set_input_files(values)
                expect(f.locator('#send')).to_be_enabled()
                expect(f.locator('#pending')).not_to_be_empty()
            def wait_requests(count):
                for _ in range(200):
                    if len(requests)>=count: break
                    page.wait_for_timeout(50)
                assert len(requests)==count,len(requests)
            def last_user():
                return [m for m in requests[-1]['messages'] if m['role']=='user'][-1]['content']
            # Invalid batch is all-or-nothing. No upload auto-starts the Agent.
            f.locator('#attachInput').set_input_files([files[0],{'name':'huge.txt','mimeType':'text/plain','buffer':b'x'*(20*1024*1024+1)}])
            expect(f.locator('#notice')).to_contain_text('Attachment size or count limit exceeded')
            expect(f.locator('#pending')).to_be_empty()
            assert not requests
            # Browser paste event: File objects, not HTML or URL strings, use the
            # exact same pending staging and provider bytes as the file picker.
            f.locator('#msg').evaluate('''(el, files)=>{
                const transfer=new DataTransfer();
                for(const f of files)transfer.items.add(new File([Uint8Array.from(atob(f.data),c=>c.charCodeAt(0))],f.name,{type:f.mimeType}));
                el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}));
            }''',[dict(name=x['name'],mimeType=x['mimeType'],data=base64.b64encode(x['buffer']).decode()) for x in files])
            expect(f.locator('#pending')).not_to_be_empty()
            expect(f.locator('#send')).to_be_enabled()
            page.wait_for_timeout(250);assert not requests
            # Reload persists pending data and personal key. No hidden model call.
            page.reload();expect(f.locator('body')).to_have_attribute('data-ready','true')
            expect(f.locator('#pending')).not_to_be_empty();expect(f.locator('#msg')).to_have_value('')
            assert not requests
            f.locator('#send').evaluate('e=>{e.click();e.click()}')
            expect(f.locator('.runhead').last).to_contain_text('Completed',timeout=12000)
            assert len(requests)==1
            expect(f.locator('.msgrow.self')).to_have_count(1)
            expect(f.locator('.msgrow.self .message')).to_have_count(0)
            parts=last_user();assert [x['type'] for x in parts]==['input_file','input_image']
            assert base64.b64decode(parts[0]['file_data'].split(',')[1])==files[0]['buffer']
            assert base64.b64decode(parts[1]['image_url'].split(',')[1])==PNG
            assert requests[-1]['key']=='fixture-attachment-personal-key'
            # Text + attachment same user message, one request and one stable task.
            select([{'name':'new.txt','mimeType':'text/plain','buffer':b'fresh'}])
            f.locator('#msg').fill('Read it')
            f.locator('#send').click();wait_requests(2)
            expect(f.locator('.runhead').last).to_contain_text('Completed')
            assert len(requests)==2 and last_user()[0]=={'type':'input_text','text':'Read it'}
            expect(f.locator('.msgrow.self')).to_have_count(2)
            # Plain text remains plain text; historical inputs retain native files.
            f.locator('#msg').fill('Next')
            f.locator('#send').click();wait_requests(3);expect(f.locator('.runhead').last).to_contain_text('Completed')
            assert len(requests)==3 and last_user()=='Next'
            # Known failure can retry the same committed user message after reload,
            # with a different explicit task identity and the exact stored bytes.
            mode[0]='failed';select([{'name':'retry.md','mimeType':'text/markdown','buffer':b'# preserve'}])
            f.locator('#send').click()
            expect(f.locator('.rundiag').last).to_contain_text('CHAT_MODEL_ATTACHMENT_UNSUPPORTED')
            assert len(requests)==4
            failed_id=requests[-1]['taskId'];failed_parts=last_user()
            expect(f.locator('.msgrow.self')).to_have_count(4)
            page.reload();expect(f.locator('body')).to_have_attribute('data-ready','true')
            expect(f.locator('[data-retry-attachment]')).to_be_visible()
            assert len(requests)==4
            mode[0]='success';f.locator('[data-retry-attachment]').click();wait_requests(5)
            expect(f.locator('.runhead').last).to_contain_text('Completed')
            assert len(requests)==5 and last_user()==failed_parts and requests[-1]['taskId']!=failed_id
            expect(f.locator('.msgrow.self')).to_have_count(4)
            # Unsupported local file never contacts model; previous attachments
            # remain intact. Explicit retry stays unavailable in the shared web mode.
            select([{'name':'unsupported.zip','mimeType':'application/zip','buffer':b'PK'}])
            cancel_before=non_stream_ops.count('cancel')
            f.locator('#send').click()
            expect(f.locator('.rundiag').last).to_contain_text('CHAT_ATTACHMENT_FORMAT_UNSUPPORTED')
            page.wait_for_timeout(120);assert non_stream_ops.count('cancel')==cancel_before
            assert len(requests)==5
            expect(f.locator('.msgrow.self')).to_have_count(5)
            # Another tab can observe (not mutate) the same persisted messages.
            watcher=context.new_page();watcher.goto(origin+'/cloud/workspace')
            watch=watcher.frame_locator('#chatFrame')
            expect(watch.locator('body')).to_have_attribute('data-ready','true')
            watcher.locator('#workspaceHistory').click()
            watch.locator('.history-row').first.click()
            expect(watch.locator('body')).to_have_attribute('data-room-observer','')
            expect(watch.locator('.msgrow.self')).to_have_count(5)
            expect(watch.locator('[data-retry-attachment]')).to_have_count(0)
            assert len(requests)==5
            watcher.close()
            # Failed local-only attachment does not turn the rest of the chat into
            # an implicit retry loop.
            f.locator('#msg').fill('Continue without failed file')
            f.locator('#send').click();wait_requests(6)
            expect(f.locator('.runhead').last).to_contain_text('Completed')
            assert last_user()=='Continue without failed file'
            assert 'unsupported.zip' not in json.dumps(requests[-1]['messages'])
            # A single real PNG, mixed PNG+text, two PNGs, and a PDF all
            # use the same native model payload, one committed request each.
            image=files[1];pdf={'name':'example.pdf','mimeType':'application/pdf','buffer':b'%PDF-1.7\nfixture\n%%EOF'}
            count=6
            def send_files(items,text=''):
                nonlocal count
                select(items);page.wait_for_timeout(100);assert len(requests)==count
                if text:f.locator('#msg').fill(text)
                f.locator('#send').click();count+=1;wait_requests(count)
                expect(f.locator('.runhead').last).to_contain_text('Completed')
                return last_user()
            pure=send_files([image]);assert len(pure)==1 and pure[0]['type']=='input_image' and base64.b64decode(pure[0]['image_url'].split(',')[1])==PNG
            mixed=send_files([image],'describe image');assert [p['type'] for p in mixed]==['input_text','input_image']
            multi=send_files([image,dict(image,name='second.png')]);assert [p['type'] for p in multi]==['input_image','input_image']
            native=send_files([pdf]);assert native[0]['type']=='input_file' and base64.b64decode(native[0]['file_data'].split(',')[1])==pdf['buffer']
            personal_room=requests[-1]['roomId']
            # New rooms inherit the committed configuration and its matching
            # personal credential; subsequent room binding changes are isolated.
            page.locator('#workspaceNewChat').click();expect(f.locator('.msgrow.self')).to_have_count(0)
            inherited=send_files([image]);assert requests[-1]['roomId']!=personal_room and requests[-1]['model']=='luna' and requests[-1]['key']=='fixture-attachment-personal-key'
            def configure(model,key=None,model_id=None):
                if f.locator('#plus').get_attribute('aria-expanded')=='true':f.locator('#plus').click()
                f.locator('#plus').click()
                if f.locator('#tools button').filter(has_text='Model setup').count()==0:f.locator('#tools button').filter(has_text='Agent').click()
                f.locator('#tools button').filter(has_text='Model setup').click()
                f.locator('#modelPickerToggle').click();f.locator(f'#modelOptions [data-mode="{model}"]').click()
                if key:f.locator('#key').fill(key)
                if model_id:f.locator('#modelId').fill(model_id)
                f.locator('#bind').click();expect(f.locator('#status')).to_contain_text('Verified');f.locator('#config [data-close=config]').first.click()
            configure('web');select([dict(image,name='local-web.png')]);f.locator('#send').click();expect(f.locator('#notice')).to_contain_text('shared Web model');assert len(requests)==count
            configure('none');select([dict(image,name='local-none.png')]);f.locator('#send').click();expect(f.locator('#notice')).to_contain_text('No model is bound');assert len(requests)==count
            configure('sol','fixture-sol-key');rebound=send_files([image]);assert requests[-1]['model']=='sol' and requests[-1]['key']=='fixture-sol-key'
            assert 'local-web.png' not in json.dumps(requests[-1]['messages']) and 'local-none.png' not in json.dumps(requests[-1]['messages'])
            # Re-open original Luna room: global preference is Sol, but this
            # room's own committed model and credential remain authoritative.
            page.locator('#workspaceHistory').click()
            f.locator(f'.history-row[data-room="{personal_room}"]').click()
            # The old room already contains messages; a nonempty message list
            # does not prove switchChat has completed. History closes only
            # after awaiting the requested room's lease and restoration.
            expect(f.locator('#chatHistory')).not_to_be_visible()
            expect(f.locator('.msgrow.self')).to_have_count(10)
            reopened=send_files([image]);assert requests[-1]['roomId']==personal_room and requests[-1]['model']=='luna' and requests[-1]['key']=='fixture-attachment-personal-key'
            # Simulate local encrypted credential loss after a room was opened
            # (fixture only: do not touch any real user database). Current BYOK
            # room must not send or silently turn into Web/local mode.
            page.evaluate("""async room=>{
             const a=(await(await fetch('/api/v1/auth/session',{method:'POST'})).json()).output,actor=JSON.stringify([a.kind||'google',a.id]),id=actor+':credentials';
             const db=await new Promise((ok,no)=>{const r=indexedDB.open('cluster-o2-chat-v1',11);r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)}),req=r=>new Promise((ok,no)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
             try{const t=db.transaction('actors','readonly'),s=t.objectStore('actors'),[key,sealed]=await Promise.all([req(s.get(actor+':key')),req(s.get(id))]);const aad=new TextEncoder().encode(id);const values=new Map(JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:sealed.iv,additionalData:aad},key,sealed.data))));if(!values.delete(room))throw Error('fixture credential missing');const iv=crypto.getRandomValues(new Uint8Array(12)),data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},key,new TextEncoder().encode(JSON.stringify([...values])));await new Promise((ok,no)=>{const w=db.transaction('actors','readwrite');w.oncomplete=ok;w.onabort=()=>no(w.error);w.objectStore('actors').put({iv,data},id)})}finally{db.close()}
            }""",personal_room)
            before_count=f.locator('.msgrow.self').count();select([image]);f.locator('#send').click();expect(f.locator('#notice')).to_contain_text('Rebind API key')
            assert len(requests)==count and f.locator('.msgrow.self').count()==before_count
            expect(f.locator('#pending')).not_to_be_empty()
            configure('luna','fixture-attachment-personal-key');f.locator('#send').click();count+=1;wait_requests(count);expect(f.locator('.runhead').last).to_contain_text('Completed');assert last_user()[0]['type']=='input_image'
            # Independently exercise an actual interleaving of Web preference
            # read and personal-mode write, using isolated fixture IDB records.
            # Old code fetched the key only after decrypting model metadata.
            # The new transaction reads both ciphertext records before awaits.
            assert page.evaluate("""async()=>{
             const {openChatStore}=await import('/assets/chat/storage.mjs');const actor='fixture-binding-race',a=await openChatStore(actor),b=await openChatStore(actor),writer=crypto.randomUUID(),reader=crypto.randomUUID();
             const room={id:writer,bound:{model:'web'},messages:[],pending:[],favoriteFiles:[],usage:[],time:new Date().toISOString()};
             const original=SubtleCrypto.prototype.decrypt;let injected=false;
             try{await b.claim(writer,{create:true});await b.save(room,{credential:null,rememberModel:true});
              SubtleCrypto.prototype.decrypt=async function(params,...rest){const result=await original.call(this,params,...rest);if(!injected&&new TextDecoder().decode(params.additionalData||new Uint8Array())===actor+':model-preference'){injected=true;await b.save({...room,bound:{model:'luna',revision:1}},{credential:'fixture-key-new',rememberModel:true})}return result};
              const first=await a.claim(reader,{create:true});if(!injected||first.modelPreference.model!=='web'||first.credential!==null)throw Error('torn preference snapshot');a.release(reader);
              const next=await a.claim(crypto.randomUUID(),{create:true});if(next.modelPreference.model!=='luna'||next.credential!=='fixture-key-new')throw Error('new pair not visible');
              return true;
             }finally{SubtleCrypto.prototype.decrypt=original;a.close();b.close()}
            }""")
            audit=page.evaluate("""()=>Object.keys(localStorage).filter(k=>k.startsWith('cluster-o2:user-log:')).flatMap(k=>JSON.parse(localStorage.getItem(k)).bodies).filter(x=>x.event_type?.startsWith('CHAT_ATTACHMENT_'))""")
            assert any(x['event_type']=='CHAT_ATTACHMENT_HTTP_DISPATCH' and x['attributes']['http_dispatched'] and x['attributes']['attachment_count']==1 for x in audit)
            assert any(x['event_type']=='CHAT_ATTACHMENT_BINDING' and x['attributes']['binding']=='REBIND' for x in audit)
            assert any(x['event_type']=='CHAT_ATTACHMENT_BINDING' and x['attributes']['binding']=='LOCAL_WEB' for x in audit)
            assert not any(v in json.dumps(audit) for v in ('fixture-attachment-personal-key','fixture-sol-key','local-web.png','iVBORw0KGgo'))
            print('PASS: PNG only/mixed/multi, PDF, Web/None local, new and existing room bindings, atomic preference interleaving')
            assert not errors,errors
            print('PASS: pure/mixed/multiple/plain attachment send; no auto-send; atomic invalid batch; double click; reload and same-message retry; unsupported preflight; observer lock.')
            browser.close()
        finally:
            server.terminate();server.wait(timeout=10)
if __name__=='__main__':
    main()
