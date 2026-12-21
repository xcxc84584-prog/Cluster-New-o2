import {createMarkdownMathLayout} from './markdown-math-layout.mjs';
// Markdown attachment UI. All writes and downloads are delegated to the chat host.
import {viewerZoom} from "./viewer-zoom.mjs";
import {RENDER_POLICY} from "../core/ai-main-core.mjs";
const labels = {
 zh:['Markdown 文件','目錄','瀏覽','原始碼','搜尋文件','上一筆','下一筆','下載','儲存','關閉','沒有標題','尚未儲存','儲存中…','已儲存','無法儲存，修改仍保留。','無法下載。','捨棄修改？','捨棄','繼續編輯','唯讀','無相符結果','無法顯示預覽，可切到原始碼。'],
 en:['Markdown document','Outline','Preview','Source','Search document','Previous match','Next match','Download','Save','Close','No headings','Unsaved changes','Saving…','Saved','Could not save. Your edits are still here.','Could not download.','Discard unsaved changes?','Discard','Keep editing','Read only','No matches','Preview unavailable. Switch to Source.'],
 fr:['Document Markdown','Sommaire','Aperçu','Source','Rechercher','Résultat précédent','Résultat suivant','Télécharger','Enregistrer','Fermer','Aucun titre','Modifications non enregistrées','Enregistrement…','Enregistré','Échec de l’enregistrement. Modifications conservées.','Échec du téléchargement.','Abandonner les modifications ?','Abandonner','Continuer','Lecture seule','Aucun résultat','Aperçu indisponible. Passez en mode Source.'],
 ja:['Markdown 文書','目次','プレビュー','ソース','文書内を検索','前の結果','次の結果','ダウンロード','保存','閉じる','見出しなし','未保存の変更','保存中…','保存済み','保存できませんでした。変更は保持されています。','ダウンロードできませんでした。','未保存の変更を破棄しますか？','破棄','編集を続ける','読み取り専用','一致なし','プレビューできません。ソースを開いてください。'],
 es:['Documento Markdown','Índice','Vista previa','Código fuente','Buscar documento','Coincidencia anterior','Siguiente coincidencia','Descargar','Guardar','Cerrar','Sin encabezados','Cambios sin guardar','Guardando…','Guardado','No se pudo guardar. Se conservaron los cambios.','No se pudo descargar.','¿Descartar los cambios?','Descartar','Seguir editando','Solo lectura','Sin coincidencias','Vista previa no disponible. Abre el código fuente.'],
 hi:['Markdown दस्तावेज़','विषय-सूची','पूर्वावलोकन','स्रोत','दस्तावेज़ खोजें','पिछला परिणाम','अगला परिणाम','डाउनलोड','सहेजें','बंद करें','कोई शीर्षक नहीं','बदलाव सहेजे नहीं गए','सहेजा जा रहा है…','सहेजा गया','सहेज नहीं सके। बदलाव अभी मौजूद हैं।','डाउनलोड नहीं हो सका।','बिना सहेजे बदलाव हटाएँ?','हटाएँ','संपादन जारी रखें','केवल पढ़ें','कोई परिणाम नहीं','पूर्वावलोकन उपलब्ध नहीं है। स्रोत खोलें।'],
};
const languages = ['zh','en','fr','ja','es','hi'];
const largeNotice={zh:'大文件：僅顯示部分原始碼，請下載完整原檔。',en:'Large file: partial source preview; download the full original.',fr:'Fichier volumineux : aperçu source partiel ; téléchargez l’original complet.',ja:'大容量ファイル：ソースの一部を表示。完全な原本をダウンロードしてください。',es:'Archivo grande: vista parcial del código; descargue el original completo.',hi:'बड़ी फ़ाइल: आंशिक स्रोत पूर्वावलोकन; पूरी मूल फ़ाइल डाउनलोड करें।'};
const outlineLabels={
 zh:['關閉目錄','展開：','收合：'],en:['Close outline','Expand: ','Collapse: '],fr:['Fermer le sommaire','Développer : ','Replier : '],
 ja:['目次を閉じる','展開：','折りたたむ：'],es:['Cerrar índice','Expandir: ','Contraer: '],hi:['विषय-सूची बंद करें','खोलें: ','समेटें: '],
};
const icons=Object.freeze({
 toc:'M9 5h12M9 12h12M9 19h12M3 5h2M3 12h2M3 19h2',
 source:'m8 6-6 6 6 6m8-12 6 6-6 6m-3-14-2 16',
 preview:'M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
 download:'M12 3v12m-5-5 5 5 5-5M4 17v3h16v-3',
 save:'M5 3h12l4 4v14H3V3zm2 0v6h9V3M7 21v-8h10v8',
 close:'m6 6 12 12M18 6 6 18',
 previous:'m6 15 6-6 6 6',
 next:'m6 9 6 6 6-6',
});
const maxMatches=1000;
const literal=s=>s.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&');
const utf8=new TextEncoder();
const element=(tag,cls)=>Object.assign(document.createElement(tag),{className:cls});
function makeOutline(headings){
 const roots=[], parents=[];
 headings.forEach((heading,index)=>{
  const level=Number(heading.tagName[1]), row={heading,index,level,children:[]};
  while(parents.length&&parents.at(-1).level>=level)parents.pop();
  (parents.at(-1)?.children||roots).push(row);parents.push(row);
 });
 return roots;
}
function headingText(heading){
 if(!heading.querySelector('math'))return heading.textContent.trim();
 const copy=heading.cloneNode(true);
 copy.querySelectorAll('annotation,annotation-xml').forEach(node=>node.remove());
 return copy.textContent.trim();
}

