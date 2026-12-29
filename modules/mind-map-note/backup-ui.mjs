import {openBackupStore} from './backup-store.mjs';
import {backupRead} from './backup-format.mjs';
import {NOTE_BACKUP_POLICY as P} from '../core/ai-main-core.mjs';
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
 recovering:['確認存儲庫中…','Checking repository…','Vérification du dépôt…','保存先を確認中…','Comprobando repositorio…','भंडार जाँच रहे हैं…'],
 unavailable:['存儲庫暫時無法存取，已保留本機筆記及掛載紀錄。請重新選擇資料夾。','Repository temporarily unavailable. Local notes and the mount are retained. Select the folder again.','Dépôt temporairement inaccessible. Notes et montage conservés. Sélectionnez à nouveau le dossier.','保存先に接続できません。ノートとマウントは保持されています。フォルダーを再選択してください。','Repositorio no disponible temporalmente. Notas y montaje conservados. Vuelve a elegir la carpeta.','भंडार अस्थायी रूप से अनुपलब्ध है। नोट और माउंट सुरक्षित हैं। फ़ोल्डर फिर चुनें।'],
 more:['載入下一批筆記','Load more notes','Charger plus de notes','次のノートを読み込む','Cargar más notas','और नोट लोड करें'],
 partial:['存儲庫尚未全部同步，搜尋僅涵蓋已同步筆記。','Repository sync is incomplete; search includes synced notes only.','Synchronisation incomplète ; recherche dans les notes synchronisées.','同期未完了。検索は同期済みノートのみです。','Sincronización incompleta; busca solo notas sincronizadas.','सिंक अधूरा है; खोज केवल सिंक किए नोटों में है।'],
 cancel:['取消','Cancel','Annuler','キャンセル','Cancelar','रद्द करें'],
 close:['關閉','Close','Fermer','閉じる','Cerrar','बंद करें'],
 submit:['提交與備份','Commit & backup','Valider et sauvegarder','コミットとバックアップ','Guardar y respaldar','कमिट और बैकअप'],
 restore:['還原上次備份','Restore last backup','Restaurer la dernière sauvegarde','前回バックアップを復元','Restaurar última copia','पिछला बैकअप बहाल करें'],
 zip:['下載 ZIP 備份','Download ZIP backup','Télécharger la sauvegarde ZIP','ZIP バックアップをダウンロード','Descargar copia ZIP','ZIP बैकअप डाउनलोड करें'],
 sourceTime:['來源檔案修改時間','Source file modified time','Modification du fichier source','バックアップファイルの更新日時','Modificación del archivo origen','स्रोत फ़ाइल का संशोधन समय'],
 sourceVersion:['格式版本／版本鏈','Format version / chain','Version du format / chaîne','形式バージョン／チェーン','Versión del formato / cadena','प्रारूप संस्करण / शृंखला'],
 sourceNote:['筆記識別','Note identity','Identité de la note','ノート ID','Identidad de nota','नोट की पहचान'],
 nodes:['節點','Nodes','Nœuds','ノード','Nodos','नोड'],
 edges:['連線','Connections','Liens','接続','Conexiones','कनेक्शन'],
 chats:['聊天室','Chats','Discussions','チャット','Chats','चैट'],
 messages:['訊息','Messages','Messages','メッセージ','Mensajes','संदेश'],
 files:['附件節點檔案','Node files','Fichiers de nœuds','ノードファイル','Archivos de nodos','नोड फ़ाइलें'],
 displaced:['覆蓋時移至回收站的節點','Nodes moved to recycle bin on replacement','Nœuds mis en corbeille lors du remplacement','上書き時にごみ箱へ移すノード','Nodos enviados a la papelera al reemplazar','बदलने पर रीसायकल बिन में जाने वाले नोड'],
 overwrite:['覆蓋目前筆記','Replace current note','Remplacer la note actuelle','現在のノートを上書き','Reemplazar nota actual','वर्तमान नोट बदलें'],
 newNote:['還原為新筆記','Restore as new note','Restaurer comme nouvelle note','新しいノートとして復元','Restaurar como nota nueva','नए नोट के रूप में बहाल करें'],
 restoreDirty:['目前筆記可能含未同步變更。請確認是否覆蓋，或另存為新筆記。','The current note may contain unsynced changes. Confirm replacement or restore a separate note.','La note peut contenir des changements non synchronisés. Confirmez le remplacement ou créez une nouvelle note.','未同期の変更が含まれる可能性があります。上書きするか別のノートに復元してください。','La nota puede tener cambios sin sincronizar. Confirma reemplazarla o crea otra nota.','वर्तमान नोट में असिंक बदलाव हो सकते हैं। बदलने की पुष्टि करें या अलग नोट बनाएँ।'],
 overwriteWarning:['將覆蓋目前筆記的內容。原節點移至回收站；還原節點使用新識別碼，保留目前筆記權限。不會寫入本地備份。','Replace this note’s contents. Previous nodes move to the recycle bin; restored nodes receive fresh IDs. Current permissions stay. The folder backup is not modified.','Remplace le contenu de cette note. Les anciens nœuds vont dans la corbeille ; les nouveaux ont des identifiants neufs. Les droits restent inchangés. La sauvegarde locale reste intacte.','ノート内容を上書きし、旧ノードはごみ箱へ移します。復元ノードには新しい ID が割り当てられます。現在の権限と保存先は変更しません。','Reemplaza el contenido. Los nodos anteriores pasan a la papelera y los restaurados tienen nuevos ID. Se conservan los permisos y la copia local.','नोट की सामग्री बदलेगी। पुराने नोड रीसायकल बिन में जाएँगे, बहाल नोड को नए ID मिलेंगे। वर्तमान अनुमतियाँ व स्थानीय बैकअप नहीं बदलेंगे।'],
 newWarning:['建立獨立筆記、聊天室與附件，不覆蓋目前筆記或本地備份。新筆記使用預設權限。','Create an independent note, chats and attachments, leaving the current note and folder unchanged. The new note uses default permissions.','Crée une note indépendante, ses discussions et fichiers ; la note et le dossier actuels restent inchangés. Droits par défaut.','新しいノート、チャット、添付を作ります。現在のノートと保存先は変更せず、初期権限を適用します。','Crea una nota independiente con chats y archivos. No cambia la nota actual ni la copia local. Usa permisos predeterminados.','अलग नोट, चैट और अटैचमेंट बनाएँ। मौजूदा नोट व बैकअप नहीं बदलेंगे। नए नोट की डिफ़ॉल्ट अनुमतियाँ रहेंगी।'],
 confirmRestore:['確認還原','Confirm restore','Confirmer la restauration','復元を確認','Confirmar restauración','बहाली की पुष्टि करें'],
 restored:['已還原並驗證筆記','Note restored and verified','Note restaurée et vérifiée','ノートを復元して検証しました','Nota restaurada y verificada','नोट बहाल और सत्यापित'],
 restoredNew:['已還原為新筆記，請返回我的筆記開啟。','Restored as a new note; open it from My notes.','Nouvelle note restaurée ; ouvrez-la dans Mes notes.','新しいノートとして復元しました。マイノートから開いてください。','Restaurada como nota nueva; ábrela en Mis notas.','नए नोट के रूप में बहाल हुआ; मेरे नोट्स में खोलें।'],
 zipHint:['僅下載目前單篇筆記。將 ZIP 放在存儲庫資料夾，再導入存儲庫即可還原為獨立新筆記；相同備份不會重複自動導入。','Download only this note. Put the ZIP in your repository folder and import the repository to restore a separate note. Identical backups are not auto-imported twice.','Télécharge cette note seule. Placez le ZIP dans le dossier du dépôt puis importez-le pour restaurer une nouvelle note. Les sauvegardes identiques ne sont pas réimportées.','現在のノートのみダウンロードします。ZIP を保存先フォルダーに置き、保存先を取り込むと別ノートとして復元されます。同一内容は重複取り込みしません。','Descarga solo esta nota. Coloca el ZIP en la carpeta e importa el repositorio para restaurar otra nota. No se importan dos veces copias idénticas.','केवल वर्तमान नोट डाउनलोड करें। ZIP को भंडार फ़ोल्डर में रखकर भंडार आयात करें; अलग नोट बनेगा। समान बैकअप दोबारा स्वतः आयात नहीं होगा।'],
 zipReady:['ZIP 已準備並開始下載','ZIP prepared; download started','ZIP prêt ; téléchargement lancé','ZIP を準備しダウンロードを開始しました','ZIP preparado; descarga iniciada','ZIP तैयार; डाउनलोड शुरू'],
 noBackup:['沒有可還原的已驗證備份。','No verified backup is available.','Aucune sauvegarde vérifiée disponible.','復元可能な検証済みバックアップがありません。','No hay una copia verificada disponible.','सत्यापित बैकअप उपलब्ध नहीं है।'],
 badBackup:['備份格式、版本鏈或完整性驗證失敗，未還原。','Backup format, version chain or integrity check failed; nothing restored.','Format, chaîne de versions ou intégrité non valides ; rien restauré.','形式、バージョンチェーンまたは整合性の検証に失敗しました。復元していません。','Falló la verificación de formato, cadena o integridad; no se restauró nada.','प्रारूप, संस्करण शृंखला या अखंडता जाँच विफल; कुछ बहाल नहीं हुआ।'],
 busyRoom:['聊天室仍在編輯或執行任務，請結束後重試或還原為新筆記。','A chat is still being edited or running a task. Finish it or restore as a new note.','Une discussion est en cours de modification ou exécution. Terminez ou restaurez une nouvelle note.','チャットを編集中または実行中です。終了するか新しいノートとして復元してください。','Hay un chat en edición o ejecución. Finaliza o restaura una nota nueva.','चैट में संपादन या कार्य जारी है। उसे समाप्त करें या नया नोट बहाल करें।'],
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
 limit:['超出備份結構或單一附件限制。','Backup structure or individual attachment limit exceeded.','Limite de structure ou de pièce jointe dépassée.','バックアップ構造または単一添付の上限を超過。','Límite de estructura o archivo adjunto superado.','बैकअप संरचना या एक संलग्नक की सीमा पार।'],
 zipLimit:['ZIP32 格式上限為 4 GiB；請改用本地資料夾備份。','ZIP32 is limited to 4 GiB; use a local folder backup instead.','ZIP32 est limité à 4 Gio ; utilisez un dossier local.','ZIP32 の上限は 4 GiB です。ローカルフォルダを使用してください。','ZIP32 tiene un límite de 4 GiB; use una carpeta local.','ZIP32 की सीमा 4 GiB है; स्थानीय फ़ोल्डर बैकअप उपयोग करें।'],
 done:['已提交並驗證備份','Backup committed and verified','Sauvegarde confirmée et vérifiée','バックアップと検証完了','Copia guardada y verificada','बैकअप कमिट और सत्यापित'],
 imported:['已導入','Imported','Importés','取り込み済み','Importadas','आयातित'],
 kept:['保留本機','Kept local','Conservés localement','ローカル保持','Locales conservadas','स्थानीय रखे'],
 failed:['失敗','Failed','Échecs','失敗','Fallidas','असफल'],
 working:['處理中…','Working…','Traitement…','処理中…','Procesando…','कार्य जारी…'],
};
export const backupText=(key,lang=0)=>words[key]?.[Number(lang)||0]||words[key]?.[0]||key;
export const backupProgressText=({processed,remaining},lang=0)=>backupText('working',lang).replace(/…$/,'...')+'('+processed+'/'+(remaining??'—')+')';
const icon='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 14h18m-4 3h1m-5 0h1"/></svg>';
export function createBackupUI(host,{actor,getDb,getChats,language=0,interaction,onImport,onChange,audit}){
 let lang=language,closed=false,pending=null,service=null,working=false,syncing=false,picking=false,repository=null,notice=null,storageControl=null,storageLabel=null,backupTask=null,syncController=null,syncProgress=null,repositoryEpoch=0,connectionEpoch=0;
 const storageBusy=()=>storageControl?.setAttribute('aria-busy',String(picking||syncing));
 const paintStorage=()=>{if(!storageControl||!storageLabel||!repository)return;storageLabel.textContent=t(repository.enabled?'enabled':'disabled')+(repository.name?' · '+repository.name:'');storageControl.dataset.enabled=String(repository.enabled);storageControl.title=repository.name||t('local')};
 // Only the current import may publish progress or clear the busy state.
 function cancelSync(){const old=syncController;syncController=null;syncing=false;old?.abort();storageBusy();drawFooter()}
 function cancelBackup(){const old=backupTask;if(!old)return;backupTask=null;old.controller.abort();dock.removeAttribute('aria-busy');taskStatus.textContent=t('interrupted');taskActions.replaceChildren(button('close',()=>{dock.hidden=true}));drawFooter()}
 const t=k=>backupText(k,lang),make=(tag,cl,text)=>{const e=document.createElement(tag);if(cl)e.className=cl;if(text!==undefined)e.textContent=text;return e};
 const dialog=make('dialog','note-backup-dialog'),heading=make('h2'),body=make('div','note-backup-body'),status=make('p','note-backup-status');status.setAttribute('role','status');
 heading.id='note-backup-title';dialog.setAttribute('aria-labelledby',heading.id);dialog.append(heading,body,status);host.append(dialog);

 const button=(k,fn)=>{const b=make('button','note-btn',t(k));b.type='button';b.onclick=fn;return b};
 const actions=(...buttons)=>{const row=make('div','note-backup-actions');row.append(...buttons);return row};
 const get=async()=>{
  const db=getDb();if(closed||!db)throw Error('SESSION_CLOSED');if(service)return service;
  if(!pending){
   const epoch=++connectionEpoch,current=()=>!closed&&epoch===connectionEpoch&&getDb()===db;
   const opening=openBackupStore({actor,db,getChats,alive:current,onImport,onChange,audit}).then(s=>{if(!current()){s.dispose();throw Error('SESSION_CLOSED')}return s});
   const attempt=backupRead(opening,()=>{},P.probeMs).then(s=>{if(!current()){s.dispose();throw Error('SESSION_CLOSED')}return service=s}).catch(e=>{if(current()){connectionEpoch++;pending=null}throw e});
   pending=attempt;
  }return pending;
 };
 function resetConnection(){connectionEpoch++;repositoryEpoch++;cancelSync();cancelBackup();service?.dispose();service=null;pending=null;repository=null;notice=null;drawFooter()}

 const show=()=>{if(!dialog.open){if(interaction)interaction.open(dialog);else dialog.showModal()}};
 const err=e=>t(({BACKUP_CONFLICT:'conflict',BACKUP_FULL_REQUIRED:'fullRequired',BACKUP_RWXD_DENIED:'permissionHint',BACKUP_NATIVE_DENIED:'unavailable',BACKUP_PROBE_TIMEOUT:'unavailable',BACKUP_QUERY_REQUIRED:'permissionHint',BACKUP_NOT_MOUNTED:'missing',BACKUP_LIMIT:'limit',BACKUP_ZIP32_LIMIT:'zipLimit',CHAT_HISTORY_ZIP_TOO_LARGE:'zipLimit',BACKUP_ATTACHMENT_LIMIT:'limit',VERSION_CONFLICT:'conflict',BACKUP_NOT_FOUND:'noBackup',BACKUP_INTEGRITY:'badBackup',BACKUP_INVALID:'badBackup',BACKUP_ZIP_INVALID:'badBackup',CHAT_ROOM_BUSY:'busyRoom',CHAT_TASK_PROTECTED:'busyRoom',MOUNT_CHANGED:'conflict'})[e?.code]||'error')+(e?.code?' ('+e.code+')':'');
 async function work(fn){
  if(working||closed)return;working=true;dialog.setAttribute('aria-busy','true');status.textContent=t('working');for(const b of body.querySelectorAll('button'))b.disabled=true;
  try{await fn()}catch(e){if(e.name==='AbortError'){status.textContent='';dialog.close()}else status.textContent=err(e)}
  finally{working=false;dialog.removeAttribute('aria-busy');for(const b of body.querySelectorAll('button'))b.disabled=false}
 }
 // Confirmation is modal; confirmed export is NOT. The dock has its own
 // generation so a cancelled operation cannot replace the new task's UI.
 const dock=make('div','note-backup-task'),taskStatus=make('p','note-backup-task-status'),taskActions=make('div','note-backup-task-actions');
 taskStatus.setAttribute('role','status');dock.append(taskStatus,taskActions);dock.hidden=true;host.append(dock);
 function background(fn){
  if(closed||working)return;
  backupTask?.controller.abort();cancelSync();
  const controller=new AbortController(),task={controller};backupTask=task;
  dialog.close();dock.hidden=false;dock.setAttribute('aria-busy','true');drawFooter();
  taskStatus.textContent=backupProgressText({processed:0,remaining:null},lang);
  const current=()=>backupTask===task&&!closed;
  const report=progress=>{if(current())taskStatus.textContent=backupProgressText(progress,lang)};
  const hide=button('close',()=>{dock.hidden=true});
  taskActions.replaceChildren(button('cancel',()=>controller.abort()),hide);
  void (async()=>{
   try{const outcome=await fn(controller.signal,report);if(current()){taskStatus.textContent=outcome.text;taskActions.replaceChildren(...(outcome.details||[]),hide)}}
   catch(e){if(current()){taskStatus.textContent=e.name==='AbortError'?t('interrupted'):err(e);taskActions.replaceChildren(hide)}}
   finally{if(current()){backupTask=null;dock.removeAttribute('aria-busy');drawFooter();onChange();try{await update()}catch{}}}
  })();
 }
 dialog.addEventListener('cancel',e=>{if(working){e.preventDefault()}});
 function result(r){return t('imported')+' '+r.imported+' · '+t('kept')+' '+r.kept+(r.failed?' · '+t('failed')+' '+r.failed+(r.lastError?' ('+r.lastError+')':''):'')}
 const footer=make('div','note-repository-footer'),hint=make('p','note-repository-hint'),more=button('more',()=>syncController?syncController.abort():void sync(true,true));hint.setAttribute('role','status');footer.append(hint,more);footer.hidden=true;
 function drawFooter(){footer.hidden=!syncing&&!repository?.enabled&&!notice;const label=syncing?backupProgressText(syncProgress||{processed:0,remaining:null},lang):notice?.result?result(notice.result):notice?.error?err(notice.error):notice?.key?t(notice.key):'';hint.textContent=[label,repository?.enabled&&(repository.more||repository.blocked)?t('partial'):'',repository?.blocked?t('failed')+' '+repository.blocked:''].filter(Boolean).join(' · ');hint.hidden=!hint.textContent;more.hidden=!syncing&&(!repository?.enabled||!repository.more);more.disabled=!!backupTask;more.textContent=t(syncing?'cancel':'more')}
 async function update(valid=()=>!closed){if(!valid())return;++repositoryEpoch;const next=await(await get()).info();if(!valid())return;++repositoryEpoch;repository=next;paintStorage();drawFooter();onChange()}
 async function sync(explicit=false,next=false){
  if(syncing||closed||backupTask||picking&&!explicit)return;
  const controller=new AbortController(),current=()=>!closed&&syncController===controller;
  syncController=controller;syncProgress=null;syncing=true;storageBusy();drawFooter();
  try{const r=await(await get()).sync(explicit,{next,signal:controller.signal,onProgress:p=>{if(current()){syncProgress=p;drawFooter()}}});
   if(current()){if(explicit||r.imported||r.failed)notice={result:r};if(!r.failed&&!explicit&&!r.imported&&notice?.error)notice=null}
  }catch(e){if(current()&&e.name!=='AbortError'&&e.code!=='BACKUP_BUSY')notice={error:e}}
  finally{if(current()){
   // Publish the real cursor before advertising idle (PR169).
   try{await update(current)}catch{}if(current()){syncController=null;syncing=false;drawFooter();storageBusy()}
  }}
 }
 async function openStorage(){
  if(picking||closed)return;
  if(typeof window.showDirectoryPicker!=='function'){notice={key:'unsupported'};drawFooter();return}
  // Native picker and permission prompt must originate in the owner gesture.
  let startSync=false;picking=true;storageBusy();try{const handle=await window.showDirectoryPicker({mode:'readwrite'});if(!handle||closed)return;
   let state=await backupRead(handle.queryPermission({mode:'readwrite'}),()=>{},P.probeMs);
   if(state==='prompt')state=await handle.requestPermission({mode:'readwrite'});
   if(state!=='granted')throw Object.assign(Error('BACKUP_NATIVE_DENIED'),{code:'BACKUP_NATIVE_DENIED'});
   notice=null;cancelBackup();cancelSync();await(await get()).bind(handle);if(closed)return;
   await update();startSync=true;
  }catch(e){if(!closed&&e.name!=='AbortError'){notice={error:e};drawFooter()}}finally{picking=false;storageBusy()}
  if(startSync&&!closed)void sync(true,true)
 }
 function submitDialog(note,kind){if(working)return;heading.textContent=t(kind);status.textContent='';body.replaceChildren(make('p','',t(kind==='full'?'fullWarning':'diffWarning')),make('p','',t('warning')));
  body.append(actions(button('confirm',()=>background(async(signal,onProgress)=>{const s=await get();signal.throwIfAborted();await s.submit(note,kind,onProgress,{signal});return {text:t('done')}})),button('cancel',()=>{if(!working)dialog.close()})));show()
 }
 function restoreDialog(note){
  if(working||closed)return;heading.textContent=t('restore');status.textContent='';body.replaceChildren(button('cancel',()=>dialog.close()));show();
  void work(async()=>{
   const preview=await(await get()).previewRestore(note);if(closed)return;
   const locale=['zh-TW','en','fr','ja','es','hi'][lang]||'en';
   const details=()=>[
    make('p','',t('sourceNote')+': '+preview.name+' · '+preview.note),
    make('p','',t('sourceTime')+': '+new Date(preview.modified).toLocaleString(locale)),
    make('p','',t('sourceVersion')+': '+preview.format+' / '+preview.chain+' · SHA-256 '+preview.hash),
    make('p','',Object.entries(preview.counts).map(([key,n])=>t(key)+' '+n).join(' · ')),
    ...(preview.dirty?[make('p','',t('restoreDirty'))]:[])
   ];
   function confirm(mode){
    heading.textContent=t(mode==='overwrite'?'overwrite':'newNote');status.textContent='';
    body.replaceChildren(...details(),...(mode==='overwrite'?[make('p','',t('displaced')+': '+preview.displaced)]:[]),make('p','',t(mode==='overwrite'?'overwriteWarning':'newWarning')),actions(button('confirmRestore',()=>void work(async()=>{
     await(await get()).restore(note,preview,mode);
     status.textContent=t(mode==='overwrite'?'restored':'restoredNew');body.replaceChildren(button('close',()=>dialog.close()));
    })),button('cancel',()=>dialog.close())));
   }
   status.textContent='';body.replaceChildren(...details(),actions(button('overwrite',()=>confirm('overwrite')),button('newNote',()=>confirm('new'))),button('cancel',()=>dialog.close()));
  });
 }
 function zipDialog(note){
  if(working||closed)return;heading.textContent=t('zip');status.textContent='';
  body.replaceChildren(make('p','',t('zipHint')),make('p','',t('warning')),actions(button('zip',()=>background(async(signal,onProgress)=>{
    const s=await get();signal.throwIfAborted();const {blob,name}=await s.downloadZip(note,{signal,onProgress});signal.throwIfAborted();
    const url=URL.createObjectURL(blob),link=make('a');link.href=url;link.download=name;host.append(link);
    try{if(interaction)interaction.clickDownload(link);else link.click()}finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000)}
    return {text:t('zipReady')};
  })),button('cancel',()=>dialog.close())));show()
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
   actions(button('confirm',()=>background(async(signal,onProgress)=>{
    const s=await get();signal.throwIfAborted();const r=await s.submitAll(kind,onProgress,{signal});
    return {text:bulkSummary(r),details:r.details.map(d=>make('p','',d.name+' · '+err({code:d.code})))};
   })),button('cancel',()=>dialog.close())));
 }
 function decorate(b){
  if(storageControl===b){paintStorage();storageBusy();return}
  storageControl=b;storageBusy();b.replaceChildren();b.classList.add('note-local-storage');b.type='button';b.innerHTML=icon;
  let savedMount=false;try{savedMount=!!localStorage.getItem('cluster-o2:note-backup-mount:'+actor)}catch{}
  const group=make('span','note-storage-copy'),name=make('span','',t('local')),flag=make('small','',t(savedMount?'recovering':'disabled'));storageLabel=flag;group.append(name,flag);b.append(group);
  b.onclick=()=>void openStorage();paintStorage();
   if(b.disabled)return;
  const epoch=++repositoryEpoch;void (async()=>{try{const info=await(await get()).info();if(closed||epoch!==repositoryEpoch||b!==storageControl)return;repository=info;paintStorage();drawFooter()}catch(e){if(!closed&&epoch===repositoryEpoch&&b===storageControl){notice={error:e};storageLabel.textContent=t('unavailable');drawFooter()}}})();
 }
 return Object.freeze({decorate,footer,resetConnection,hasBackground:()=>!!backupTask||syncing||picking,suspend(){if(dialog.open&&!working)dialog.close()},submitDialog,restoreDialog,zipDialog,bulkDialog,async check(note){try{return await (await get()).check(note)}catch{return {enabled:false,dirty:true}}},async status(note){try{return await (await get()).status(note)}catch{return {enabled:false,dirty:true}}},async autoSync(){await sync(false,false)},loadMore(){if(repository?.more&&!syncing)void sync(false,true)},setLanguage(i){lang=i;drawFooter()},dispose(){closed=true;backupTask?.controller.abort();syncController?.abort();service?.dispose();dialog.remove();footer.remove();dock.remove()}});
}
