import {openBackupStore} from './backup-store.mjs';
const words={
 local:['本地存儲','Local storage','Stockage local','ローカル保存','Almacenamiento local','स्थानीय भंडारण'],
 enabled:['已啟用','Enabled','Activé','有効','Activado','सक्षम'],
 disabled:['未啟用','Not enabled','Désactivé','無効','Desactivado','अक्षम'],
 mount:['掛載備份檔案','Mount backup file','Monter un fichier','バックアップをマウント','Montar archivo','बैकअप फ़ाइल माउंट करें'],
 create:['建立備份檔案','Create backup file','Créer un fichier','バックアップを作成','Crear archivo','बैकअप फ़ाइल बनाएँ'],
 refresh:['重新讀取並導入','Read and import','Lire et importer','読み込み・取り込み','Leer e importar','पढ़ें और आयात करें'],
 unbind:['取消綁定','Disconnect','Dissocier','接続解除','Desvincular','अनलिंक'],
 permissions:['前往掛載管理','Manage mounts','Gérer les montages','マウント管理','Gestionar montajes','माउंट प्रबंधन'],
 cancel:['取消','Cancel','Annuler','キャンセル','Cancelar','रद्द करें'],
 close:['關閉','Close','Fermer','閉じる','Cerrar','बंद करें'],
 submit:['提交與備份','Commit & backup','Valider et sauvegarder','コミットとバックアップ','Guardar y respaldar','कमिट और बैकअप'],
 full:['完整備份','Full backup','Sauvegarde complète','完全バックアップ','Copia completa','पूर्ण बैकअप'],
 differential:['差異備份','Differential backup','Sauvegarde différentielle','差分バックアップ','Copia diferencial','अंतर बैकअप'],
 incremental:['增量備份','Incremental backup','Sauvegarde incrémentale','増分バックアップ','Copia incremental','वृद्धिशील बैकअप'],
 unsynced:['未同步','Not synced','Non synchronisé','未同期','Sin sincronizar','असिंक्रनाइज़्ड'],
 confirm:['確認提交','Confirm commit','Confirmer','コミット確認','Confirmar','कमिट की पुष्टि'],
 warning:['備份檔可攜至其他裝置，包含筆記、聊天、附件原文，但不含 API Key、執行權杖或權限設定。檔案持有者可讀取內容，請妥善保管。','The portable file contains notes, chats and attachments, but no API keys, task tokens or permissions. Anyone with the file can read its contents; keep it safe.','Le fichier portable contient notes, discussions et pièces jointes, sans clés API ni droits. Toute personne ayant le fichier peut le lire.','持ち運べるファイルにノート、チャット、添付を保存します。API キー、実行トークン、権限は含みません。ファイルの保管に注意してください。','El archivo portátil contiene notas, chats y adjuntos, sin claves API ni permisos. Cualquiera con el archivo puede leerlo.','पोर्टेबल फ़ाइल में नोट, चैट और अटैचमेंट हैं, API कुंजी या अनुमति नहीं। फ़ाइल सुरक्षित रखें।'],
 fullWarning:['完整備份會以目前筆記覆寫同一備份鍵並重建基線，其他筆記不受影響。','Full backup replaces this note’s backup key and resets its baseline; other notes are not affected.','La sauvegarde complète remplace cette note et réinitialise sa base.','完全バックアップはこのノートの基準を置き換えます。他のノートは変更しません。','La copia completa reemplaza esta nota, sin afectar otras.','पूर्ण बैकअप इसी नोट की बेसलाइन बदलता है, अन्य नोट सुरक्षित हैं।'],
 diffWarning:['僅提交變更；若掛載版本與上次同步版本不同，停止並警告。','Only changes are committed. A conflicting mounted version stops the operation.','Seuls les changements sont validés. Un conflit arrête l’opération.','変更のみコミットします。競合時は中止します。','Solo se guardan cambios. Un conflicto detiene la operación.','केवल बदलाव कमिट होंगे। टकराव पर प्रक्रिया रुकेगी।'],
 permissionHint:['掛載後請在掛載管理設定 R／W，再重新讀取。查詢權限需手動操作；AUTO 可自動導入。','After mounting, set R/W in Mount management, then read again. QUERY needs a manual action; AUTO can import automatically.','Après montage, réglez R/W dans la gestion des montages, puis relisez. QUERY est manuel ; AUTO autorise l’import automatique.','マウント管理で R/W を設定し、再読み込みしてください。QUERY は手動、AUTO は自動取り込みです。','Tras montar, configura R/W y vuelve a leer. QUERY requiere acción manual; AUTO permite importar.','माउंट के बाद R/W सेट करें और फिर पढ़ें। QUERY मैन्युअल, AUTO स्वतः आयात।'],
 conflict:['備份版本衝突，未寫入。請先核對檔案，或明確選擇完整備份。','Backup conflict; nothing was written. Review the file or explicitly choose Full backup.','Conflit de sauvegarde, aucune écriture. Vérifiez le fichier ou choisissez une sauvegarde complète.','バックアップ競合。書き込みませんでした。ファイルを確認するか完全バックアップを選択してください。','Conflicto de copia; no se escribió nada. Revisa el archivo o elige copia completa.','बैकअप टकराव; कुछ नहीं लिखा गया। फ़ाइल जाँचें या पूर्ण बैकअप चुनें।'],
 fullRequired:['請先建立完整備份，或以完整備份重建基線。','Create a full backup first, or reset the baseline with one.','Créez d’abord une sauvegarde complète.','先に完全バックアップを作成してください。','Crea una copia completa primero.','पहले पूर्ण बैकअप बनाएँ।'],
 unsupported:['此瀏覽器不支援持久檔案掛載。','This browser does not support persistent file mounts.','Ce navigateur ne prend pas en charge les montages persistants.','このブラウザーは永続ファイルマウントに未対応です。','Este navegador no admite montajes persistentes.','यह ब्राउज़र स्थायी फ़ाइल माउंट समर्थित नहीं करता।'],
 missing:['請先在我的筆記啟用本地存儲。','Enable local storage in My notes first.','Activez le stockage local dans Mes notes.','マイノートでローカル保存を有効にしてください。','Activa el almacenamiento local en Mis notas.','पहले मेरे नोट्स में स्थानीय भंडारण सक्षम करें।'],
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
export function createBackupUI(host,{actor,getDb,getChats,language=0,interaction,onImport,onChange,audit,openMounts=()=>{}}){
 let lang=language,closed=false,pending=null,service=null,working=false,mode=null;
 const t=k=>backupText(k,lang),make=(tag,cl,text)=>{const e=document.createElement(tag);if(cl)e.className=cl;if(text!==undefined)e.textContent=text;return e};
 const dialog=make('dialog','note-backup-dialog'),heading=make('h2'),body=make('div','note-backup-body'),status=make('p','note-backup-status');status.setAttribute('role','status');
 heading.id='note-backup-title';dialog.setAttribute('aria-labelledby',heading.id);dialog.append(heading,body,status);host.append(dialog);
 const button=(k,fn)=>{const b=make('button','note-btn',t(k));b.type='button';b.onclick=fn;return b};
 const get=async()=>{if(closed||!getDb())throw Error('SESSION_CLOSED');if(service)return service;if(!pending)pending=openBackupStore({actor,db:getDb(),getChats,alive:()=>!closed&&!!getDb(),onImport,onChange,audit}).then(s=>{if(closed){s.dispose();throw Error('SESSION_CLOSED')}return service=s}).catch(e=>{pending=null;throw e});return pending};
 const show=()=>{if(!dialog.open){if(interaction)interaction.open(dialog);else dialog.showModal()}};
 const err=e=>t(({BACKUP_CONFLICT:'conflict',BACKUP_FULL_REQUIRED:'fullRequired',BACKUP_RWXD_DENIED:'permissionHint',BACKUP_NATIVE_DENIED:'permissionHint',BACKUP_QUERY_REQUIRED:'permissionHint',BACKUP_NOT_MOUNTED:'missing',BACKUP_LIMIT:'limit',BACKUP_ATTACHMENT_LIMIT:'limit',VERSION_CONFLICT:'conflict'})[e?.code]||'error')+(e?.code?' ('+e.code+')':'');
 async function work(fn){
  if(working||closed)return;working=true;dialog.setAttribute('aria-busy','true');status.textContent=t('working');for(const b of body.querySelectorAll('button'))b.disabled=true;
  try{await fn()}catch(e){status.textContent=e.name==='AbortError'?'':err(e)}
  finally{working=false;dialog.removeAttribute('aria-busy');for(const b of body.querySelectorAll('button'))b.disabled=false}
 }
 dialog.addEventListener('cancel',e=>{if(working)e.preventDefault()});
 async function refresh(explicit=true){const s=await get();return s.sync(explicit)}
 function result(r){return t('imported')+' '+r.imported+' · '+t('kept')+' '+r.kept+(r.failed?' · '+t('failed')+' '+r.failed+(r.lastError?' ('+r.lastError+')':''):'')}
 async function drawStorage(){const mount=await (await get()).info();if(closed||mode!=='storage')return;
  heading.textContent=t('local');body.replaceChildren(make('p','note-backup-location',t(mount.enabled?'enabled':'disabled')+(mount.name?' · '+mount.name:'')),make('p','',t('permissionHint')));
  const pick=kind=>work(async()=>{
   // Call the native picker in the user gesture before any async storage work.
   const types=[{description:'Cluster notes',accept:{'application/json':['.cluster-notes','.json']}}];
   if(kind==='create'&&typeof window.showSaveFilePicker!=='function'||kind==='open'&&typeof window.showOpenFilePicker!=='function'){status.textContent=t('unsupported');return}
   const handle=kind==='create'?await window.showSaveFilePicker({suggestedName:'Cluster.cluster-notes',types}):(await window.showOpenFilePicker({multiple:false,types}))[0];
   if(!handle)return;await (await get()).bind(handle);await drawStorage();
   status.textContent=result(await refresh(true));
  });
  body.append(button('mount',()=>void pick('open')),button('create',()=>void pick('create')));
  if(mount.enabled){body.append(button('refresh',()=>void work(async()=>{status.textContent=result(await refresh(true))})),button('unbind',()=>void work(async()=>{(await get()).unbind();await drawStorage();status.textContent=''})))}
  body.append(button('permissions',()=>{if(!working){dialog.close();openMounts()}}),button('close',()=>{if(!working)dialog.close()}),make('p','',t('warning')));
 }
 async function openStorage(){if(working)return;mode='storage';heading.textContent=t('local');status.textContent='';show();try{await drawStorage()}catch(e){status.textContent=err(e)}}
 function submitDialog(note,kind){if(working)return;mode='submit';heading.textContent=t(kind);status.textContent='';body.replaceChildren(make('p','',t(kind==='full'?'fullWarning':'diffWarning')),make('p','',t('warning')));
  body.append(button('confirm',()=>void work(async()=>{await (await get()).submit(note,kind);status.textContent=t('done');body.replaceChildren(button('close',()=>dialog.close()))})),button('cancel',()=>{if(!working)dialog.close()}));show()
 }
 function decorate(b){b.replaceChildren();b.classList.add('note-local-storage');b.type='button';b.innerHTML=icon;const group=make('span','note-storage-copy'),name=make('span','',t('local')),flag=make('small','',t('disabled'));group.append(name,flag);b.append(group);b.onclick=()=>void openStorage();void (async()=>{try{const info=await (await get()).info();if(b.isConnected){flag.textContent=t(info.enabled?'enabled':'disabled');b.dataset.enabled=String(info.enabled)}}catch{}})()}
 return Object.freeze({decorate,submitDialog,async check(note){try{return await (await get()).check(note)}catch{return {enabled:false,dirty:true}}},async status(note){try{return await (await get()).status(note)}catch{return {enabled:false,dirty:true}}},async autoSync(){try{await refresh(false)}catch{/* Denied/lost/query mounts remain explicitly opt-in. */}},setLanguage(i){lang=i;if(dialog.open&&mode==='storage'&&!working)void drawStorage()},dispose(){closed=true;service?.dispose();dialog.remove()}});
}