export function createMarkdownViewer({renderMarkdown,download,save,language='en'}){
 if(typeof renderMarkdown!=='function')throw new TypeError('MARKDOWN_RENDERER_REQUIRED');
 const dialog=document.createElement('dialog');
 dialog.className='mdv';
 dialog.dataset.markdownViewerVersion='V42';
 // Static markup only. File names, diagnostics and search content never enter HTML.
 dialog.innerHTML='<div class="mdv-header"><button type="button" id="mdv-toc" aria-controls="mdv-outline"></button><div class="mdv-meta"><h2 id="mdv-title"></h2><small id="mdv-size"></small></div><div class="mdv-header-actions"><button type="button" id="mdv-download"></button><button type="button" id="mdv-close" autofocus>×</button></div></div>'
  +'<div class="mdv-main"><nav id="mdv-outline" aria-labelledby="mdv-outline-title" hidden><div class="mdv-outline-header"><h3 id="mdv-outline-title"></h3><button type="button" id="mdv-outline-close">×</button></div><div id="mdv-outline-list"></div></nav><div id="mdv-preview"><div class="mdv-extent"><article class="markdown" id="mdv-document" data-mdv-document></article></div></div><textarea id="mdv-source" spellcheck="false" hidden></textarea><span id="mdv-status" role="status"></span></div>'
  +'<div class="mdv-tools"><button type="button" id="mdv-save"></button><button type="button" id="mdv-mode"></button><div class="mdv-search"><input id="mdv-query" type="search" maxlength="128" autocomplete="off"><span id="mdv-count" role="status"></span></div><button type="button" id="mdv-prev">↑</button><button type="button" id="mdv-next">↓</button></div>'
  +'<div class="mdv-confirm" id="mdv-confirm" hidden><span id="mdv-confirm-text"></span><button type="button" id="mdv-keep"></button><button type="button" id="mdv-discard"></button></div>';
 dialog.setAttribute('aria-labelledby','mdv-title');
 document.body.append(dialog);
 const by=id=>dialog.querySelector('#mdv-'+id);
 const source=by('source'), preview=by('preview'), outline=by('outline'), outlineList=by('outline-list'), query=by('query');
 const documentLayer=by('document'),extent=documentLayer.parentElement;
 const mathLayout=createMarkdownMathLayout(documentLayer);
 let scale=1,baseWidth=0,baseHeight=0;
 function sizeExtent(){
  if(!baseWidth)return;
  extent.style.width=Math.round(baseWidth*scale)+'px';
  extent.style.height=Math.ceil(baseHeight*scale)+'px';
 }
 function measure(){
  const width=preview.clientWidth;
  if(!width)return;
  if(width!==baseWidth){baseWidth=width;documentLayer.style.width=width+'px';}
  baseHeight=documentLayer.offsetHeight;sizeExtent();
 }
 const resize=new ResizeObserver(measure);resize.observe(preview);resize.observe(documentLayer);
 const palette=new MutationObserver(()=>{
  for(const diagram of documentLayer.querySelectorAll('.md-mermaid-inline'))diagram.dispatchEvent(new Event('mdv-palette'));
 });
 for(const element of [document.documentElement,document.body])palette.observe(element,{attributes:true});
 let lang='en',file,editable=false,large=false,mode='preview',saved='',rendered=null,busy=false,disposed=false,headings=[];
 let marks=[],matches=[],active=-1,truncated=false,timer,searchDirty=false,status=null,previewFailed=false;
 let viewportHost=window,outlineRoots=[],selectedChapter=null;
 const zoom=viewerZoom(dialog,{region:()=>preview,anchor:()=>documentLayer,
  enabled:()=>mode==='preview',pan:true,draw:value=>{
   scale=value;documentLayer.style.transform=value===1?'':'scale('+value+')';
   preview.toggleAttribute('data-zoomed',value>1);sizeExtent();
  }});
 const viewScroll={preview:0,source:0};
 const collapsed=new Set(),chapterButtons=new Map();
 const t=i=>(labels[lang]||labels.en)[i];
 const dirty=()=>source.value!==saved;
 const button=(id,i)=>{by(id).textContent=t(i);};
 const accessible=(id,i)=>{const e=by(id);e.title=t(i);e.setAttribute('aria-label',t(i));};
 function focusOutline(open,{moveFocus=false}={}){
  outline.hidden=!open;
  by('toc').setAttribute('aria-expanded',String(open));
  if(moveFocus)(open?by('outline-close'):by('toc')).focus({preventScroll:true});
 }
 function setIcon(id,name){
  const b=by(id);
  if(b.dataset.mdvIcon===name)return;
  b.dataset.mdvIcon=name;
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');
  path.setAttribute('d',icons[name]);svg.append(path);b.replaceChildren(svg);
 }
 function renderControls(){
  const sourceMode=mode==='source';
  for(const [id,name,label] of [
   ['toc','toc',1],['mode',sourceMode?'preview':'source',sourceMode?2:3],['close','close',9],
   ['prev','previous',5],['next','next',6],['download','download',7],['save','save',8],
  ]){setIcon(id,name);accessible(id,label);}
  setIcon('outline-close','close');
  by('mode').setAttribute('aria-pressed',String(sourceMode));
  button('keep',18);button('discard',17);
  by('confirm-text').textContent=t(16);
  query.placeholder=t(4);query.setAttribute('aria-label',t(4));
  source.setAttribute('aria-label',t(3));
  by('outline-title').textContent=t(1);
  by('outline-close').setAttribute('aria-label',outlineLabels[lang][0]);
  by('outline-close').title=outlineLabels[lang][0];
  by('title').textContent=file?.name||t(0);
  by('title').title=file?.name||'';
  if(file){
   const size=Number.isSafeInteger(file.size)?file.size:utf8.encode(saved).length;
   by('size').textContent=size<1024?size+' B':new Intl.NumberFormat(lang,{maximumFractionDigits:1}).format(size/1024)+' KiB';
  }
  by('save').disabled=!editable||!dirty()||busy;
  source.readOnly=!editable||busy;
  by('download').disabled=typeof download!=='function';
  by('toc').disabled=by('mode').disabled=large;
  by('status').textContent=status!==null?t(status):large?largeNotice[lang]:busy?t(12):dirty()?t(11):previewFailed?t(21):!editable?t(19):'';
 }
 function clearMatches(){
  for(const m of marks)m.replaceWith(document.createTextNode(m.textContent));
  if(marks.length)documentLayer.normalize();
  marks=[];matches=[];active=-1;truncated=false;
 }
 function renderOutline(){
  const previousScroll=outlineList.scrollTop;
  chapterButtons.clear();
  if(!outlineRoots.length){
   const empty=element('p','mdv-outline-empty');empty.textContent=t(10);outlineList.replaceChildren(empty);return;
  }
  function group(rows,depth=0){
   const list=element('ul','mdv-outline-group');
   for(const node of rows){
    const {heading,index,children}=node;
    const li=element('li','mdv-outline-item'), row=element('div','mdv-outline-row');
    row.style.setProperty('--mdv-depth',String(depth));
    const title=headingText(heading)||t(10), item=element('button','mdv-outline-jump');
    item.type='button';item.textContent=title;chapterButtons.set(index,item);
    if(selectedChapter===index)item.setAttribute('aria-current','location');
    item.onclick=()=>{
     if(mode==='source')switchMode('preview');
     chapterButtons.get(selectedChapter)?.removeAttribute('aria-current');
     selectedChapter=index;chapterButtons.get(index)?.setAttribute('aria-current','location');
     // Heading navigation is independent of the user's outline visibility.
     scrollTo(headings[index]);
    };
    if(children.length){
     const toggle=element('button','mdv-outline-branch'), kids=group(children,depth+1);
     const marker=element('span','mdv-outline-arrow');marker.setAttribute('aria-hidden','true');
     toggle.append(marker);toggle.type='button';kids.id='mdv-outline-group-'+index;
     toggle.setAttribute('aria-controls',kids.id);
     function applyBranch(){
      const open=!collapsed.has(index);
      kids.hidden=!open;toggle.setAttribute('aria-expanded',String(open));
      toggle.setAttribute('aria-label',outlineLabels[lang][open?2:1]+title);
     }
     toggle.onclick=()=>{if(collapsed.has(index))collapsed.delete(index);else collapsed.add(index);applyBranch();};
     applyBranch();row.append(toggle,item);li.append(row,kids);
    }else{
     const dot=element('span','mdv-outline-leaf');dot.setAttribute('aria-hidden','true');
     row.append(dot,item);li.append(row);
    }
    list.append(li);
   }
   return list;
  }
  outlineList.replaceChildren(group(outlineRoots));
  outlineList.scrollTop=previousScroll;
 }
 function updatePreview(){
  if(rendered===source.value)return;
  clearMatches();
  documentLayer.replaceChildren();previewFailed=false;
  try{renderMarkdown(documentLayer,source.value);}
  catch{documentLayer.textContent=source.value;previewFailed=true;}
  rendered=source.value;
  mathLayout.refresh();
  headings=[...preview.querySelectorAll('h1,h2,h3,h4,h5,h6')];
  outlineRoots=makeOutline(headings);collapsed.clear();selectedChapter=null;renderOutline();
 }
 function scrollTo(node){
  if(!node?.isConnected)return;
  preview.scrollTop+=node.getBoundingClientRect().top-preview.getBoundingClientRect().top-16;
  if(scale>1)preview.scrollLeft=Math.max(0,preview.scrollLeft+node.getBoundingClientRect().left-preview.getBoundingClientRect().left-16);
 }
 function updateReadout(){
  by('prev').disabled=by('next').disabled=matches.length===0;
  const count=by('count');count.textContent=query.value.trim()?matches.length?(active<0?'':(active+1)+'/')+matches.length+(truncated?'+':''):t(20):'';count.title=count.textContent;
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
  if(dialog.open&&mode!==next){
   viewScroll[mode]=mode==='source'?source.scrollTop:preview.scrollTop/scale;
   zoom.reset();preview.scrollLeft=0;
  }
  mode=next;
  source.hidden=mode!=='source';preview.hidden=mode!=='preview';
  if(mode==='preview')updatePreview();
  scan();renderControls();
  (mode==='source'?source:preview).scrollTop=viewScroll[mode];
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
 by('toc').onclick=()=>{if(outline.hidden&&mode==='source')updatePreview();focusOutline(outline.hidden,{moveFocus:true});};
 by('outline-close').onclick=()=>focusOutline(false,{moveFocus:true});
 by('mode').onclick=()=>switchMode(mode==='preview'?'source':'preview');
 by('prev').onclick=()=>advance(-1);
 by('next').onclick=()=>advance(1);
 query.oninput=()=>{searchDirty=true;clearTimeout(timer);timer=setTimeout(scan,100);};
 query.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();advance(e.shiftKey?-1:1);}};
 source.oninput=()=>{status=null;renderControls();if(query.value){searchDirty=true;clearTimeout(timer);timer=setTimeout(scan,130);}};
 by('close').onclick=requestClose;
 dialog.addEventListener('cancel',e=>{
  e.preventDefault();
  if(by('confirm').hidden&&!outline.hidden){focusOutline(false,{moveFocus:true});return;}
  requestClose();
 });
 dialog.addEventListener('close',()=>{
  if(dialog.open)return;
  watchPosition(false);clearTimeout(timer);clearMatches();source.value='';mathLayout.clear();documentLayer.replaceChildren();outlineList.replaceChildren();focusOutline(false);
  file=null;large=false;saved='';rendered=null;headings=[];outlineRoots=[];collapsed.clear();chapterButtons.clear();selectedChapter=null;by('confirm').hidden=true;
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
   file=attachment;large=Number.isSafeInteger(file.size)&&file.size>RENDER_POLICY.markdownRenderBytes;editable=Boolean(!large&&allowEdit&&typeof save==='function');busy=false;status=null;
   query.value='';const raw=String(text??'');source.value=large?raw.slice(0,RENDER_POLICY.markdownSourcePreviewBytes):raw;saved=source.value;rendered=null;previewFailed=false;
   zoom.reset();viewScroll.preview=viewScroll.source=0;
   focusOutline(false);switchMode(large?'source':'preview');dialog.showModal();viewportHost=window.frameElement?window.parent:window;
   position();measure();watchPosition(true);preview.scrollLeft=0;preview.scrollTop=0;source.scrollTop=0;
   return true;
  },
  setLanguage,
  close:requestClose,
  dispose(){disposed=true;zoom.dispose();resize.disconnect();palette.disconnect();mathLayout.dispose();watchPosition(false);clearTimeout(timer);if(dialog.open)dialog.close();dialog.remove();},
 };
}

