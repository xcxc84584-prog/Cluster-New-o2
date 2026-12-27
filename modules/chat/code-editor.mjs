// Code Editor V4 UI Adapter (V1.1: Small DocumentSession + 20-1,000 MB Windowed Mode).
// Uses lazy-loaded CodeMirror 6 core + per-language chunks (shared cm-core singleton).
// Zero untrusted innerHTML; strictly 1 top toolbar + 1 bottom toolbar (V4 layout).
import {bindOverflowTips} from './text-overflow.mjs';
import {CODE_EDITOR_POLICY} from '../core/ai-main-core.mjs';
import {
 classifyCodeEditorFile,
 extractFallbackOutline,
 extractOutlineFromSyntaxTree,
 searchDocumentText,
} from '../code-editor/core.mjs';
import {createDocumentSession} from '../code-editor/session.mjs';
import {createBrowserLargeStore} from '../code-editor/large-range.mjs';
import {createLargeDocumentController} from '../code-editor/large-controller.mjs';
import {
 VIEWER_LANGUAGES,
 createSvgIcon,
 detectBgLuminance,
 formatByteSize,
 formatDecimalSize,
 normalizeViewerLang,
 watchDialogViewport,
} from './viewer-shell.mjs';

const ALLOWED_BUNDLES=new Set(['javascript','json','html','css','python','cpp','markdown','shell','config','sql','clike']);

const LABELS=Object.freeze({
 zh:{
  outline:'大綱',outlineTitle:'檔案大綱 · 符號定位',outlineWindow:'局部大綱 · 僅限目前視窗',noSymbols:'尚未找到函數、類別或區塊',
  download:'下載',close:'關閉',save:'儲存',wrap:'自動換行',goto:'行數',gotoLabel:'跳至行數',
  search:'搜尋關鍵字',prev:'上一筆',next:'下一筆',cancel:'取消',
  editable:'可編輯',readonly:'唯讀',unsaved:'尚未儲存',saving:'儲存中…',saved:'已儲存',
  partialSyntax:'局部語法分析',plainDegraded:'大檔純文字模式',nonAtomicSaved:'已寫入（非原子替換）',
  lowStorage:'儲存空間不足，已中止寫入',unknownOutcome:'提交結果不確定，已保留修改日誌',
  importLocal:'匯入本機工作區',searching:'搜尋中…',
  saveFailed:'無法儲存，草稿仍保留。',downloadFailed:'無法下載。',openFailed:'無法開啟檔案，可能包含無效 UTF-8 或二進位資料。',
  conflict:'檔案版本衝突，已保留你的草稿。',reload:'載入最新',copyDraft:'複製草稿',dismiss:'略過',
  discardPrompt:'捨棄尚未儲存的修改？',keep:'繼續編輯',discard:'捨棄',
  noMatch:'0',copied:'已複製草稿',loading:'載入中…',
 },
 en:{
  outline:'Outline',outlineTitle:'File outline · Symbols',outlineWindow:'Local outline · Active window only',noSymbols:'No functions, classes, or sections found',
  download:'Download',close:'Close',save:'Save',wrap:'Word wrap',goto:'Line',gotoLabel:'Go to line',
  search:'Search keyword',prev:'Previous match',next:'Next match',cancel:'Cancel',
  editable:'Editable',readonly:'Read only',unsaved:'Unsaved changes',saving:'Saving…',saved:'Saved',
  partialSyntax:'Partial syntax',plainDegraded:'Large plain text',nonAtomicSaved:'Saved (non-atomic commit)',
  lowStorage:'Insufficient storage; write aborted',unknownOutcome:'Commit outcome unknown; journal preserved',
  importLocal:'Import to local workspace',searching:'Searching…',
  saveFailed:'Could not save. Your draft is preserved.',downloadFailed:'Could not download.',openFailed:'Could not open file (invalid UTF-8 or binary content).',
  conflict:'Version conflict detected. Your draft is preserved.',reload:'Reload latest',copyDraft:'Copy draft',dismiss:'Dismiss',
  discardPrompt:'Discard unsaved changes?',keep:'Keep editing',discard:'Discard',
  noMatch:'0',copied:'Draft copied',loading:'Loading…',
 },
 fr:{
  outline:'Plan',outlineTitle:'Plan du fichier · Symboles',outlineWindow:'Plan local · Fenêtre active',noSymbols:'Aucune fonction, classe ou section',
  download:'Télécharger',close:'Fermer',save:'Enregistrer',wrap:'Retour à la ligne',goto:'Ligne',gotoLabel:'Aller à la ligne',
  search:'Rechercher',prev:'Précédent',next:'Suivant',cancel:'Annuler',
  editable:'Modifiable',readonly:'Lecture seule',unsaved:'Non enregistré',saving:'Enregistrement…',saved:'Enregistré',
  partialSyntax:'Syntaxe partielle',plainDegraded:'Texte brut (gros fichier)',nonAtomicSaved:'Enregistré (non atomique)',
  lowStorage:'Espace insuffisant ; écriture annulée',unknownOutcome:'Résultat incertain ; journal conservé',
  importLocal:'Importer en local',searching:'Recherche…',
  saveFailed:'Échec de l’enregistrement. Brouillon conservé.',downloadFailed:'Échec du téléchargement.',openFailed:'Impossible d’ouvrir le fichier (UTF-8 invalide ou binaire).',
  conflict:'Conflit de version. Brouillon conservé.',reload:'Recharger',copyDraft:'Copier brouillon',dismiss:'Ignorer',
  discardPrompt:'Abandonner les modifications ?',keep:'Continuer',discard:'Abandonner',
  noMatch:'0',copied:'Brouillon copié',loading:'Chargement…',
 },
 ja:{
  outline:'アウトライン',outlineTitle:'ファイル構成 · シンボル',outlineWindow:'ローカル構成 · 表示範囲のみ',noSymbols:'関数・クラス・セクションが見つかりません',
  download:'ダウンロード',close:'閉じる',save:'保存',wrap:'折り返し',goto:'行',gotoLabel:'行へ移動',
  search:'キーワード検索',prev:'前の一致',next:'次の一致',cancel:'キャンセル',
  editable:'編集可能',readonly:'読み取り専用',unsaved:'未保存',saving:'保存中…',saved:'保存済み',
  partialSyntax:'部分構文解析',plainDegraded:'大容量プレーン表示',nonAtomicSaved:'保存済み（非アトミック）',
  lowStorage:'空き容量不足のため中止しました',unknownOutcome:'コミット結果不明（履歴保持）',
  importLocal:'ローカルにインポート',searching:'検索中…',
  saveFailed:'保存できませんでした。下書きは保持されています。',downloadFailed:'ダウンロードできませんでした。',openFailed:'ファイルを開けません（無効な UTF-8 またはバイナリ）。',
  conflict:'バージョン競合。下書きは保持されています。',reload:'最新を再読込',copyDraft:'下書きをコピー',dismiss:'閉じる',
  discardPrompt:'未保存の変更を破棄しますか？',keep:'編集を続ける',discard:'破棄',
  noMatch:'0',copied:'下書きをコピーしました',loading:'読み込み中…',
 },
 es:{
  outline:'Esquema',outlineTitle:'Esquema del archivo · Símbolos',outlineWindow:'Esquema local · Solo ventana activa',noSymbols:'No se encontraron funciones, clases ni secciones',
  download:'Descargar',close:'Cerrar',save:'Guardar',wrap:'Ajuste de línea',goto:'Línea',gotoLabel:'Ir a línea',
  search:'Buscar palabra clave',prev:'Anterior',next:'Siguiente',cancel:'Cancelar',
  editable:'Editable',readonly:'Solo lectura',unsaved:'Sin guardar',saving:'Guardando…',saved:'Guardado',
  partialSyntax:'Sintaxis parcial',plainDegraded:'Texto plano (archivo grande)',nonAtomicSaved:'Guardado (no atómico)',
  lowStorage:'Almacenamiento insuficiente; escritura cancelada',unknownOutcome:'Resultado incierto; diario conservado',
  importLocal:'Importar al espacio local',searching:'Buscando…',
  saveFailed:'No se pudo guardar. Tu borrador se conserva.',downloadFailed:'No se pudo descargar.',openFailed:'No se pudo abrir (UTF-8 inválido o binario).',
  conflict:'Conflicto de versión. Tu borrador se conserva.',reload:'Recargar última',copyDraft:'Copiar borrador',dismiss:'Omitir',
  discardPrompt:'¿Descartar los cambios sin guardar?',keep:'Seguir editando',discard:'Descartar',
  noMatch:'0',copied:'Borrador copiado',loading:'Cargando…',
 },
 hi:{
  outline:'रूपरेखा',outlineTitle:'फ़ाइल रूपरेखा · प्रतीक',outlineWindow:'स्थानीय रूपरेखा · सक्रिय विंडो',noSymbols:'कोई फ़ंक्शन, क्लास या अनुभाग नहीं मिला',
  download:'डाउनलोड',close:'बंद करें',save:'सहेजें',wrap:'लाइन लपेटें',goto:'पंक्ति',gotoLabel:'पंक्ति पर जाएँ',
  search:'खोजें',prev:'पिछला परिणाम',next:'अगला परिणाम',cancel:'रद्द करें',
  editable:'संपादन योग्य',readonly:'केवल पढ़ें',unsaved:'असहेजे बदलाव',saving:'सहेजा जा रहा है…',saved:'सहेजा गया',
  partialSyntax:'आंशिक सिंटैक्स',plainDegraded:'बड़ी फ़ाइल सादा पाठ',nonAtomicSaved:'सहेजा गया (गैर-परमाणु)',
  lowStorage:'स्थान अपर्याप्त; लेखन रोका गया',unknownOutcome:'परिणाम अनिश्चित; जर्नल सुरक्षित',
  importLocal:'स्थानीय कार्यक्षेत्र में आयात करें',searching:'खोज रहे हैं…',
  saveFailed:'सहेज नहीं सके। आपका मसौदा सुरक्षित है।',downloadFailed:'डाउनलोड नहीं हो सका।',openFailed:'फ़ाइल नहीं खुल सकी (अमान्य UTF-8 या बाइनरी)।',
  conflict:'संस्करण टकराव। आपका मसौदा सुरक्षित है।',reload:'नवीनतम लोड करें',copyDraft:'मसौदा कॉपी करें',dismiss:'हटाएँ',
  discardPrompt:'बिना सहेजे बदलाव हटाएँ?',keep:'संपादन जारी रखें',discard:'हटाएँ',
  noMatch:'0',copied:'मसौदा कॉपी किया गया',loading:'लोड हो रहा है…',
 },
});

