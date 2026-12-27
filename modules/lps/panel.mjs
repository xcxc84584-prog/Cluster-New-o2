// Formal LPS management panel reusing Cluster's WPS design system, SVG icons,
// global palette variables, 6-language dictionary, and independent scroll frames
// (PR-02, PR-21, PR-22, PR-23, PR-24, PR-26, PR-27).
import {LPS_POLICY} from '../core/ai-main-core.mjs';
import {exportLpsCommandCatalog} from './registry.mjs';
import {generateLpsSetupCmd,launcherFilename} from './launcher.mjs';
import {validateDurationMinutes,validateLocalPort} from './contracts.mjs';

const words={
 commands:['命令名單','Commands','Commandes','コマンド一覧','Comandos','कमांड सूची'],
 logs:['執行紀錄','Execution history','Historique','実行履歴','Historial','निष्पादन इतिहास'],
 lpsFullOn:['完全授權','Full authority','Autorisation complète','全権限','Autorización completa','पूर्ण अधिकार'],
 lpsFullOff:['撤銷完全授權','Revoke full authority','Révoquer les droits complets','全権限を取り消す','Revocar autorización','पूर्ण अधिकार रद्द करें'],
 lpsFullConfirm:['允許同帳號其他裝置在此已配對電腦註冊並執行 LPS 命令，無需逐次確認。可能執行寫入或刪除；可隨時撤銷。確定？','Allow this account’s other sessions to register and execute LPS commands on this paired PC without per-command confirmation, including possible writes or deletes. Revocable at any time. Continue?','Autoriser les autres sessions du compte à enregistrer et exécuter des commandes LPS sur ce PC associé sans confirmation individuelle, y compris écriture et suppression. Révocable. Continuer ?','同じアカウントの他セッションから、このペアリング済み PC で LPS コマンドを確認なしに登録・実行します。書き込み・削除を含む可能性があります。取消可能です。続行？','Permitir que otras sesiones de esta cuenta registren y ejecuten comandos LPS en este PC vinculado sin confirmación individual, incluidas escrituras o borrados. Se puede revocar. ¿Continuar?','इस खाते के अन्य सत्र इस युग्मित PC पर बिना हर बार पुष्टि के LPS आदेश पंजीकृत और चला सकेंगे, लेखन या हटाना भी संभव है। अनुमति रद्द की जा सकती है। जारी रखें?'],
 settings:['設定','Settings','Paramètres','設定','Ajustes','सेटिंग्स'],
 search:['搜尋命令或介紹','Search commands','Rechercher des commandes','コマンド検索','Buscar comandos','कमांड खोजें'],
 refresh:['重新整理','Refresh','Actualiser','更新','Actualizar','रीफ़्रेश'],
 refreshShort:['刷新','Refresh','Actualiser','更新','Actualizar','रीफ़्रेश'],
 unify:['統一權限設定','Set all permissions','Droits globaux','権限一括設定','Permisos globales','सभी अनुमतियाँ'],
 unifyShort:['權限','Perms','Droits','権限','Permisos','अनुमति'],
 download:['下載命令清單','Download commands','Télécharger la liste','コマンド一覧取得','Descargar lista','सूची डाउनलोड'],
 downloadShort:['下載','Export','Exporter','出力','Descargar','डाउनलोड'],
 all:['全部','All','Tous','すべて','Todos','सभी'],
 AUTO:['白名單','Allowlist','Liste blanche','許可リスト','Lista permitida','अनुमति सूची'],
 QUERY:['詢問','Ask','Demander','確認','Preguntar','पूछें'],
 DENY:['黑名單','Blocklist','Liste noire','拒否リスト','Lista bloqueada','अवरोध सूची'],
 save:['儲存','Save','Enregistrer','保存','Guardar','सहेजें'],
 cancel:['取消','Cancel','Annuler','取消','Cancelar','रद्द करें'],
 confirm:['確認','Confirm','Confirmer','確認','Confirmar','पुष्टि करें'],
 close:['關閉','Close','Fermer','閉じる','Cerrar','बंद करें'],
 selectAll:['全選','Select all','Tout sélectionner','すべて選択','Seleccionar todo','सभी चुनें'],
 deselectAll:['取消全選','Clear selection','Tout désélectionner','選択解除','Quitar selección','चयन हटाएँ'],
 deleteSelected:['確認刪除','Delete selected','Supprimer','削除確認','Eliminar','हटाएँ'],
 deleteTitle:['確認刪除命令','Delete commands','Supprimer les commandes','コマンドを削除','Eliminar comandos','कमांड हटाएँ'],
 deleteNote:['刪除將取消這些命令在 LPS 的註冊，不會影響 WPS 命令樹。','Removes selected ROOT commands from LPS without affecting WPS.','Supprime ces commandes ROOT de LPS sans modifier WPS.','選択した ROOT コマンドを LPS から解除します（WPS には影響しません）。','Elimina los comandos ROOT de LPS sin afectar WPS.','चयनित ROOT कमांड LPS से हटेंगे; WPS प्रभावित नहीं होगा।'],
 hintDefault:['長按或右鍵命令卡可批量刪除','Long-press or right-click to bulk delete','Appui long ou clic droit pour supprimer','長押しまたは右クリックで一括削除','Mantén pulsado o clic derecho para borrar','बल्क हटाने हेतु दबाकर रखें या दायाँ क्लिक करें'],
 hintSelect:['選取命令後使用上方確認刪除','Select commands and confirm deletion above','Sélectionnez puis confirmez ci-dessus','コマンドを選択して上で削除を確定','Selecciona y confirma arriba','ऊपर से हटाने की पुष्टि करें'],
 relayEnroll:['授權至裝置','Authorize device','Autoriser l’appareil','端末を許可','Autorizar dispositivo','डिवाइस अधिकृत करें'],
 relayHint:['檢查下列完整命令及權限，選擇已配對裝置後才授權。變更或刪除本機命令會撤銷已授權版本。','Review the complete command and permission below, then authorize a paired device. Changing or deleting a local command revokes its authorized version.','Vérifiez la commande et les droits, puis autorisez un appareil associé. Toute modification ou suppression révoque la version autorisée.','コマンドと権限を確認してペアリング済み端末を許可してください。変更・削除すると許可が取り消されます。','Revise el comando y los permisos y autorice un dispositivo vinculado. Los cambios o la eliminación revocan la versión autorizada.','पूरा कमांड और अनुमति जाँचकर युग्मित डिवाइस अधिकृत करें। बदलाव या हटाने पर अधिकृत संस्करण रद्द होता है।'],
 relaySelect:['選擇裝置','Select device','Choisir un appareil','端末を選択','Elegir dispositivo','डिवाइस चुनें'],
 relaySaveFirst:['先儲存本機權限，再授權裝置。','Save the local permission first, then authorize a device.','Enregistrez les droits locaux avant d’autoriser un appareil.','先にローカル権限を保存してください。','Guarde primero los permisos locales.','पहले स्थानीय अनुमति सहेजें।'],
 permTitle:['命令權限','Command permission','Permission de commande','コマンド権限','Permiso de comando','कमांड अनुमति'],
 permIndependent:['LPS 權限獨立儲存，不會回寫 WPS 命令樹。','LPS permissions are stored independently and never overwrite WPS.','Les droits LPS sont indépendants et ne modifient pas WPS.','LPS の権限は独立保存され、WPS には書き戻されません。','Los permisos LPS son independientes y no sobrescriben WPS.','LPS अनुमतियाँ स्वतंत्र हैं और WPS को नहीं बदलतीं।'],
 emptyCommands:['尚無已註冊的 LPS ROOT 命令','No registered LPS ROOT commands','Aucune commande ROOT LPS','登録済み LPS ROOT コマンドなし','Sin comandos ROOT LPS','कोई पंजीकृत LPS ROOT कमांड नहीं'],
 emptyCommandsHint:['由 Agent 透過 wps system lps register 註冊，註冊當下複製權限快照。','Agents register commands via wps system lps register with a one-time permission snapshot.','Les agents enregistrent via wps system lps register (instantané unique).','Agent が wps system lps register で登録し、初回に権限を複製します。','Los agentes registran mediante wps system lps register con instantánea única.','एजेंट wps system lps register द्वारा एकबारगी स्नैपशॉट के साथ पंजीकृत करते हैं।'],
 rootIndependent:['獨立 ROOT · 不回寫 WPS','Flat ROOT · independent from WPS','ROOT plat · indépendant de WPS','独立 ROOT・WPS 非連動','ROOT plano · independiente de WPS','फ़्लैट ROOT · WPS से स्वतंत्र'],
 logsearch:['搜尋命令、任務 ID','Search command or task ID','Chercher commande ou ID','コマンド・ID 検索','Buscar comando o ID','कमांड या ID खोजें'],
 logStatus:['狀態篩選','Filter status','Filtrer le statut','状態絞り込み','Filtrar estado','स्थिति फ़िल्टर'],
 emptyLogs:['無 LPS 執行紀錄','No LPS execution records','Aucun historique LPS','LPS 実行履歴なし','Sin registros LPS','कोई LPS रिकॉर्ड नहीं'],
 deleteHistory:['刪除執行紀錄','Delete LPS history','Supprimer l’historique LPS','LPS 履歴を削除','Eliminar historial LPS','LPS इतिहास हटाएँ'],
 deleteHistoryConfirm:['確認清除目前顯示的 LPS 執行紀錄？不會刪除系統稽核日誌。','Clear visible LPS execution records? System audit logs remain intact.','Effacer l’historique LPS affiché ? Les journaux système restent intacts.','表示中の LPS 実行履歴を削除しますか？システム監査ログは残ります。','¿Borrar historial LPS visible? La auditoría del sistema permanece intacta.','दिखाई देने वाला LPS इतिहास हटाएँ? सिस्टम ऑडिट लॉग सुरक्षित रहेंगे।'],
 mcp:['MCP 連線資訊','MCP connection','Connexion MCP','MCP 接続情報','Conexión MCP','MCP कनेक्शन'],
 copyUrl:['複製 URL','Copy URL','Copier l’URL','URL をコピー','Copiar URL','URL कॉपी करें'],
 copied:['已複製','Copied','Copié','コピー済み','Copiado','कॉपी किया गया'],
 devices:['裝置設定','Devices','Appareils','端末設定','Dispositivos','डिवाइस'],
 bindDevice:['綁定新裝置','Bind device','Lier un appareil','端末をバインド','Vincular dispositivo','डिवाइस जोड़ें'],
 deviceEmpty:['尚無已綁定的本地裝置','No bound local devices','Aucun appareil local lié','バインド済み端末なし','Sin dispositivos locales vinculados','कोई स्थानीय डिवाइस जुड़ा नहीं'],
 deviceEmptyHint:['綁定後將在此顯示狀態、並行 Session 數與到期時間。','Bound devices show status, active sessions, and expiry here.','Affiche ici l’état, les sessions et l’expiration.','ここに状態・並行セッション数・有効期限を表示します。','Aquí se muestran estado, sesiones y expiración.','यहाँ स्थिति, सक्रिय सत्र और समाप्ति समय दिखेगा।'],
 deviceUnavailable:['裝置服務目前離線或尚未配置','Device service unavailable','Service d’appareils indisponible','端末サービスは利用不可','Servicio de dispositivos no disponible','डिवाइस सेवा अनुपलब्ध'],
 sessions:['Session','Sessions','Sessions','セッション','Sesiones','सत्र'],
 expires:['到期','Expires','Expire','期限','Expira','समाप्ति'],
 port:['Port','Port','Port','ポート','Puerto','पोर्ट'],
 stop:['停止','Stop','Arrêter','停止','Detener','रोकें'],
 reconnect:['重連','Reconnect','Reconnecter','再接続','Reconectar','पुनः जोड़ें'],
 unbind:['解除綁定','Unbind','Délier','解除','Desvincular','अलग करें'],
 unbindConfirm:['確定要永久解除此裝置綁定？撤銷後無法再接取任務。','Permanently unbind this device? It will no longer accept tasks.','Délier définitivement cet appareil ? Il n’acceptera plus de tâches.','この端末を完全に解除しますか？以降のタスクは受け付けません。','¿Desvincular permanentemente? No aceptará más tareas.','क्या इस डिवाइस को स्थायी रूप से हटाएँ? यह अब कार्य नहीं लेगा।'],
 pairTitle:['綁定新裝置','Bind new device','Lier un appareil','新しい端末をバインド','Vincular nuevo dispositivo','नया डिवाइस जोड़ें'],
 pairIntro:['先設定 LPS 背景執行時間，再下載驗證版 CMD 啟動器。','Select background runtime duration, then download the verified CMD launcher.','Choisissez la durée puis téléchargez le lanceur CMD vérifié.','稼働時間を設定してから検証済み CMD ランチャーをダウンロードします。','Elige la duración y descarga el lanzador CMD verificado.','अवधि चुनें और सत्यापित CMD लॉन्चर डाउनलोड करें।'],
 durationLabel:['自動關閉時間','Auto-stop duration','Arrêt automatique','自動終了時間','Duración automática','स्वतः बंद अवधि'],
 customDuration:['自訂分鐘（1–1440）','Custom minutes (1–1440)','Minutes (1–1440)','任意時間（1–1440 分）','Minutos personalizados (1–1440)','कस्टम मिनट (1–1440)'],
 duration30:['30 分鐘','30 min','30 min','30 分','30 min','30 मिनट'],
 duration60:['1 小時（預設）','1 hour (default)','1 heure (défaut)','1 時間（既定）','1 hora (predeterminado)','1 घंटा (डिफ़ॉल्ट)'],
 duration180:['3 小時','3 hours','3 heures','3 時間','3 horas','3 घंटे'],
 duration360:['6 小時','6 hours','6 heures','6 時間','6 horas','6 घंटे'],
 duration720:['12 小時','12 hours','12 heures','12 時間','12 horas','12 घंटे'],
 duration1440:['1 天','1 day','1 jour','1 日','1 día','1 दिन'],
 durationCustom:['自訂時間','Custom','Personnalisé','カスタム','Personalizado','कस्टम'],
 stepDownload:['1. 下載啟動器','1. Download launcher','1. Télécharger le lanceur','1. ランチャーを取得','1. Descargar lanzador','1. लॉन्चर डाउनलोड करें'],
 downloadCmd:['下載 LPS-Setup.cmd','Download LPS-Setup.cmd','Télécharger LPS-Setup.cmd','LPS-Setup.cmd を取得','Descargar LPS-Setup.cmd','LPS-Setup.cmd डाउनलोड करें'],
 launcherNote:['關閉 CMD 視窗後 LPS 仍在背景運行，最長 1,440 分鐘，到期自動清理且不註冊永久自啟動。','Closing CMD keeps LPS running up to 1,440 min; auto-cleans on expiry without auto-start.','Fermer CMD garde LPS actif (max 1 440 min) sans démarrage permanent.','CMD を閉じても最大 1,440 分間バックグラウンド稼働し、自動起動は登録しません。','Cerrar CMD mantiene LPS activo hasta 1,440 min sin inicio automático.','CMD बंद करने पर भी LPS 1,440 मिनट तक चलेगा; कोई स्थायी ऑटो-स्टार्ट नहीं।'],
 stepPair:['2. 輸入 CMD 顯示的配對資訊','2. Enter pairing details from CMD','2. Saisir les détails affichés','2. CMD のペアリング情報を入力','2. Introduce los datos del CMD','2. CMD में दिखी जानकारी भरें'],
 token:['一次性配對 Token','One-time pairing token','Jeton unique','使い切りトークン','Token de un solo uso','एकबारगी टोकन'],
 submitPair:['確認配對','Confirm pairing','Confirmer l’appairage','ペアリング確認','Confirmar vinculación','युग्मन की पुष्टि करें'],
 pairSuccess:['裝置已綁定','Device bound','Appareil lié','端末をバインドしました','Dispositivo vinculado','डिवाइस जुड़ गया'],
 tokenNote:['Token 僅用於此次驗證，不會寫入日誌或聊天室。','Token is cleared immediately and never logged or sent to chat.','Le jeton est effacé aussitôt et jamais journalisé ni envoyé au chat.','トークンは即座に消去され、ログやチャットに送信されません。','El token se borra de inmediato y nunca se registra ni envía al chat.','टोकन तुरंत हटाया जाता है और चैट या लॉग में नहीं भेजा जाता।'],
 saved:['已儲存','Saved','Enregistré','保存済み','Guardado','सहेजा गया'],
 operationError:['操作失敗','Operation failed','Échec de l’opération','操作に失敗しました','Operación fallida','कार्रवाई विफल'],
 countFmt:['共','Total','Total','合計','Total','कुल'],
 selectedFmt:['已選','Selected','Sélection','選択中','Seleccionados','चयनित'],
 cmdDownloaded:['已下載 CMD 啟動器，請在 Windows 執行後回到此視窗輸入 Port 與 Token 完成綁定。','CMD launcher downloaded. Run it on Windows, then enter the displayed Port and Token here to finish binding.','Lanceur CMD téléchargé. Exécutez-le sous Windows puis saisissez le Port et le Token affichés.','CMD をダウンロードしました。Windows で実行後、表示された Port と Token をここに入力してください。','CMD descargado. Ejecútalo en Windows e introduce aquí el puerto y token mostrados.','CMD डाउनलोड हो गया। Windows पर चलाएँ और दिखाया गया Port व Token यहाँ दर्ज करें।'],
 completeBind:['完成綁定','Complete bind','Finaliser','バインド完了','Completar','बाइंड पूरा करें'],
 pendingHint:['待手動確認 Port 與 Token','Awaiting Port & Token confirmation','En attente du Port et Token','Port・Token の確認待ち','Esperando puerto y token','Port और Token की पुष्टि लंबित'],
 errPortMismatch:['Port 與該裝置啟動的本地 Port 不符','Port does not match the running device','Le port ne correspond pas à l’appareil','Port が起動中の端末と一致しません','El puerto no coincide con el dispositivo','Port डिवाइस से मेल नहीं खाता'],
 errPairingExpired:['配對 Token 已過期，請重新下載 CMD 啟動器','Pairing token expired; download a new CMD launcher','Jeton expiré ; téléchargez un nouveau CMD','Token の期限切れです。CMD を再取得してください','Token expirado; descarga un nuevo CMD','टोकन समाप्त; नया CMD डाउनलोड करें'],
 errPairingUsed:['此配對 Token 已使用，無法重複綁定','Pairing token already used','Ce jeton a déjà été utilisé','この Token は使用済みです','Este token ya fue utilizado','यह टोकन पहले उपयोग हो चुका है'],
 errPairingInvalid:['Token 無效或非目前帳號的配對階段','Invalid token or wrong account session','Jeton invalide ou mauvais compte','Token が無効か別アカウントのものです','Token inválido o sesión incorrecta','अमान्य टोकन या गलत खाता'],
 errBlockedPort:['此 Port 受到瀏覽器安全限制，請更換其他 Port','Port is restricted by browser security policy','Port bloqué par la politique du navigateur','この Port はブラウザ制限対象です','Puerto restringido por el navegador','यह पोर्ट ब्राउज़र नीति द्वारा अवरुद्ध है'],
 errNotBound:['裝置尚未完成手動綁定，無法執行命令','Device binding not confirmed yet','L’appareil n’est pas encore lié','端末のバインドが未完了です','El dispositivo aún no está vinculado','डिवाइस अभी बाइंड नहीं हुआ है'],
};
const statusWords={
 SUCCESS:['成功','Success','Succès','成功','Éxito','सफल'],
 ERROR:['失敗','Error','Erreur','エラー','Error','त्रुटि'],
 DENIED:['已拒絕','Denied','Refusé','拒否','Denegado','अस्वीकृत'],
 CANCELLED:['已取消','Cancelled','Annulé','取消','Cancelado','रद्द'],
 UNKNOWN_OUTCOME:['結果未知','Unknown outcome','Résultat inconnu','結果不明','Resultado incierto','अज्ञात परिणाम'],
 STARTED:['執行中','Running','En cours','実行中','En curso','चल रहा है'],
};
const deviceStatusWords={
 PENDING_BIND:['待綁定','Pending bind','En attente','バインド待ち','Pendiente','बाइंड लंबित'],
 ONLINE:['在線','Online','En ligne','オンライン','En línea','ऑनलाइन'],
 OFFLINE:['離線','Offline','Hors ligne','オフライン','Sin conexión','ऑफ़लाइन'],
 STOPPED:['已停止','Stopped','Arrêté','停止中','Detenido','रुका हुआ'],
 EXPIRED:['已到期','Expired','Expiré','期限切れ','Expirado','समाप्त'],
 UNBOUND:['已解綁','Unbound','Délié','解除済み','Desvinculado','अलग किया गया'],
};
const icons={
 commands:'M3 4h18v16H3z M7 8l4 4-4 4 M14 16h4',
 logs:'M5 3h14v18H5z M8 8h8 M8 12h8 M8 16h5',
 settings:'M3 6h18 M3 12h18 M3 18h18 M8 3v6 M16 9v6 M10 15v6',
 terminal:'M3 4h18v16H3z M7 8l4 4-4 4 M13 16h4 M9 20h6',
 refresh:'M20 8a8 8 0 1 0 0 8 M20 3v5h-5',
 download:'M12 3v12m-5-5 5 5 5-5 M4 16v5h16v-5',
 copy:'M8 8h12v12H8z M16 8V4H4v12h4',
 trash:'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13 M10 10v7 M14 10v7',
 close:'M6 6l12 12 M18 6L6 18',
 plus:'M12 5v14 M5 12h14',
 device:'M4 5h16v11H4z M8 20h8 M12 16v4',
 check:'M5 13l4 4L19 7',
 AUTO:'M12 3l8 3v6c0 5-8 9-8 9s-8-4-8-9V6z M8 12l3 3 5-6',
 DENY:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M6 6l12 12',
 QUERY:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M9 9a3 3 0 1 1 4 3l-1 2 M12 17h.01',
};

