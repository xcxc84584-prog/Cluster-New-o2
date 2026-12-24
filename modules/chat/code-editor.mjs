// Code Editor V4 UI Adapter (PRD-03, 06, 09, 11–15, 20, 28, 30).
// Uses lazy-loaded CodeMirror 6 core + per-language chunks (shared @codemirror/state).
// Zero untrusted innerHTML; all writes, reads, downloads, and auth stay in DocumentSession/IO.
import {CODE_EDITOR_POLICY} from '../core/ai-main-core.mjs';
import {
 classifyCodeEditorFile,
 extractFallbackOutline,
 extractOutlineFromSyntaxTree,
 searchDocumentText,
} from '../code-editor/core.mjs';
import {createDocumentSession} from '../code-editor/session.mjs';
import {
 VIEWER_LANGUAGES,
 createSvgIcon,
 detectBgLuminance,
 formatByteSize,
 normalizeViewerLang,
 watchDialogViewport,
} from './viewer-shell.mjs';

const ALLOWED_BUNDLES=new Set(['javascript','json','html','css','python','cpp','markdown','shell']);

const LABELS=Object.freeze({
 zh:{
  outline:'大綱',outlineTitle:'檔案大綱 · 符號定位',noSymbols:'尚未找到函數、類別或區塊',
  download:'下載',close:'關閉',save:'儲存',wrap:'自動換行',goto:'行數',gotoLabel:'跳至行數',
  search:'搜尋關鍵字',prev:'上一筆',next:'下一筆',
  editable:'可編輯',readonly:'唯讀',unsaved:'尚未儲存',saving:'儲存中…',saved:'已儲存',
  saveFailed:'無法儲存，草稿仍保留。',downloadFailed:'無法下載。',openFailed:'無法開啟檔案，可能包含無效 UTF-8 或二進位資料。',
  conflict:'檔案版本衝突，已保留你的草稿。',reload:'載入最新',copyDraft:'複製草稿',dismiss:'略過',
  discardPrompt:'捨棄尚未儲存的修改？',keep:'繼續編輯',discard:'捨棄',
  noMatch:'0',copied:'已複製草稿',loading:'載入中…',
 },
 en:{
  outline:'Outline',outlineTitle:'File outline · Symbols',noSymbols:'No functions, classes, or sections found',
  download:'Download',close:'Close',save:'Save',wrap:'Word wrap',goto:'Line',gotoLabel:'Go to line',
  search:'Search keyword',prev:'Previous match',next:'Next match',
  editable:'Editable',readonly:'Read only',unsaved:'Unsaved changes',saving:'Saving…',saved:'Saved',
  saveFailed:'Could not save. Your draft is preserved.',downloadFailed:'Could not download.',openFailed:'Could not open file (invalid UTF-8 or binary content).',
  conflict:'Version conflict detected. Your draft is preserved.',reload:'Reload latest',copyDraft:'Copy draft',dismiss:'Dismiss',
  discardPrompt:'Discard unsaved changes?',keep:'Keep editing',discard:'Discard',
  noMatch:'0',copied:'Draft copied',loading:'Loading…',
 },
 fr:{
  outline:'Plan',outlineTitle:'Plan du fichier · Symboles',noSymbols:'Aucune fonction, classe ou section',
  download:'Télécharger',close:'Fermer',save:'Enregistrer',wrap:'Retour à la ligne',goto:'Ligne',gotoLabel:'Aller à la ligne',
  search:'Rechercher',prev:'Précédent',next:'Suivant',
  editable:'Modifiable',readonly:'Lecture seule',unsaved:'Non enregistré',saving:'Enregistrement…',saved:'Enregistré',
  saveFailed:'Échec de l’enregistrement. Brouillon conservé.',downloadFailed:'Échec du téléchargement.',openFailed:'Impossible d’ouvrir le fichier (UTF-8 invalide ou binaire).',
  conflict:'Conflit de version. Brouillon conservé.',reload:'Recharger',copyDraft:'Copier brouillon',dismiss:'Ignorer',
  discardPrompt:'Abandonner les modifications ?',keep:'Continuer',discard:'Abandonner',
  noMatch:'0',copied:'Brouillon copié',loading:'Chargement…',
 },
 ja:{
  outline:'アウトライン',outlineTitle:'ファイル構成 · シンボル',noSymbols:'関数・クラス・セクションが見つかりません',
  download:'ダウンロード',close:'閉じる',save:'保存',wrap:'折り返し',goto:'行',gotoLabel:'行へ移動',
  search:'キーワード検索',prev:'前の一致',next:'次の一致',
  editable:'編集可能',readonly:'読み取り専用',unsaved:'未保存',saving:'保存中…',saved:'保存済み',
  saveFailed:'保存できませんでした。下書きは保持されています。',downloadFailed:'ダウンロードできませんでした。',openFailed:'ファイルを開けません（無効な UTF-8 またはバイナリ）。',
  conflict:'バージョン競合。下書きは保持されています。',reload:'最新を再読込',copyDraft:'下書きをコピー',dismiss:'閉じる',
  discardPrompt:'未保存の変更を破棄しますか？',keep:'編集を続ける',discard:'破棄',
  noMatch:'0',copied:'下書きをコピーしました',loading:'読み込み中…',
 },
 es:{
  outline:'Esquema',outlineTitle:'Esquema del archivo · Símbolos',noSymbols:'No se encontraron funciones, clases ni secciones',
  download:'Descargar',close:'Cerrar',save:'Guardar',wrap:'Ajuste de línea',goto:'Línea',gotoLabel:'Ir a línea',
  search:'Buscar palabra clave',prev:'Anterior',next:'Siguiente',
  editable:'Editable',readonly:'Solo lectura',unsaved:'Sin guardar',saving:'Guardando…',saved:'Guardado',
  saveFailed:'No se pudo guardar. Tu borrador se conserva.',downloadFailed:'No se pudo descargar.',openFailed:'No se pudo abrir (UTF-8 inválido o binario).',
  conflict:'Conflicto de versión. Tu borrador se conserva.',reload:'Recargar última',copyDraft:'Copiar borrador',dismiss:'Omitir',
  discardPrompt:'¿Descartar los cambios sin guardar?',keep:'Seguir editando',discard:'Descartar',
  noMatch:'0',copied:'Borrador copiado',loading:'Cargando…',
 },
 hi:{
  outline:'रूपरेखा',outlineTitle:'फ़ाइल रूपरेखा · प्रतीक',noSymbols:'कोई फ़ंक्शन, क्लास या अनुभाग नहीं मिला',
  download:'डाउनलोड',close:'बंद करें',save:'सहेजें',wrap:'लाइन लपेटें',goto:'पंक्ति',gotoLabel:'पंक्ति पर जाएँ',
  search:'खोजें',prev:'पिछला परिणाम',next:'अगला परिणाम',
  editable:'संपादन योग्य',readonly:'केवल पढ़ें',unsaved:'असहेजे बदलाव',saving:'सहेजा जा रहा है…',saved:'सहेजा गया',
  saveFailed:'सहेज नहीं सके। आपका मसौदा सुरक्षित है।',downloadFailed:'डाउनलोड नहीं हो सका।',openFailed:'फ़ाइल नहीं खुल सकी (अमान्य UTF-8 या बाइनरी)।',
  conflict:'संस्करण टकराव। आपका मसौदा सुरक्षित है।',reload:'नवीनतम लोड करें',copyDraft:'मसौदा कॉपी करें',dismiss:'हटाएँ',
  discardPrompt:'बिना सहेजे बदलाव हटाएँ?',keep:'संपादन जारी रखें',discard:'हटाएँ',
  noMatch:'0',copied:'मसौदा कॉपी किया गया',loading:'लोड हो रहा है…',
 },
});

