import {openBackupStore} from './backup-store.mjs';
const words={
 bulk:['本地備份','Local backup','Sauvegarde locale','ローカル保存','Copia local','स्थानीय बैकअप'],
 bulkFull:['完整備份以網頁內所有筆記更新對應本地備份；相同內容直接跳過，無對應筆記的檔案保留。','Update matching folder backups from all browser notes; skip identical content and keep unmatched files.','Mettre à jour les sauvegardes correspondantes, ignorer le contenu identique et conserver les autres fichiers.','ブラウザー内の全ノートで保存先を更新します。同じ内容は省略し、他のファイルは保持します。','Actualizar las copias correspondientes; omitir contenido idéntico y conservar otros archivos.','ब्राउज़र के सभी नोट से संबंधित बैकअप अपडेट करें; समान सामग्री छोड़ें और अन्य फ़ाइलें रखें।'],
 bulkDelta:['將網頁筆記的變更寫入資料夾；新筆記建立完整基線。衝突時保留兩端原有版本，其他筆記繼續備份。','Write browser changes to the folder; create a baseline for new notes. Preserve both versions on conflicts and continue other notes.','Enregistrer les changements du navigateur ; créer une base pour les nouvelles notes. Conserver les deux versions en cas de conflit.','ブラウザーの変更を保存し、新規ノートの基準を作成します。競合時は双方を保持し、他のノートを続行します。','Guardar cambios del navegador y crear una base para notas nuevas. Conservar ambas versiones si hay conflicto y continuar.','ब्राउज़र के बदलाव सहेजें; नए नोट की बेसलाइन बनाएं। टकराव पर दोनों संस्करण रखें और बाकी जारी रखें।'],
 bulkChoose:['選擇備份方式（網頁 → 本地存儲庫）','Choose backup mode (browser → folder)','Mode de sauvegarde (navigateur → dossier)','保存方式を選択（ブラウザー → フォルダー）','Modo de copia (navegador → carpeta)','बैकअप मोड (ब्राउज़र → फ़ोल्डर)'],
 written:['已寫入','Written','Écrits','書き込み済み','Guardadas','लिखे गए'],
 unchanged:['無變更','Unchanged','Inchangés','変更なし','Sin cambios','अपरिवर्तित'],
 conflicts:['衝突（雙方保留）','Conflicts (both kept)','Conflits (deux versions gardées)','競合（双方保持）','Conflictos (ambas versiones)','टकराव (दोनों सुरक्षित)'],
 folderOnly:['僅資料夾（保留）','Folder-only (kept)','Dossier seul (conservés)','保存先のみ（保持）','Solo carpeta (conservadas)','केवल फ़ोल्डर (सुरक्षित)'],
 interrupted:['備份中斷；已確認寫入的項目保留。','Backup interrupted; verified writes retained.','Sauvegarde interrompue ; écritures vérifiées conservées.','中断しました。確認済みの書き込みは保持しました。','Copia interrumpida; se conservaron las escrituras verificadas.','बैकअप रुका; सत्यापित लेखन सुरक्षित हैं।'],
 local:['導入存儲庫','Import repository','Importer le dépôt','保存先を取り込む','Importar repositorio','भंडार आयात करें'],
 enabled:['已啟用','Enabled','Activé','有効','Activado','सक्षम'],
 disabled:['未啟用','Not enabled','Désactivé','無効','Desactivado','अक्षम'],
 more:['載入下一批筆記','Load more notes','Charger plus de notes','次のノートを読み込む','Cargar más notas','और नोट लोड करें'],
 partial:['存儲庫尚未全部同步，搜尋僅涵蓋已同步筆記。','Repository sync is incomplete; search includes synced notes only.','Synchronisation incomplète ; recherche dans les notes synchronisées.','同期未完了。検索は同期済みノートのみです。','Sincronización incompleta; busca solo notas sincronizadas.','सिंक अधूरा है; खोज केवल सिंक किए नोटों में है।'],
 cancel:['取消','Cancel','Annuler','キャンセル','Cancelar','रद्द करें'],
 close:['關閉','Close','Fermer','閉じる','Cerrar','बंद करें'],
 submit:['提交與備份','Commit & backup','Valider et sauvegarder','コミットとバックアップ','Guardar y respaldar','कमिट और बैकअप'],
 full:['完整備份','Full backup','Sauvegarde complète','完全バックアップ','Copia completa','पूर्ण बैकअप'],
 differential:['差異備份','Differential backup','Sauvegarde différentielle','差分バックアップ','Copia diferencial','अंतर बैकअप'],
 incremental:['增量備份','Incremental backup','Sauvegarde incrémentale','増分バックアップ','Copia incremental','वृद्धिशील बैकअप'],
 unsynced:['未同步','Not synced','Non synchronisé','未同期','Sin sincronizar','असिंक्रनाइज़्ड'],
 confirm:['確認提交','Confirm commit','Confirmer','コミット確認','Confirmar','कमिट की पुष्टि'],
 warning:['備份檔可攜至其他裝置，包含筆記、聊天、附件原文，但不含 API Key、執行權杖或權限設定。檔案持有者可讀取內容，請妥善保管。','The portable file contains notes, chats and attachments, but no API keys, task tokens or permissions. Anyone with the file can read its contents; keep it safe.','Le fichier portable contient notes, discussions et pièces jointes, sans clés API ni droits. Toute personne ayant le fichier peut le lire.','持ち運べるファイルにノート、チャット、添付を保存します。API キー、実行トークン、権限は含みません。ファイルの保管に注意してください。','El archivo portátil contiene notas, chats y adjuntos, sin claves API ni permisos. Cualquiera con el archivo puede leerlo.','पोर्टेबल फ़ाइल में नोट, चैट और अटैचमेंट हैं, API कुंजी या अनुमति नहीं। फ़ाइल सुरक्षित रखें।'],
 fullWarning:['完整備份僅在內容不同時覆寫並重建基線；相同內容直接跳過，其他筆記不受影響。','Full backup replaces this note’s backup and resets its baseline only if content differs; other notes are not affected.','La sauvegarde complète ne remplace cette note et sa base que si le contenu diffère.','完全バックアップは内容が異なる場合だけ基準を置き換えます。他のノートは変更しません。','La copia completa reemplaza esta nota solo si cambia su contenido; no afecta otras.','पूर्ण बैकअप केवल अलग सामग्री होने पर इस नोट की बेसलाइन बदलता है; अन्य नोट सुरक्षित हैं।'],
 diffWarning:['僅提交變更；若掛載版本與上次同步版本不同，停止並警告。','Only changes are committed. A conflicting mounted version stops the operation.','Seuls les changements sont validés. Un conflit arrête l’opération.','変更のみコミットします。競合時は中止します。','Solo se guardan cambios. Un conflicto detiene la operación.','केवल बदलाव कमिट होंगे। टकराव पर प्रक्रिया रुकेगी।'],
 permissionHint:['請在掛載管理設定資料夾 R／W；查詢權限需手動載入，AUTO 可按需導入。','Set folder R/W in Mount management. QUERY requires manual loading; AUTO imports on demand.','Réglez R/W du dossier dans la gestion des montages. QUERY est manuel ; AUTO importe à la demande.','マウント管理でフォルダーの R/W を設定してください。QUERY は手動、AUTO は必要時に読み込みます。','Configura R/W de la carpeta en Montajes. QUERY es manual; AUTO importa bajo demanda.','माउंट प्रबंधन में फ़ोल्डर R/W सेट करें। QUERY मैन्युअल, AUTO मांग पर आयात।'],
 conflict:['備份版本衝突，未寫入。請先核對檔案，或明確選擇完整備份。','Backup conflict; nothing was written. Review the file or explicitly choose Full backup.','Conflit de sauvegarde, aucune écriture. Vérifiez le fichier ou choisissez une sauvegarde complète.','バックアップ競合。書き込みませんでした。ファイルを確認するか完全バックアップを選択してください。','Conflicto de copia; no se escribió nada. Revisa el archivo o elige copia completa.','बैकअप टकराव; कुछ नहीं लिखा गया। फ़ाइल जाँचें या पूर्ण बैकअप चुनें।'],
 fullRequired:['請先建立完整備份，或以完整備份重建基線。','Create a full backup first, or reset the baseline with one.','Créez d’abord une sauvegarde complète.','先に完全バックアップを作成してください。','Crea una copia completa primero.','पहले पूर्ण बैकअप बनाएँ।'],
 unsupported:['此瀏覽器不支援持久資料夾掛載。','This browser does not support persistent folder mounts.','Ce navigateur ne prend pas en charge les montages de dossiers persistants.','このブラウザーは永続フォルダーマウントに未対応です。','Este navegador no admite montajes de carpetas persistentes.','यह ब्राउज़र स्थायी फ़ोल्डर माउंट समर्थित नहीं करता।'],
 missing:['請先在我的筆記導入存儲庫。','Enable local storage in My notes first.','Activez le stockage local dans Mes notes.','マイノートでローカル保存を有効にしてください。','Activa el almacenamiento local en Mis notas.','पहले मेरे नोट्स में स्थानीय भंडारण सक्षम करें।'],
 error:['備份或導入失敗，未確認提交。','Backup or import failed; no confirmed commit.','Échec de sauvegarde ou d’import.','バックアップまたは取り込み失敗。','Falló la copia o importación.','बैकअप या आयात असफल।'],
 limit:['超出本地備份容量限制（64 MiB）。','Local backup limit exceeded (64 MiB).','Limite de sauvegarde dépassée (64 Mio).','ローカルバックアップ容量上限（64 MiB）を超過。','Límite de copia excedido (64 MiB).','स्थानीय बैकअप सीमा (64 MiB) पार।'],
 done:['已提交並驗證備份','Backup committed and verified','Sauvegarde confirmée et vérifiée','バックアップと検証完了','Copia guardada y verificada','बैकअप कमिट और सत्यापित'],
 imported:['已導入','Imported','Importés','取り込み済み','Importadas','आयातित'],
 kept:['保留本機','Kept local','Conservés localement','ローカル保持','Locales conservadas','स्थानीय रखे'],
 failed:['失敗','Failed','Échecs','失敗','Fallidas','असफल'],
 working:['處理中…','Working…','Traitement…','処理中…','Procesando…','कार्य जारी…'],
};
export const backupText=(key,lang=0)=>words[key]?.[Number(lang)||0]||words[key]?.[0]||key;
const icon='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 14h18m-4 3h1m-5 0h1"/></svg>';
export function createBackupUI(host,{actor,getDb,getChats,language=0,interaction,onImport,onChange,audit}){
 let lang=language,closed=false,pending=null,service=null,working=false,syncing=false,picking=false,repository=null,notice=null,storageControl=null;
 const storageBusy=()=>storageControl?.setAttribute('aria-busy',String(picking||syncing));
 const t=k=>backupText(k,lang),make=(tag,cl,text)=>{const e=document.createElement(tag);if(cl)e.className=cl;if(text!==undefined)e.textContent=text;return e};
 const dialog=make('dialog','note-backup-dialog'),heading=make('h2'),body=make('div','note-backup-body'),status=make('p','note-backup-status');status.setAttribute('role','status');
 heading.id='note-backup-title';dialog.setAttribute('aria-labelledby',heading.id);dialog.append(heading,body,status);host.append(dialog);
 const button=(k,fn)=>{const b=make('button','note-btn',t(k));b.type='button';b.onclick=fn;return b};
 const actions=(...buttons)=>{const row=make('div','note-backup-actions');row.append(...buttons);return row};
 const get=async()=>{if(closed||!getDb())throw Error('SESSION_CLOSED');if(service)return service;if(!pending)pending=openBackupStore({actor,db:getDb(),getChats,alive:()=>!closed&&!!getDb(),onImport,onChange,audit}).then(s=>{if(closed){s.dispose();throw Error('SESSION_CLOSED')}return service=s}).catch(e=>{pending=null;throw e});return pending};
 const show=()=>{if(!dialog.open){if(interaction)interaction.open(dialog);else dialog.showModal()}};
 const err=e=>t(({BACKUP_CONFLICT:'conflict',BACKUP_FULL_REQUIRED:'fullRequired',BACKUP_RWXD_DENIED:'permissionHint',BACKUP_NATIVE_DENIED:'permissionHint',BACKUP_QUERY_REQUIRED:'permissionHint',BACKUP_NOT_MOUNTED:'missing',BACKUP_LIMIT:'limit',BACKUP_ATTACHMENT_LIMIT:'limit',VERSION_CONFLICT:'conflict'})[e?.code]||'error')+(e?.code?' ('+e.code+')':'');
 async function work(fn){
  if(working||closed)return;working=true;dialog.setAttribute('aria-busy','true');status.textContent=t('working');for(const b of body.querySelectorAll('button'))b.disabled=true;
  try{await fn()}catch(e){status.textContent=e.name==='AbortError'?'':err(e)}
  finally{working=false;dialog.removeAttribute('aria-busy');for(const b of body.querySelectorAll('button'))b.disabled=false}
 }
 dialog.addEventListener('cancel',e=>{if(working)e.preventDefault()});
 function result(r){return t('imported')+' '+r.imported+' · '+t('kept')+' '+r.kept+(r.failed?' · '+t('failed')+' '+r.failed+(r.lastError?' ('+r.lastError+')':''):'')}
 const footer=make('div','note-repository-footer'),hint=make('p','note-repository-hint'),more=button('more',()=>void sync(true,true));hint.setAttribute('role','status');footer.append(hint,more);footer.hidden=true;
 function drawFooter(){footer.hidden=!repository?.enabled&&!notice;const label=notice?.result?result(notice.result):notice?.error?err(notice.error):notice?.key?t(notice.key):'';hint.textContent=[label,repository?.enabled&&(repository.more||repository.blocked)?t('partial'):'',repository?.blocked?t('failed')+' '+repository.blocked:''].filter(Boolean).join(' · ');hint.hidden=!hint.textContent;more.hidden=!repository?.enabled||!repository.more;more.disabled=syncing;more.textContent=t(syncing?'working':'more')}
 async function update(){if(closed)return;repository=await(await get()).info();drawFooter();onChange()}
 async function sync(explicit=false,next=false){
  if(syncing||closed)return;syncing=true;storageBusy();drawFooter();
  try{const r=await(await get()).sync(explicit,{next});if(explicit||r.imported||r.failed)notice={result:r};if(!r.failed&&!explicit&&!r.imported&&notice?.error)notice=null}
  catch(e){if(e.code!=='BACKUP_BUSY')notice={error:e}}
  finally{syncing=false;storageBusy();try{await update()}catch{}drawFooter()}
 }
 async function openStorage(){
  if(syncing||picking||closed)return;
  if(typeof window.showDirectoryPicker!=='function'){notice={key:'unsupported'};drawFooter();return}
  // Native picker must be called directly in the click activation.
  picking=true;storageBusy();try{const handle=await window.showDirectoryPicker({mode:'readwrite'});if(!handle||closed)return;
   notice=null;await(await get()).bind(handle);await update();await sync(true,true)
  }catch(e){if(e.name!=='AbortError'){notice={error:e};drawFooter()}}finally{picking=false;storageBusy()}
 }
 function submitDialog(note,kind){if(working)return;heading.textContent=t(kind);status.textContent='';body.replaceChildren(make('p','',t(kind==='full'?'fullWarning':'diffWarning')),make('p','',t('warning')));
  body.append(actions(button('confirm',()=>void work(async()=>{await (await get()).submit(note,kind);status.textContent=t('done');body.replaceChildren(button('close',()=>dialog.close()))})),button('cancel',()=>{if(!working)dialog.close()})));show()
 }
 function bulkSummary(r){return [t('written')+' '+r.written,t('unchanged')+' '+r.unchanged,t('conflicts')+' '+r.conflicts,t('failed')+' '+r.failed,t('folderOnly')+' '+r.folderOnly,r.interrupted?t('interrupted'):''].filter(Boolean).join(' · ')}
 function bulkDialog(){
  if(working||closed)return;
  heading.textContent=t('bulk');status.textContent='';
  body.replaceChildren(make('p','',t('bulkChoose')),actions(...['incremental','differential','full'].map(kind=>button(kind,()=>bulkConfirm(kind)))),button('cancel',()=>dialog.close()));show()
 }
 function bulkConfirm(kind){
  if(working)return;heading.textContent=t(kind);status.textContent='';
  body.replaceChildren(make('p','',t(kind==='full'?'bulkFull':'bulkDelta')),make('p','',t('warning')),
   actions(button('confirm',()=>void work(async()=>{
    const r=await (await get()).submitAll(kind,p=>{status.textContent=t('working')+' '+bulkSummary(p)});
    status.textContent=bulkSummary(r);
    body.replaceChildren(...r.details.map(d=>make('p','',d.name+' · '+err({code:d.code}))),button('close',()=>dialog.close()));
   })),button('cancel',()=>dialog.close())));
 }
 function decorate(b){
  storageControl=b;storageBusy();b.replaceChildren();b.classList.add('note-local-storage');b.type='button';b.innerHTML=icon;
  const group=make('span','note-storage-copy'),name=make('span','',t('local')),flag=make('small','',t('disabled'));group.append(name,flag);b.append(group);
  b.onclick=()=>void openStorage();const apply=info=>{if(b.isConnected){flag.textContent=t(info.enabled?'enabled':'disabled')+(info.name?' · '+info.name:'');b.dataset.enabled=String(info.enabled);b.title=info.name||t('local')}};
  if(repository)apply(repository);void (async()=>{try{const info=await(await get()).info();repository=info;apply(info);drawFooter()}catch{}})();
 }
 return Object.freeze({decorate,footer,submitDialog,bulkDialog,async check(note){try{return await (await get()).check(note)}catch{return {enabled:false,dirty:true}}},async status(note){try{return await (await get()).status(note)}catch{return {enabled:false,dirty:true}}},async autoSync(){await sync(false,false)},loadMore(){if(repository?.more&&!syncing)void sync(false,true)},setLanguage(i){lang=i;drawFooter()},dispose(){closed=true;service?.dispose();dialog.remove();footer.remove()}});
}
