// Mind Map Note V2: account-scoped local project list; editor remains intentionally blank.
const instances=new WeakMap();
const labels={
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
 const req=store.index('account').getAll(accountId);req.onsuccess=()=>set(req.result);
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
    else if(req.result.name!==item.name.slice(0,120))complete=false;
   };
  }
 });
 if(complete)try{if(localStorage.getItem(legacyKey)===raw)localStorage.removeItem(legacyKey)}catch{}
 return changed;
}
function installStyle(host){
 const style=document.createElement('style');style.textContent=`
 #notesWorkspace{width:auto!important;max-width:none!important;min-height:calc(100dvh - var(--workspace-header-end,66px));padding:clamp(14px,3vw,32px)!important;background:var(--bg);color:var(--fg)}
 #notesWorkspace .note-shell{max-width:1100px;margin:0 auto}
 #notesWorkspace .note-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 22px;flex-wrap:wrap}
 #notesWorkspace .note-head h2{margin:0;font-size:clamp(19px,2.4vw,25px);font-weight:650}
 #notesWorkspace .note-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:42px;padding:9px 15px;border:1px solid var(--border);border-radius:10px;background:var(--panel);color:var(--fg);cursor:pointer}
 #notesWorkspace .note-btn:hover,#notesWorkspace .note-card:hover{background:var(--hover)}
 #notesWorkspace .note-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,260px),1fr));gap:12px}
 #notesWorkspace .note-card{width:100%;min-height:90px;display:flex;align-items:center;gap:13px;text-align:left;border:1px solid var(--border);border-radius:12px;background:var(--panel);color:var(--fg);padding:16px;cursor:pointer;overflow-wrap:anywhere}
 #notesWorkspace .note-card span{min-width:0;overflow-wrap:anywhere}
 #notesWorkspace .note-empty{color:var(--muted);padding:36px 0;text-align:center}
 #notesWorkspace .note-editor{min-height:calc(100dvh - var(--workspace-header-end,66px) - 64px)}
 #notesWorkspace .note-editor-head{display:flex;align-items:center;gap:12px;margin-bottom:14px}
 #notesWorkspace .note-editor-head strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
 #notesWorkspace .note-editor-blank{min-height:60dvh}
 #notesWorkspace .note-dialog{border:1px solid var(--border);border-radius:16px;background:var(--panel);color:var(--fg);width:min(420px,calc(100vw - 28px));padding:20px}
 #notesWorkspace .note-dialog::backdrop{background:#0007}
 #notesWorkspace .note-dialog form{display:grid;gap:14px;min-width:0}
 #notesWorkspace .note-dialog menu .note-btn{flex:1;min-width:0;overflow-wrap:anywhere}
 #notesWorkspace .note-btn:disabled{cursor:default;opacity:.65}
 #notesWorkspace .note-dialog input{box-sizing:border-box;min-width:0;width:100%;min-height:44px;border:1px solid var(--border);border-radius:9px;background:var(--bg);color:var(--fg);padding:10px}
 #notesWorkspace .note-warning{border:1px solid var(--border);border-radius:9px;padding:10px 12px;color:var(--fg)}
 #notesWorkspace .note-warning summary{display:flex;align-items:center;gap:8px;cursor:pointer;list-style:none;font-size:13px;font-weight:600}
 #notesWorkspace .note-warning summary::-webkit-details-marker{display:none}
 #notesWorkspace .note-warning summary::after{content:none}
 #notesWorkspace .note-warning p{font-size:13px;line-height:1.6;color:var(--muted);margin:10px 0 0}
 #notesWorkspace .note-warning-error{color:var(--fg);border-left:3px solid var(--accent);padding:8px 10px;margin:0;font-size:13px}
 #notesWorkspace .note-warning svg{flex:none;width:17px;height:17px}
 #notesWorkspace .note-warning summary:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
 #notesWorkspace .note-dialog menu{display:flex;justify-content:flex-end;gap:8px;margin:0;padding:0}
 #notesWorkspace :is(button,input):focus-visible{outline:2px solid var(--fg);outline-offset:2px}
 @media(max-width:480px){#notesWorkspace .note-head{align-items:flex-start}#notesWorkspace .note-btn{min-height:44px}}
 `;host.append(style);return style;
}
export function attachMindMapNote(host,{accountId,language=0}={}){
 if(!host||host.localName!=='main')throw new TypeError('Invalid note workspace host');
 if(typeof accountId!=='string'||!accountId)throw new TypeError('Missing account scope');
 const existing=instances.get(host);if(existing?.accountId===accountId)return existing.instance;
 existing?.instance.dispose();
 const legacyKey='cluster-o2:mind-map-notes:v1:'+accountId;
 let lang=Number(language)||0,active=null,disposed=false,db=null,channel=null,notes=[],ready=false,initialized=false,writing=false,refreshSeq=0,refreshPending=false;
 const notifyKey='cluster-o2:mind-map-note:changed:'+accountId;
 async function refresh(){
  if(disposed||!db||!initialized)return;
  const seq=++refreshSeq;
  try{const rows=await readProjects(db,accountId);if(disposed||!initialized||seq!==refreshSeq)return;
   notes=rows.sort((a,b)=>(b.createdAt||0)-(a.createdAt||0)||b.id.localeCompare(a.id));
   if(active)active=notes.find(note=>note.id===active.id)||null;
   ready=true;error.hidden=true;render();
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
 function showError(){if(disposed)return;error.textContent=tr('error',lang);error.hidden=false}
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
 const error=make('p');error.setAttribute('role','alert');error.hidden=true;host.append(error);
 function localize(){if(!error.hidden)error.textContent=tr('error',lang);heading.textContent=tr('create',lang);input.placeholder=tr('name',lang);input.setAttribute('aria-label',tr('name',lang));cancel.textContent=tr('cancel',lang);submit.textContent=tr('create',lang);warningLabel.textContent=tr('warningTitle',lang);warningBody.textContent=tr('warning',lang);if(!dialogError.hidden)dialogError.textContent=tr('error',lang);render()}
 function render(){
  if(disposed)return;
  shell.setAttribute('aria-busy',String(!ready&&error.hidden));
  shell.replaceChildren();
  if(active){
   const editor=make('div','note-editor');const head=make('div','note-editor-head');
   head.append(btn(tr('back',lang),arrow,()=>{active=null;render()}),make('strong','',active.name));
   const blank=make('div','note-editor-blank');editor.append(head,blank);shell.append(editor);return;
  }
  const head=make('div','note-head');const create=btn(tr('create',lang),plus,()=>{input.value='';warning.open=false;dialogError.hidden=true;dialog.showModal();input.focus()});create.disabled=!ready;head.append(make('h2','',tr('title',lang)),create);
  shell.append(head);
  if(!notes.length){if(ready)shell.append(make('p','note-empty',tr('empty',lang)));return}
  const grid=make('div','note-grid');for(const note of notes){
   const card=make('button','note-card');card.type='button';card.innerHTML=book;
   card.append(make('span','',note.name));card.addEventListener('click',()=>{active=note;render()});grid.append(card);
  }shell.append(grid);
 }
 form.addEventListener('submit',async e=>{
  e.preventDefault();const name=input.value.trim();if(!name||!ready||writing||disposed)return;
  writing=true;submit.disabled=true;cancel.disabled=true;input.readOnly=true;dialog.setAttribute('aria-busy','true');
  const note={id:crypto.randomUUID(),name,createdAt:Date.now(),accountId};
  note.key=accountId+'|'+note.id;
  try{
   await transaction(db,'readwrite',store=>{store.add(note)});
   broadcast();if(disposed)return;
   active=note;dialog.close();dialogError.hidden=true;error.hidden=true;await refresh();
  }catch{if(!disposed){dialogError.textContent=tr('error',lang);dialogError.hidden=false;showError()}}finally{writing=false;submit.disabled=false;cancel.disabled=false;input.readOnly=false;dialog.removeAttribute('aria-busy')}
 });
 const instance={setLanguage(value){lang=Number(value)||0;localize()},dispose(){if(disposed)return;disposed=true;if(dialog.open)dialog.close();removeEventListener('storage',onStorage);removeEventListener('focus',scheduleRefresh);document.removeEventListener('visibilitychange',onVisibility);channel?.close();channel=null;db?.close();db=null;shell.remove();dialog.remove();error.remove();style.remove();delete host.dataset.noteMounted;instances.delete(host)}};
 instances.set(host,{accountId,instance});localize();return instance;
}