const ICONS=Object.freeze({
 outline:['M8 6h13M8 12h13M8 18h13','M3 6h.01M3 12h.01M3 18h.01'],
 download:['M12 3v12m-5-5 5 5 5-5','M5 17v4h14v-4'],
 close:['M6 6l12 12M18 6 6 18'],
 save:['M5 3h12l4 4v14H3V3h2z','M7 3v7h10V3M7 21v-8h10v8'],
 wrap:['M3 6h18M3 10h13a4 4 0 0 1 0 8H9','m12 15-3 3 3 3M3 14h4'],
 prev:['m5 15 7-7 7 7'],
 next:['m5 9 7 7 7-7'],
});

const defaultLoadCore=()=>import('../codemirror/core.mjs');
const defaultLoadLanguage=bundle=>{
 if(!ALLOWED_BUNDLES.has(bundle))return Promise.resolve(null);
 return import(`../codemirror/lang-${bundle}.mjs`);
};

function makeSyntaxHighlightStyle(cm){
 const {HighlightStyle,tags}=cm;
 return HighlightStyle.define([
  {tag:[tags.keyword,tags.controlKeyword,tags.operatorKeyword,tags.definitionKeyword,tags.modifier],color:'var(--ce-kw)'},
  {tag:[tags.string,tags.special(tags.string),tags.character,tags.attributeValue],color:'var(--ce-str)'},
  {tag:[tags.comment,tags.lineComment,tags.blockComment,tags.docComment],color:'var(--ce-com)',fontStyle:'italic'},
  {tag:[tags.number,tags.integer,tags.float,tags.bool,tags.atom],color:'var(--ce-num)'},
  {tag:[tags.function(tags.variableName),tags.function(tags.propertyName)],color:'var(--ce-fn)'},
  {tag:[tags.typeName,tags.className,tags.namespace],color:'var(--ce-type)'},
  {tag:[tags.propertyName,tags.attributeName],color:'var(--ce-prop)'},
  {tag:[tags.operator,tags.punctuation],color:'var(--ce-op)'},
  {tag:[tags.tagName,tags.angleBracket],color:'var(--ce-tag)'},
 ]);
}

