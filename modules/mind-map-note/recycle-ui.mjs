import {createRecycleService} from './recycle.mjs';
const labels={
 title:['資料回收與排查','Recycle & diagnostics','Corbeille et diagnostic','復元と診断','Papelera y diagnóstico','रीसायकल और जाँच'],
 notes:['筆記回收站','Deleted notes','Notes supprimées','削除済みノート','Notas eliminadas','हटाए नोट्स'],
 nodes:['節點回收站','Deleted nodes','Nœuds supprimés','削除済みノード','Nodos eliminados','हटाए नोड'],
 rooms:['孤兒聊天室','Orphan chats','Chats orphelins','孤立チャット','Chats huérfanos','अनाथ चैट'],
 broken:['失效節點','Broken nodes','Nœuds invalides','無効ノード','Nodos rotos','टूटे नोड'],
 orphans:['孤兒節點','Orphan nodes','Nœuds orphelins','孤立ノード','Nodos huérfanos','अनाथ नोड'],
 edges:['失效連線','Dangling edges','Liens invalides','無効な接続','Enlaces rotos','टूटे लिंक'],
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
 empty:['本批沒有符合項目','No matching items in this batch','Aucun élément dans ce lot','この範囲に項目なし','Sin elementos en este lote','इस बैच में कोई मिलान नहीं'],
 blocked:['執行中或未完成的任務受到保護','Active or unresolved task protected','Tâche active ou non résolue protégée','実行中・未解決タスクを保護','Tarea activa o pendiente protegida','सक्रिय या अधूरा कार्य सुरक्षित'],
 draft:['包含草稿或待送附件','Contains draft or pending attachments','Brouillon ou pièces en attente','下書き・添付あり','Contiene borrador o adjuntos','ड्राफ्ट या अटैचमेंट मौजूद'],
 metadata:['僅移除回收紀錄，原始聊天室及附件不受影響。','Only recycle metadata is removed; chats/files are retained.','Seules les métadonnées sont supprimées ; données conservées.','回収情報のみ削除し、元のデータを保持します。','Solo se eliminan metadatos; se conservan datos.','केवल मेटाडेटा हटेगा; डेटा सुरक्षित है।'],
 ownedPurge:['永久移除此紀錄及其中的獨立上傳附件，無法復原；其他聊天室及檔案不受影響。','Permanently remove this record and its uploaded files. Other chats and files are unaffected.','Supprimer définitivement cette entrée et ses fichiers importés ; les autres données sont conservées.','この記録とアップロード済み添付を完全に削除します。他のチャットやファイルには影響しません。','Elimina definitivamente este registro y sus archivos subidos; los demás datos se conservan.','यह रिकॉर्ड और इसके अपलोड स्थायी रूप से हटेंगे; अन्य चैट और फ़ाइलें सुरक्षित हैं।'],
 permanent:['永久刪除不可復原，系統會再次檢查引用、版本及執行鎖。','This cannot be undone; references, revision and active lock will be rechecked.','Irréversible ; références, version et verrou revérifiés.','元に戻せません。参照・版・ロックを再確認します。','Irreversible; se comprobarán referencias, versión y bloqueo.','अपरिवर्तनीय; संदर्भ, संस्करण और लॉक फिर जाँचे जाएँगे।'],
 completed:['已完成','Completed','Terminé','完了','Completado','पूर्ण'],
 error:['操作未完成，資料保留。','Not completed; data retained.','Non terminé ; données conservées.','未完了、データ保持。','No completado; datos conservados.','अधूरा; डेटा सुरक्षित है।'],
};
const el=(tag,text)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e};
export function openRecycleManager(host,options){
 let lang=options.language||0,kind='notes',cursor=null,next=null,stack=[],busy=false,alive=true,serial=0,confirmation=null,rows=[];
 const t=k=>labels[k]?.[lang]||labels[k]?.[1]||k;
 const d=el('dialog');d.className='note-recycle';d.setAttribute('aria-label',t('title'));
 const header=el('header'),title=el('strong',t('title')),close=el('button','×');close.type='button';close.setAttribute('aria-label',t('close'));header.append(title,close);
 const tabs=el('nav'),status=el('p');status.setAttribute('role','status');
 const list=el('div');list.className='note-recycle-list';const footer=el('footer');d.append(header,tabs,status,list,footer);host.append(d);
 const service=createRecycleService({...options,alive:()=>alive&&options.alive()});
 function button(parent,text,fn){const b=el('button',text);b.type='button';b.onclick=fn;b.disabled=busy;parent.append(b);return b}
 function updateControls(){for(const b of d.querySelectorAll('button'))b.disabled=busy||b.dataset.locked==='true';close.disabled=busy}
 function drawTabs(){tabs.replaceChildren();for(const k of ['notes','nodes','rooms','orphans','broken','edges']){const b=button(tabs,t(k),()=>{if(busy)return;kind=k;cursor=null;stack=[];confirmation=null;load()});b.dataset.kind=k;b.setAttribute('aria-pressed',String(kind===k))}}
 function draw(){
  drawTabs();list.replaceChildren();footer.replaceChildren();
  if(!rows.length&&!busy)list.append(el('p',t('empty')));
  for(const row of rows){const item=el('section');item.className='note-recycle-row';item.dataset.recycleId=row.id||row.from+'-'+row.to;
   const name=el('strong',row.title||row.name||row.from+' → '+row.to);item.append(name);
   const meta=el('small',[row.note||row.scope?.note,row.deletedAt?new Date(row.deletedAt).toLocaleString():null,row.issue,row.protectedTask?t('blocked'):null,row.hasDraft||row.hasPending?t('draft'):null].filter(Boolean).join(' · '));item.append(meta);
   const controls=el('div');item.append(controls);list.append(item);
   const action=(label,op,destructive=false,disabled=false)=>{
    const b=button(controls,confirmation?.row===row&&confirmation.op===op?t('confirm')+' '+label:label,()=>void act(row,op,destructive));
    b.dataset.action=op;if(disabled){b.dataset.locked='true';b.disabled=true}
   };
   if(kind==='notes'){action(t('restore'),'restoreNote');action(t('purge'),'purgeNote',true)}
   if(kind==='nodes'){action(t('restore'),'restoreNode');action(t('purge'),'purgeNode',true)}
   if(kind==='rooms'){action(t('restore'),'restoreRoom');action(t('purgeRoom'),'purgeRoom',true,row.protectedTask)}
   if(kind==='orphans')action(t('restore'),'recoverMissingNote');
   if(kind==='broken')action(t('recycle'),'recycleBroken',true);
   if(kind==='edges')action(t('repair'),'repairEdge',true);
   if(confirmation?.row===row){item.append(el('p',confirmation.op==='purgeRoom'?t('permanent'):confirmation.op==='purgeNote'||confirmation.op==='purgeNode'&&row.ownedFile?t('ownedPurge'):t('metadata')));button(controls,t('cancel'),()=>{confirmation=null;draw()})}
  }
  if(stack.length)button(footer,t('previous'),()=>{cursor=stack.pop();confirmation=null;load()});
  if(next!==null)button(footer,t('next'),()=>{stack.push(cursor);cursor=next;confirmation=null;load()});
  updateControls();
 }
 async function load(message=null){
  if(!alive)return;const version=++serial;busy=true;status.textContent=t('loading');updateControls();
  try{const page=await service.list(kind,cursor);if(!alive||version!==serial)return;rows=page.rows;next=page.next;status.textContent=message||(''+rows.length)}
  catch(e){if(alive&&version===serial){rows=[];next=null;status.textContent=t('error')+' '+(e.code||'STORAGE_ERROR')}}
  finally{if(alive&&version===serial){busy=false;draw()}}
 }
 async function act(row,op,destructive){
  if(!alive||busy)return;
  if(destructive&&!(confirmation?.row===row&&confirmation.op===op)){confirmation={row,op};draw();return}
  busy=true;updateControls();confirmation=null;status.textContent=t('loading');
  try{const r=await service[op](row);if(!alive)return;await load(t('completed')+(r?.pendingEdges?' · '+r.pendingEdges+' '+t('edges'):''))}
  catch(e){if(alive){status.textContent=t('error')+' '+(e.code||'STORAGE_ERROR');busy=false;draw()}}
 }
 function dispose(){if(!alive)return;alive=false;serial++;if(d.open)d.close();d.remove();options.onClose?.()}
 close.onclick=()=>{if(!busy)dispose()};d.addEventListener('cancel',e=>{if(busy)e.preventDefault();else dispose()});d.addEventListener('close',dispose);
 draw();if(options.interaction)options.interaction.open(d);else d.showModal();void load();
 return {dispose,setLanguage(value){lang=value;title.textContent=t('title');close.setAttribute('aria-label',t('close'));d.setAttribute('aria-label',t('title'));draw()}};
}
