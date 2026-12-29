import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {test} from 'node:test';
import {locales,translations} from './ui/locale.mjs';
import {balancedRows} from './ui/message-ui.mjs';
import {beginTask,finishTask,setWorkMode,enterConversation,leaveConversation,visibleParent} from './ui/work-mode.mjs';
import { defaultAgentName } from './ui/agent-name.mjs';
import { palette, normalizeAppearance, contrast, makeStars, particleCount, createStarField } from './ui/starlight.mjs';

test('self-contained UI with no network transport',()=>{
  const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
  assert.match(html,/connect-src 'none'/);
  const ui=new URL('./ui/',import.meta.url);
  for(const file of readdirSync(ui)){
    const source=readFileSync(new URL(file,ui),'utf8');
    assert.doesNotMatch(source,/\b(fetch|WebSocket|XMLHttpRequest|EventSource)\s*\(/);
    for(const [,path] of source.matchAll(/from\s+['"]([^'"]+)['"]/g)){
      assert.match(path,/^\.\/[-\w]+\.mjs$/);
      assert.ok(readdirSync(ui).includes(path.slice(2)));
    }
  }
  assert.equal(locales.length,6);
  for(const lang of locales) {
    assert.ok(translations(lang).label(34));
    assert.notEqual(translations(lang).t('removeAttachment'),'removeAttachment');
    assert.notEqual(translations(lang).t('renameAgent'),'renameAgent');
    assert.notEqual(translations(lang).t('agentName'),'agentName');
    assert.notEqual(translations(lang).t('historyManage'),'historyManage');
    assert.match(translations(lang).t('historyDeleteText'),/\{n\}/);
  }
});

test('new agent names use first input before New Agent and respect the name limit',()=>{
  assert.equal(defaultAgentName(),'New Agent');
  assert.equal(defaultAgentName(' first input\nnext '),'first input next : New Agent');
  assert.equal(Array.from(defaultAgentName('🚀'.repeat(200))).length,120);
});
test('work mode survives background completion until a completed chat is visited and left',()=>{
  const a={id:'room',parent:null,workMode:false,status:'idle'};
  setWorkMode(a,true);beginTask(a);leaveConversation(a);assert.equal(a.workMode,true);
  finishTask(a,false);assert.equal(a.workMode,true);leaveConversation(a);assert.equal(a.workMode,true);
  enterConversation(a);beginTask(a);leaveConversation(a);assert.equal(a.workMode,true);
  finishTask(a,false);enterConversation(a);leaveConversation(a);assert.equal(a.workMode,false);
  setWorkMode(a,true);finishTask(a,true);enterConversation(a);leaveConversation(a);assert.equal(a.workMode,true);
  const child={id:'child',parent:'room',workMode:true};setWorkMode(a,false);
  assert.equal(visibleParent(child,[a,child]),null);
  setWorkMode(a,true);assert.equal(visibleParent(child,[a,child]),'room');
});
test('message operation rows are balanced with a maximum of five buttons',()=>{
  for(const [n,lengths] of [[5,[5]],[6,[3,3]],[7,[4,3]],[9,[5,4]],[11,[4,4,3]]]){
    assert.deepEqual(balancedRows(Array(n).fill('test')).map(r=>r.length),lengths);
  }
});
test('mock DOM: toolbar, blank views, simulated chat, bindings and language',async()=>{
  const nodes=new Map(), events={};
  const get=k=>{
    if(!nodes.has(k))nodes.set(k,{
      style:{setProperty(){}},classList:{values:new Set(),toggle(k,v){if(v)this.values.add(k);else this.values.delete(k)},add(k){this.values.add(k)},remove(k){this.values.delete(k)},contains(k){return this.values.has(k)}},
      setAttribute(){},addEventListener(){},querySelectorAll(){return []},replaceChildren(){},focus(){},
      value:'',innerHTML:'',clientWidth:1280,scrollHeight:60,scrollTop:0
    });
    return nodes.get(k);
  };
  globalThis.document={body:get('body'),documentElement:get('root'),querySelector:get,
    addEventListener(k,fn){(events[k]??=[]).push(fn)}};
  globalThis.window=get('win');
  globalThis.matchMedia=()=>({matches:false});
  globalThis.cancelAnimationFrame=()=>{};
  const click=dataset=>events.click.forEach(fn=>fn({target:{closest:selector=>
    selector==='button'||dataset.act?{dataset}:null}}));
  await import('./ui/app.mjs');
  assert.match(get('#workspace').innerHTML,/Main Agent/);
  assert.match(get('#workspace').innerHTML,/ai-message-head[\s\S]*ID main/);
  assert.doesNotMatch(get('#sideBody').innerHTML,/data-config/);
  assert.match(get('#workspace').innerHTML,/ai-message-head[\s\S]*M11 2/);assert.doesNotMatch(get('#workspace').innerHTML,/tasktop/);
  assert.equal(get('[data-act=submit]').disabled,true);
  get('#toolbarToggle').onclick();assert.ok(get('#toolbarClip').inert&&get('#sidebar').inert);
  get('#toolbarToggle').onclick();assert.ok(!get('#sidebar').inert);
  click({work:'editor'});assert.equal(get('#workspace').innerHTML,'');
  click({work:'module'});assert.equal(get('#workspace').innerHTML,'');
  click({agent:'a12'});assert.match(get('#workspace').innerHTML,/Sub Agent 01.2/);
  click({act:'tools'});assert.equal(get('#tools').inert,false);assert.doesNotMatch(get('#tools').innerHTML,/data-act="reference"/);
  const previous=get('#tools').innerHTML;get('#draft').value='typing';get('#draft').oninput();
  assert.equal(get('#tools').innerHTML,previous);
  assert.equal(get('[data-act=submit]').disabled,false);
  assert.ok(get('[data-act=submit]').classList.contains('ready'));
  click({act:'enter'});assert.match(get('#tools').innerHTML,/aria-pressed="true"/);
  click({act:'tools'});assert.ok(get('#tools').inert);
  click({act:'fresh'});
  assert.match(get('#tools').innerHTML,/一般模式/);
  assert.doesNotMatch(get('#sideBody').innerHTML,/data-agent="room1"/);
  click({act:'workMode'});assert.match(get('#sideBody').innerHTML,/data-agent="room1"/);
  get('#draft').value='test <hello>';click({act:'submit'});
  assert.match(get('#sideBody').innerHTML,/test &lt;hello&gt;/);
  assert.ok(get('[data-act=submit]').classList.contains('stopping'));
  click({act:'submit'});assert.match(get('#workspace').innerHTML,/ID room1/);click({act:'past'});assert.match(get('#results').innerHTML,/test &lt;hello&gt;/);
  // A running demo room can be removed through the history selection flow.
  click({act:'fresh'});get('#draft').value='pending history';click({act:'submit'});
  click({act:'past'});
  const roomIds=[...get('#results').innerHTML.matchAll(/data-history-room="(room\d+)"/g)].map(m=>m[1]);
  assert.equal(roomIds.length,2);
  assert.equal(new Set(roomIds).size,2);
  click({act:'historyBegin'}); // no target: this is a no-op
  // Simulate the keyboard action on the matching history row.
  const row={dataset:{historyRoom:roomIds[0]}};
  events.keydown.forEach(fn=>fn({key:'Delete',target:{closest:()=>row},preventDefault(){}}));
  assert.match(get('#settingsDialog').innerHTML,/historyBegin/);
  click({act:'historyBegin'});
  assert.match(get('#results').innerHTML,/historySelect:/);
  click({act:'historyConfirm'});
  assert.match(get('#settingsDialog').innerHTML,/historyDelete/);
  click({act:'historyBack'});assert.match(get('#results').innerHTML,/pending history/);
  click({act:'historyConfirm'});click({act:'historyDelete'});
  assert.doesNotMatch(get('#results').innerHTML,/pending history/);
  assert.doesNotMatch(get('#sideBody').innerHTML,/pending history/);
  assert.match(get('#results').innerHTML,/Main Agent/);
  // Fixture Agent identity remains available after deleting its demo chat.
  const mainRow={dataset:{historyRoom:'main'}};
  events.keydown.forEach(fn=>fn({key:'Delete',target:{closest:()=>mainRow},preventDefault(){}}));
  click({act:'historyBegin'});click({act:'historyConfirm'});click({act:'historyDelete'});
  assert.doesNotMatch(get('#results').innerHTML,/Main Agent/);
  assert.match(get('#sideBody').innerHTML,/Main Agent/);
  assert.doesNotMatch(get('#workspace').innerHTML,/tasktop/);
  assert.doesNotMatch(get('#workspace').innerHTML,/檢查資料庫模組/);
  // A manually renamed fresh agent is visible in history and not overwritten on first send.
  click({act:'fresh'});assert.doesNotMatch(get('#workspace').innerHTML,/tasktop/);get('#draft').value='new room';click({act:'submit'});click({act:'submit'});
  const freshId=get('#workspace').innerHTML.match(/data-agent-name="([^"]+)"/)[1];
  const renameButton={dataset:{agentName:freshId}};
  events.keydown.forEach(fn=>fn({key:'Enter',target:{closest:sel=>sel==='[data-agent-name]'?renameButton:null},preventDefault(){}}));
  assert.match(get('#settingsDialog').innerHTML,/agentRenameForm/);
  get('#agentRenameInput').value='Custom <Agent>';
  get('#agentRenameForm').onsubmit({preventDefault(){}});
  assert.match(get('#workspace').innerHTML,/Custom &lt;Agent&gt;/);
  get('#draft').value='first message';
  click({act:'submit'});
  assert.match(get('#workspace').innerHTML,/Custom &lt;Agent&gt;/);
  click({act:'submit'}); // stop the demo timer before ending the mock-DOM test
  click({act:'past'});assert.match(get('#results').innerHTML,/Custom &lt;Agent&gt;/);
  click({act:'close'});
  click({act:'tools'});click({act:'chatMenu'});assert.match(get('#tools').innerHTML,/圖片庫/);assert.match(get('#tools').innerHTML,/收藏庫/);
  click({act:'chatView:favorites'});assert.ok(get('.composer').hidden);assert.equal(get('#librarySearch').hidden,false);
  get('#librarySearch').value='no match';get('#librarySearch').oninput({target:get('#librarySearch')});
  assert.match(get('#libraryResults').innerHTML,/沒有符合的搜尋結果/);
  click({act:'chatView:documents'});assert.equal(get('#librarySearch').value,'');
  click({act:'chatView:favorites'});assert.equal(get('#librarySearch').value,'no match');
  click({act:'chatBack'});assert.ok(!get('.composer').hidden);assert.equal(get('#librarySearch').hidden,true);
  click({binding:''});assert.match(get('#settingsDialog').innerHTML,/readonly/);
  click({act:'lang:3'});assert.match(get('#workSwitch').innerHTML,/チャット/);
  click({act:'palette'});assert.match(get('#settingsDialog').innerHTML,/color:8/);
  await new Promise(resolve=>setTimeout(resolve,1850));
});

