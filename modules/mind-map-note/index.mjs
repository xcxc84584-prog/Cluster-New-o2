// Mind Map Note V2: account-scoped local projects; editor remains intentionally blank.
import {observeActionGrid} from '../chat/modal-interaction.mjs';
const instances=new WeakMap();
const labels={
 intro:['選擇專案以進入心智圖編輯區','Select a project to open the mind map editor','Sélectionnez un projet pour ouvrir l’éditeur','プロジェクトを選択してマインドマップを開く','Selecciona un proyecto para abrir el editor','संपादक खोलने के लिए प्रोजेक्ट चुनें'],
 search:['搜尋筆記專案…','Search note projects…','Rechercher des projets…','ノートを検索…','Buscar proyectos…','नोट प्रोजेक्ट खोजें…'],
 noMatch:['沒有符合的筆記','No matching notes','Aucun résultat','該当するノートなし','No hay resultados','कोई मेल नहीं'],
 local:['本機筆記','Local note','Note locale','ローカルノート','Nota local','स्थानीय नोट'],
 manage:['筆記管理','Note management','Gestion des notes','ノート管理','Gestionar notas','नोट प्रबंधन'],
 rename:['重新命名','Rename','Renommer','名前を変更','Renombrar','नाम बदलें'],
 delete:['刪除','Delete','Supprimer','削除','Eliminar','हटाएँ'],
 confirmDelete:['確認刪除此筆記？','Delete this note?','Supprimer cette note ?','このノートを削除しますか？','¿Eliminar esta nota?','यह नोट हटाएँ?'],
 close:['關閉','Close','Fermer','閉じる','Cerrar','बंद करें'],
 stale:['筆記已在其他分頁變更，請重新選取。','This note changed in another tab. Select it again.','Cette note a changé dans un autre onglet. Sélectionnez-la à nouveau.','別のタブで変更されました。選び直してください。','La nota cambió en otra pestaña. Selecciónala de nuevo.','नोट दूसरे टैब में बदला है। फिर से चुनें।'],
 title:['我的筆記','My notes','Mes notes','マイノート','Mis notas','मेरे नोट्स'],
 create:['建立筆記','Create note','Créer une note','ノートを作成','Crear nota','नोट बनाएँ'],
 name:['筆記名稱','Note name','Nom de la note','ノート名','Nombre de la nota','नोट का नाम'],
 cancel:['取消','Cancel','Annuler','キャンセル','Cancelar','रद्द करें'],
 back:['返回筆記','Back to notes','Retour aux notes','ノートに戻る','Volver a notas','नोट्स पर वापस'],
 empty:['尚未建立筆記','No notes yet','Aucune note','ノートはまだありません','Aún no hay notas','अभी कोई नोट नहीं'],
 error:['無法儲存筆記，請檢查瀏覽器儲存空間。','Unable to save note. Check browser storage.','Enregistrement impossible.','保存できません。','No se pudo guardar.','नोट सहेजा नहीं जा सका।'],
 warningTitle:['資料遺失風險','Data loss risk','Risque de perte de données','データ消失のリスク','Riesgo de pérdida de datos','डेटा खोने का जोखिम'],
 warning:['資料僅儲存於此裝置的瀏覽器，可能存在資料遺失風險。若需要確保資料的完整性與可用性，請使用內建相關功能儲存至所需空間。','Notes are stored only in this device’s browser and may be lost. To ensure integrity and availability, use the built-in features to save them to your chosen location.','Les notes sont stockées uniquement dans le navigateur de cet appareil et peuvent être perdues. Pour garantir leur intégrité et leur disponibilité, utilisez les fonctions intégrées pour les enregistrer à l’emplacement souhaité.','ノートはこの端末のブラウザーにのみ保存され、失われる可能性があります。完全性と可用性を確保するには、内蔵機能を使用して希望する場所に保存してください。','Las notas solo se guardan en el navegador de este dispositivo y podrían perderse. Para garantizar su integridad y disponibilidad, utilice las funciones integradas para guardarlas donde desee.','नोट केवल इस डिवाइस के ब्राउज़र में सहेजे जाते हैं और खो सकते हैं। डेटा की अखंडता और उपलब्धता के लिए अंतर्निहित सुविधाओं का उपयोग करके अपनी पसंद के स्थान पर सहेजें।']
};
const tr=(key,lang)=>labels[key]?.[Math.max(0,Math.min(5,Number(lang)||0))]||key;
const icon=(path)=>'<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+path+'</svg>';
const plus=icon('<path d="M12 5v14M5 12h14"/>');
const arrow=icon('<path d="m15 18-6-6 6-6"/>');
const trash=icon('<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14"/>');
const rename=icon('<path d="M3 5h13l5 7-5 7H3z M8 9h4m-2 0v6m-2 0h4"/>');
const next=icon('<path d="m9 18 6-6-6-6"/>');
const cross=icon('<path d="m6 6 12 12M18 6 6 18"/>');
const book=icon('<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 3v18M12 9h5M12 13h5"/>');
// IndexedDB uses independent keyed inserts, so concurrent tabs cannot overwrite an entire list.
const DB_NAME='cluster-o2-mind-map-note',STORE='projects';
function openDb(){return new Promise((resolve,reject)=>{
 let blocked=false;const req=indexedDB.open(DB_NAME,1);
 req.onupgradeneeded=()=>{const db=req.result;if(!db.objectStoreNames.contains(STORE)){const store=db.createObjectStore(STORE,{keyPath:'key'});store.createIndex('account','accountId',{unique:false})}};
 req.onsuccess=()=>{if(blocked)req.result.close();else resolve(req.result)};req.onerror=()=>reject(req.error);
 req.onblocked=()=>{blocked=true;reject(new Error('Database upgrade blocked'))};
})}
function transaction(db,mode,fn){return new Promise((resolve,reject)=>{
 const tx=db.transaction(STORE,mode),store=tx.objectStore(STORE);let result;
 tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
 try{fn(store,value=>{result=value})}catch(e){tx.abort();reject(e)}
})}
async function readProjects(db,accountId){return transaction(db,'readonly',(store,set)=>{
 const req=store.index('account').getAll(accountId);req.onsuccess=()=>set(req.result.filter(row=>!row.deletedAt));
})}
async function migrateLegacy(db,accountId,legacyKey){
 let legacy,raw;try{raw=localStorage.getItem(legacyKey);legacy=JSON.parse(raw||'[]')}catch{return}
 if(!Array.isArray(legacy)||!legacy.length)return;
 const seen=new Map();let complete=true,changed=false;
 await transaction(db,'readwrite',store=>{
  for(const item of legacy){
   if(!item||typeof item.id!=='string'||typeof item.name!=='string'||!item.id||!item.name){complete=false;continue}
   if(seen.has(item.id)){if(seen.get(item.id)!==item.name)complete=false;continue}seen.set(item.id,item.name);
   const key=accountId+'|'+item.id;const req=store.get(key);
   req.onsuccess=()=>{
    if(!req.result){store.add({key,accountId,id:item.id,name:item.name.slice(0,120),createdAt:0});changed=true}
    else if(!req.result.deletedAt&&req.result.name!==item.name.slice(0,120))complete=false;
   };
  }
 });
 if(complete)try{if(localStorage.getItem(legacyKey)===raw)localStorage.removeItem(legacyKey)}catch{}
 return changed;
}
// Check the latest committed row inside the same write transaction. A stale
// rename/delete can never recreate a removed note or affect another account.
function manageProject(db,accountId,target,name){
 return transaction(db,'readwrite',(store,set)=>{
  const key=accountId+'|'+target.id,req=store.get(key);
  req.onsuccess=()=>{
   const row=req.result;
   if(!row||row.deletedAt||row.accountId!==accountId||row.id!==target.id||row.name!==target.name||(row.revision||0)!==(target.revision||0)){set(false);return}
   // A minimal tombstone blocks resurrection from retained legacy migration
   // records; the project's name and all other metadata are removed.
   store.put(name===null?{key,accountId,id:row.id,deletedAt:Date.now()}:{...row,name,revision:(row.revision||0)+1});
   set(true);
  };
 });
}
function installStyle(host){
 const style=document.createElement('style');style.textContent=`
 #notesWorkspace{width:auto!important;max-width:none!important;min-height:calc(100dvh - var(--workspace-header-end,66px));padding:clamp(14px,3vw,32px)!important;background:var(--bg);color:var(--fg)}
 #notesWorkspace .note-shell{max-width:1100px;margin:0 auto}
 #notesWorkspace .note-head{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start;gap:12px;margin:0 0 20px}
 #notesWorkspace .note-head>div{min-width:0}
 #notesWorkspace .note-intro{margin:8px 0 0;font-size:clamp(12px,2.7vw,14px);color:var(--muted);line-height:1.5}
 #notesWorkspace .note-head .note-btn{max-width:100%;padding:9px 12px;white-space:normal;overflow-wrap:anywhere}
 #notesWorkspace .note-head h2{margin:0;font-size:clamp(19px,2.4vw,25px);font-weight:650}
 #notesWorkspace .note-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:42px;padding:9px 15px;border:1px solid var(--border);border-radius:10px;background:var(--panel);color:var(--fg);cursor:pointer}
 #notesWorkspace .note-btn:hover,#notesWorkspace .note-card:hover{background:var(--hover)}
 #notesWorkspace .note-search{width:100%;min-height:46px;padding:10px 15px;border:1px solid var(--border);border-radius:12px;background:var(--bg);color:var(--fg);font:inherit;margin:0 0 16px}
 #notesWorkspace .note-grid{display:flex;flex-direction:column;border:1px solid var(--border);border-radius:15px;overflow:hidden;background:var(--bg)}
 #notesWorkspace .note-card{width:100%;min-height:76px;display:grid;grid-template-columns:42px minmax(0,1fr) 18px;align-items:center;gap:14px;text-align:left;border:0;border-radius:0;background:transparent;color:var(--fg);padding:14px 12px;cursor:pointer;user-select:none;touch-action:pan-y}
 #notesWorkspace .note-card+.note-card{border-top:1px solid var(--border)}
 #notesWorkspace .note-card:focus-visible{outline-offset:-3px}
 #notesWorkspace .note-card-icon{display:grid;place-items:center;width:42px;height:42px;border:1px solid var(--border);border-radius:11px}
 #notesWorkspace .note-card-icon svg{width:24px;height:24px}
 #notesWorkspace .note-card-copy{display:grid;gap:5px;min-width:0}
 #notesWorkspace .note-name{font-size:clamp(14px,3.6vw,17px);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
 #notesWorkspace .note-meta{font-size:12px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
 #notesWorkspace .note-card-next{display:grid;place-items:center;color:var(--muted)}
 #notesWorkspace .note-card-next svg{width:18px;height:18px}
 #notesWorkspace .note-empty{color:var(--muted);padding:36px 0;text-align:center}
 #notesWorkspace .note-editor{min-height:calc(100dvh - var(--workspace-header-end,66px) - 64px)}
 #notesWorkspace .note-editor-head{display:flex;align-items:center;gap:12px;margin-bottom:14px}
 #notesWorkspace .note-editor-head strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
 #notesWorkspace .note-editor-blank{min-height:60dvh}
 #notesWorkspace :is(.note-dialog,.note-manage,.note-delete){border:1px solid var(--border);border-radius:16px;background:var(--panel);color:var(--fg);width:min(420px,calc(100vw - 28px));padding:20px}
 #notesWorkspace :is(.note-dialog,.note-delete)::backdrop{background:#0007}
 #notesWorkspace .note-dialog form{display:grid;gap:14px;min-width:0}
 #notesWorkspace :is(.note-dialog,.note-delete) menu .note-btn{flex:1;min-width:0;overflow-wrap:anywhere}
 #notesWorkspace .note-btn:disabled{cursor:default;opacity:.65}
 #notesWorkspace .note-dialog input{box-sizing:border-box;min-width:0;width:100%;min-height:44px;border:1px solid var(--border);border-radius:9px;background:var(--bg);color:var(--fg);padding:10px}
 #notesWorkspace .note-warning{border:0;border-radius:0;padding:0;margin:-6px 0 0;color:var(--muted);background:transparent}
 #notesWorkspace .note-warning summary{padding:2px 0;margin:0}
 #notesWorkspace .note-warning summary{display:flex;align-items:center;gap:8px;cursor:pointer;list-style:none;font-size:13px;font-weight:600}
 #notesWorkspace .note-warning summary::-webkit-details-marker{display:none}
 #notesWorkspace .note-warning summary::after{content:none}
 #notesWorkspace .note-warning p{font-size:13px;line-height:1.6;color:var(--muted);margin:10px 0 0}
 #notesWorkspace .note-warning-error{color:var(--fg);border-left:3px solid var(--accent);padding:8px 10px;margin:0;font-size:13px}
 #notesWorkspace .note-warning svg{flex:none;width:17px;height:17px}
 #notesWorkspace .note-warning summary:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
 #notesWorkspace :is(.note-dialog,.note-delete) menu{display:flex;justify-content:flex-end;gap:8px;margin:0;padding:0}
 #notesWorkspace :is(button,input):focus-visible{outline:2px solid var(--fg);outline-offset:2px}
#notesWorkspace .note-manage{padding:16px;border-radius:20px}
 #notesWorkspace .note-manage::backdrop{background:transparent;backdrop-filter:blur(4px)}
 #notesWorkspace .note-manage-head{display:flex;align-items:center;justify-content:space-between;gap:10px;border-bottom:1px solid var(--border);padding-bottom:10px;margin:0 0 12px;font-size:15px;font-weight:650}
 #notesWorkspace .note-manage-close{display:grid;place-items:center;width:36px;height:36px;padding:0;flex:none;border:0;border-radius:10px;background:transparent;color:var(--fg)}
 #notesWorkspace .note-ops{display:grid;grid-template-columns:repeat(var(--op-tracks,4),minmax(0,1fr));grid-auto-rows:1fr;align-items:stretch;gap:2px}
 #notesWorkspace .note-op{min-width:0;min-height:64px;border:0;border-radius:8px;background:transparent;color:var(--fg);display:grid;grid-template-rows:20px 1fr;justify-items:center;align-items:start;gap:5px;padding:8px 4px;font-size:clamp(11px,3.2vw,14px);line-height:1.6;text-align:center;overflow-wrap:anywhere;white-space:normal}
 #notesWorkspace .note-op:hover,#notesWorkspace .note-manage-close:hover{background:var(--hover)}
 #notesWorkspace .note-op svg{width:20px;height:20px}
 #notesWorkspace .note-delete-name{overflow-wrap:anywhere}
 @media(max-width:480px){#notesWorkspace .note-btn{min-height:44px}}
 `;host.append(style);return style;
}
export function attachMindMapNote(host,{accountId,language=0,interaction}={}){
 if(!host||host.localName!=='main')throw new TypeError('Invalid note workspace host');
 if(typeof accountId!=='string'||!accountId)throw new TypeError('Missing account scope');
 const existing=instances.get(host);if(existing?.accountId===accountId)return existing.instance;
 existing?.instance.dispose();
 const legacyKey='cluster-o2:mind-map-notes:v1:'+accountId;
 let lang=Number(language)||0,active=null,disposed=false,db=null,channel=null,notes=[],ready=false,initialized=false,writing=false,refreshSeq=0,refreshPending=false,query='',managementTarget=null,renameTarget=null,deleteTarget=null,errorKey='error';
 const notifyKey='cluster-o2:mind-map-note:changed:'+accountId;
 async function refresh(){
  if(disposed||!db||!initialized)return;
  const seq=++refreshSeq;
  try{const rows=await readProjects(db,accountId);if(disposed||!initialized||seq!==refreshSeq)return;
   rows.sort((a,b)=>(b.createdAt||0)-(a.createdAt||0)||b.id.localeCompare(a.id));
   const changed=!ready||rows.length!==notes.length||rows.some((row,i)=>row.id!==notes[i]?.id||row.name!==notes[i]?.name||(row.revision||0)!==(notes[i]?.revision||0));
   notes=rows;if(active)active=notes.find(note=>note.id===active.id)||null;
   ready=true;if(errorKey==='error'&&dialogError.hidden&&deleteError.hidden)error.hidden=true;if(changed)render();
  }catch{if(!disposed&&seq===refreshSeq){ready=false;showError();render()}}
 }
 function broadcast(){
  // A committed IDB write can complete after navigation disposed the plugin.
  // Still notify other tabs without touching the disposed view.
  let sender=channel;
  try{if(!sender)sender=new BroadcastChannel('cluster-o2:mind-map-note:'+accountId);sender.postMessage({type:'changed'})}catch{}finally{if(sender&&sender!==channel)sender.close()}
  try{localStorage.setItem(notifyKey,String(Date.now())+Math.random())}catch{}
 }
 function scheduleRefresh(){
  if(disposed||!initialized||refreshPending)return;
  refreshPending=true;queueMicrotask(()=>{refreshPending=false;void refresh()});
 }
 function onStorage(e){if(e.key===notifyKey)scheduleRefresh()}
 function onVisibility(){if(!document.hidden)scheduleRefresh()}
 function showError(key='error'){if(disposed)return;errorKey=key;error.textContent=tr(key,lang);error.hidden=false}
 try{channel=new BroadcastChannel('cluster-o2:mind-map-note:'+accountId);channel.onmessage=e=>{if(e.data?.type==='changed')scheduleRefresh()}}catch{}
 addEventListener('storage',onStorage);addEventListener('focus',scheduleRefresh);
 document.addEventListener('visibilitychange',onVisibility);
 void (async()=>{try{db=await openDb();if(disposed){db.close();db=null;return}
  db.onversionchange=()=>{db?.close();db=null;initialized=false;ready=false;refreshSeq++;if(!disposed){showError();render()}};
  const imported=await migrateLegacy(db,accountId,legacyKey);if(imported)broadcast();if(disposed||!db)return;initialized=true;await refresh();
 }catch{if(!disposed){ready=false;showError();render()}}})();
 const style=installStyle(host);
 const shell=document.createElement('div');shell.className='note-shell';host.append(shell);host.dataset.noteMounted='true';
 const make=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
 const btn=(label,svg,fn)=>{const b=make('button','note-btn');b.type='button';b.innerHTML=svg;const s=make('span','',label);b.append(s);b.addEventListener('click',fn);return b};
 const openModal=d=>interaction?interaction.open(d):d.showModal();
 const dialog=make('dialog','note-dialog');dialog.setAttribute('aria-modal','true');const form=make('form');form.method='dialog';
 const heading=make('h2');heading.id='note-create-heading';dialog.setAttribute('aria-labelledby',heading.id);const input=make('input');input.type='text';input.required=true;input.maxLength=120;
 const warning=make('details','note-warning');const warningSummary=make('summary');
 const warningIcon=icon('<circle cx="12" cy="12" r="9"/><path d="M12 7v6"/><circle cx="12" cy="17" r=".6" fill="currentColor" stroke="none"/>');
 warningSummary.innerHTML=warningIcon;const warningLabel=make('span');warningSummary.append(warningLabel);
 const warningBody=make('p');warning.append(warningSummary,warningBody);
 const dialogError=make('p','note-warning-error');dialogError.setAttribute('role','alert');dialogError.hidden=true;
 const menu=make('menu');const cancel=make('button','note-btn');cancel.type='button';cancel.addEventListener('click',()=>{if(!writing)dialog.close()});
 dialog.addEventListener('cancel',e=>{if(writing)e.preventDefault()});
 const submit=make('button','note-btn');submit.type='submit';menu.append(cancel,submit);form.append(heading,input,warning,dialogError,menu);dialog.append(form);host.append(dialog);
 const manage=make('dialog','note-manage');manage.setAttribute('aria-labelledby','note-manage-title');
 const manageHead=make('div','note-manage-head'),manageTitle=make('span');manageTitle.id='note-manage-title';
 const manageClose=make('button','note-manage-close');manageClose.type='button';manageClose.innerHTML=cross;manageClose.onclick=()=>manage.close();
 manageHead.append(manageTitle,manageClose);
 const ops=make('div','note-ops');
 const delOp=btn('',trash,()=>{const target=managementTarget;if(!target||writing)return;manage.close();deleteTarget=target;deleteName.textContent=target.name;deleteError.hidden=true;openModal(confirm)});
 const renameOp=btn('',rename,()=>{const target=managementTarget;if(!target||writing)return;manage.close();openEditorDialog(target)});
 for(const op of [delOp,renameOp])op.className='note-op';
 ops.append(delOp,renameOp);manage.append(manageHead,ops);host.append(manage);const stopGrid=observeActionGrid(ops);
 const confirm=make('dialog','note-delete');confirm.setAttribute('aria-labelledby','note-delete-title');
 const deleteTitle=make('h2');deleteTitle.id='note-delete-title';
 const deleteName=make('p','note-delete-name'),deleteError=make('p','note-warning-error');deleteError.setAttribute('role','alert');deleteError.hidden=true;
 const deleteMenu=make('menu'),deleteCancel=btn('','',()=>{if(!writing)confirm.close()}),deleteSubmit=btn('','',()=>void deleteNote());
 confirm.addEventListener('cancel',e=>{if(writing)e.preventDefault()});deleteMenu.append(deleteCancel,deleteSubmit);confirm.append(deleteTitle,deleteName,deleteError,deleteMenu);host.append(confirm);
 const error=make('p');error.setAttribute('role','alert');error.hidden=true;host.append(error);
 const search=make('input','note-search');search.type='search';search.autocomplete='off';
 search.addEventListener('input',()=>{query=search.value;renderRows()});
 const grid=make('div','note-grid');
 const empty=make('p','note-empty');
 function openEditorDialog(target=null){
  if(!ready||writing||disposed)return;
  error.hidden=true;renameTarget=target;heading.textContent=tr(target?'rename':'create',lang);submit.textContent=heading.textContent;
  input.value=target?.name||'';warning.hidden=!!target;warning.open=false;dialogError.hidden=true;openModal(dialog);input.focus();
 }
 function openManage(target){
  if(!ready||writing||disposed||!notes.some(row=>row.id===target.id))return;
  error.hidden=true;managementTarget=target;openModal(manage);
 }
 function localize(){
  if(!error.hidden)error.textContent=tr(errorKey,lang);
  heading.textContent=tr(renameTarget?'rename':'create',lang);submit.textContent=heading.textContent;
  input.placeholder=tr('name',lang);input.setAttribute('aria-label',tr('name',lang));cancel.textContent=tr('cancel',lang);
  warningLabel.textContent=tr('warningTitle',lang);warningBody.textContent=tr('warning',lang);
  search.placeholder=tr('search',lang);search.setAttribute('aria-label',tr('search',lang));
  manageTitle.textContent=tr('manage',lang);manageClose.setAttribute('aria-label',tr('close',lang));
  delOp.querySelector('span').textContent=tr('delete',lang);renameOp.querySelector('span').textContent=tr('rename',lang);
  deleteTitle.textContent=tr('confirmDelete',lang);deleteCancel.querySelector('span').textContent=tr('cancel',lang);deleteSubmit.querySelector('span').textContent=tr('delete',lang);
  if(!dialogError.hidden)dialogError.textContent=tr(errorKey,lang);if(!deleteError.hidden)deleteError.textContent=tr(errorKey,lang);
  render();
 }
 function renderRows(){
  if(active||disposed)return;
  grid.replaceChildren();
  const lower=query.trim().normalize('NFKC').toLocaleLowerCase();
  const matches=notes.filter(note=>note.name.normalize('NFKC').toLocaleLowerCase().includes(lower));
  grid.hidden=!matches.length;empty.hidden=!ready||!!matches.length;
  empty.textContent=tr(notes.length?'noMatch':'empty',lang);
  for(const note of matches){
   const card=make('button','note-card');card.type='button';card.setAttribute('aria-label',note.name);card.setAttribute('aria-haspopup','dialog');card.title=note.name;
   const badge=make('span','note-card-icon');badge.innerHTML=book;
   const copy=make('span','note-card-copy'),name=make('span','note-name',note.name);
   const meta=make('span','note-meta',tr('local',lang));copy.append(name,meta);
   const chevron=make('span','note-card-next');chevron.innerHTML=next;card.append(badge,copy,chevron);
   card.addEventListener('click',()=>{if(writing||manage.open)return;active=note;render()});
   interaction?.bind(card,{hold:()=>openManage(note),canHold:()=>ready&&!writing&&!manage.open});
   if(!interaction)card.addEventListener('contextmenu',e=>{e.preventDefault();openManage(note)});
   card.addEventListener('keydown',e=>{if(e.key==='ContextMenu'||e.shiftKey&&e.key==='F10'){e.preventDefault();openManage(note)}});
   grid.append(card);
  }
 }
 function render(){
  if(disposed)return;
  shell.setAttribute('aria-busy',String(!ready&&error.hidden));
  const searchFocused=document.activeElement===search,start=search.selectionStart,end=search.selectionEnd;
  shell.replaceChildren();
  if(active){
   const editor=make('div','note-editor');const head=make('div','note-editor-head');
   head.append(btn(tr('back',lang),arrow,()=>{active=null;render()}),make('strong','',active.name));
   const blank=make('div','note-editor-blank');editor.append(head,blank);shell.append(editor);return;
  }
  const head=make('div','note-head'),copy=make('div');
  copy.append(make('h2','',tr('title',lang)),make('p','note-intro',tr('intro',lang)));
  const create=btn(tr('create',lang),plus,()=>openEditorDialog());create.disabled=!ready;head.append(copy,create);
  search.value=query;search.disabled=!ready;shell.append(head,search,grid,empty);renderRows();
  if(searchFocused){search.focus({preventScroll:true});try{search.setSelectionRange(start,end)}catch{}}
 }
 async function applyManagement(target,name){
  const changed=await manageProject(db,accountId,target,name);
  if(!changed){await refresh();return false}
  broadcast();return true;
 }
 function reportDialogError(el,key){if(disposed)return;showError(key);el.textContent=tr(key,lang);el.hidden=false}
 form.addEventListener('submit',async e=>{
  e.preventDefault();const name=input.value.trim();if(!name||!ready||writing||disposed)return;
  writing=true;submit.disabled=true;cancel.disabled=true;input.readOnly=true;dialog.setAttribute('aria-busy','true');
  const target=renameTarget,note={id:crypto.randomUUID(),name,createdAt:Date.now(),accountId,revision:0};
  note.key=accountId+'|'+note.id;
  try{
   if(target){if(!await applyManagement(target,name)){reportDialogError(dialogError,'stale');return}}
   else{await transaction(db,'readwrite',store=>{store.add(note)});broadcast()}
   if(disposed)return;
   if(!target)active=note;
   dialog.close();dialogError.hidden=true;error.hidden=true;render();await refresh();
  }catch{reportDialogError(dialogError,'error')}finally{writing=false;submit.disabled=false;cancel.disabled=false;input.readOnly=false;dialog.removeAttribute('aria-busy')}
 });
 async function deleteNote(){
  const target=deleteTarget;if(!target||!ready||writing||disposed)return;
  writing=true;deleteSubmit.disabled=true;deleteCancel.disabled=true;confirm.setAttribute('aria-busy','true');
  try{
   if(!await applyManagement(target,null)){reportDialogError(deleteError,'stale');return}
   if(disposed)return;confirm.close();error.hidden=true;await refresh();
  }catch{reportDialogError(deleteError,'error')}finally{writing=false;deleteSubmit.disabled=false;deleteCancel.disabled=false;confirm.removeAttribute('aria-busy')}
 }
 const instance={setLanguage(value){lang=Number(value)||0;localize()},dispose(){if(disposed)return;disposed=true;for(const d of [dialog,manage,confirm])if(d.open)d.close();stopGrid();removeEventListener('storage',onStorage);removeEventListener('focus',scheduleRefresh);document.removeEventListener('visibilitychange',onVisibility);channel?.close();channel=null;db?.close();db=null;shell.remove();dialog.remove();manage.remove();confirm.remove();error.remove();style.remove();delete host.dataset.noteMounted;instances.delete(host)}};
 instances.set(host,{accountId,instance});localize();return instance;
}
