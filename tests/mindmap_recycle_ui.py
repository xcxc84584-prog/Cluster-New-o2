"""Real Chromium IndexedDB and existing room lease/storage; no production data."""
import os, subprocess, json
from tempfile import TemporaryDirectory
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from chat_paging_ui import SEED
ROOT=Path(__file__).resolve().parents[1]

def main():
    with TemporaryDirectory() as temp,sync_playwright() as p:
        key,cert=(str(Path(temp)/n) for n in ('key.pem','cert.pem'))
        subprocess.run(['openssl','req','-newkey','rsa:2048','-nodes','-x509','-days','1','-subj','/CN=127.0.0.1','-keyout',key,'-out',cert],check=True,capture_output=True)
        server=subprocess.Popen(['node',str(ROOT/'tests/fixtures/oauth-ui.mjs'),key,cert,'notes'],stdout=subprocess.PIPE,text=True)
        try:
            origin=server.stdout.readline().strip()
            browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'))
            ctx=browser.new_context(ignore_https_errors=True,has_touch=True,viewport={'width':390,'height':760})
            page=ctx.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
            page.goto(origin+'/signin');page.get_by_role('link',name='Google 登入').click();page.wait_for_url(origin+'/cloud/workspace')
            actor=page.evaluate(SEED)
            page.locator('#notesNav').evaluate('e=>e.click()')
            note=page.locator('#notesWorkspace');expect(note.locator('.note-head')).to_be_visible()
            note.locator('[data-action=create-note]').click();note.locator('.note-dialog input').fill('Recycle test UI');note.locator('.note-dialog button[type=submit]').click()
            expect(note.locator('.mm-root')).to_be_visible()
            page.locator('#workspaceMapToggle').click();note.locator('.mm-side').get_by_role('button',name='＋ 聊天室').click();note.locator('.mm-side input').fill('Restore node');note.get_by_role('button',name='＋ 建立節點').click()
            expect(note.locator('.mm-node')).to_have_count(1)
            note.get_by_role('button',name='− 刪除').click();note.get_by_role('button',name='− 確認刪除選取節點？').click()
            expect(note.locator('.mm-node')).to_have_count(0)
            page.locator('#workspaceNoteBack').click();expect(note.locator('.note-head')).to_be_visible()
            note.locator('[data-action=recycle]').click();d=note.locator('.note-recycle')
            expect(d).to_be_visible();d.locator('[data-kind=nodes]').click()
            restored=d.locator('.note-recycle-row').filter(has_text='Restore node')
            expect(restored).to_be_visible();restored.locator('[data-action=restoreNode]').click()
            expect(restored).to_have_count(0)
            d.get_by_role('button',name='關閉').click()
            note.locator('.note-card').filter(has_text='Recycle test UI').click()
            expect(note.locator('.mm-node')).to_have_text('Restore node')
            page.locator('#workspaceNoteBack').click();expect(note.locator('.note-head')).to_be_visible()
            note.locator('.note-card').filter(has_text='Recycle test UI').click(button='right')
            note.locator('.note-manage .note-op').filter(has_text='刪除').click()
            note.locator('.note-delete menu button').last.click()
            expect(note.locator('.note-card').filter(has_text='Recycle test UI')).to_have_count(0)
            note.locator('[data-action=recycle]').click();expect(d).to_be_visible()
            restored=d.locator('.note-recycle-row').filter(has_text='Recycle test UI');expect(restored).to_be_visible()
            restored.locator('[data-action=restoreNote]').click();expect(restored).to_have_count(0)
            d.get_by_role('button',name='關閉').click();note.locator('.note-card').filter(has_text='Recycle test UI').click()
            expect(note.locator('.mm-node')).to_have_text('Restore node')
            report=page.evaluate('''async actor=>{
              const L=await import('/assets/mind-map-note/loading.mjs'),G=await import('/assets/mind-map-note/graph.mjs');
              const {createRecycleService}=await import('/assets/mind-map-note/recycle.mjs'),{openChatStore}=await import('/assets/chat/storage.mjs');
              const db=await L.openDb(),chats=await openChatStore(actor),out={};const service=createRecycleService({db,actor,getChats:async()=>chats});
              const assert=(ok,msg)=>{if(!ok)throw Error(msg)};
              async function rejected(fn,code){try{await fn();throw Error('should reject '+code)}catch(e){assert(e.code===code||e.message===code,'expected '+code+' got '+(e.code||e.message))}}
              const create=async id=>L.createProject(db,{key:actor+'|'+id,accountId:actor,id,name:id,createdAt:Date.now(),revision:0});
              const add=async(g,id,name=id)=>{const state=await g.info();await g.mutate(state.revision,[{op:'create',id,type:'chat',name,x:10,y:20}]);return (await g.read(id)).node};
              const seedLegacy=async(note,id,ref,file)=>new Promise((ok,no)=>{const tx=db.transaction(['map-nodes','map-revisions'],'readwrite'),state=tx.objectStore('map-revisions'),q=state.get([actor,note]);tx.oncomplete=ok;tx.onabort=no;tx.onerror=no;q.onsuccess=()=>{const r=q.result||{actor,note,revision:0,count:0};r.revision++;r.count++;state.put(r);tx.objectStore('map-nodes').add({actor,note,id,type:'attachment',name:file.name,x:0,y:0,cx:0,cy:0,ref,file})}});
              const collect=async kind=>{let cursor=null,rows=[];for(let i=0;i<100;i++){const p=await service.list(kind,cursor);rows.push(...p.rows);if(p.next===null)return rows;cursor=p.next}throw Error('unbounded cursor')};
              const by=(rows,id)=>rows.find(n=>n.id===id);
              const writeRoom=async(node,fields)=>{const c=await chats.claim(node.chatId,{waitMs:1500});assert(!!c,'room lock');try{await chats.save({...c.room,messages:c.messages||[],...fields},{keepActive:true})}finally{chats.release(node.chatId)}};
              try{
                await create('recycle-a');const g=G.createGraphStore(db,actor,'recycle-a');
                const a=await add(g,'a'),b=await add(g,'b');
                await chats.ensureMapRoom(a);await chats.ensureMapRoom(b);await writeRoom(a,{draft:'Keep this draft'});
                let v=await g.info();await g.mutate(v.revision,[{op:'connect',id:'a',to:'b'}]);
                v=await g.info();await g.mutate(v.revision,[{op:'delete',id:'a'},{op:'delete',id:'b'}]);
                const trash=await collect('nodes'),ta=by(trash,'a'),tb=by(trash,'b');
                assert(ta.chatId===a.chatId&&tb.chatId===b.chatId,'stable chat ids');
                assert(await G.roomReferences(db,actor,a.chatId)===1,'trash reference protected');
                assert(!(await collect('rooms')).some(r=>r.id===a.chatId),'recyclable chat not orphan');
                const restored=await service.restoreNode(ta);assert(restored.pendingEdges===1,'edge waits for second endpoint');
                await service.restoreNode(tb);assert((await g.relations({id:'a'})).edges[0].to==='b','edge restored');
                assert((await chats.mapRoomStatus(a.chatId)).hasDraft,'draft retained');
                await rejected(()=>service.purgeNode(ta),'VERSION_CONFLICT');
                out.restoreEdges=true;
                // Independent uploaded binary: bounded chunk ranges, actor AAD,
                // transaction rollback, recycle and permanent note purge.
                await create('owned-files');const gf=G.createGraphStore(db,actor,'owned-files'),source=new Uint8Array(400000);for(let i=0;i<source.length;i++)source[i]=i%251;
                const upload=await G.prepareOwnedAttachment(new File([source],'independent.bin'),chats.mindMapFileCodec('owned-files','file'));
                const op={op:'create',type:'attachment',id:'file',name:'independent.bin',x:0,y:0};
                await rejected(()=>gf.mutate(1,[op],()=>{},new Map([['file',upload]])),'VERSION_CONFLICT');
                await rejected(()=>gf.read('file'),'NODE_NOT_FOUND');
                await rejected(()=>gf.mutate(0,[{...op,ref:{roomId:'other',seq:0,fileId:'other'}}]),'ATTACHMENT_UPLOAD_REQUIRED');
                await gf.mutate(0,[op],()=>{},new Map([['file',upload]]));
                const span=await gf.ownedChunks('file',chats.mindMapFileCodec('owned-files','file'),393208,393224);
                assert(span.parts.length===2&&span.parts.flatMap(x=>[...x]).every((b,i)=>b===source[393208+i]),'chunk boundary range');
                const foreign=await openChatStore('other-account');try{let denied=false;try{await foreign.mindMapFileCodec('owned-files','file').open(0,upload.chunks[0])}catch{denied=true}assert(denied,'actor AAD/key isolation')}finally{foreign.close()}
                const grouped=[];
                for(const member of ['member-a','member-b'])grouped.push({id:member,...await G.prepareOwnedAttachment(new File([member],'same.txt'),chats.mindMapFileCodec('owned-files','group',1,member))});
                await gf.mutate((await gf.info()).revision,[{op:'create',type:'attachment',id:'group',name:'Group',x:20,y:20}],()=>{},new Map([['group',grouped]]));
                const memberRead=async id=>{const data=await gf.ownedChunks('group',chats.mindMapFileCodec('owned-files','group',1,id),0,null,id);return new Blob(data.parts).text()};
                assert(await memberRead('member-a')==='member-a'&&await memberRead('member-b')==='member-b','independent member identity, identical filename');
                await gf.mutate((await gf.info()).revision,[{op:'delete',id:'group'}]);await service.restoreNode(by(await collect('nodes'),'group'));
                assert(await memberRead('member-b')==='member-b','group restore retains every member');out.groups=true;
                let owned=await L.readProject(db,actor,'owned-files');await L.manageProject(db,actor,owned,null);await service.purgeNote(by(await collect('notes'),'owned-files'));
                const fileCount=await new Promise((ok,no)=>{const r=db.transaction('map-file-data').objectStore('map-file-data').count(IDBKeyRange.bound([actor,'owned-files'],[actor,'owned-files',[]],true,true));r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
                assert(fileCount===0,'note permanent purge reclaimed only its own data');out.ownedFiles=true;
                // Delete a note, restore its graph and preserve original name / room.
                let project=await L.readProject(db,actor,'recycle-a');await L.manageProject(db,actor,project,null);
                const saved=by(await collect('notes'),'recycle-a');assert(saved&&saved.name==='recycle-a','note trash');
                await rejected(()=>g.info(),'NOTE_NOT_FOUND');assert(await G.roomReferences(db,actor,a.chatId)===1,'deleted note retained refs');
                await service.restoreNote(saved);assert((await g.info()).count===2,'note graph recovered');out.noteRestore=true;
                // Purge reference only. Actual data remains orphan until separate confirmed action.
                v=await g.info();await g.mutate(v.revision,[{op:'delete',id:'a'}]);const removed=by(await collect('nodes'),'a');await service.purgeNode(removed);
                const orphan=by(await collect('rooms'),a.chatId);assert(orphan.hasDraft,'orphan inventory retains draft');
                // A second live or recycled attachment reference blocks room deletion.
                await create('recycle-b');const gb=G.createGraphStore(db,actor,'recycle-b');
                await seedLegacy('recycle-b','reference',{roomId:a.chatId,seq:0,fileId:'reference-fixture'},{name:'ref.md',size:1});
                await rejected(()=>service.purgeRoom(orphan),'ROOM_REFERENCED_OR_CHANGED');
                v=await gb.info();await gb.mutate(v.revision,[{op:'delete',id:'reference'}]);await rejected(()=>service.purgeRoom(orphan),'ROOM_REFERENCED_OR_CHANGED');
                await service.purgeNode(by(await collect('nodes'),'reference'));
                await service.restoreRoom(orphan);
                assert((await g.read('a')).node.chatId===a.chatId,'same room restored from orphan');
                v=await g.info();await g.mutate(v.revision,[{op:'delete',id:'a'}]);await service.purgeNode(by(await collect('nodes'),'a'));
                const again=by(await collect('rooms'),a.chatId);
                const peer=await openChatStore(actor);const claimed=await peer.claim(a.chatId,{waitMs:1000});assert(claimed,'other tab lease');
                try{await rejected(()=>service.purgeRoom(again),'CHAT_ROOM_BUSY')}finally{peer.release(a.chatId);peer.close()}
                // Unresolved task checkpoint protects data even without open tab.
                await writeRoom(a,{run:{id:crypto.randomUUID(),state:2,checkpoint:{status:'TOOL_READY'}}});
                const protectedRoom=by(await collect('rooms'),a.chatId);assert(protectedRoom.protectedTask,'protected flag');
                await rejected(()=>service.purgeRoom(protectedRoom),'CHAT_TASK_PROTECTED');
                await writeRoom(a,{run:{id:crypto.randomUUID(),state:2,checkpoint:{status:'CANCELLED'}}});
                const final=by(await collect('rooms'),a.chatId);await rejected(()=>service.purgeRoom(protectedRoom),'ROOM_REFERENCED_OR_CHANGED');
                await service.purgeRoom(final);assert(await chats.mapRoomStatus(a.chatId)===null,'actual room removed');out.safeRoomPurge=true;
                // Dangling edge, missing attachment and orphaned graph metadata are
                // fixture-injected corruption, not simulated repairs.
                await seedLegacy('recycle-b','broken',{roomId:'paging-fixture',seq:0,fileId:'missing'},{name:'missing.md',size:1});
                const broken=by(await collect('broken'),'broken');assert(broken.issue==='CHAT_ATTACHMENT_MISSING','broken attachment classified');
                await service.recycleBroken(broken);assert(by(await collect('nodes'),'broken'),'broken reference safely recycled');
                await add(gb,'edge-source');await new Promise((ok,no)=>{const tx=db.transaction('map-edges','readwrite');tx.oncomplete=ok;tx.onabort=no;tx.objectStore('map-edges').put({actor,note:'recycle-b',from:'edge-source',to:'missing-node'})});
                const edges=await collect('edges'),edge=edges.find(e=>e.to==='missing-node');assert(!!edge,'dangling edge detected');await service.repairEdge(edge);assert(!(await collect('edges')).some(e=>e.to==='missing-node'),'dangling edge removed');
                await new Promise((ok,no)=>{const tx=db.transaction('projects','readwrite');tx.oncomplete=ok;tx.onabort=no;tx.objectStore('projects').delete(actor+'|recycle-b')});
                const orphanNode=by(await collect('orphans'),'edge-source');assert(orphanNode.issue==='NOTE_NOT_FOUND','orphan node classified');await service.recoverMissingNote(orphanNode);assert((await gb.info()).count===1,'original note restored');
                // Permanent note metadata purge does not delete underlying rooms.
                project=await L.readProject(db,actor,'recycle-a');await L.manageProject(db,actor,project,null);await service.purgeNote(by(await collect('notes'),'recycle-a'));
                assert(await G.roomReferences(db,actor,b.chatId)===0,'graph metadata removed');assert(await chats.mapRoomStatus(b.chatId),'room retained');
                assert(by(await collect('rooms'),b.chatId),'legacy/orphan room visible');out.diagnostics=true;
                const other=G.createGraphStore(db,'other-account','recycle-b');await rejected(()=>other.info(),'NOTE_NOT_FOUND');
                out.accountIsolation=true;return out
              }finally{chats.close();db.close()}
            }''',actor)
            print(json.dumps(report),flush=True)
            assert all(report.values()) and not errors,errors
            # Upgrade the exact V4 graph schema in an isolated profile. Existing
            # live records acquire room-reference indexes without rebuilding bodies.
            fresh=browser.new_context(ignore_https_errors=True)
            migration=fresh.new_page();migration.goto(origin+'/signin');migration.get_by_role('link',name='Google 登入').click();migration.wait_for_url(origin+'/cloud/workspace')
            upgraded=migration.evaluate('''async()=>{
              const actor=JSON.stringify(['fixture','upgrade']),note='old-note',id='old-node',chatId=crypto.randomUUID();
              const db=await new Promise((ok,no)=>{const r=indexedDB.open('cluster-o2-mind-map-note',4);r.onerror=()=>no(r.error);r.onsuccess=()=>ok(r.result);
               r.onupgradeneeded=()=>{const d=r.result,p=d.createObjectStore('projects',{keyPath:'key'});p.createIndex('account','accountId');p.createIndex('live-order',['accountId','createdAt','id']);d.createObjectStore('note-terms',{keyPath:'key'}).createIndex('grams','terms',{multiEntry:true});d.createObjectStore('note-index-state');
                const ns=d.createObjectStore('map-nodes',{keyPath:['actor','note','id']});ns.createIndex('spatial',['actor','note','cx','cy','id']);d.createObjectStore('map-edges',{keyPath:['actor','note','from','to']}).createIndex('incoming',['actor','note','to','from']);d.createObjectStore('map-revisions',{keyPath:['actor','note']})};});
              await new Promise((ok,no)=>{const tx=db.transaction(['projects','map-nodes','map-revisions'],'readwrite');tx.oncomplete=ok;tx.onabort=no;tx.objectStore('projects').put({key:actor+'|'+note,accountId:actor,id:note,name:'Preserved',createdAt:1,revision:3});tx.objectStore('map-nodes').put({actor,note,id,chatId,type:'chat',name:'Original node',x:10,y:20,cx:0,cy:0});tx.objectStore('map-revisions').put({actor,note,revision:7,count:1})});db.close();
              const L=await import('/assets/mind-map-note/loading.mjs'),G=await import('/assets/mind-map-note/graph.mjs'),next=await L.openDb(),g=G.createGraphStore(next,actor,note);
              const read=await g.read(id),count=await G.roomReferences(next,actor,chatId);
              await g.mutate(7,[{op:'delete',id}]);const trash=await G.recycleNodesPage(next,actor);const reference=await G.roomReferences(next,actor,chatId);next.close();
              return read.node.chatId===chatId&&read.revision===7&&count===1&&trash.rows[0].chatId===chatId&&reference===1;
            }''')
            assert upgraded
            fresh.close();browser.close()
        finally:server.terminate();server.wait(timeout=10)
if __name__=='__main__':main()