const HTML_LABELS={
 zh:['HTML 預覽','返回原始碼','重新載入預覽','主控台','本機沙箱 · 外部資源受限','HTML 預覽限 2 MiB；僅支援完整文件','無法開啟 HTML 預覽'],
 en:['HTML preview','Return to source','Reload preview','Console','Local sandbox · External resources restricted','HTML preview limited to 2 MiB and full documents','Could not open HTML preview'],
 fr:['Aperçu HTML','Retour au code','Recharger l’aperçu','Console','Bac à sable local · Ressources externes limitées','Aperçu HTML limité à 2 Mio, documents complets','Impossible d’ouvrir l’aperçu HTML'],
 ja:['HTML プレビュー','ソースに戻る','再読み込み','コンソール','ローカルサンドボックス · 外部リソース制限','HTML プレビューは 2 MiB まで・全文のみ','HTML プレビューを開けません'],
 es:['Vista HTML','Volver al código','Recargar vista','Consola','Entorno aislado local · Recursos externos restringidos','Vista HTML limitada a 2 MiB y documentos completos','No se pudo abrir la vista HTML'],
 hi:['HTML पूर्वावलोकन','स्रोत पर लौटें','पूर्वावलोकन पुनः लोड करें','कंसोल','स्थानीय सैंडबॉक्स · बाहरी संसाधन सीमित','HTML पूर्वावलोकन 2 MiB और पूर्ण दस्तावेज़ तक','HTML पूर्वावलोकन नहीं खुल सका'],
};
const ICONS=Object.freeze({
 preview:['M3 4h18v16H3z','m8 9-3 3 3 3','m16 9 3 3-3 3','m13 8-2 8'],
 previewReload:['M20 11a8 8 0 1 0-2 6','M20 4v7h-7'],
 console:['M3 5h18v14H3z','m7 9 3 3-3 3M13 15h4'],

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
 let largeCtrl=null;
 let largeStore=null;
 let mode='SMALL'; // 'SMALL' | 'WINDOWED'
 let largeFileMeta=null;
 let largeWindowStartLine=1;
 let largeSyntaxMode='FULL';
 let largeMatches=[];
 let largeSearchRun=null;
 let largeSearchTask=null;
 let searchInterruptedBySave=false;
 let largeDirty=false;
 let largeEditChain=Promise.resolve();
 let suppressLargeChange=false;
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
 let activeCancelFn=null;
 let gotoController=null;
 let activeIo=null;
 let pendingImportFn=null;
 let previewActive=false,previewEpoch=0,unmountPreview=null,previewConsoleOpen=false,previewScroll=null;

 // Compartments & StateEffects initialized once CodeMirror core loads.
 let editableCompartment=null;
 let readOnlyCompartment=null;
 let wrapCompartment=null;
 let langCompartment=null;
 let lineNumCompartment=null;
 let setSearchEffect=null;
 let searchField=null;
 let setJumpLineEffect=null;
 let jumpLineField=null;

 const dialog=document.createElement('dialog');
 dialog.className='codev';
 dialog.dataset.localViewer='';
 dialog.dataset.codeEditorVersion='V4';
 dialog.setAttribute('aria-labelledby','codev-title');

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

 const makeIconBtn=(id,iconName)=>makeEl('button',{id,type:'button'},[createSvgIcon(ICONS[iconName],{size:20,strokeWidth:1.8,className:'codev-icon'})]);

 const outlineToggle=makeIconBtn('codev-outline-toggle','outline');
 outlineToggle.setAttribute('aria-controls','codev-outline');
 outlineToggle.setAttribute('aria-expanded','false');
 const previewToggle=makeIconBtn('codev-html-preview','preview');
 previewToggle.hidden=true;
 const titleEl=makeEl('h2',{id:'codev-title','data-overflow-tip':'touch',tabIndex:0});
 const subEl=makeEl('small',{id:'codev-meta-sub','data-overflow-tip':'touch',tabIndex:0});
 const metaBox=makeEl('div',{className:'codev-meta'},[titleEl,subEl]);
 const downloadBtn=makeIconBtn('codev-download','download');
 const closeBtn=makeIconBtn('codev-close','close');
 const topBar=makeEl('header',{className:'codev-top'},[outlineToggle,previewToggle,metaBox,downloadBtn,closeBtn]);

 const outlineTitleEl=makeEl('h3',{className:'codev-outline-title'});
 const outlineListEl=makeEl('div',{id:'codev-outline-list'});
 const outlineAside=makeEl('aside',{id:'codev-outline',hidden:true},[outlineTitleEl,outlineListEl]);
 const outlineShade=makeEl('div',{id:'codev-outline-shade','aria-hidden':'true'});
 const editorHost=makeEl('div',{id:'codev-host'});

 const statusEl=makeEl('span',{id:'codev-status',role:'status','aria-live':'polite','data-overflow-tip':'touch',tabIndex:0});
 const previewFrameHost=makeEl('div',{className:'codev-preview-frame'});
 const previewLog=makeEl('pre',{className:'codev-preview-log',hidden:true,tabIndex:0});
 const previewHost=makeEl('section',{className:'codev-preview',hidden:true},[previewFrameHost,previewLog]);

 const progressText=makeEl('span',{id:'codev-progress-text'});
 const progressCancelBtn=makeEl('button',{id:'codev-progress-cancel',type:'button'});
 const progressBox=makeEl('div',{id:'codev-progress',className:'codev-overlay',hidden:true},[progressText,progressCancelBtn]);

 const importText=makeEl('span',{id:'codev-import-text'});
 const importBtn=makeEl('button',{id:'codev-import-btn',type:'button'});
 const importDismissBtn=makeEl('button',{id:'codev-import-dismiss',type:'button'});
 const importBox=makeEl('div',{id:'codev-import',className:'codev-overlay',hidden:true},[importText,importBtn,importDismissBtn]);

 const conflictText=makeEl('span',{id:'codev-conflict-text'});
 const conflictReloadBtn=makeEl('button',{id:'codev-conflict-reload',type:'button'});
 const conflictCopyBtn=makeEl('button',{id:'codev-conflict-copy',type:'button'});
 const conflictDismissBtn=makeEl('button',{id:'codev-conflict-dismiss',type:'button'});
 const conflictBox=makeEl('div',{id:'codev-conflict',className:'codev-overlay',hidden:true},[conflictText,conflictReloadBtn,conflictCopyBtn,conflictDismissBtn]);

 const confirmText=makeEl('span',{id:'codev-confirm-text'});
 const keepBtn=makeEl('button',{id:'codev-keep',type:'button'});
 const discardBtn=makeEl('button',{id:'codev-discard',type:'button'});
 const confirmBox=makeEl('div',{id:'codev-confirm',className:'codev-overlay',hidden:true},[confirmText,keepBtn,discardBtn]);

 const mainArea=makeEl('main',{className:'codev-main'},[outlineAside,outlineShade,editorHost,previewHost,statusEl,progressBox,importBox,conflictBox,confirmBox]);

 const saveBtn=makeIconBtn('codev-save','save');
 const wrapBtn=makeIconBtn('codev-wrap','wrap');
 wrapBtn.setAttribute('aria-pressed','false');
 const gotoInput=makeEl('input',{id:'codev-goto',type:'number',min:'1',inputMode:'numeric',autocomplete:'off'});
 const searchInput=makeEl('input',{id:'codev-search',type:'search',maxLength:'160',autocomplete:'off'});
 const matchCountEl=makeEl('span',{id:'codev-match-count',role:'status'});
 const searchWrap=makeEl('div',{className:'codev-search-wrap'},[searchInput,matchCountEl]);
 const prevBtn=makeIconBtn('codev-prev','prev');
 const nextBtn=makeIconBtn('codev-next','next');
 const previewReload=makeIconBtn('codev-preview-reload','previewReload');
 const previewConsole=makeIconBtn('codev-preview-console','console');
 const previewInfo=makeEl('span',{className:'codev-preview-info','data-overflow-tip':'touch',tabIndex:0});
 const editorControls=[saveBtn,wrapBtn,gotoInput,searchWrap,prevBtn,nextBtn];
 const previewControls=[previewReload,previewInfo,previewConsole];
 const bottomBar=makeEl('footer',{className:'codev-bottom'},[...editorControls,...previewControls]);

 dialog.append(topBar,mainArea,bottomBar);
 document.body.append(dialog);
 const stopOverflowTips=bindOverflowTips(dialog);

 const viewport=watchDialogViewport(dialog,()=>window.frameElement?window.parent:window,'codev');
 const t=key=>(LABELS[lang]||LABELS.en)[key]||key;

 function syncTheme(){
  const lum=detectBgLuminance(document.documentElement);
  dialog.dataset.codevTheme=lum<0.45?'dark':'light';
 }
 const themeObserver=new MutationObserver(syncTheme);
 for(const el of [document.documentElement,document.body])themeObserver.observe(el,{attributes:true,attributeFilter:['style','class']});

 function showProgress(text,cancelFn=null){
  activeCancelFn=cancelFn;
  progressText.textContent=text||'';
  progressCancelBtn.hidden=!cancelFn;
  progressBox.hidden=!text;
 }
 function hideProgress(){
  activeCancelFn=null;
  progressBox.hidden=true;
 }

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

 function isDirty(){
  return mode==='WINDOWED'?(largeDirty||Boolean(largeCtrl?.getState().dirty)):Boolean(session?.getState().dirty);
 }
 function isReadonly(){
  return mode==='WINDOWED'?Boolean(largeCtrl?.getState().readonly):Boolean(session?.getState().readonly);
 }

 function renderStatus(){
  if(customStatusText){statusEl.textContent=customStatusText;return;}
  if(currentStatusKey){statusEl.textContent=t(currentStatusKey);return;}
  if(mode==='WINDOWED'){
   const st=largeCtrl?.getState();
   if(!st)return;
   if(st.saving)statusEl.textContent=t('saving');
   else if(isDirty()&&!st.readonly)statusEl.textContent=t('unsaved');
   else if(st.readonly)statusEl.textContent=t('readonly');
   else statusEl.textContent='';
   return;
  }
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
  const html=HTML_LABELS[lang]||HTML_LABELS.en;
  const file=mode==='WINDOWED'?largeFileMeta:session?.getState()?.file;
  const available=/\.html?$/i.test(file?.name||'');
  previewToggle.hidden=!available;
  previewToggle.disabled=!view||mode!=='SMALL'||saving;
  previewToggle.title=previewToggle.disabled?html[5]:html[previewActive?1:0];
  previewToggle.setAttribute('aria-label',previewToggle.title);
  previewToggle.setAttribute('aria-pressed',String(previewActive));
  previewReload.title=html[2];previewReload.setAttribute('aria-label',html[2]);
  previewConsole.title=html[3];previewConsole.setAttribute('aria-label',html[3]);
  previewConsole.setAttribute('aria-pressed',String(previewConsoleOpen));
  previewLog.setAttribute('aria-label',html[3]);
  previewInfo.textContent=html[4];
  outlineToggle.disabled=previewActive;
  for(const el of editorControls)el.hidden=previewActive;
  for(const el of previewControls)el.hidden=!previewActive;
  setTip(downloadBtn,'download');
  setTip(closeBtn,'close');
  setTip(saveBtn,'save');
  setTip(wrapBtn,'wrap');
  setTip(prevBtn,'prev');
  setTip(nextBtn,'next');
  outlineTitleEl.textContent=mode==='WINDOWED'?t('outlineWindow'):t('outlineTitle');
  gotoInput.placeholder=t('goto');
  gotoInput.setAttribute('aria-label',t('gotoLabel'));
  searchInput.placeholder=t('search');
  searchInput.setAttribute('aria-label',t('search'));
  progressCancelBtn.textContent=t('cancel');
  importBtn.textContent=t('importLocal');
  importDismissBtn.textContent=t('dismiss');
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

  if(mode==='WINDOWED'){
   const st=largeCtrl?.getState();
   const title=largeFileMeta?.name||'';
   titleEl.textContent=title;

   const parts=[];
   if(activeLangInfo?.label)parts.push(activeLangInfo.label);
   if(st)parts.push(formatDecimalSize(st.totalBytes,lang));
   if(largeSyntaxMode==='PLAIN'&&activeLangInfo?.id!=='plain')parts.push(t('plainDegraded'));
   else if(largeSyntaxMode==='WINDOW_PARTIAL'||largeSyntaxMode==='LINE_TOKEN')parts.push(t('partialSyntax'));
   if(st)parts.push(t(st.readonly?'readonly':'editable'));
   subEl.textContent=parts.join(' · ');
   saveBtn.disabled=!st||st.readonly||!isDirty()||st.saving||saving;
   prevBtn.disabled=nextBtn.disabled=largeMatches.length===0;
  }else{
   const st=session?.getState();
   const title=st?.file?.name||'';
   titleEl.textContent=title;

   const parts=[];
   if(activeLangInfo?.label)parts.push(activeLangInfo.label);
   if(st?.file)parts.push(formatByteSize(st.file.size,lang));
   if(st?.state==='READY')parts.push(t(st.readonly?'readonly':'editable'));
   subEl.textContent=parts.join(' · ');
   saveBtn.disabled=!st||st.readonly||!st.dirty||st.pendingSave||saving||(st.state!=='READY'&&st.state!=='CONFLICT');
   prevBtn.disabled=nextBtn.disabled=searchMatches.length===0;
  }
  dialog.dataset.codevMode=mode;
  renderSearchCount();
  renderStatus();
 }

 function renderSearchCount(){
  const q=searchInput.value;
  if(!q){matchCountEl.textContent='';matchCountEl.title='';return;}
  if(mode==='WINDOWED'&&searchInterruptedBySave){matchCountEl.textContent='—';matchCountEl.title=t('searching');return;}
  const count=mode==='WINDOWED'?largeMatches.length:searchMatches.length;
  if(!count){matchCountEl.textContent=t('noMatch');matchCountEl.title=t('noMatch');return;}
  const prefix=searchIndex>=0?(searchIndex+1)+'/':'';
  const text=`${prefix}${count}${searchTruncated?'+':''}`;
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
     void jumpToLine(item.line,{updateInput:true});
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
   if(mode==='WINDOWED'&&largeCtrl){
    items=largeCtrl.extractWindowOutline(tree).items;
   }else{
    items=extractOutlineFromSyntaxTree(tree,text,langId,{
     maxItems:CODE_EDITOR_POLICY.maxOutlineItems,
     maxBytes:CODE_EDITOR_POLICY.maxOutlineBytes,
    });
   }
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
  view.dispatch({effects:setSearchEffect.of({matches:searchMatches,active:mode==='WINDOWED'?-1:searchIndex})});
 }

 function replaceWindowText(nextText,startLine){
  if(!view||!cm)return;
  largeWindowStartLine=startLine;
  suppressLargeChange=true;
  try{
   view.dispatch({
    changes:{from:0,to:view.state.doc.length,insert:nextText},
    effects:lineNumCompartment.reconfigure(cm.lineNumbers({formatNumber:n=>String(largeWindowStartLine+n-1)})),
   });
  }finally{
   suppressLargeChange=false;
  }
 }

 async function runSearch({reset=true}={}){
  if(!view)return;
  if(saving){if(mode==='WINDOWED')searchInterruptedBySave=true;return;}
  const query=searchInput.value;
  if(!query){
   largeSearchRun=null;
   searchInterruptedBySave=false;
   largeCtrl?.cancelSearch();
   searchMatches=[];
   largeMatches=[];
   searchTruncated=false;
   searchIndex=-1;
   hideProgress();
   dispatchSearchHighlight();
   renderControls();
   return;
  }
  if(mode==='WINDOWED'&&largeCtrl){
   largeMatches=[];
   searchTruncated=false;
   searchIndex=-1;
   const runEpoch=openingEpoch;
   const run={};
   largeSearchRun=run;
   searchInterruptedBySave=false;
   const current=()=>!disposed&&runEpoch===openingEpoch&&largeSearchRun===run&&!saving;
   let task=null;
   try{
    await largeEditChain;
    if(!current()||!largeCtrl)return;
    showProgress(`${t('searching')} 0%`,()=>largeCtrl?.cancelSearch());
    task=largeCtrl.searchStream(query,{
     onBatch:batch=>{
      if(!current())return;
      largeMatches.push(...batch);
      if(searchIndex<0&&largeMatches.length)searchIndex=0;
      renderControls();
     },
     onProgress:({scannedBytes,totalBytes,matches})=>{
      if(!current())return;
      const pct=totalBytes>0?Math.min(100,Math.floor(scannedBytes/totalBytes*100)):100;
      showProgress(`${t('searching')} ${pct}% (${matches})`,()=>largeCtrl?.cancelSearch());
     },
    });
    largeSearchTask=task;
    const res=await task;
    if(!current())return;
    searchTruncated=res.truncated||res.cancelled;
    if(searchIndex<0&&largeMatches.length)searchIndex=0;
    searchMatches=searchDocumentText(view.state.doc.toString(),query,{maxMatches:CODE_EDITOR_POLICY.maxSearchMatches}).matches;
    dispatchSearchHighlight();
    renderControls();
   }finally{
    if(largeSearchTask===task)largeSearchTask=null;
    if(largeSearchRun===run){
     largeSearchRun=null;
     if(runEpoch===openingEpoch&&!saving)hideProgress();
    }
   }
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
  searchTimer=setTimeout(()=>{searchTimer=null;void runSearch({reset});},CODE_EDITOR_POLICY.searchDebounceMs);
 }

 async function stepSearch(delta){
  if(!view)return;
  if(mode==='WINDOWED'&&largeCtrl){
   await largeEditChain;
   if(!largeMatches.length&&searchInput.value)await runSearch({reset:true});
   if(!largeMatches.length)return;
   searchIndex=searchIndex<0?(delta<0?largeMatches.length-1:0):(searchIndex+delta+largeMatches.length)%largeMatches.length;
   const target=largeMatches[searchIndex];
   const jumped=await largeCtrl.jumpToByteOffset(target.byteOffset);
   if(disposed||!view)return;
   replaceWindowText(jumped.windowText,jumped.windowStartLine);
   const docPos=Math.min(view.state.doc.length,jumped.localOffset);
   view.dispatch({
    selection:{anchor:docPos,head:Math.min(view.state.doc.length,docPos+searchInput.value.length)},
    effects:cm.EditorView.scrollIntoView(docPos,{y:'center'}),
   });
   renderControls();
   return;
  }
  if(!searchMatches.length&&searchInput.value)await runSearch({reset:true});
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

 async function jumpToLine(lineNumber,{updateInput=false,focusEditor=false}={}){
  if(!view||!cm)return;
  const n=Number(lineNumber);
  if(!Number.isInteger(n)||n<1)return;
  if(mode==='WINDOWED'&&largeCtrl){
   gotoController?.abort();
   const ctrl=new AbortController();
   gotoController=ctrl;
   try{
    await largeEditChain;
    if(disposed||ctrl.signal.aborted||!view)return;
    const res=await largeCtrl.gotoLine(n,{signal:ctrl.signal});
    if(disposed||ctrl.signal.aborted||!view)return;
    if(res.windowChanged){
     replaceWindowText(res.windowText,res.windowStartLine);
    }
    const targetLocal=Math.max(1,Math.min(view.state.doc.lines,res.localLine));
    const line=view.state.doc.line(targetLocal);
    if(updateInput)gotoInput.value=String(res.globalLine);
    clearTimeout(jumpTimer);
    view.dispatch({
     selection:{anchor:line.from},
     effects:[cm.EditorView.scrollIntoView(line.from,{y:'center'}),setJumpLineEffect.of(line.from)],
    });
    // Use CodeMirror's focus API: it synchronizes the native selection with the
    // newly installed window, unlike focusing the contenteditable element directly.
    if(focusEditor)view.focus();
    jumpTimer=setTimeout(()=>{if(view&&setJumpLineEffect)view.dispatch({effects:setJumpLineEffect.of(null)});},850);
    renderControls();
   }catch(err){
    if(err?.name!=='AbortError'&&!ctrl.signal.aborted)throw err;
   }finally{
    if(gotoController===ctrl)gotoController=null;
   }
   return;
  }
  if(n>view.state.doc.lines)return;
  const line=view.state.doc.line(n);
  if(updateInput)gotoInput.value=String(n);
  clearTimeout(jumpTimer);
  view.dispatch({
   selection:{anchor:line.from},
   effects:[cm.EditorView.scrollIntoView(line.from,{y:'center'}),setJumpLineEffect.of(line.from)],
  });
  if(focusEditor)view.focus();
  jumpTimer=setTimeout(()=>{if(view&&setJumpLineEffect)view.dispatch({effects:setJumpLineEffect.of(null)});},850);
 }

 function syncReadonly(){
  if(!view||!cm)return;
  const ro=isReadonly();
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
    lineNumCompartment=new cm.Compartment();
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
      if(tr.docChanged&&value.decos!==cm.Decoration.none)return {...value,decos:value.decos.map(tr.changes)};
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

 function createEditorView(docText,readonly,{startLine=1}={}){
  if(view){view.destroy();view=null;}
  editorHost.replaceChildren();
  largeWindowStartLine=startLine;
  const hl=makeSyntaxHighlightStyle(cm);
  const state=cm.EditorState.create({
   doc:docText,
   extensions:[
    lineNumCompartment.of(cm.lineNumbers({formatNumber:n=>String(largeWindowStartLine+n-1)})),
    cm.highlightActiveLineGutter(),
    cm.highlightActiveLine(),
    cm.drawSelection(),
    cm.history(),
    cm.syntaxHighlighting(hl),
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
     if(!update.docChanged)return;
     if(mode==='WINDOWED'&&largeCtrl){
      if(suppressLargeChange)return;
      largeDirty=true;
      const ops=[];
      update.changes.iterChanges((fromA,toA,_fromB,_toB,inserted)=>{
       ops.push({cmFrom:fromA,cmTo:toA,insertText:inserted.toString()});
      });
      const ctrlRef=largeCtrl;
      largeEditChain=largeEditChain.then(async()=>{
       if(disposed||ctrlRef!==largeCtrl)return;
       for(let i=ops.length-1;i>=0;i--)await ctrlRef.applyWindowChange(ops[i]);
       if(!disposed&&ctrlRef===largeCtrl){currentStatusKey=null;customStatusText=null;renderControls();}
      }).catch(err=>{
       if(!disposed)showStatus(null,`${t('saveFailed')} (${err?.code||'ERROR'})`);
      });
      renderControls();
      scheduleOutline();
     }else if(session){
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

 async function applyLanguageBundle(langInfo,epoch,degradeMode='FULL'){
  if(!langInfo?.bundle||!view||!cm||degradeMode==='PLAIN')return;
  try{
   const mod=await loadLanguage(langInfo.bundle);
   if(disposed||epoch!==languageEpoch||!view||!mod||typeof mod.createLanguage!=='function')return;
   view.dispatch({effects:langCompartment.reconfigure(mod.createLanguage(langInfo.options))});
   if(outlineOpen)setTimeout(()=>{if(epoch===languageEpoch&&outlineOpen)refreshOutline();},30);
  }catch{/* Graceful fallback to plain text without crashing editor. */}
 }

 async function handleSave(){
  if(!view||saving)return;
  if(mode==='WINDOWED'&&largeCtrl){
   await largeEditChain;
   if(saving||isReadonly()||!isDirty())return;
   saving=true;
   // Streaming search/index readers use the old file snapshot. Stop them before
   // OPFS finalizes the new version, and do not let stale progress replace save.
   const searchPending=Boolean(searchTimer||largeSearchRun);
   clearTimeout(searchTimer);searchTimer=null;
   if(searchPending){
    searchInterruptedBySave=true;
    largeSearchRun=null;
    largeMatches=[];searchMatches=[];searchIndex=-1;searchTruncated=false;
    dispatchSearchHighlight();
   }
   largeCtrl.cancelSearch();
   const searchSettled=largeSearchTask;
   const indexSettled=largeCtrl.cancelIndex();
   const abortCtrl=new AbortController();
   showProgress(t('saving'),()=>abortCtrl.abort());
   renderControls();
   try{
    // Cancellation may leave one awaited OPFS read in progress. Drain it before replacing the file.
    await Promise.allSettled([searchSettled,indexSettled]);
    const res=await largeCtrl.save({
     signal:abortCtrl.signal,
     onProgress:({phase,bytesWritten,totalBytes})=>{
      const pct=totalBytes>0?Math.min(100,Math.floor(bytesWritten/totalBytes*100)):100;
      showProgress(`${phase} ${pct}%`,()=>abortCtrl.abort());
     },
    });
    if(disposed)return;
    conflictBox.hidden=true;
    largeDirty=false;
    if(res.noop)showStatus('saved',null,1800);
    else if(res.atomicity==='NON_ATOMIC_COMMIT')showStatus(null,t('nonAtomicSaved'),3200);
    else showStatus('saved',null,2000);
   }catch(err){
    if(disposed)return;
    if(err?.code==='CODE_EDITOR_INSUFFICIENT_STORAGE')showStatus(null,`${t('lowStorage')} (${err.code})`);
    else if(err?.code==='UNKNOWN_OUTCOME')showStatus(null,`${t('unknownOutcome')} (${err.code})`);
    else if(err?.code==='STREAM_VERSION_CONFLICT'||err?.code==='CONFLICT'){
     conflictBox.hidden=false;
     showStatus(null,`${t('conflict')} (${err.code})`);
    }else showStatus(null,`${t('saveFailed')} (${err?.code||'ERROR'})`);
   }finally{
    saving=false;
    hideProgress();
    if(searchInterruptedBySave&&dialog.open&&view&&searchInput.value){
     scheduleSearch(true);
    }else searchInterruptedBySave=false;
    renderControls();
   }
   return;
  }
  if(!session)return;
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
  if(!view)return;
  if(mode==='WINDOWED'&&largeCtrl){
   try{
    const res=await largeCtrl.reload();
    if(disposed)return;
    conflictBox.hidden=true;
    largeDirty=false;
    largeWindowStartLine=res.windowStartLine;
    largeSyntaxMode=res.syntaxMode;
    replaceWindowText(res.windowText,res.windowStartLine);
    showStatus(null,null);
    if(outlineOpen)refreshOutline();
    renderControls();
   }catch(err){
    showStatus(null,`${t('openFailed')} (${err?.code||'ERROR'})`);
   }
   return;
  }
  if(!session)return;
  try{
   const res=await session.reload();
   if(disposed)return;
   conflictBox.hidden=true;
   view.dispatch({changes:{from:0,to:view.state.doc.length,insert:res.text}});
   session.markDirty(false);
   showStatus(null,null);
   if(searchInput.value)void runSearch({reset:true});
   if(outlineOpen)refreshOutline();
   renderControls();
  }catch(err){
   showStatus(null,`${t('openFailed')} (${err.code||'ERROR'})`);
  }
 }

 function requestClose(){
  if(saving)return;
  if(!isReadonly()&&isDirty()&&!closingConfirm){
   closingConfirm=true;
   confirmBox.hidden=false;
   keepBtn.focus({preventScroll:true});
   return;
  }
  confirmBox.hidden=true;
  closingConfirm=false;
  if(dialog.open)dialog.close();
 }

 function stopPreview(restore=true){
  previewEpoch++;unmountPreview?.();unmountPreview=null;
  previewActive=false;previewConsoleOpen=false;previewHost.hidden=true;previewLog.hidden=true;
  previewLog.replaceChildren();editorHost.hidden=false;
  if(restore){
   renderControls();view?.requestMeasure?.();
   if(view&&previewScroll!==null){view.scrollDOM.scrollTop=previewScroll.top;view.scrollDOM.scrollLeft=previewScroll.left;}
  }
  previewScroll=null;
 }
 async function startPreview(){
  if(!view||mode!=='SMALL'||previewToggle.hidden||previewToggle.disabled)return;
  const attempt=++previewEpoch;
  try{
   const runtime=await import('./html-preview.mjs');
   if(attempt!==previewEpoch||!dialog.open||!view)return;
   const source=view.state.doc.toString();
   if(new TextEncoder().encode(source).length>runtime.HTML_PREVIEW_MAX_BYTES)throw Object.assign(Error('HTML_PREVIEW_LIMIT'),{code:'HTML_PREVIEW_LIMIT'});
   if(!previewActive){previewScroll={top:view.scrollDOM.scrollTop,left:view.scrollDOM.scrollLeft};setOutlineOpen(false);}
   unmountPreview?.();previewLog.replaceChildren();
   unmountPreview=runtime.mountHtmlPreview(previewFrameHost,source,{title:titleEl.textContent,onLog:(level,line)=>{
    const row=makeEl('div',{textContent:level+': '+line});previewLog.append(row);
    if(previewLog.childElementCount>200)previewLog.firstElementChild.remove();
   }});
   previewActive=true;editorHost.hidden=true;previewHost.hidden=false;renderControls();
  }catch(e){
   if(attempt!==previewEpoch)return;
   stopPreview();const labels=HTML_LABELS[lang]||HTML_LABELS.en;
   showStatus(null,e?.code==='HTML_PREVIEW_LIMIT'?labels[5]:labels[6],3500);
  }
 }
 previewToggle.onclick=()=>previewActive?stopPreview():void startPreview();
 previewReload.onclick=()=>void startPreview();
 previewConsole.onclick=()=>{previewConsoleOpen=!previewConsoleOpen;previewLog.hidden=!previewConsoleOpen;renderControls()};
 outlineToggle.onclick=()=>setOutlineOpen(!outlineOpen);
 outlineShade.onclick=()=>setOutlineOpen(false);
 downloadBtn.onclick=async()=>{
  try{
   if(mode==='WINDOWED'&&activeIo?.download)await activeIo.download(largeFileMeta);
   else if(session)await session.download();
  }catch(err){showStatus(null,`${t('downloadFailed')} (${err?.code||'ERROR'})`,2400);}
 };
 closeBtn.onclick=requestClose;
 saveBtn.onclick=()=>void handleSave();
 progressCancelBtn.onclick=()=>{activeCancelFn?.();};
 importBtn.onclick=()=>{if(pendingImportFn)void pendingImportFn();};
 importDismissBtn.onclick=()=>{importBox.hidden=true;};
 wrapBtn.onclick=()=>{
  wrapped=!wrapped;
  if(view&&cm)view.dispatch({effects:wrapCompartment.reconfigure(wrapped?cm.EditorView.lineWrapping:[])});
  renderControls();
 };
 gotoInput.addEventListener('input',e=>{
  const raw=String(e.target.value||'').trim();
  if(!raw||!/^\d+$/.test(raw))return;
  void jumpToLine(Number(raw),{updateInput:false});
 });
 gotoInput.addEventListener('keydown',e=>{
  if(e.key!=='Enter'||e.isComposing)return;
  const raw=String(e.target.value||'').trim();
  if(!/^\d+$/.test(raw)||Number(raw)<1)return;
  e.preventDefault();
  void jumpToLine(Number(raw),{updateInput:true,focusEditor:true});
 });
 searchInput.addEventListener('input',()=>scheduleSearch(true));
 searchInput.addEventListener('keydown',e=>{
  if(e.key==='Enter'&&!e.isComposing){
   e.preventDefault();
   void stepSearch(e.shiftKey?-1:1);
  }
 });
 prevBtn.onclick=()=>void stepSearch(-1);
 nextBtn.onclick=()=>void stepSearch(1);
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
  if(document.visibilityState==='visible'&&dialog.open){
   if(session){
    void session.reverifyAccess().then(st=>{if(st.readonly){syncReadonly();renderControls();}});
   }else if(mode==='WINDOWED'&&activeIo?.checkAccess){
    void activeIo.checkAccess().then(a=>{if(!a?.canWrite){renderControls();}});
   }
  }
 };
 document.addEventListener('visibilitychange',onVisibility);

 dialog.addEventListener('cancel',e=>{
  e.preventDefault();
  if(!confirmBox.hidden){keepBtn.click();return;}
  if(!conflictBox.hidden){conflictBox.hidden=true;renderControls();return;}
  if(!importBox.hidden){importBox.hidden=true;return;}
  if(outlineOpen){setOutlineOpen(false);outlineToggle.focus({preventScroll:true});return;}
  if(previewActive){stopPreview();previewToggle.focus({preventScroll:true});return;}
  requestClose();
 });

 function resetViewState(){
  stopPreview(false);
  previewToggle.hidden=true;
  viewport.detach();
  clearTimeout(searchTimer);searchTimer=null;
  largeSearchRun=null;largeSearchTask=null;searchInterruptedBySave=false;
  clearTimeout(outlineTimer);
  clearTimeout(statusTimer);
  clearTimeout(jumpTimer);
  openingEpoch++;
  languageEpoch++;
  activeCancelFn?.();
  activeCancelFn=null;
  gotoController?.abort();
  gotoController=null;
  hideProgress();
  if(view){view.destroy();view=null;}
  editorHost.replaceChildren();
  session?.close();
  session=null;
  largeCtrl?.dispose();
  largeCtrl=null;
  mode='SMALL';
  largeFileMeta=null;
  largeWindowStartLine=1;
  largeSyntaxMode='FULL';
  largeMatches=[];
  largeDirty=false;
  suppressLargeChange=false;
  activeLangInfo=null;
  activeIo=null;
  pendingImportFn=null;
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
  importBox.hidden=true;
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

 async function open({file,io,editable=false,readOnlyReason=null,source:openSource=null,allowMarkdown=false,onFallbackPaged=null,onImportLocal=null,estimateFreeBytes=null,signal}={}){
  if(disposed||!file||!io)return false;
  const effSource=openSource||io.sourceKind||source;
  const prevFocus=dialog.open?returnFocus:(document.activeElement instanceof HTMLElement?document.activeElement:null);
  resetViewState();
  const thisOpen=openingEpoch;
  returnFocus=prevFocus;
  activeIo=io;

  let effectiveFile=file;
  let statEditable=editable;
  let statReason=readOnlyReason;
  if(typeof io.stat==='function'){
   try{
    const st=await io.stat({signal});
    if(disposed||thisOpen!==openingEpoch)return false;
    effectiveFile={...file,name:st.name||file.name,size:st.size,type:st.type||file.type||''};
    if(st.editable===false){statEditable=false;statReason=st.readOnlyReason||statReason;}
   }catch(err){
    if(disposed||thisOpen!==openingEpoch)return false;
    titleEl.textContent=file.name||'';
    showStatus(null,`${t('openFailed')} (${err?.code||'ERROR'})`);
    if(!dialog.open){if(typeof openModal==='function')openModal(dialog);else dialog.showModal();}
    viewport.attach();
    return false;
   }
  }

  const cls=classifyCodeEditorFile(effectiveFile,{source:effSource,allowMarkdown});
  if(cls.route==='TEXT_VIEWER_PAGED'){
   if(typeof onFallbackPaged==='function'){onFallbackPaged(effectiveFile,cls);return true;}
   return false;
  }
  if(cls.route!=='CODE_EDITOR'){
   if(cls.canSaveAsLocal&&typeof onImportLocal==='function'){
    pendingImportFn=()=>onImportLocal(effectiveFile,cls);
    importText.textContent=cls.reason;
    importBox.hidden=false;
    if(!dialog.open){if(typeof openModal==='function')openModal(dialog);else dialog.showModal();}
    viewport.attach();
    renderControls();
   }
   return false;
  }

  activeLangInfo=cls.language;
  wrapped=false;
  syncTheme();
  titleEl.textContent=effectiveFile.name||'';

  const sizeLabel=cls.mode==='WINDOWED'?formatDecimalSize(effectiveFile.size,lang):formatByteSize(effectiveFile.size,lang);
  subEl.textContent=[cls.language.label,sizeLabel,t('loading')].join(' · ');
  showStatus('loading');

  if(!dialog.open){
   if(typeof openModal==='function')openModal(dialog);
   else dialog.showModal();
  }
  viewport.attach();

  try{
   await ensureCodeMirror();
   if(disposed||thisOpen!==openingEpoch||!dialog.open)return false;

   if(cls.mode==='WINDOWED'){
    mode='WINDOWED';
    largeFileMeta=effectiveFile;
    if(!largeStore&&typeof indexedDB!=='undefined'){
     try{largeStore=createBrowserLargeStore();}catch{largeStore=null;}
    }
    largeCtrl=createLargeDocumentController({
     io,
     file:effectiveFile,
     languageId:cls.language.id,
     source:effSource,
     actorId,
     audit,
     indexStore:cls.persistentIndex?largeStore:null,
     chunkStore:largeStore,
     journalStore:cls.persistentIndex?largeStore:null,
     estimateFreeBytes,
    });
    const opened=await largeCtrl.open({editable:statEditable,signal});
    if(disposed||thisOpen!==openingEpoch||!dialog.open)return false;
    largeSyntaxMode=opened.syntaxMode;
    largeDirty=Boolean(opened.recoveredJournal);
    createEditorView(opened.windowText,opened.readonly,{startLine:opened.windowStartLine});
    if(opened.conflictInfo)conflictBox.hidden=false;
    currentStatusKey=null;
    customStatusText=null;
    renderControls();
    const langEpoch=++languageEpoch;
    void applyLanguageBundle(cls.language,langEpoch,opened.syntaxMode);
    return true;
   }

   mode='SMALL';
   session=createDocumentSession({io,audit,actorId,source:effSource,allowMarkdown});
   const opened=await session.open(effectiveFile,{editable:statEditable,readOnlyReason:statReason,signal});
   if(disposed||thisOpen!==openingEpoch||!dialog.open)return false;
   if(opened.route==='TEXT_VIEWER_PAGED'){
    dialog.close();
    if(typeof onFallbackPaged==='function')onFallbackPaged(effectiveFile,opened.classification);
    return true;
   }
   createEditorView(opened.text,opened.session.readonly);
   currentStatusKey=null;
   customStatusText=null;
   renderControls();
   const langEpoch=++languageEpoch;
   void applyLanguageBundle(opened.classification.language,langEpoch,'FULL');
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
  stopOverflowTips();
  document.removeEventListener('visibilitychange',onVisibility);
  resetViewState();
  largeStore?.close();
  largeStore=null;
  if(dialog.open)dialog.close();
  dialog.remove();
 }

 renderControls();
 return Object.freeze({
  open,
  setLanguage,
  close:requestClose,
  dispose,
  getSessionState:()=>mode==='WINDOWED'?(largeCtrl?.getState()??null):(session?.getState()??null),
  getDialog:()=>dialog,
  getMode:()=>mode,
 });
}