test('absolute palette roles remain readable at all lightness levels', () => {
  for (const h of [0, 35, 120, 220, 300, 360]) {
    for (const l of [0, 20, 45, 50, 55, 60, 80, 100]) {
      for (const s of [0, 60, 100]) {
        const { values:v } = palette({color:'#141414',star:true,params:[h,l,s,12,40]});
        for (const role of ['bg','panel','raised','hover','pressed','surface-hi','surface-lo','inset-hi','inset-lo','sky-a','sky-b','sky-edge']) {
          assert.ok(contrast(v.text,v[role]) >= 4.5, h + '/' + l + '/' + s + ' ' + role);
        }
        assert.ok(contrast(v.muted,v.raised) >= 4.5);
        assert.ok(contrast(v.accent,v.raised) >= 4.5);
      }
    }
  }
  assert.deepEqual(normalizeAppearance({color:'oops',star:true,params:[720,-1,200,0,101]},[35,22,50,5,40],'#141414'),
    {color:'#141414',star:true,params:[360,0,100,1,100]});
  assert.equal(particleCount(400,800),76);
  assert.equal(particleCount(2000,1000),180);
  assert.equal(makeStars(4,()=>.5).length,4);
});

test('star field observes resize, cancels frames and respects reduced motion', () => {
  const callbacks=new Map(), listeners={}, media={matches:false,addEventListener(k,fn){listeners.motion=fn}};
  const sizes=[], draws=[];let seq=0, observer;
  globalThis.window={devicePixelRatio:3,addEventListener(){}};
  globalThis.document={hidden:false,addEventListener(k,fn){listeners[k]=fn}};
  globalThis.matchMedia=()=>media;
  globalThis.requestAnimationFrame=fn=>{callbacks.set(++seq,fn);return seq};
  globalThis.cancelAnimationFrame=id=>callbacks.delete(id);
  globalThis.ResizeObserver=class {constructor(fn){this.fn=fn;observer=this}observe(){}disconnect(){this.disconnected=true}};
  const ctx={setTransform(...a){sizes.push(a)},clearRect(){draws.push(1)},beginPath(){},arc(){},fill(){},fillRect(){}};
  const canvas={clientWidth:380,clientHeight:600,isConnected:true,getContext(){return ctx}};
  const field=createStarField(), color={ink:'#ffffff',highlight:'#ffcc99',strength:.5};
  field.update(canvas,true,color);
  assert.equal(canvas.width,760);assert.equal(canvas.height,1200);assert.equal(callbacks.size,1);
  canvas.clientWidth=450;observer.fn();assert.equal(canvas.width,900);
  assert.equal(callbacks.size,1);
  document.hidden=true;listeners.visibilitychange();assert.equal(callbacks.size,0);
  document.hidden=false;listeners.visibilitychange();assert.equal(callbacks.size,1);
  media.matches=true;listeners.motion();assert.equal(callbacks.size,0);
  assert.ok(draws.length>=4);assert.deepEqual(sizes.at(-1),[2,0,0,2,0,0]);
  field.update(null,true,color);assert.ok(observer.disconnected);
  field.update(canvas,false,color);assert.equal(canvas.hidden,true);
});

