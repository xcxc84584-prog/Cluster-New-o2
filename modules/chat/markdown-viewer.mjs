// Markdown attachment UI. All writes and downloads are delegated to the chat host.
const labels = {
 zh:['Markdown 文件','目錄','瀏覽','原始碼','搜尋文件','上一筆','下一筆','下載','儲存','關閉','沒有標題','尚未儲存','儲存中…','已儲存','無法儲存，修改仍保留。','無法下載。','捨棄修改？','捨棄','繼續編輯','唯讀','無相符結果','無法顯示預覽，可切到原始碼。'],
 en:['Markdown document','Outline','Preview','Source','Search document','Previous match','Next match','Download','Save','Close','No headings','Unsaved changes','Saving…','Saved','Could not save. Your edits are still here.','Could not download.','Discard unsaved changes?','Discard','Keep editing','Read only','No matches','Preview unavailable. Switch to Source.'],
 fr:['Document Markdown','Sommaire','Aperçu','Source','Rechercher','Résultat précédent','Résultat suivant','Télécharger','Enregistrer','Fermer','Aucun titre','Modifications non enregistrées','Enregistrement…','Enregistré','Échec de l’enregistrement. Modifications conservées.','Échec du téléchargement.','Abandonner les modifications ?','Abandonner','Continuer','Lecture seule','Aucun résultat','Aperçu indisponible. Passez en mode Source.'],
 ja:['Markdown 文書','目次','プレビュー','ソース','文書内を検索','前の結果','次の結果','ダウンロード','保存','閉じる','見出しなし','未保存の変更','保存中…','保存済み','保存できませんでした。変更は保持されています。','ダウンロードできませんでした。','未保存の変更を破棄しますか？','破棄','編集を続ける','読み取り専用','一致なし','プレビューできません。ソースを開いてください。'],
 es:['Documento Markdown','Índice','Vista previa','Código fuente','Buscar documento','Coincidencia anterior','Siguiente coincidencia','Descargar','Guardar','Cerrar','Sin encabezados','Cambios sin guardar','Guardando…','Guardado','No se pudo guardar. Se conservaron los cambios.','No se pudo descargar.','¿Descartar los cambios?','Descartar','Seguir editando','Solo lectura','Sin coincidencias','Vista previa no disponible. Abre el código fuente.'],
 hi:['Markdown दस्तावेज़','विषय-सूची','पूर्वावलोकन','स्रोत','दस्तावेज़ खोजें','पिछला परिणाम','अगला परिणाम','डाउनलोड','सहेजें','बंद करें','कोई शीर्षक नहीं','बदलाव सहेजे नहीं गए','सहेजा जा रहा है…','सहेजा गया','सहेज नहीं सके। बदलाव अभी मौजूद हैं।','डाउनलोड नहीं हो सका।','बिना सहेजे बदलाव हटाएँ?','हटाएँ','संपादन जारी रखें','केवल पढ़ें','कोई परिणाम नहीं','पूर्वावलोकन उपलब्ध नहीं है। स्रोत खोलें।'],
};
const languages = ['zh','en','fr','ja','es','hi'];
const maxMatches=1000;
const literal=s=>s.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&');
const utf8=new TextEncoder();

