import test from 'node:test';
import assert from 'node:assert/strict';
import {buildHtmlPreview,isHtmlPreviewFile,HTML_PREVIEW_MAX_BYTES,mountHtmlPreview} from '../../modules/chat/html-preview.mjs';
import {clipboardPaste,createComposerClipboard,CLIPBOARD_TOKEN_TTL} from '../../modules/chat/composer-clipboard.mjs';

test('HTML/HTM only; preview encodes exact Unicode author source after isolation policies',()=>{
 const source='<!DOCTYPE html><html lang="zh"><h1>星空</h1><script>console.log("</"+ "script>")</script>';
 assert.equal(isHtmlPreviewFile('example.HTM'),true);assert.equal(isHtmlPreviewFile('example.html.txt'),false);
 const wrapper=buildHtmlPreview(source);
 assert.match(wrapper,/^data:text\/html/);
 assert.doesNotMatch(wrapper,/allow-same-origin|星空/);
 const encoded=/data:text\/html;charset=utf-8;base64,([A-Za-z0-9+/=]+)/.exec(wrapper)[1];
 const content=Buffer.from(encoded,'base64').toString('utf8');
 assert.ok(content.endsWith(source));
 for(const policy of ["default-src 'none'","connect-src 'none'","form-action 'none'","base-uri 'none'","frame-src 'none'","script-src 'unsafe-inline'"])assert.ok(content.includes(policy));
 assert.throws(()=>buildHtmlPreview('星'.repeat(HTML_PREVIEW_MAX_BYTES/2)),{code:'HTML_PREVIEW_LIMIT'});
});
test('preview mount accepts bounded logs only from its own opaque wrapper; disposal removes listener and frame',()=>{
 const w=new EventTarget(),frame=Object.assign(new EventTarget(),{contentWindow:{postMessage(d){frame.init=d}},setAttribute(k,v){this[k]=v},remove(){this.removed=true}});
 const h={ownerDocument:{createElement:()=>frame,defaultView:w},replaceChildren(f){assert.equal(f,frame)}};
 const logs=[],stop=mountHtmlPreview(h,'<h1>hi</h1>',{onLog:(...v)=>logs.push(v)});
 const send=(source,origin,data)=>{const e=new Event('message');Object.assign(e,{source,origin,data});w.dispatchEvent(e)};
 frame.dispatchEvent(new Event('load'));assert.match(frame.src,/html-preview-frame\.html$/);assert.match(frame.init.url,/^data:text\/html/);
 const log={kind:'cluster-preview-log',level:'log',text:'x'.repeat(3000)};
 send({},'null',log);send(frame.contentWindow,'https://host',log);send(frame.contentWindow,'null',{...log,level:'execute'});
 for(let i=0;i<205;i++)send(frame.contentWindow,'null',log);
 assert.equal(logs.length,200);assert.equal(logs[0][1].length,2000);assert.equal(frame.sandbox,'allow-scripts');
 stop();send(frame.contentWindow,'null',log);assert.equal(logs.length,200);assert.equal(frame.removed,true);
});
test('paste files retain order and do not duplicate DataTransfer items; text-only stays text',()=>{
 const file=new File(['abc'],'draft.html',{type:'text/html'}),png=new File(['png'],'image.png',{type:'image/png'});
 const items=[{kind:'file',getAsFile:()=>file},{kind:'file',getAsFile:()=>png}];
 assert.deepEqual(clipboardPaste({files:[file,png],items,getData:()=>'<plain>'}),{files:[file,png],text:'<plain>'});
 assert.deepEqual(clipboardPaste({items,getData:()=>''}).files,[file,png]);
 assert.deepEqual(clipboardPaste({items:[{kind:'string'}],getData:()=>'<script>text</script>'}),{files:[],text:'<script>text</script>'});
});
test('generic file copy preserves bytes and filename, expires, and clears pending reads',async()=>{
 let text='',now=1;
 const clipboard=createComposerClipboard({now:()=>now,clipboard:()=>({writeText:t=>{text=t;return Promise.resolve()}}),makeToken:()=>String(now),itemClass:()=>null,maxBytes:8});
 const f=new File(['hello'],'note.txt',{type:'text/plain'});
 assert.equal(await clipboard.copy(f,async()=>f),'local');
 assert.equal(clipboard.resolve(text).name,'note.txt');assert.equal(await clipboard.resolve(text).text(),'hello');assert.equal(clipboard.resolve('hello'),null);
 now+=CLIPBOARD_TOKEN_TTL;assert.equal(clipboard.resolve(text),null);
 await assert.rejects(clipboard.copy(new File(['0123456789'],'big.bin'),async()=>f),/CLIPBOARD_LIMIT/);
 let release;const copy=clipboard.copy(f,()=>new Promise(r=>release=r));await Promise.resolve();clipboard.clear();release(f);
 await assert.rejects(copy,/CLIPBOARD_CHANGED/);assert.equal(clipboard.resolve(text),null);
 await assert.rejects(clipboard.copy(f,async()=>new Blob(['x'])),/CLIPBOARD_CHANGED/);
});
test('native PNG write is invoked synchronously in the copy gesture with original PNG bytes',async()=>{
 const blob=new File([new Uint8Array([1,2,3])],'sky.png',{type:'image/png'});
 let written=null;
 class Item{constructor(data){this.data=data;}static supports(t){return t==='image/png'}}
 const clipboard=createComposerClipboard({itemClass:()=>Item,clipboard:()=>({write:items=>{written=items;return Promise.resolve()}})});
 const copying=clipboard.copy(blob,()=>blob);
 assert.ok(written);assert.equal(await copying,'native');assert.deepEqual(new Uint8Array(await (await written[0].data['image/png']).arrayBuffer()),new Uint8Array([1,2,3]));
});