test('palette and star style are independent, contrast remains sufficient',()=>{
 for(const color of ['#141414','#f6f6f6','#d6e6eb','#170e20','#787878']){
  const pref={color,params:[220,22,50,5,40]};
  const off=palette({...pref,star:false}),on=palette({...pref,star:true});
  assert.equal(off.values.bg,on.values.bg);assert.equal(on.values.bg,color);
  assert.equal(off.light,on.light);
  for(const role of ['bg','panel','raised','sky-a','sky-b','sky-edge'])assert.ok(contrast(on.values.text,on.values[role])>=4.5);
 }
});

test('batch native ZIP preserves exact bytes and collision-safe filenames',async()=>{
 const {buildNativeFilesZip,nativeFileNames}=await import('./ui/native-zip.mjs');
 assert.deepEqual(nativeFileNames(['a.txt','A.txt','../unsafe.txt']),['a.txt','A (2).txt','_unsafe.txt']);
 const files=[{name:'a.txt',size:3,blob:new Blob(['ABC'])},{name:'a.txt',size:2,blob:new Blob([new Uint8Array([0,255])])}];
 const zip=await buildNativeFilesZip(files,f=>f.blob.stream());
 const bytes=new Uint8Array(await zip.arrayBuffer()),dv=new DataView(bytes.buffer),dec=new TextDecoder();
 let offset=0;
 for(const [i,file] of files.entries()){
  assert.equal(dv.getUint32(offset,true),0x04034b50);
  const size=dv.getUint32(offset+18,true),len=dv.getUint16(offset+26,true);
  assert.equal(dec.decode(bytes.slice(offset+30,offset+30+len)),i?'a (2).txt':'a.txt');
  const start=offset+30+len;
  assert.deepEqual(bytes.slice(start,start+size),new Uint8Array(await file.blob.arrayBuffer()));
  offset=start+size;
 }
 assert.equal(dv.getUint32(offset,true),0x02014b50);
});