function icon(k){
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
 const p=document.createElementNS(svg.namespaceURI,'path');
 svg.setAttribute('viewBox','0 0 24 24');
 svg.setAttribute('aria-hidden','true');
 p.setAttribute('d',icons[k]||icons.terminal);
 svg.append(p);
 return svg;
}
const el=(tag,txt,cls)=>{const x=document.createElement(tag);if(txt!==undefined)x.textContent=txt;if(cls)x.className=cls;return x;};

export function mountLpsPanel(host,{store,client=null,readLogs=()=>[],removeLogs=null,language=0}){
 let lang=language;
 let tab='commands';
 let selectMode=false;
 const selected=new Set();
 const pendingPresses=new Set();
 function cancelPendingPresses(){for(const cancel of pendingPresses)cancel();pendingPresses.clear();}
 let permTarget=null;
 let permChoice='QUERY';
 let relaySnapshot=null,relayPrior=null,relayReadEpoch=0;
 let deletableLogIds=[];
 let devices=[];
 let deviceError=false;
 let fullAuthority=null,fullPending=false;
 let activePairing=null;
 let unbindTarget=null;
 let disposed=false;

 const locales=['zh-TW','en','fr','ja','es','hi'];
 const locale=()=>['zh','en','fr','ja','es','hi'][lang]||'en';
 const t=k=>words[k]?.[lang]||words[k]?.[1]||k;
 const statusLabel=k=>statusWords[k]?.[lang]||k;
 const deviceStatusLabel=k=>deviceStatusWords[k]?.[lang]||k;

 const root=el('div',undefined,'wps-panel lps-panel');
 host.append(root);
 root.innerHTML=
  '<nav class="wps-tabs" role="tablist"></nav>'+
  '<section data-tab="commands" class="lps-tab-pane">'+
   '<div data-id="normalTools" class="lps-fixed-head">'+
    '<div class="wps-bar"><input data-id="search" type="search"></div>'+
    '<div class="wps-four">'+
     '<button type="button" data-id="refresh"></button>'+
     '<button type="button" data-id="unify"></button>'+
     '<button type="button" data-id="download"></button>'+
     '<select data-id="state"></select>'+
    '</div>'+
   '</div>'+
   '<div data-id="selectionTools" class="lps-fixed-head lps-selection-bar" hidden>'+
    '<button type="button" class="wps-setting-control" data-id="exitSelect"></button>'+
    '<button type="button" class="wps-setting-control" data-id="selectAll"></button>'+
    '<button type="button" class="wps-setting-control lps-danger" data-id="deleteSelected"></button>'+
   '</div>'+
   '<div class="wps-scroll-frame" data-id="listFrame" tabindex="0"><div data-id="rows"></div></div>'+
   '<div class="lps-foot"><span data-id="count"></span><span data-id="hint"></span></div>'+
  '</section>'+
  '<section data-tab="logs" class="lps-tab-pane" hidden>'+
   '<div class="wps-bar lps-fixed-head"><input type="search" data-id="logsearch"><select data-id="filter"></select><button type="button" data-id="deleteHistory" class="wps-history-delete"></button></div>'+
   '<div class="wps-scroll-frame" data-id="historyFrame" tabindex="0"><div data-id="logs"></div></div>'+
   '<div class="lps-foot"><span data-id="historyCount"></span></div>'+
   '<dialog data-id="deleteHistoryDialog" class="wps-settings-faq"><h3 data-word="deleteHistory"></h3><p data-word="deleteHistoryConfirm"></p><div class="wps-settings-actions"><button type="button" class="wps-setting-control" data-id="deleteHistoryCancel" data-word="cancel" autofocus></button><button type="button" class="wps-setting-control lps-danger" data-id="deleteHistoryConfirm" data-word="confirm"></button></div></dialog>'+
  '</section>'+
  '<section data-tab="settings" class="wps-settings-tab lps-settings-pane" hidden>'+
   '<div class="lps-settings-stack">'+
    '<div class="lps-card lps-card-mcp">'+
     '<h3 data-word="mcp"></h3>'+
     '<div class="wps-setting-field"><label for="lps-endpoint">MCP URL</label><div class="wps-setting-urlrow"><input type="text" id="lps-endpoint" data-id="mcpurl" class="wps-url" readonly spellcheck="false"><button type="button" class="wps-setting-control wps-setting-icon" data-id="copyurl"></button></div></div>'+
    '</div>'+
    '<div class="lps-card lps-card-devices">'+
     '<div class="lps-device-head">'+
      '<h3 data-word="devices"></h3>'+
      '<div class="lps-device-actions">'+
       '<button type="button" class="wps-setting-control wps-setting-action" data-id="refreshDevices"></button>'+
       '<button type="button" class="wps-setting-control wps-setting-action lps-primary" data-id="bindDevice"></button>'+
      '</div>'+
     '</div>'+
     '<div class="wps-scroll-frame lps-device-scroll" data-id="deviceList" tabindex="0"></div>'+
    '</div>'+
   '</div>'+
  '</section>'+
  '<p data-id="notice" role="status"></p>'+
  '<dialog data-id="permDialog"><div class="wps-bar"><b data-id="permTitle"></b><button type="button" class="wps-close" data-id="permClose">×</button></div><div class="wps-choices" data-id="permChoices"></div><p class="lps-note" data-word="permIndependent"></p><div data-id="relayEnrollment" hidden><p class="lps-note" data-word="relayHint"></p><pre data-id="relayDefinition" style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:30vh;overflow:auto"></pre><div class="lps-relay-device-row"><select data-id="relayDevice"></select><button type="button" data-id="relayEnroll" data-word="relayEnroll"></button></div></div><div class="wps-actions"><button type="button" data-id="permSave" data-word="save"></button></div></dialog>'+
  '<dialog data-id="deleteDialog" class="wps-settings-faq"><h3 data-word="deleteTitle"></h3><p data-id="deleteMsg"></p><p data-word="deleteNote"></p><div class="wps-settings-actions"><button type="button" class="wps-setting-control" data-id="deleteCancel" data-word="cancel" autofocus></button><button type="button" class="wps-setting-control lps-danger" data-id="deleteConfirm" data-word="confirm"></button></div></dialog>'+
  '<dialog data-id="unbindDialog" class="wps-settings-faq"><h3 data-word="unbind"></h3><p data-word="unbindConfirm"></p><div class="wps-settings-actions"><button type="button" class="wps-setting-control" data-id="unbindCancel" data-word="cancel" autofocus></button><button type="button" class="wps-setting-control lps-danger" data-id="unbindConfirmBtn" data-word="confirm"></button></div></dialog>'+
  '<dialog data-id="pairDialog" class="wps-settings-faq lps-pair-dialog"><div class="wps-faq-head"><h3 data-word="pairTitle"></h3><button type="button" class="wps-setting-control wps-setting-icon" data-id="pairClose"></button></div>'+
   '<p data-word="pairIntro"></p>'+
   '<div class="wps-setting-field"><label for="lps-duration" data-word="durationLabel"></label><select id="lps-duration" data-id="duration"></select></div>'+
   '<div class="wps-setting-field" data-id="customDurationWrap" hidden><label for="lps-custom-duration" data-word="customDuration"></label><input id="lps-custom-duration" data-id="customDuration" type="number" min="1" max="1440" value="60"></div>'+
   '<p class="lps-note" data-word="launcherNote"></p>'+
   '<div class="lps-pair-section"><b data-word="stepDownload"></b><button type="button" class="wps-setting-control lps-pair-btn" data-id="downloadCmd"></button></div>'+
   '<div class="lps-pair-section"><b data-word="stepPair"></b>'+
    '<div class="wps-setting-field"><label for="lps-pair-port" data-word="port"></label><input id="lps-pair-port" data-id="pairPort" inputmode="numeric" value="8765" placeholder="8765"></div>'+
    '<div class="wps-setting-field"><label for="lps-pair-token" data-word="token"></label><input id="lps-pair-token" data-id="pairToken" type="password" autocomplete="off"></div>'+
    '<button type="button" class="wps-setting-control lps-pair-btn lps-primary" data-id="submitPair"></button>'+
    '<p class="lps-note" data-word="tokenNote"></p>'+
   '</div>'+
   '<p data-id="pairStatus" role="status" class="lps-note"></p>'+
  '</dialog>';

 const $=id=>root.querySelector('[data-id="'+id+'"]');
 function notice(msg){$('notice').textContent=msg||'';}
 function btn(label,fn,glyph,cls){const b=el('button',undefined,cls);b.type='button';if(glyph)b.append(icon(glyph));b.append(el('span',label));b.onclick=fn;return b;}
 function fillSelect(node,values){const old=node.value;node.replaceChildren(...values.map(([v,txt])=>{const o=el('option',txt);o.value=v;return o;}));node.value=values.some(([v])=>v===old)?old:values[0][0];}

 function getVisibleCommands(){
  const q=$('search').value.trim().toLocaleLowerCase();
  const f=$('state').value;
  return store.list({query:q,filter:f});
 }

 function enterSelection(id){selectMode=true;selected.add(id);renderCommands();}
 function exitSelection(){selectMode=false;selected.clear();renderCommands();}

 function renderCommands(){
  cancelPendingPresses();
  const all=store.state().commands;
  const visible=getVisibleCommands();
  $('normalTools').hidden=selectMode;
  $('selectionTools').hidden=!selectMode;
  const rows=$('rows');
  rows.replaceChildren();
  for(const cmd of visible){
   const isSelected=selected.has(cmd.id);
   const row=el('div',undefined,'wps-row lps-cmd-row'+(isSelected?' selected':''));
   row.dataset.command=cmd.id;
   row.tabIndex=0;
   const lead=selectMode?el('span',isSelected?'✓':'','lps-check'):icon('terminal');
   const info=el('div',undefined,'lps-cmd-info');
   const name=el('strong',cmd.name||cmd.id);
   const desc=el('small',cmd.description||t('rootIndependent'));
   info.append(name,desc);
   row.append(lead,info);
   if(!selectMode){
    const perm=el('button',cmd.permission,'wps-mode');
    perm.type='button';
    perm.dataset.mode=cmd.permission;
    perm.title=t(cmd.permission);
    perm.onclick=e=>{e.stopPropagation();openPerm(cmd.id);};
    row.append(perm);
   }
   let timer=null,sx=0,sy=0,longFired=false;
   const cancelPress=()=>{clearTimeout(timer);timer=null;pendingPresses.delete(cancelPress);};
   row.addEventListener('pointerdown',e=>{
    if(selectMode||tab!=='commands'||!e.isPrimary||e.button!==0||e.target.closest('button'))return;
    sx=e.clientX;sy=e.clientY;longFired=false;cancelPress();
    pendingPresses.add(cancelPress);
    timer=setTimeout(()=>{cancelPress();if(disposed||tab!=='commands'||!row.isConnected||selectMode)return;longFired=true;enterSelection(cmd.id);try{navigator.vibrate?.(20);}catch{}},550);
   });
   row.addEventListener('pointermove',e=>{if(Math.abs(e.clientX-sx)>9||Math.abs(e.clientY-sy)>9)cancelPress();});
   for(const ev of ['pointerup','pointercancel','pointerleave'])row.addEventListener(ev,cancelPress);
   row.addEventListener('contextmenu',e=>{e.preventDefault();cancelPress();if(tab==='commands'&&row.isConnected&&!selectMode)enterSelection(cmd.id);});
   row.addEventListener('click',e=>{
    if(longFired){longFired=false;return;}
    if(selectMode){if(selected.has(cmd.id))selected.delete(cmd.id);else selected.add(cmd.id);renderCommands();}
    else if(!e.target.closest('button'))openPerm(cmd.id);
   });
   row.addEventListener('keydown',e=>{
    if(e.key==='Enter'||e.key===' '){
     e.preventDefault();
     if(selectMode){if(selected.has(cmd.id))selected.delete(cmd.id);else selected.add(cmd.id);renderCommands();}
     else openPerm(cmd.id);
    }
   });
   rows.append(row);
  }
  if(!visible.length){
   const empty=el('div',undefined,'lps-empty');
   empty.append(icon('terminal'),el('strong',t('emptyCommands')),el('small',t('emptyCommandsHint')));
   rows.append(empty);
  }
  $('count').textContent=selectMode?`${t('selectedFmt')} ${selected.size} / ${all.length}`:`${t('countFmt')} ${visible.length} / ${all.length}`;
  $('hint').textContent=selectMode?t('hintSelect'):t('hintDefault');
  $('deleteSelected').textContent=`${t('deleteSelected')} (${selected.size})`;
  $('deleteSelected').disabled=!selected.size;
  const allVisSelected=visible.length>0&&visible.every(c=>selected.has(c.id));
  $('selectAll').textContent=allVisSelected?t('deselectAll'):t('selectAll');
 }

 function openPerm(id){
  permTarget=id;
  permChoice=id==='*'?'QUERY':(store.inspect(id)?.permission||'QUERY');
  $('permTitle').textContent=id==='*'?t('unify'):id;
  renderPermChoices();
  $('permDialog').showModal();
  relaySnapshot=null;relayPrior=null;relayReadEpoch++;
  const enrollment=$('relayEnrollment');
  enrollment.hidden=id==='*'||!client?.saveAuthority;
  if(!enrollment.hidden){
   const snap=store.inspect(id);relaySnapshot=snap;
   $('relayDefinition').textContent=JSON.stringify({id:snap.id,revision:snap.revision,permission:snap.permission,executable:snap.executable,execution_kind:snap.execution_kind,fixed_args:snap.fixed_args,arg_schema:snap.arg_schema,default_working_directory:snap.default_working_directory,allowed_working_directories:snap.allowed_working_directories,timeout_sec:snap.timeout_sec,non_idempotent:true},null,2);
   fillSelect($('relayDevice'),[['',t('relaySelect')]]);
   $('relayEnroll').disabled=true;
   void client.listDevices().then(rows=>{
    if(disposed||permTarget!==id||!$('permDialog').open)return;
    fillSelect($('relayDevice'),[['',t('relaySelect')],...rows.filter(d=>d.bound_at&&!d.revoked_at&&d.status!=='UNBOUND').map(d=>[d.device_id,d.name+' · '+d.device_id])]);
    $('relayEnroll').disabled=true;
   }).catch(e=>notice(t('operationError')+' · '+e.code));
  }
 }
 function renderPermChoices(){
  $('permChoices').replaceChildren(...['DENY','QUERY','AUTO'].map(mode=>{
   const b=btn(mode,()=>{permChoice=mode;renderPermChoices();},mode);
   b.append(el('small',t(mode)));
   b.setAttribute('aria-pressed',String(permChoice===mode));
   return b;
  }));
 }

 function renderLogs(){
  deletableLogIds=[];
  const q=$('logsearch').value.trim().toLowerCase();
  const f=$('filter').value;
  const box=$('logs');
  const opened=new Set([...box.querySelectorAll('details[open]')].map(d=>d.dataset.operation));
  box.replaceChildren();
  const events=readLogs().filter(e=>e.plugin_id==='lps'||e.attributes?.source_channel==='LPS');
  const seen=new Set();
  let shown=0;
  for(const e of events){
   if(seen.has(e.operation_id))continue;
   seen.add(e.operation_id);
   const status=e.status||'ERROR';
   const haystack=[e.attributes?.command,e.operation_id,e.task_id,e.attributes?.device_id,e.attributes?.session_id,e.attributes?.signature_id].join(' ').toLowerCase();
   if((f&&status!==f)||(q&&!haystack.includes(q)))continue;
   if(e.event_type==='LPS_TASK_END')deletableLogIds.push(...events.filter(x=>x.operation_id===e.operation_id).map(x=>x.event_id));
   const d=el('details',undefined,'wps-record');
   d.dataset.operation=e.operation_id;
   d.open=opened.has(e.operation_id);
   const s=el('summary');
   s.append(el('time',new Date(e.timestamp_utc).toLocaleTimeString(locales[lang]||'en')),el('code',e.attributes?.command||'—'),el('span',statusLabel(status)));
   d.append(s,el('pre',JSON.stringify({
    time:e.timestamp_utc,
    task_id:e.task_id||e.operation_id,
    operation_id:e.operation_id,
    device_id:e.attributes?.device_id||null,
    session_id:e.attributes?.session_id||null,
    signature_id:e.attributes?.signature_id||null,
    signature_digest:e.attributes?.signature_digest||null,
    command:e.attributes?.command||null,
    working_directory:e.attributes?.working_directory||null,
    status,
    exit_code:e.attributes?.exit_code??null,
    duration_ms:e.duration_ms??null,
    error_code:e.error_code??null,
    stdout:e.attributes?.stdout??null,
    stderr:e.attributes?.stderr??null,
   },null,2)));
   box.append(d);
   shown++;
  }
  $('deleteHistory').disabled=!removeLogs||!deletableLogIds.length;
  $('historyCount').textContent=`${t('countFmt')} ${shown} / ${seen.size}`;
  if(!shown)box.append(el('div',t('emptyLogs'),'lps-empty'));
 }

 function pairingErrorText(code){
  const map={
   LPS_PORT_MISMATCH:'errPortMismatch',
   LPS_PAIRING_EXPIRED:'errPairingExpired',
   LPS_PAIRING_ALREADY_USED:'errPairingUsed',
   LPS_PAIRING_INVALID:'errPairingInvalid',
   LPS_BLOCKED_PORT:'errBlockedPort',
   LPS_DEVICE_NOT_BOUND:'errNotBound',
  };
  const key=map[code];
  return key?`${t(key)} (${code})`:`${t('operationError')} · ${code||'ERROR'}`;
 }

 function renderDevices(){
  const box=$('deviceList');
  box.replaceChildren();
  if(deviceError){
   const empty=el('div',undefined,'lps-empty');
   empty.append(icon('device'),el('strong',t('deviceUnavailable')));
   box.append(empty);
   return;
  }
  const activeDevices=devices.filter(d=>!d.revoked&&d.status!=='UNBOUND');
  if(!activeDevices.length){
   const empty=el('div',undefined,'lps-empty');
   empty.append(icon('device'),el('strong',t('deviceEmpty')),el('small',t('deviceEmptyHint')));
   box.append(empty);
   return;
  }
  for(const d of activeDevices){
   const card=el('div',undefined,'lps-device-row');
   card.dataset.deviceId=d.device_id;
   card.dataset.status=d.status;
   const head=el('div',undefined,'lps-device-meta');
   const badge=el('span',deviceStatusLabel(d.status),'wps-settings-badge lps-device-badge');
   badge.dataset.status=d.status;
   head.append(el('strong',d.name),badge);
   const fullEnabled=fullAuthority?.device_ids?.includes(d.device_id);
   if(fullEnabled)head.append(el('span',t('lpsFullOn'),'wps-settings-badge'));
   const expTs=d.status==='PENDING_BIND'?(d.bind_expires_at||d.expires_at):d.expires_at;
   const expText=expTs?new Date(expTs).toLocaleString(locales[lang]||'en'):'—';
   const detailText=d.status==='PENDING_BIND'
    ?`${t('pendingHint')} · ${t('port')}: ${d.local_port} · ${t('expires')}: ${expText}`
    :`${t('port')}: ${d.local_port} · ${t('sessions')}: ${d.active_sessions}/${d.max_sessions} · ${t('expires')}: ${expText}`;
   const detail=el('small',detailText);
   const actions=el('div',undefined,'lps-device-row-actions');
   if(!d.revoked){
    if(d.status==='PENDING_BIND'){
     actions.append(btn(t('completeBind'),()=>{
      activePairing=d.pairing_id?{pairing_id:d.pairing_id}:null;
      $('pairPort').value=String(d.local_port||LPS_POLICY.defaultLocalPort);
      $('pairToken').value='';
      $('pairStatus').textContent=t('pendingHint');
      $('pairDialog').showModal();
     },undefined,'wps-setting-control lps-primary'));
    }else if(d.status==='ONLINE'){
     actions.append(btn(t('stop'),async()=>{try{await client.stopDevice({deviceId:d.device_id});await refreshDevices();}catch(e){notice(pairingErrorText(e.code));}},undefined,'wps-setting-control'));
    }else{
     actions.append(btn(t('reconnect'),async()=>{try{await client.reconnectDevice({deviceId:d.device_id,durationMinutes:LPS_POLICY.defaultDurationMinutes});await refreshDevices();}catch(e){notice(pairingErrorText(e.code));}},undefined,'wps-setting-control'));
    }
    if(d.bound&&d.status!=='UNBOUND'&&fullAuthority&&client?.setFullAuthority){
     const fullButton=btn(t(fullEnabled?'lpsFullOff':'lpsFullOn'),async event=>{
      if(!event?.isTrusted||fullPending)return;
      const snapshot=fullAuthority;
      if(!fullEnabled&&!window.confirm(t('lpsFullConfirm')+'\n'+d.name+' · '+d.device_id))return;
      fullPending=true;fullButton.disabled=true;
      try{
       const ids=new Set(snapshot.device_ids);if(fullEnabled)ids.delete(d.device_id);else ids.add(d.device_id);
       fullAuthority=await client.setFullAuthority({deviceIds:[...ids],expectedGeneration:snapshot.generation});
       notice(t('saved'));
      }catch(e){notice(pairingErrorText(e.code));}
      finally{fullPending=false;await refreshDevices();}
     },undefined,'wps-setting-control');
     fullButton.setAttribute('aria-pressed',String(!!fullEnabled));fullButton.disabled=fullPending;
     actions.append(fullButton);
    }
    actions.append(btn(t('unbind'),()=>{unbindTarget=d.device_id;$('unbindDialog').showModal();},undefined,'wps-setting-control lps-danger'));
   }
   card.append(head,detail,actions);
   box.append(card);
  }
 }

 async function refreshDevices(){
  if(!client){deviceError=true;renderDevices();return;}
  try{
   devices=await client.listDevices();
   fullAuthority=client.fullStatus?await client.fullStatus().catch(()=>null):null;
   deviceError=false;
  }catch{
   deviceError=true;
  }
  if(!disposed)renderDevices();
 }

 function renderTab(){
  for(const b of root.querySelectorAll('.wps-tabs button')){
   const active=b.dataset.tab===tab;
   b.setAttribute('aria-pressed',String(active));
   b.setAttribute('aria-selected',String(active));
  }
  for(const sec of root.querySelectorAll('section[data-tab]'))sec.hidden=sec.dataset.tab!==tab;
  if(tab==='commands')renderCommands();
  else if(tab==='logs')renderLogs();
  else if(tab==='settings')void refreshDevices();
 }

 function localize(){
  root.querySelectorAll('[data-word]').forEach(n=>{n.textContent=t(n.dataset.word);});
  $('relayDevice').setAttribute('aria-label',t('relaySelect'));
  root.querySelector('.wps-tabs').replaceChildren(...['commands','logs','settings'].map(k=>{
   const b=btn(t(k),()=>{if(tab!==k){cancelPendingPresses();selectMode=false;selected.clear();}tab=k;renderTab();notice('');},k);
   b.setAttribute('role','tab');
   b.dataset.tab=k;
   return b;
  }));
  const setTool=(id,k,glyph)=>{const b=$(id);b.replaceChildren(icon(glyph),el('span',t(k+'Short')));b.title=t(k);b.setAttribute('aria-label',t(k));};
  setTool('refresh','refresh','refresh');
  setTool('unify','unify','settings');
  setTool('download','download','download');
  $('refreshDevices').replaceChildren(icon('refresh'),el('span',t('refreshShort')));
  $('bindDevice').replaceChildren(icon('plus'),el('span',t('bindDevice')));
  $('downloadCmd').replaceChildren(icon('download'),el('span',t('downloadCmd')));
  $('submitPair').replaceChildren(icon('check'),el('span',t('submitPair')));
  $('copyurl').replaceChildren(icon('copy'));
  $('copyurl').title=t('copyUrl');
  $('copyurl').setAttribute('aria-label',t('copyUrl'));
  $('pairClose').replaceChildren(icon('close'));
  $('pairClose').setAttribute('aria-label',t('close'));
  $('deleteHistory').replaceChildren(icon('trash'));
  $('deleteHistory').title=t('deleteHistory');
  $('deleteHistory').setAttribute('aria-label',t('deleteHistory'));
  $('search').placeholder=t('search');$('search').setAttribute('aria-label',t('search'));
  $('logsearch').placeholder=t('logsearch');$('logsearch').setAttribute('aria-label',t('logsearch'));
  $('exitSelect').textContent=t('cancel');
  fillSelect($('state'),[['',t('all')],...['DENY','QUERY','AUTO'].map(k=>[k,t(k)])]);
  $('state').setAttribute('aria-label',t('all'));
  fillSelect($('filter'),[['',t('all')],...Object.keys(statusWords).map(k=>[k,statusLabel(k)])]);
  $('filter').setAttribute('aria-label',t('logStatus'));
  fillSelect($('duration'),[...LPS_POLICY.durationPresets.map(m=>[String(m),t('duration'+m)]),['custom',t('durationCustom')]]);
  $('duration').value='60';
  $('customDurationWrap').hidden=true;
  renderTab();
 }

 $('mcpurl').value=location.origin+'/mcp';
 $('copyurl').onclick=async()=>{
  try{await navigator.clipboard.writeText($('mcpurl').value);notice(t('copied'));}
  catch{notice(t('copyUrl'));}
 };
 $('search').oninput=renderCommands;
 $('state').onchange=renderCommands;
 $('refresh').onclick=()=>{renderCommands();notice(t('saved'));};
 $('unify').onclick=()=>openPerm('*');
 $('download').onclick=()=>{
  const blob=new Blob([exportLpsCommandCatalog(store.state().commands,locale())],{type:'application/json'});
  const url=URL.createObjectURL(blob),a=document.createElement('a');
  a.href=url;a.download='lps-commands.json';document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
 };
 $('exitSelect').onclick=exitSelection;
 $('selectAll').onclick=()=>{
  const visible=getVisibleCommands();
  const allSel=visible.length>0&&visible.every(c=>selected.has(c.id));
  for(const c of visible){if(allSel)selected.delete(c.id);else selected.add(c.id);}
  renderCommands();
 };
 $('deleteSelected').onclick=()=>{
  if(!selected.size)return;
  $('deleteMsg').textContent=`${t('selectedFmt')}: ${selected.size}`;
  $('deleteDialog').showModal();
 };
 $('deleteCancel').onclick=()=>$('deleteDialog').close();
 $('deleteConfirm').onclick=async()=>{
  const ids=[...selected],revision=store.state().revision;
  $('deleteConfirm').disabled=true;
  try{if(client?.revokeAuthorities)await client.revokeAuthorities({commandIds:ids});store.bulkDelete(ids,{expectedRevision:revision});$('deleteDialog').close();exitSelection();notice(t('saved'));}
  catch(e){$('deleteDialog').close();notice(t('operationError')+' · '+(e.code||'ERROR'));}
  finally{$('deleteConfirm').disabled=false;}
 };
 $('permClose').onclick=()=>$('permDialog').close();
 $('permSave').onclick=async()=>{
  const target=permTarget,choice=permChoice,revision=store.state().revision;
  $('permSave').disabled=true;
  try{
   const ids=target==='*'?store.state().commands.map(c=>c.id):[target];
   if(client?.revokeAuthorities&&ids.length)await client.revokeAuthorities({commandIds:ids});
   if(target==='*')store.setAllPermissions(choice,revision);
   else store.setPermission(target,choice,revision);
   $('permDialog').close();renderCommands();notice(t('saved'));
  }catch(e){$('permDialog').close();notice(t('operationError')+' · '+(e.code||'ERROR'));}
  finally{$('permSave').disabled=false;}
 };
 $('relayDevice').onchange=async()=>{
  const deviceId=$('relayDevice').value,id=permTarget,epoch=++relayReadEpoch;
  relayPrior=null;$('relayEnroll').disabled=true;
  if(!deviceId||!relaySnapshot)return;
  try{
   const prior=await client.readAuthority({deviceId,commandId:id});
   if(epoch!==relayReadEpoch||!$('permDialog').open)return;
   relayPrior={deviceId,generation:prior?.generation??null};
   $('relayEnroll').disabled=false;
  }catch(e){notice(t('operationError')+' · '+(e.code||'ERROR'));}
 };
 $('relayEnroll').onclick=async()=>{
  const id=permTarget,deviceId=$('relayDevice').value,snap=relaySnapshot,prior=relayPrior;
  if(!deviceId||!snap||snap.id!==id||prior?.deviceId!==deviceId||!client?.saveAuthority)return;
  if(permChoice!==snap.permission){notice(t('relaySaveFirst'));return;}
  $('relayEnroll').disabled=true;$('permSave').disabled=true;
  try{
   const latest=store.inspect(id);
   if(!latest||JSON.stringify(latest)!==JSON.stringify(snap))throw Object.assign(Error('POLICY_CHANGED'),{code:'POLICY_CHANGED'});
   await client.saveAuthority({deviceId,definition:{...snap,source_command:snap.inherited_from||null},commandRevision:snap.revision,permission:snap.permission,expectedGeneration:prior.generation});
   const final=store.inspect(id);
   if(!final||JSON.stringify(final)!==JSON.stringify(snap)){
    await client.revokeAuthorities({commandIds:[id]});throw Object.assign(Error('POLICY_CHANGED'),{code:'POLICY_CHANGED'});
   }
   $('permDialog').close();notice(t('saved'));
  }catch(e){notice(t('operationError')+' · '+(e.code||'ERROR'));}
  finally{relayPrior=null;$('relayEnroll').disabled=true;$('permSave').disabled=false;}
 };


 $('logsearch').oninput=renderLogs;
 $('filter').onchange=renderLogs;
 let logDeleteSnap=[];
 $('deleteHistory').onclick=()=>{renderLogs();logDeleteSnap=[...new Set(deletableLogIds)];if(logDeleteSnap.length)$('deleteHistoryDialog').showModal();};
 $('deleteHistoryCancel').onclick=()=>$('deleteHistoryDialog').close();
 $('deleteHistoryConfirm').onclick=()=>{
  const ids=logDeleteSnap;logDeleteSnap=[];$('deleteHistoryDialog').close();
  if(ids.length&&removeLogs&&!removeLogs(ids))notice(t('operationError'));
  renderLogs();
 };

 $('refreshDevices').onclick=()=>void refreshDevices();
 $('bindDevice').onclick=()=>{$('pairStatus').textContent='';$('pairToken').value='';$('pairDialog').showModal();};
 $('pairClose').onclick=()=>{$('pairToken').value='';$('pairDialog').close();};
 $('duration').onchange=()=>{$('customDurationWrap').hidden=$('duration').value!=='custom';};
 const selectedDuration=()=>{
  const raw=$('duration').value==='custom'?$('customDuration').value:$('duration').value;
  return validateDurationMinutes(raw);
 };
 $('downloadCmd').onclick=async()=>{
  try{
   const mins=selectedDuration();
   const port=validateLocalPort($('pairPort').value||LPS_POLICY.defaultLocalPort);
   if(!client)throw Object.assign(Error('LPS_UNAVAILABLE'),{code:'LPS_UNAVAILABLE'});
   const [pairing,manifest]=await Promise.all([
    client.startPairing({durationMinutes:mins,localPort:port}),
    client.runtimeManifest(),
   ]);
   activePairing=pairing;
   const cmd=generateLpsSetupCmd({
    origin:location.origin,
    durationMinutes:mins,
    pairingId:pairing.pairing_id,
    bootstrapToken:pairing.bootstrap_token,
    localPort:port,
    runtimeSha256:manifest.sha256,
    locale:locale(),
   });
   const blob=new Blob([cmd],{type:'application/octet-stream'});
   const url=URL.createObjectURL(blob),a=document.createElement('a');
   const hostNode=$('pairDialog').open?$('pairDialog'):document.body;
   a.href=url;a.download=launcherFilename(mins);hostNode.append(a);a.click();a.remove();
   setTimeout(()=>URL.revokeObjectURL(url),1000);
   // Never mark as bound here; wait for runtime registration + manual Port/Token confirmation.
   $('pairPort').value=String(port);
   $('pairStatus').textContent=`${t('cmdDownloaded')} (${mins} min)`;
   void refreshDevices();
  }catch(e){
   $('pairStatus').textContent=pairingErrorText(e.code);
  }
 };
 $('submitPair').onclick=async()=>{
  const tok=$('pairToken').value.trim();
  $('pairToken').value='';
  try{
   if(!client)throw Object.assign(Error('LPS_UNAVAILABLE'),{code:'LPS_UNAVAILABLE'});
   const port=validateLocalPort($('pairPort').value||LPS_POLICY.defaultLocalPort);
   const bound=await client.completePairing({pairingId:activePairing?.pairing_id,pairingToken:tok,localPort:port});
   activePairing=null;
   $('pairDialog').close();
   notice(`${t('pairSuccess')} · ${deviceStatusLabel(bound?.status||'OFFLINE')}`);
   await refreshDevices();
  }catch(e){
   $('pairStatus').textContent=pairingErrorText(e.code);
  }
 };
 $('unbindCancel').onclick=()=>{unbindTarget=null;$('unbindDialog').close();};
 $('unbindConfirmBtn').onclick=async()=>{
  const id=unbindTarget;unbindTarget=null;$('unbindDialog').close();
  if(!id||!client)return;
  try{await client.unbindDevice({deviceId:id});await refreshDevices();notice(t('saved'));}
  catch(e){notice(pairingErrorText(e.code));}
 };

 const onKey=e=>{if(e.key==='Escape'&&selectMode)exitSelection();};
 root.addEventListener('keydown',onKey);

 localize();
 return Object.freeze({
  setLanguage(i){lang=i;localize();},
  refresh(){if(tab==='commands')renderCommands();else if(tab==='logs')renderLogs();else if(tab==='settings')void refreshDevices();},
  refreshCommands(){if(tab==='commands')renderCommands();},
  refreshLogs(){if(tab==='logs')renderLogs();},
  dispose(){disposed=true;cancelPendingPresses();root.removeEventListener('keydown',onKey);root.remove();},
 });
}
