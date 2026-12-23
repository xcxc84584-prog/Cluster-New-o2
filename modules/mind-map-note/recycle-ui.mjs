import {createRecycleService} from './recycle.mjs';
import {RECYCLE_LOADING_POLICY as P} from '../core/ai-main-core.mjs';
const labels={
 title:['資料回收與排查','Recycle & diagnostics','Corbeille et diagnostic','復元と診断','Papelera y diagnóstico','रीसायकल और जाँच'],
 notes:['筆記回收站','Deleted notes','Notes supprimées','削除済みノート','Notas eliminadas','हटाए नोट्स'],
 nodes:['節點回收站','Deleted nodes','Nœuds supprimés','削除済みノード','Nodos eliminados','हटाए नोड'],
 rooms:['孤兒聊天室','Orphan chats','Chats orphelins','孤立チャット','Chats huérfanos','अनाथ चैट'],
 broken:['失效節點','Broken nodes','Nœuds invalides','無効ノード','Nodos rotos','टूटे नोड'],
 orphans:['孤兒節點','Orphan nodes','Nœuds orphelins','孤立ノード','Nodos huérfanos','अनाथ नोड'],
 edges:['失效連線','Dangling edges','Liens invalides','無効な接続','Enlaces rotos','टूटे लिंक'],
 manage:['回收站管理','Recycle management','Gestion de la corbeille','ごみ箱管理','Gestionar papelera','रीसायकल प्रबंधन'],
 delete:['刪除','Delete','Supprimer','削除','Eliminar','हटाएँ'],
 selectedCount:['已選取 {n} 項','{n} selected','{n} sélectionnés','{n} 件選択','{n} seleccionados','{n} चयनित'],
 selectAll:['全選','Select all','Tout sélectionner','すべて選択','Seleccionar todo','सभी चुनें'],
 unselectAll:['取消全選','Deselect all','Tout désélectionner','全選択解除','Deseleccionar todo','सभी हटाएँ'],
 clear:['取消選取','Cancel selection','Annuler la sélection','選択を解除','Cancelar selección','चयन रद्द करें'],
 selecting:['正在選取全部…','Selecting all…','Sélection en cours…','全選択中…','Seleccionando todo…','सभी चुन रहे हैं…'],
 confirmBatch:['確認執行所選項目？','Confirm the selected items?','Confirmer les éléments sélectionnés ?','選択項目を実行しますか？','¿Confirmar los elementos seleccionados?','चयनित मदों की पुष्टि करें?'],
 batchResult:['成功 {ok} 項，失敗 {fail} 項','{ok} succeeded, {fail} failed','{ok} réussis, {fail} échoués','成功 {ok} 件、失敗 {fail} 件','{ok} correctos, {fail} fallidos','{ok} सफल, {fail} विफल'],
 restore:['還原','Restore','Restaurer','復元','Restaurar','बहाल करें'],
 purge:['永久移除','Permanently remove','Supprimer définitivement','完全削除','Eliminar permanentemente','स्थायी रूप से हटाएँ'],
 purgeRoom:['永久刪除聊天室資料','Permanently delete chat data','Supprimer le chat définitivement','チャットを完全削除','Eliminar datos del chat','चैट डेटा स्थायी हटाएँ'],
 recycle:['移至回收站','Move to recycle bin','Mettre à la corbeille','ごみ箱へ移動','Mover a papelera','रीसायकल में ले जाएँ'],
 repair:['修復連線','Repair edge','Réparer le lien','接続を修復','Reparar enlace','लिंक सुधारें'],
 confirm:['確認執行','Confirm','Confirmer','確認','Confirmar','पुष्टि करें'],
 cancel:['取消','Cancel','Annuler','キャンセル','Cancelar','रद्द करें'],
 close:['關閉','Close','Fermer','閉じる','Cerrar','बंद करें'],
 next:['下一批','Next batch','Lot suivant','次のページ','Siguiente lote','अगला बैच'],
 previous:['上一批','Previous batch','Lot précédent','前のページ','Lote anterior','पिछला बैच'],
 loading:['正在檢查…','Checking…','Vérification…','確認中…','Comprobando…','जाँच जारी…'],
 empty:['沒有符合項目','No matching items','Aucun élément correspondant','該当項目なし','Sin elementos coincidentes','कोई मिलान नहीं'],
 category:['回收站分類','Recycle category','Catégorie','回収の分類','Categoría','श्रेणी'],
 search:['搜尋關鍵字','Search keywords','Rechercher','キーワード検索','Buscar palabras','कीवर्ड खोजें'],
 retry:['重試','Retry','Réessayer','再試行','Reintentar','फिर कोशिश करें'],
 more:['滑動載入更多','Scroll to load more','Défiler pour charger','スクロールで追加','Desliza para cargar más','अधिक के लिए स्क्रॉल करें'],
 blocked:['執行中或未完成的任務受到保護','Active or unresolved task protected','Tâche active ou non résolue protégée','実行中・未解決タスクを保護','Tarea activa o pendiente protegida','सक्रिय या अधूरा कार्य सुरक्षित'],
 draft:['包含草稿或待送附件','Contains draft or pending attachments','Brouillon ou pièces en attente','下書き・添付あり','Contiene borrador o adjuntos','ड्राफ्ट या अटैचमेंट मौजूद'],
 metadata:['僅移除回收紀錄，原始聊天室及附件不受影響。','Only recycle metadata is removed; chats/files are retained.','Seules les métadonnées sont supprimées ; données conservées.','回収情報のみ削除し、元のデータを保持します。','Solo se eliminan metadatos; se conservan datos.','केवल मेटाडेटा हटेगा; डेटा सुरक्षित है।'],
 ownedPurge:['永久移除此紀錄及其中的獨立上傳附件，無法復原；其他聊天室及檔案不受影響。','Permanently remove this record and its uploaded files. Other chats and files are unaffected.','Supprimer définitivement cette entrée et ses fichiers importés ; les autres données sont conservées.','この記録とアップロード済み添付を完全に削除します。他のチャットやファイルには影響しません。','Elimina definitivamente este registro y sus archivos subidos; los demás datos se conservan.','यह रिकॉर्ड और इसके अपलोड स्थायी रूप से हटेंगे; अन्य चैट और फ़ाइलें सुरक्षित हैं।'],
 permanent:['永久刪除不可復原，系統會再次檢查引用、版本及執行鎖。','This cannot be undone; references, revision and active lock will be rechecked.','Irréversible ; références, version et verrou revérifiés.','元に戻せません。参照・版・ロックを再確認します。','Irreversible; se comprobarán referencias, versión y bloqueo.','अपरिवर्तनीय; संदर्भ, संस्करण और लॉक फिर जाँचे जाएँगे।'],
 completed:['已完成','Completed','Terminé','完了','Completado','पूर्ण'],
 error:['操作未完成，資料保留。','Not completed; data retained.','Non terminé ; données conservées.','未完了、データ保持。','No completado; datos conservados.','अधूरा; डेटा सुरक्षित है।'],
};
const el=(tag,text)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e};
const kinds=['notes','nodes','rooms','orphans','broken','edges'],locales=['zh-TW','en','fr','ja','es','hi'];
const nameOf=r=>r.title||r.name||(r.from?' '+r.from+' → '+r.to:r.id);
const normalize=v=>String(v??'').normalize('NFKC').toLocaleLowerCase();
const rowKey=r=>JSON.stringify([r.note||r.scope?.note,r.id,r.from,r.to,r.trash||false]);
const actions={
 notes:[['restore','restoreNote'],['purge','purgeNote']],
 nodes:[['restore','restoreNode'],['purge','purgeNode']],
 rooms:[['restore','restoreRoom'],['purge','purgeRoom']],
 orphans:[['restore','recoverMissingNote']],
 broken:[['recycle','recycleBroken']],
 edges:[['repair','repairEdge']]
};
const icons={restore:'M3 11a9 9 0 1 0 2-6M3 3v8h8',purge:'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15',recycle:'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15',repair:'M4 12l6 6 10-12'};
function icon(key){const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'),path=document.createElementNS(svg.namespaceURI,'path');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');path.setAttribute('d',icons[key]);svg.append(path);return svg}
export function openRecycleManager(host,options){
 let lang=options.language||0,kind='notes',cursor=null,more=true,loading=false,mutating=false,selectingAll=false,alive=true,serial=0,rows=[],seen=new Set(),query='',timer=0,scheduled=0,failed=false,resultMessage='',initialPending=true,target=null,mode=null,allChosen=false;
 const selected=new Map(),t=k=>labels[k]?.[lang]||labels[k]?.[1]||k;
 const d=el('dialog');d.className='note-recycle';d.setAttribute('aria-label',t('title'));
 const header=el('header'),title=el('strong',t('title')),close=el('button','×');close.type='button';header.append(title,close);
 const filters=el('div');filters.className='note-recycle-search';
 const category=el('select'),search=el('input');search.type='search';search.autocomplete='off';search.maxLength=120;filters.append(category,search);
 const status=el('p');status.className='note-recycle-status';status.setAttribute('role','status');
 const list=el('div');list.className='note-recycle-list';list.tabIndex=0;list.setAttribute('role','region');
 const entries=el('div'),sentinel=el('button');sentinel.type='button';sentinel.className='note-recycle-more';sentinel.onclick=()=>{if(!loading&&!mutating&&!selectingAll){failed=false;resultMessage='';void load()}};
 list.append(entries,sentinel);
 const batch=el('footer');batch.className='note-recycle-batch';batch.hidden=true;
 const batchHead=el('div'),count=el('span'),all=el('button');all.type='button';count.setAttribute('aria-live','polite');batchHead.append(count,all);
 const batchActions=el('div'),cancel=el('button'),submit=el('button');cancel.type=submit.type='button';batchActions.append(cancel,submit);batch.append(batchHead,batchActions);
 d.append(header,filters,list,status,batch);host.append(d);
 const manage=el('dialog'),confirm=el('dialog');manage.className='note-recycle-popup';confirm.className='note-recycle-popup';
 const manageHead=el('header'),manageTitle=el('strong'),manageClose=el('button','×'),manageActions=el('div');manageClose.type='button';manageActions.className='note-recycle-ops';manageHead.append(manageTitle,manageClose);manage.append(manageHead,manageActions);
 const confirmTitle=el('strong'),confirmText=el('p'),confirmNames=el('p'),confirmActions=el('div'),no=el('button'),yes=el('button');no.type=yes.type='button';confirmActions.className='note-recycle-confirm-actions';confirmActions.append(no,yes);confirm.append(confirmTitle,confirmText,confirmNames,confirmActions);host.append(manage,confirm);
 const service=createRecycleService({...options,alive:()=>alive&&options.alive()});
 const openModal=dialog=>options.interaction?options.interaction.open(dialog):dialog.showModal();
 function button(parent,text,fn){const b=el('button',text);b.type='button';b.onclick=fn;parent.append(b);return b}
 const isLocked=row=>mode?.op==='purgeRoom'&&row.protectedTask;
 function updateSelection(){
  batch.hidden=!mode;count.textContent=t('selectedCount').replace('{n}',String(selected.size));all.textContent=t(allChosen?'unselectAll':'selectAll');cancel.textContent=t('clear');submit.textContent=mode?t(mode.label==='purge'?'delete':mode.label):'';
  submit.classList.toggle('note-recycle-danger',mode?.label==='purge');
  all.disabled=selectingAll||mutating;cancel.disabled=mutating;submit.disabled=!selected.size||mutating||selectingAll;
  for(let i=0;i<rows.length;i++){const b=entries.children[i]?.querySelector('button');if(!b)continue;const checked=selected.has(rowKey(rows[i]));b.classList.toggle('note-recycle-selected',checked);b.disabled=mutating||selectingAll||!!(mode&&isLocked(rows[i]));if(mode)b.setAttribute('aria-pressed',String(checked));else b.removeAttribute('aria-pressed');const circle=b.querySelector('.note-recycle-circle');circle.hidden=!mode;circle.textContent=checked?'✓':''}
 }
 function updateControls(){
  category.disabled=search.disabled=mutating||!!mode;close.disabled=mutating;sentinel.disabled=loading||mutating||selectingAll;sentinel.hidden=initialPending&&!failed||!more&&!failed&&!loading;sentinel.textContent=loading?t('loading'):failed?t('retry'):t('more');
  list.setAttribute('aria-busy',String(loading||mutating||selectingAll));
  status.textContent=mutating||selectingAll?t(selectingAll?'selecting':'loading'):failed?resultMessage:initialPending?t('loading'):resultMessage||(!more&&!rows.length?t('empty'):String(rows.length)+(more?' · '+t('more'):''));
  status.title=status.textContent;
  updateSelection();
 }
 function localize(){
  title.textContent=t('title');close.setAttribute('aria-label',t('close'));d.setAttribute('aria-label',t('title'));category.setAttribute('aria-label',t('category'));search.setAttribute('aria-label',t('search'));search.placeholder=t('search');list.setAttribute('aria-label',t(kind));
  category.replaceChildren(...kinds.map(k=>{const o=el('option',t(k));o.value=k;o.dataset.kind=k;return o}));category.value=kind;
  manageTitle.textContent=t('manage');manage.setAttribute('aria-label',t('manage'));manageClose.setAttribute('aria-label',t('close'));no.textContent=t('cancel');yes.textContent=t('confirm');confirm.setAttribute('aria-label',t('confirm'));
 }
 function matches(row){
  if(!query)return true;
  const fields=[nameOf(row),row.note,row.scope?.note,row.id,row.issue,row.from,row.to,row.deletedAt?new Date(row.deletedAt).toLocaleString(locales[lang]):null].map(normalize);
  return query.split(/\s+/).every(term=>fields.some(f=>f.includes(term)));
 }
 function showManage(row){
  if(mode||mutating||!alive||manage.open||confirm.open)return;target=row;manageActions.replaceChildren();
  for(const [label,op] of actions[kind]){
   const b=button(manageActions,'',()=>{mode={label,op};selected.clear();selected.set(rowKey(row),row);allChosen=false;resultMessage='';manage.close();updateControls();schedule()});b.dataset.action=op;b.append(icon(label),el('span',t(label==='purge'?'delete':label)));b.disabled=op==='purgeRoom'&&row.protectedTask;
  }openModal(manage)
 }
 function makeRow(row){
  const key=rowKey(row),item=el('section');item.className='note-recycle-row';item.dataset.recycleId=row.id||row.from+'-'+row.to;
  const entry=button(item,'',e=>{if(mutating||selectingAll)return;if(!mode){if(e.detail===0)showManage(row);return}if(isLocked(row))return;if(selected.has(key)){selected.delete(key);allChosen=false}else selected.set(key,row);updateControls()});entry.className='note-recycle-entry';
  const circle=el('span');circle.className='note-recycle-circle';circle.setAttribute('aria-hidden','true');circle.hidden=!mode;entry.append(circle);
  const content=el('span');content.className='note-recycle-content';const name=el('strong',nameOf(row));name.title=name.textContent;content.append(name);
  const flags=[row.issue,row.protectedTask?t('blocked'):null,row.hasDraft||row.hasPending?t('draft'):null].filter(Boolean);
  if(flags.length)content.append(el('small',flags.join(' · ')));entry.append(content);
  if(row.deletedAt){const stamp=el('time',new Date(row.deletedAt).toLocaleString(locales[lang]));stamp.dateTime=new Date(row.deletedAt).toISOString();entry.append(stamp)}
  if(options.interaction)options.interaction.bind(entry,{hold:()=>showManage(row),canHold:()=>!mode&&!mutating&&!selectingAll&&alive});
  else entry.addEventListener('contextmenu',e=>{if(!mode){e.preventDefault();showManage(row)}});
  return item;
 }
 function draw(){const top=list.scrollTop;entries.replaceChildren(...rows.map(makeRow));updateControls();list.scrollTop=top}
 function schedule(){
  if(!alive||loading||mutating||selectingAll||failed||!more||scheduled||timer||!d.open)return;
  if(list.scrollHeight-list.scrollTop-list.clientHeight>P.prefetchPx)return;
  scheduled=setTimeout(()=>{scheduled=0;void load()},P.yieldMs);
 }
 list.addEventListener('scroll',schedule,{passive:true});
 const observer=new ResizeObserver(schedule);observer.observe(list);
 async function load(){
  if(!alive||loading||mutating||selectingAll||!more||timer)return;
  const version=serial,requestedKind=kind,requestedCursor=cursor;loading=true;failed=false;updateControls();
  try{
   const page=await service.list(requestedKind,requestedCursor,{limit:P.page,cancelled:()=>!alive||version!==serial});
   if(!alive||version!==serial)return;
   if(page.next!==null&&JSON.stringify(page.next)===JSON.stringify(requestedCursor))throw Error('INVALID_CURSOR');
   cursor=page.next;more=cursor!==null;const fragment=document.createDocumentFragment();
   for(const row of page.rows){const key=rowKey(row);if(seen.has(key)||!matches(row))continue;seen.add(key);rows.push(row);fragment.append(makeRow(row))}
   entries.append(fragment);if(rows.length||!more)initialPending=false;
  }catch(e){if(alive&&version===serial){failed=true;resultMessage=t('error')+' '+(e.code||e.message||'STORAGE_ERROR')}}
  finally{if(alive&&version===serial){loading=false;updateControls();schedule()}}
 }
 function clearMode(){serial++;loading=false;selectingAll=false;selected.clear();mode=null;allChosen=false;updateControls();schedule()}
 function reset(message='',delay=0){
  serial++;clearTimeout(timer);clearTimeout(scheduled);timer=scheduled=0;loading=false;failed=false;initialPending=true;cursor=null;more=true;rows=[];seen.clear();selected.clear();mode=null;allChosen=false;selectingAll=false;resultMessage=message;
  query=normalize(search.value).trim();entries.replaceChildren();list.scrollTop=0;updateControls();
  if(delay)timer=setTimeout(()=>{timer=0;void load()},delay);else void load()
 }
 category.onchange=()=>{if(mutating||mode)return;kind=category.value;list.setAttribute('aria-label',t(kind));reset()};
 search.oninput=()=>{if(!mutating&&!mode)reset('',P.debounce)};
 cancel.onclick=clearMode;
 all.onclick=async()=>{
  if(!mode||selectingAll||mutating)return;
  if(allChosen){selected.clear();allChosen=false;updateControls();return}
  // Explicit select-all scans metadata only, in bounded pages. It never
  // inserts all rows into the scrolling list or starts a mutation.
  const version=++serial;loading=false;selectingAll=true;clearTimeout(scheduled);scheduled=0;updateControls();const snapshot=new Map();let after=null;
  try{
   do{const page=await service.list(kind,after,{limit:P.page,cancelled:()=>!alive||serial!==version});if(!alive||serial!==version)return;
    for(const r of page.rows)if(matches(r)&&!isLocked(r))snapshot.set(rowKey(r),r);
    if(page.next!==null&&JSON.stringify(page.next)===JSON.stringify(after))throw Error('INVALID_CURSOR');after=page.next;
    if(after!==null)await new Promise(r=>setTimeout(r,P.yieldMs))
   }while(after!==null);
   selected.clear();for(const [key,row] of snapshot)selected.set(key,row);allChosen=true
  }catch(e){if(alive&&serial===version)resultMessage=t('error')+' '+(e.code||e.message||'STORAGE_ERROR')}
  finally{if(alive&&serial===version){selectingAll=false;updateControls();schedule()}}
 };
 submit.onclick=()=>{
  if(!mode||!selected.size||mutating||selectingAll)return;
  confirmTitle.textContent=t('confirm')+' '+t(mode.label==='purge'?'delete':mode.label)+' · '+selected.size;
  confirmText.textContent=mode.op==='purgeRoom'?t('permanent'):mode.op==='purgeNote'||mode.op==='purgeNode'?t('ownedPurge'):t('confirmBatch');
  const first=[...selected.values()].slice(0,3).map(nameOf);confirmNames.textContent=first.join(' · ')+(selected.size>3?' …':'');yes.classList.toggle('note-recycle-danger',mode.label==='purge');openModal(confirm)
 };
 no.onclick=()=>{if(!mutating)confirm.close()};
 yes.onclick=async()=>{
  if(!alive||mutating||!mode||!selected.size)return;
  const op=mode.op,batchRows=[...selected.values()];mutating=true;serial++;loading=false;clearTimeout(scheduled);scheduled=0;yes.disabled=no.disabled=true;updateControls();let succeeded=0,failures=0,lastError='';
  for(const row of batchRows){if(!alive)break;try{await service[op](row);succeeded++}catch(e){failures++;lastError=e.code||'STORAGE_ERROR'}}
  if(!alive)return;mutating=false;yes.disabled=no.disabled=false;confirm.close();reset(t('batchResult').replace('{ok}',succeeded).replace('{fail}',failures)+(lastError?' · '+lastError:''))
 };
 manageClose.onclick=()=>manage.close();confirm.addEventListener('cancel',e=>{if(mutating)e.preventDefault()});
 function dispose(){if(!alive)return;alive=false;serial++;clearTimeout(timer);clearTimeout(scheduled);observer.disconnect();for(const dialog of [confirm,manage,d]){if(dialog.open)dialog.close();dialog.remove()}options.onClose?.()}
 close.onclick=()=>{if(!mutating)dispose()};d.addEventListener('cancel',e=>{if(mutating)e.preventDefault();else dispose()});d.addEventListener('close',dispose);
 localize();updateControls();openModal(d);void load();
 return {dispose,setLanguage(value){lang=value;localize();if(query&&!mode&&!mutating)reset();else draw();if(manage.open&&target){manage.close()}}};
}