export function createMarkdownViewer({renderMarkdown,download,save,language='en'}){
 if(typeof renderMarkdown!=='function')throw new TypeError('MARKDOWN_RENDERER_REQUIRED');
 const dialog=document.createElement('dialog');
 dialog.className='mdv';
 // Static markup only. File names, diagnostics and search content never enter HTML.
 dialog.innerHTML='<div class="mdv-header"><div class="mdv-meta"><span class="mdv-tag" aria-hidden="true">MD</span><div><h2 id="mdv-title"></h2><small id="mdv-size"></small></div></div><button type="button" id="mdv-download"></button><button type="button" id="mdv-close" autofocus>×</button></div>'
  +'<div class="mdv-tools"><button type="button" id="mdv-toc" aria-controls="mdv-outline"></button><button type="button" id="mdv-mode"></button><input id="mdv-query" type="search" maxlength="128" autocomplete="off"><button type="button" id="mdv-prev">↑</button><button type="button" id="mdv-next">↓</button></div>'
  +'<div class="mdv-main"><nav id="mdv-outline" hidden></nav><article class="markdown" id="mdv-preview"></article><textarea id="mdv-source" spellcheck="false" hidden></textarea></div>'
  +'<div class="mdv-bottom"><div class="mdv-readout"><span id="mdv-count" role="status"></span><span id="mdv-status" role="status"></span></div><button type="button" id="mdv-save" hidden></button></div>'
  +'<div class="mdv-confirm" id="mdv-confirm" hidden><span id="mdv-confirm-text"></span><button type="button" id="mdv-keep"></button><button type="button" id="mdv-discard"></button></div>';
 dialog.setAttribute('aria-labelledby','mdv-title');
 document.body.append(dialog);
 const by=id=>dialog.querySelector('#mdv-'+id);
 const source=by('source'), preview=by('preview'), outline=by('outline'), query=by('query');
 const compact=()=>dialog.clientWidth<=760;
 let lang='en',file,editable=false,mode='preview',saved='',rendered=null,busy=false,disposed=false,headings=[];
 let marks=[],matches=[],active=-1,truncated=false,timer,searchDirty=false,status=null,previewFailed=false;
 let viewportHost=window;
 const t=i=>(labels[lang]||labels.en)[i];
 const dirty=()=>source.value!==saved;
 const button=(id,i)=>{by(id).textContent=t(i);};
 const accessible=(id,i)=>{const e=by(id);e.title=t(i);e.setAttribute('aria-label',t(i));};
 function focusOutline(open){
  outline.hidden=!open;
  by('toc').setAttribute('aria-expanded',String(open));
 }
 function renderControls(){
  button('toc',1);button('mode',mode==='preview'?2:3);accessible('mode',mode==='preview'?3:2);
  by('mode').setAttribute('aria-pressed',String(mode==='source'));
  accessible('close',9);accessible('prev',5);accessible('next',6);
  button('download',7);button('save',8);button('keep',18);button('discard',17);
  by('confirm-text').textContent=t(16);
  query.placeholder=t(4);query.setAttribute('aria-label',t(4));
  source.setAttribute('aria-label',t(3));outline.setAttribute('aria-label',t(1));
  by('title').textContent=file?.name||t(0);
  by('title').title=file?.name||'';
  if(file){
   const size=Number.isSafeInteger(file.size)?file.size:utf8.encode(saved).length;
   by('size').textContent=size<1024?size+' B':new Intl.NumberFormat(lang,{maximumFractionDigits:1}).format(size/1024)+' KiB';
  }
  by('save').hidden=!editable;
  by('save').disabled=!dirty()||busy;
  source.readOnly=!editable||busy;
  by('download').disabled=typeof download!=='function';
  by('status').textContent=status!==null?t(status):busy?t(12):dirty()?t(11):previewFailed?t(21):!editable?t(19):'';
 }
 function clearMatches(){
  for(const m of marks)m.replaceWith(document.createTextNode(m.textContent));
  if(marks.length)preview.normalize();
  marks=[];matches=[];active=-1;truncated=false;
 }
 function renderOutline(){
  const list=document.createDocumentFragment();
  if(!headings.length){const p=document.createElement('p');p.textContent=t(10);list.append(p);}
  for(const [i,h] of headings.entries()){
   const item=document.createElement('button');item.type='button';item.textContent=h.textContent;
   item.style.setProperty('--mdv-level',String(Number(h.tagName[1])-1));
   item.onclick=()=>{
    if(mode==='source')switchMode('preview');
    if(compact()){focusOutline(false);by('toc').focus({preventScroll:true});}
    scrollTo(headings[i]);
   };
   list.append(item);
  }
  outline.replaceChildren(list);
 }
 function updatePreview(){
  if(rendered===source.value)return;
  clearMatches();
  preview.replaceChildren();previewFailed=false;
  try{renderMarkdown(preview,source.value);}
  catch{preview.textContent=source.value;previewFailed=true;}
  rendered=source.value;
  headings=[...preview.querySelectorAll('h1,h2,h3,h4,h5,h6')];
  renderOutline();
 }
 function scrollTo(node){
  if(!node?.isConnected)return;
  preview.scrollTop+=node.getBoundingClientRect().top-preview.getBoundingClientRect().top-16;
 }
 function updateReadout(){
  by('prev').disabled=by('next').disabled=matches.length===0;
  by('count').textContent=query.value.trim()?matches.length?(active<0?'':(active+1)+'/')+matches.length+(truncated?'+':''):t(20):'';
 }
 function scan(){
  clearTimeout(timer);searchDirty=false;clearMatches();
  const value=query.value.trim();
  if(value){
   const re=new RegExp(literal(value),'giu');
   if(mode==='source'){
    for(const m of source.value.matchAll(re)){
     if(matches.length===maxMatches){truncated=true;break;}
     matches.push([m.index,m.index+m[0].length]);
    }
   }else{
    const walker=document.createTreeWalker(preview,NodeFilter.SHOW_TEXT,{
     acceptNode:n=>n.data&&!n.parentElement?.closest('math,button')?NodeFilter.FILTER_ACCEPT:NodeFilter.FILTER_REJECT,
    });
    const nodes=[];
    while(walker.nextNode())nodes.push(walker.currentNode);
    outer:for(const n of nodes){
     const parts=document.createDocumentFragment();let offset=0;
     for(const m of n.data.matchAll(re)){
      if(matches.length===maxMatches){truncated=true;break;}
      parts.append(n.data.slice(offset,m.index));
      const mark=document.createElement('mark');mark.className='mdv-match';mark.textContent=m[0];parts.append(mark);
      marks.push(mark);matches.push(mark);offset=m.index+m[0].length;
     }
     if(offset>0){parts.append(n.data.slice(offset));n.replaceWith(parts);}
     if(truncated)break outer;
    }
   }
  }
  updateReadout();
 }
 function advance(direction){
  if(searchDirty)scan();
  if(!matches.length)return;
  marks[active]?.removeAttribute('data-current');
  active=active<0?(direction<0?matches.length-1:0):(active+direction+matches.length)%matches.length;
  if(mode==='source'){
   source.focus({preventScroll:true});source.setSelectionRange(...matches[active]);
  }else{
   const current=matches[active];current.dataset.current='';scrollTo(current);
  }
  updateReadout();
 }
 function switchMode(next){
  mode=next;
  source.hidden=mode!=='source';preview.hidden=mode!=='preview';
  if(mode==='preview')updatePreview();
  scan();renderControls();
 }
 function position(){
  if(!dialog.open)return;
  const v=viewportHost.visualViewport;
  const frame=viewportHost===window?{left:0,top:0}:window.frameElement.getBoundingClientRect();
  const x=(v?.offsetLeft??0)-frame.left,y=(v?.offsetTop??0)-frame.top;
  const left=Math.min(innerWidth,Math.max(0,x)),top=Math.min(innerHeight,Math.max(0,y));
  const right=Math.min(innerWidth,x+(v?.width??viewportHost.innerWidth));
  const bottom=Math.min(innerHeight,y+(v?.height??viewportHost.innerHeight));
  const props={left,top,width:Math.max(0,right-left),height:Math.max(0,bottom-top)};
  for(const [part,value] of Object.entries(props))dialog.style.setProperty('--mdv-visible-'+part,value+'px');
 }
 function watchPosition(active){
  const op=active?'addEventListener':'removeEventListener';
  viewportHost.visualViewport?.[op]('resize',position);
  viewportHost.visualViewport?.[op]('scroll',position);
  window[op]('resize',position);
 }
 function requestClose(){
  if(busy)return;
  if(editable&&dirty()){
   by('confirm').hidden=false;by('keep').focus();return;
  }
  dialog.close();
 }
 by('toc').onclick=()=>focusOutline(outline.hidden);
 by('mode').onclick=()=>switchMode(mode==='preview'?'source':'preview');
 by('prev').onclick=()=>advance(-1);
 by('next').onclick=()=>advance(1);
 query.oninput=()=>{searchDirty=true;clearTimeout(timer);timer=setTimeout(scan,100);};
 query.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();advance(e.shiftKey?-1:1);}};
 source.oninput=()=>{status=null;renderControls();if(query.value){searchDirty=true;clearTimeout(timer);timer=setTimeout(scan,130);}};
 by('close').onclick=requestClose;
 dialog.addEventListener('cancel',e=>{e.preventDefault();requestClose();});
 dialog.addEventListener('close',()=>{
  if(dialog.open)return;
  watchPosition(false);clearTimeout(timer);clearMatches();source.value='';preview.replaceChildren();outline.replaceChildren();
  file=null;saved='';rendered=null;headings=[];by('confirm').hidden=true;
 });
 by('keep').onclick=()=>{by('confirm').hidden=true;by('close').focus();};
 by('discard').onclick=()=>{if(!busy)dialog.close();};
 by('download').onclick=async()=>{
  if(!file||typeof download!=='function')return;
  const before=file;
  try{await download(before);}
  catch{if(file===before&&dialog.open){status=15;renderControls();}}
 };
 by('save').onclick=async()=>{
  if(!editable||busy||!dirty()||!file)return;
  busy=true;status=null;by('confirm').hidden=true;renderControls();
  const next=source.value;
  try{
   const updated=await save(file,next);
   if(disposed)return;
   if(!updated)throw Error('MARKDOWN_SAVE_RESULT_REQUIRED');
   file=updated;saved=next;status=13;
  }catch{if(!disposed)status=14;}
  finally{busy=false;if(!disposed)renderControls();}
 };
 function setLanguage(language){
  lang=languages[language]||String(language).toLowerCase().split('-')[0];
  if(!labels[lang])lang='en';
  renderControls();renderOutline();updateReadout();
 }
 setLanguage(language);
 return {
  open({file:attachment,text,editable:allowEdit=false}){
   if(disposed||dialog.open||!attachment)return false;
   file=attachment;editable=Boolean(allowEdit&&typeof save==='function');busy=false;status=null;
   query.value='';source.value=String(text??'');saved=source.value;rendered=null;previewFailed=false;
   focusOutline(false);switchMode('preview');dialog.showModal();viewportHost=window.frameElement?window.parent:window;
   position();watchPosition(true);preview.scrollTop=0;source.scrollTop=0;
   return true;
  },
  setLanguage,
  close:requestClose,
  dispose(){disposed=true;watchPosition(false);clearTimeout(timer);if(dialog.open)dialog.close();dialog.remove();},
 };
}

