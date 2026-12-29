import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {test} from 'node:test';
import {locales,translations} from './ui/locale.mjs';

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
  for(const lang of locales) assert.ok(translations(lang).label(34));
});

test('mock DOM: toolbar, blank views, simulated chat, bindings and language',async()=>{
  const nodes=new Map(), events={};
  const get=k=>{
    if(!nodes.has(k))nodes.set(k,{
      style:{setProperty(){}},classList:{toggle(){},add(){},remove(){},contains(){return false}},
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
  get('#toolbarToggle').onclick();assert.ok(get('#toolbarClip').inert&&get('#sidebar').inert);
  get('#toolbarToggle').onclick();assert.ok(!get('#sidebar').inert);
  click({work:'editor'});assert.equal(get('#workspace').innerHTML,'');
  click({work:'module'});assert.equal(get('#workspace').innerHTML,'');
  click({agent:'a12'});assert.match(get('#workspace').innerHTML,/Sub Agent 01.2/);
  click({act:'fresh'});get('#draft').value='test <hello>';click({act:'submit'});
  assert.match(get('#sideBody').innerHTML,/test &lt;hello&gt;/);
  click({act:'submit'});click({act:'past'});assert.match(get('#results').innerHTML,/test &lt;hello&gt;/);
  click({binding:''});assert.match(get('#settingsDialog').innerHTML,/readonly/);
  click({act:'lang:3'});assert.match(get('#workSwitch').innerHTML,/チャット/);
  click({act:'palette'});assert.match(get('#settingsDialog').innerHTML,/color:8/);
});