export function createCodeEditor({
 language='en',
 openModal=null,
 loadCore=defaultLoadCore,
 loadLanguage=defaultLoadLanguage,
 audit=()=>true,
 actorId=null,
 source='chat',
}={}){
 let lang=normalizeViewerLang(language,VIEWER_LANGUAGES);
 let disposed=false;
 let cmPromise=null;
 let cm=null;
 let view=null;
 let session=null;
 let activeLangInfo=null;
 let wrapped=false;
 let outlineOpen=false;
 let searchMatches=[];
 let searchTruncated=false;
 let searchIndex=-1;
 let searchTimer=null;
 let outlineTimer=null;
 let statusTimer=null;
 let jumpTimer=null;
 let returnFocus=null;
 let openingEpoch=0;
 let languageEpoch=0;
 let saving=false;
 let closingConfirm=false;
 let currentStatusKey=null;
 let customStatusText=null;
 let collapsedSymbols=new Set();

 // Compartments & StateEffects initialized once CodeMirror core loads.
 let editableCompartment=null;
 let readOnlyCompartment=null;
 let wrapCompartment=null;
 let langCompartment=null;
 let setSearchEffect=null;
 let searchField=null;
 let setJumpLineEffect=null;
 let jumpLineField=null;

 const dialog=document.createElement('dialog');
 dialog.className='codev';
 dialog.dataset.localViewer='';
 dialog.dataset.codeEditorVersion='V4';
 dialog.setAttribute('aria-labelledby','codev-title');

 // Build static V4 DOM strictly with safe DOM APIs (zero untrusted HTML).
 const makeEl=(tag,props={},children=[])=>{
  const node=document.createElement(tag);
  for(const [k,v] of Object.entries(props)){
   if(k==='className')node.className=v;
   else if(k.startsWith('aria-')||k.startsWith('data-')||k==='type'||k==='id'||k==='inputMode'||k==='min'||k==='autocomplete'||k==='maxLength')node.setAttribute(k==='inputMode'?'inputmode':k==='maxLength'?'maxlength':k,String(v));
   else node[k]=v;
  }
  for(const ch of children)if(ch!=null)node.append(ch);
  return node;
 };

 const makeIconBtn=(id,iconName)=>{
  const btn=makeEl('button',{id,type:'button'},[createSvgIcon(ICONS[iconName],{size:20,strokeWidth:1.8,className:'codev-icon'})]);
  return btn;
 };

 const outlineToggle=makeIconBtn('codev-outline-toggle','outline');
 outlineToggle.setAttribute('aria-controls','codev-outline');
 outlineToggle.setAttribute('aria-expanded','false');
 const titleEl=makeEl('h2',{id:'codev-title'});
 const subEl=makeEl('small',{id:'codev-meta-sub'});
 const metaBox=makeEl('div',{className:'codev-meta'},[titleEl,subEl]);
 const downloadBtn=makeIconBtn('codev-download','download');
 const closeBtn=makeIconBtn('codev-close','close');
 const topBar=makeEl('header',{className:'codev-top'},[outlineToggle,metaBox,downloadBtn,closeBtn]);

 const outlineTitleEl=makeEl('h3',{className:'codev-outline-title'});
 const outlineListEl=makeEl('div',{id:'codev-outline-list'});
 const outlineAside=makeEl('aside',{id:'codev-outline',hidden:true},[outlineTitleEl,outlineListEl]);
 const outlineShade=makeEl('div',{id:'codev-outline-shade','aria-hidden':'true'});
 const editorHost=makeEl('div',{id:'codev-host'});

 const statusEl=makeEl('span',{id:'codev-status',role:'status','aria-live':'polite'});

 const conflictText=makeEl('span',{id:'codev-conflict-text'});
 const conflictReloadBtn=makeEl('button',{id:'codev-conflict-reload',type:'button'});
 const conflictCopyBtn=makeEl('button',{id:'codev-conflict-copy',type:'button'});
 const conflictDismissBtn=makeEl('button',{id:'codev-conflict-dismiss',type:'button'});
 const conflictBox=makeEl('div',{id:'codev-conflict',className:'codev-overlay',hidden:true},[conflictText,conflictReloadBtn,conflictCopyBtn,conflictDismissBtn]);

 const confirmText=makeEl('span',{id:'codev-confirm-text'});
 const keepBtn=makeEl('button',{id:'codev-keep',type:'button'});
 const discardBtn=makeEl('button',{id:'codev-discard',type:'button'});
 const confirmBox=makeEl('div',{id:'codev-confirm',className:'codev-overlay',hidden:true},[confirmText,keepBtn,discardBtn]);

 const mainArea=makeEl('main',{className:'codev-main'},[outlineAside,outlineShade,editorHost,statusEl,conflictBox,confirmBox]);

 const saveBtn=makeIconBtn('codev-save','save');
 const wrapBtn=makeIconBtn('codev-wrap','wrap');
 wrapBtn.setAttribute('aria-pressed','false');
 const gotoInput=makeEl('input',{id:'codev-goto',type:'number',min:'1',inputMode:'numeric',autocomplete:'off'});
 const searchInput=makeEl('input',{id:'codev-search',type:'search',maxLength:'160',autocomplete:'off'});
 const matchCountEl=makeEl('span',{id:'codev-match-count',role:'status'});
 const searchWrap=makeEl('div',{className:'codev-search-wrap'},[searchInput,matchCountEl]);
 const prevBtn=makeIconBtn('codev-prev','prev');
 const nextBtn=makeIconBtn('codev-next','next');
 const bottomBar=makeEl('footer',{className:'codev-bottom'},[saveBtn,wrapBtn,gotoInput,searchWrap,prevBtn,nextBtn]);

 dialog.append(topBar,mainArea,bottomBar);
 document.body.append(dialog);

 const viewport=watchDialogViewport(dialog,()=>window.frameElement?window.parent:window,'codev');
 const t=key=>(LABELS[lang]||LABELS.en)[key]||key;

 function syncTheme(){
  const lum=detectBgLuminance(document.documentElement);
  dialog.dataset.codevTheme=lum<0.45?'dark':'light';
 }
 const themeObserver=new MutationObserver(syncTheme);
 for(const el of [document.documentElement,document.body])themeObserver.observe(el,{attributes:true,attributeFilter:['style','class']});

 function showStatus(key,customText=null,autoClearMs=0){
  clearTimeout(statusTimer);
  currentStatusKey=key;
  customStatusText=customText;
  statusEl.textContent=customText??(key?t(key):'');
  if(autoClearMs>0){
   statusTimer=setTimeout(()=>{
    if(currentStatusKey===key&&customStatusText===customText){
     currentStatusKey=null;customStatusText=null;renderStatus();
    }
   },autoClearMs);
  }
 }

 function renderStatus(){
  if(customStatusText){statusEl.textContent=customStatusText;return;}
  if(currentStatusKey){statusEl.textContent=t(currentStatusKey);return;}
  const st=session?.getState();
  if(!st)return;
  if(st.pendingSave)statusEl.textContent=t('saving');
  else if(st.dirty&&!st.readonly)statusEl.textContent=t('unsaved');
  else if(st.readonly&&st.state==='READY')statusEl.textContent=t('readonly');
  else statusEl.textContent='';
 }

 function renderControls(){
  const setTip=(btn,key)=>{const txt=t(key);btn.title=txt;btn.setAttribute('aria-label',txt);};
  setTip(outlineToggle,'outline');
  setTip(downloadBtn,'download');
  setTip(closeBtn,'close');
  setTip(saveBtn,'save');
  setTip(wrapBtn,'wrap');
  setTip(prevBtn,'prev');
  setTip(nextBtn,'next');
  outlineTitleEl.textContent=t('outlineTitle');
  gotoInput.placeholder=t('goto');
  gotoInput.setAttribute('aria-label',t('gotoLabel'));
  searchInput.placeholder=t('search');
  searchInput.setAttribute('aria-label',t('search'));
  conflictText.textContent=t('conflict');
  conflictReloadBtn.textContent=t('reload');
  conflictCopyBtn.textContent=t('copyDraft');
  conflictDismissBtn.textContent=t('dismiss');
  confirmText.textContent=t('discardPrompt');
  keepBtn.textContent=t('keep');
  discardBtn.textContent=t('discard');
  outlineToggle.setAttribute('aria-expanded',String(outlineOpen));
  outlineAside.hidden=!outlineOpen;
  outlineShade.classList.toggle('open',outlineOpen);
  wrapBtn.setAttribute('aria-pressed',String(wrapped));

  const st=session?.getState();
  const title=st?.file?.name||'';
  titleEl.textContent=title;
  titleEl.title=title;
  const parts=[];
  if(activeLangInfo?.label)parts.push(activeLangInfo.label);
  if(st?.file)parts.push(formatByteSize(st.file.size,lang));
  if(st?.state==='READY')parts.push(t(st.readonly?'readonly':'editable'));
  subEl.textContent=parts.join(' · ');

  saveBtn.disabled=!st||st.readonly||!st.dirty||st.pendingSave||saving||st.state!=='READY'&&st.state!=='CONFLICT';
  prevBtn.disabled=nextBtn.disabled=searchMatches.length===0;
  renderSearchCount();
  renderStatus();
 }

 function renderSearchCount(){
  const q=searchInput.value;
  if(!q){matchCountEl.textContent='';matchCountEl.title='';return;}
  if(!searchMatches.length){matchCountEl.textContent=t('noMatch');matchCountEl.title=t('noMatch');return;}
  const prefix=searchIndex>=0?(searchIndex+1)+'/':'';
  const text=`${prefix}${searchMatches.length}${searchTruncated?'+':''}`;
  matchCountEl.textContent=text;
  matchCountEl.title=text;
 }

 function setOutlineOpen(open){
  outlineOpen=Boolean(open);
  outlineAside.hidden=!outlineOpen;
  outlineShade.classList.toggle('open',outlineOpen);
  outlineToggle.setAttribute('aria-expanded',String(outlineOpen));
  if(outlineOpen&&view)refreshOutline();
 }

 function renderOutline(items){
  outlineListEl.replaceChildren();
  if(!items.length){
   outlineListEl.append(makeEl('div',{className:'codev-outline-empty',textContent:t('noSymbols')}));
   return;
  }
  const buildGroup=(nodes,depth=0)=>{
   const ul=makeEl('ul',{className:'codev-outline-group'});
   for(const item of nodes){
    const li=makeEl('li');
    const row=makeEl('div',{className:'codev-outline-row'});
    row.style.setProperty('--codev-depth',String(Math.min(depth,6)));
    let kidsEl=null;
    if(item.children?.length){
     kidsEl=buildGroup(item.children,depth+1);
     const isCollapsed=collapsedSymbols.has(item.id);
     kidsEl.hidden=isCollapsed;
     const toggle=makeEl('button',{type:'button',className:'codev-outline-branch',textContent:isCollapsed?'▸':'▾'});
     toggle.setAttribute('aria-expanded',String(!isCollapsed));
     toggle.setAttribute('aria-label',item.name);
     toggle.onclick=()=>{
      const nextCollapsed=!collapsedSymbols.has(item.id);
      if(nextCollapsed)collapsedSymbols.add(item.id);else collapsedSymbols.delete(item.id);
      kidsEl.hidden=nextCollapsed;
      toggle.textContent=nextCollapsed?'▸':'▾';
      toggle.setAttribute('aria-expanded',String(!nextCollapsed));
     };
     row.append(toggle);
    }else{
     row.append(makeEl('span',{className:'codev-outline-leaf',textContent:'•','aria-hidden':'true'}));
    }
    const jumpBtn=makeEl('button',{type:'button',className:'codev-outline-jump'},[
     makeEl('span',{className:'codev-outline-name',textContent:item.name}),
     makeEl('span',{className:'codev-outline-line',textContent:'L'+item.line}),
    ]);
    jumpBtn.title=item.name;
    jumpBtn.onclick=()=>{
     jumpToLine(item.line,{updateInput:true});
     if(dialog.clientWidth<=760)setOutlineOpen(false);
    };
    row.append(jumpBtn);
    li.append(row);
    if(kidsEl)li.append(kidsEl);
    ul.append(li);
   }
   return ul;
  };
  outlineListEl.append(buildGroup(items,0));
 }

 function refreshOutline(){
  if(!view||!cm)return;
  const text=view.state.doc.toString();
  const langId=activeLangInfo?.id||'plain';
  let items=[];
  try{
   const tree=cm.syntaxTree(view.state);
   items=extractOutlineFromSyntaxTree(tree,text,langId,{
    maxItems:CODE_EDITOR_POLICY.maxOutlineItems,
    maxBytes:CODE_EDITOR_POLICY.maxOutlineBytes,
   });
  }catch{
   items=extractFallbackOutline(text,langId,{
    maxItems:CODE_EDITOR_POLICY.maxOutlineItems,
    maxBytes:CODE_EDITOR_POLICY.maxOutlineBytes,
   });
  }
  renderOutline(items);
 }

 function scheduleOutline(){
  if(!outlineOpen)return;
  clearTimeout(outlineTimer);
  outlineTimer=setTimeout(refreshOutline,CODE_EDITOR_POLICY.outlineDebounceMs);
 }

 function dispatchSearchHighlight(){
  if(!view||!setSearchEffect)return;
  view.dispatch({effects:setSearchEffect.of({matches:searchMatches,active:searchIndex})});
 }

 function runSearch({reset=true}={}){
  if(!view)return;
  const query=searchInput.value;
  if(!query){
   searchMatches=[];
   searchTruncated=false;
   searchIndex=-1;
   dispatchSearchHighlight();
   renderControls();
   return;
  }
  const result=searchDocumentText(view.state.doc.toString(),query,{
   maxMatches:CODE_EDITOR_POLICY.maxSearchMatches,
   caseSensitive:false,
  });
  searchMatches=result.matches;
  searchTruncated=result.truncated;
  if(reset)searchIndex=searchMatches.length?0:-1;
  else if(searchIndex>=searchMatches.length)searchIndex=searchMatches.length?0:-1;
  dispatchSearchHighlight();
  renderControls();
 }

 function scheduleSearch(reset=true){
  clearTimeout(searchTimer);
  searchTimer=setTimeout(()=>runSearch({reset}),CODE_EDITOR_POLICY.searchDebounceMs);
 }

 function stepSearch(delta){
  if(!view)return;
  if(!searchMatches.length&&searchInput.value)runSearch({reset:true});
  if(!searchMatches.length)return;
  searchIndex=searchIndex<0?(delta<0?searchMatches.length-1:0):(searchIndex+delta+searchMatches.length)%searchMatches.length;
  const match=searchMatches[searchIndex];
  dispatchSearchHighlight();
  view.dispatch({
   selection:{anchor:match.from,head:match.to},
   effects:cm.EditorView.scrollIntoView(match.from,{y:'center'}),
  });
  renderControls();
 }

 function jumpToLine(lineNumber,{updateInput=false}={}){
  if(!view||!cm)return;
  const n=Number(lineNumber);
  if(!Number.isInteger(n)||n<1||n>view.state.doc.lines)return;
  const line=view.state.doc.line(n);
  if(updateInput)gotoInput.value=String(n);
  clearTimeout(jumpTimer);
  view.dispatch({
   selection:{anchor:line.from},
   effects:[
    cm.EditorView.scrollIntoView(line.from,{y:'center'}),
    setJumpLineEffect.of(line.from),
   ],
  });
  jumpTimer=setTimeout(()=>{
   if(view&&setJumpLineEffect)view.dispatch({effects:setJumpLineEffect.of(null)});
  },850);
 }

 function syncReadonly(){
  if(!view||!cm||!session)return;
  const ro=session.getState().readonly;
  view.dispatch({
   effects:[
    readOnlyCompartment.reconfigure(cm.EditorState.readOnly.of(ro)),
    editableCompartment.reconfigure(cm.EditorView.editable.of(!ro)),
   ],
  });
 }

 async function ensureCodeMirror(){
  if(cm)return cm;
  if(!cmPromise){
   cmPromise=loadCore().then(loaded=>{
    cm=loaded;
    editableCompartment=new cm.Compartment();
    readOnlyCompartment=new cm.Compartment();
    wrapCompartment=new cm.Compartment();
    langCompartment=new cm.Compartment();
    setSearchEffect=cm.StateEffect.define();
    setJumpLineEffect=cm.StateEffect.define();

    const buildDecorations=(doc,state)=>{
     const builder=new cm.RangeSetBuilder();
     const {matches,active}=state;
     for(let i=0;i<matches.length;i++){
      const m=matches[i];
      if(m.from<0||m.to>doc.length||m.from>=m.to)continue;
      builder.add(m.from,m.to,cm.Decoration.mark({class:i===active?'codev-match codev-match-current':'codev-match'}));
     }
     return builder.finish();
    };
    searchField=cm.StateField.define({
     create:()=>({matches:[],active:-1,decos:cm.Decoration.none}),
     update(value,tr){
      let nextMatches=value.matches,nextActive=value.active,changed=false;
      for(const e of tr.effects){
       if(e.is(setSearchEffect)){nextMatches=e.value.matches;nextActive=e.value.active;changed=true;}
      }
      if(changed)return {matches:nextMatches,active:nextActive,decos:buildDecorations(tr.state.doc,{matches:nextMatches,active:nextActive})};
      if(tr.docChanged&&value.decos!==cm.Decoration.none){
       return {...value,decos:value.decos.map(tr.changes)};
      }
      return value;
     },
     provide:f=>cm.EditorView.decorations.from(f,v=>v.decos),
    });

    jumpLineField=cm.StateField.define({
     create:()=>cm.Decoration.none,
     update(decos,tr){
      for(const e of tr.effects){
       if(e.is(setJumpLineEffect)){
        if(e.value===null||e.value>tr.state.doc.length)return cm.Decoration.none;
        const line=tr.state.doc.lineAt(e.value);
        return cm.Decoration.set([cm.Decoration.line({class:'codev-jump-line'}).range(line.from)]);
       }
      }
      return tr.docChanged?decos.map(tr.changes):decos;
     },
     provide:f=>cm.EditorView.decorations.from(f),
    });
    return cm;
   }).catch(err=>{cmPromise=null;throw err;});
  }
  return cmPromise;
 }

 function createEditorView(docText,readonly){
  if(view){view.destroy();view=null;}
  editorHost.replaceChildren();
  const hl=makeSyntaxHighlightStyle(cm);
  const state=cm.EditorState.create({
   doc:docText,
   extensions:[
    cm.lineNumbers(),
    cm.highlightActiveLineGutter(),
    cm.highlightActiveLine(),
    cm.drawSelection(),
    cm.rectangularSelection(),
    cm.history(),
    cm.syntaxHighlighting(hl),
    cm.syntaxHighlighting(cm.defaultHighlightStyle,{fallback:true}),
    cm.keymap.of([
     {key:'Mod-s',preventDefault:true,run:()=>{void handleSave();return true;}},
     cm.indentWithTab,
     ...cm.defaultKeymap,
     ...cm.historyKeymap,
    ]),
    readOnlyCompartment.of(cm.EditorState.readOnly.of(readonly)),
    editableCompartment.of(cm.EditorView.editable.of(!readonly)),
    wrapCompartment.of(wrapped?cm.EditorView.lineWrapping:[]),
    langCompartment.of([]),
    searchField,
    jumpLineField,
    cm.EditorView.updateListener.of(update=>{
     if(update.docChanged&&session){
      session.markDirty(true);
      currentStatusKey=null;
      customStatusText=null;
      renderControls();
      if(searchInput.value)scheduleSearch(false);
      scheduleOutline();
     }
    }),
   ],
  });
  view=new cm.EditorView({state,parent:editorHost});
 }

 async function applyLanguageBundle(langInfo,epoch){
  if(!langInfo?.bundle||!view||!cm)return;
  try{
   const mod=await loadLanguage(langInfo.bundle);
   if(disposed||epoch!==languageEpoch||!view||!mod||typeof mod.createLanguage!=='function')return;
   view.dispatch({effects:langCompartment.reconfigure(mod.createLanguage(langInfo.options))});
   if(outlineOpen)setTimeout(()=>{if(epoch===languageEpoch&&outlineOpen)refreshOutline();},30);
  }catch{/* Graceful fallback to plain text without crashing editor. */}
 }

 async function handleSave(){
  if(!session||!view||saving)return;
  const st=session.getState();
  if(st.readonly||!st.dirty)return;
  saving=true;
  showStatus('saving');
  renderControls();
  try{
   const res=await session.save(()=>view.state.doc.toString());
   if(disposed)return;
   conflictBox.hidden=true;
   if(res.saved||res.noop)showStatus('saved',null,1800);
  }catch(err){
   if(disposed)return;
   const nextState=session.getState();
   if(nextState.state==='CONFLICT'){
    conflictBox.hidden=false;
    showStatus(null,`${t('conflict')} (${err.code})`);
   }else{
    showStatus(null,`${t('saveFailed')} (${err.code||'ERROR'})`);
   }
  }finally{
   saving=false;
   renderControls();
  }
 }

 async function handleReload(){
  if(!session||!view)return;
  try{
   const res=await session.reload();
   if(disposed)return;
   conflictBox.hidden=true;
   const docLen=view.state.doc.length;
   view.dispatch({changes:{from:0,to:docLen,insert:res.text}});
   session.markDirty(false);
   showStatus(null,null);
   if(searchInput.value)runSearch({reset:true});
   if(outlineOpen)refreshOutline();
   renderControls();
  }catch(err){
   showStatus(null,`${t('openFailed')} (${err.code||'ERROR'})`);
  }
 }

 function requestClose(){
  if(saving)return;
  const st=session?.getState();
  if(st&&!st.readonly&&st.dirty&&!closingConfirm){
   closingConfirm=true;
   confirmBox.hidden=false;
   keepBtn.focus({preventScroll:true});
   return;
  }
  confirmBox.hidden=true;
  closingConfirm=false;
  if(dialog.open)dialog.close();
 }

 // Wire controls.
 outlineToggle.onclick=()=>setOutlineOpen(!outlineOpen);
 outlineShade.onclick=()=>setOutlineOpen(false);
 downloadBtn.onclick=async()=>{
  if(!session)return;
  try{await session.download();}
  catch(err){showStatus(null,`${t('downloadFailed')} (${err.code||'ERROR'})`,2400);}
 };
 closeBtn.onclick=requestClose;
 saveBtn.onclick=()=>void handleSave();
 wrapBtn.onclick=()=>{
  wrapped=!wrapped;
  if(view&&cm)view.dispatch({effects:wrapCompartment.reconfigure(wrapped?cm.EditorView.lineWrapping:[])});
  renderControls();
 };
 gotoInput.addEventListener('input',e=>{
  const raw=String(e.target.value||'').trim();
  if(!raw||!/^\d+$/.test(raw))return;
  jumpToLine(Number(raw),{updateInput:false});
 });
 searchInput.addEventListener('input',()=>scheduleSearch(true));
 searchInput.addEventListener('keydown',e=>{
  if(e.key==='Enter'&&!e.isComposing){
   e.preventDefault();
   stepSearch(e.shiftKey?-1:1);
  }
 });
 prevBtn.onclick=()=>stepSearch(-1);
 nextBtn.onclick=()=>stepSearch(1);
 keepBtn.onclick=()=>{confirmBox.hidden=true;closingConfirm=false;closeBtn.focus({preventScroll:true});};
 discardBtn.onclick=()=>{confirmBox.hidden=true;closingConfirm=false;if(dialog.open)dialog.close();};
 conflictReloadBtn.onclick=()=>void handleReload();
 conflictCopyBtn.onclick=async()=>{
  if(!view)return;
  try{await navigator.clipboard.writeText(view.state.doc.toString());showStatus('copied',null,1600);}
  catch{showStatus(null,t('copyDraft'),1600);}
 };
 conflictDismissBtn.onclick=()=>{conflictBox.hidden=true;renderControls();};

 const onVisibility=()=>{
  if(document.visibilityState==='visible'&&dialog.open&&session){
   void session.reverifyAccess().then(st=>{
    if(st.readonly){syncReadonly();renderControls();}
   });
  }
 };
 document.addEventListener('visibilitychange',onVisibility);

 dialog.addEventListener('cancel',e=>{
  e.preventDefault();
  if(!confirmBox.hidden){keepBtn.click();return;}
  if(!conflictBox.hidden){conflictBox.hidden=true;renderControls();return;}
  if(outlineOpen){setOutlineOpen(false);outlineToggle.focus({preventScroll:true});return;}
  requestClose();
 });

 function resetViewState(){
  viewport.detach();
  clearTimeout(searchTimer);
  clearTimeout(outlineTimer);
  clearTimeout(statusTimer);
  clearTimeout(jumpTimer);
  openingEpoch++;
  languageEpoch++;
  if(view){view.destroy();view=null;}
  editorHost.replaceChildren();
  session?.close();
  session=null;
  activeLangInfo=null;
  searchMatches=[];
  searchTruncated=false;
  searchIndex=-1;
  searchInput.value='';
  gotoInput.value='';
  collapsedSymbols.clear();
  outlineListEl.replaceChildren();
  setOutlineOpen(false);
  conflictBox.hidden=true;
  confirmBox.hidden=true;
  closingConfirm=false;
  currentStatusKey=null;
  customStatusText=null;
 }

 dialog.addEventListener('close',()=>{
  // Guard against a stale queued `close` event firing after an immediate reopen.
  if(dialog.open)return;
  resetViewState();
  if(returnFocus?.isConnected){try{returnFocus.focus({preventScroll:true});}catch{}}
  returnFocus=null;
 });

 async function open({file,io,editable=false,readOnlyReason=null,allowMarkdown=false,onFallbackPaged=null,signal}={}){
  if(disposed||!file||!io)return false;
  const cls=classifyCodeEditorFile(file,{allowMarkdown});
  if(cls.route==='TEXT_VIEWER_PAGED'){
   if(typeof onFallbackPaged==='function'){onFallbackPaged(file,cls);return true;}
   return false;
  }
  if(cls.route!=='CODE_EDITOR')return false;

  const prevFocus=dialog.open?returnFocus:(document.activeElement instanceof HTMLElement?document.activeElement:null);
  resetViewState();
  const thisOpen=openingEpoch;
  returnFocus=prevFocus;
  activeLangInfo=cls.language;
  wrapped=false;
  syncTheme();
  titleEl.textContent=file.name||'';
  titleEl.title=file.name||'';
  subEl.textContent=[cls.language.label,formatByteSize(file.size,lang),t('loading')].join(' · ');
  showStatus('loading');

  if(!dialog.open){
   if(typeof openModal==='function')openModal(dialog);
   else dialog.showModal();
  }
  viewport.attach();

  try{
   await ensureCodeMirror();
   if(disposed||thisOpen!==openingEpoch||!dialog.open)return false;
   session=createDocumentSession({io,audit,actorId,source,allowMarkdown});
   const opened=await session.open(file,{editable,readOnlyReason,signal});
   if(disposed||thisOpen!==openingEpoch||!dialog.open)return false;
   if(opened.route==='TEXT_VIEWER_PAGED'){
    dialog.close();
    if(typeof onFallbackPaged==='function')onFallbackPaged(file,opened.classification);
    return true;
   }
   createEditorView(opened.text,opened.session.readonly);
   currentStatusKey=null;
   customStatusText=null;
   renderControls();
   const langEpoch=++languageEpoch;
   void applyLanguageBundle(opened.classification.language,langEpoch);
   return true;
  }catch(err){
   if(disposed||thisOpen!==openingEpoch)return false;
   showStatus(null,`${t('openFailed')} (${err?.code||'ERROR'})`);
   renderControls();
   return false;
  }
 }

 function setLanguage(nextLanguage){
  lang=normalizeViewerLang(nextLanguage,VIEWER_LANGUAGES);
  renderControls();
  if(outlineOpen&&view)refreshOutline();
 }

 function dispose(){
  disposed=true;
  viewport.detach();
  themeObserver.disconnect();
  document.removeEventListener('visibilitychange',onVisibility);
  clearTimeout(searchTimer);
  clearTimeout(outlineTimer);
  clearTimeout(statusTimer);
  clearTimeout(jumpTimer);
  if(view){view.destroy();view=null;}
  session?.dispose();
  session=null;
  if(dialog.open)dialog.close();
  dialog.remove();
 }

 renderControls();
 return Object.freeze({
  open,
  setLanguage,
  close:requestClose,
  dispose,
  getSessionState:()=>session?.getState()??null,
  getDialog:()=>dialog,
 });
}
