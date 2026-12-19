import {UI_COMMANDS,ARTIFACT_ROOTS,commandDescription,lineage,usage,exportCommandCatalog} from '../command-core/registry.mjs';
const logStatuses={"SUCCESS":["成功","Succeeded","Réussi","成功","Correcto","सफल"],"DENIED":["已拒絕","Denied","Refusé","拒否","Denegado","अस्वीकृत"],"ERROR":["錯誤","Error","Erreur","エラー","Error","त्रुटि"],"CANCELLED":["已取消","Canceled","Annulé","キャンセル","Cancelado","रद्द"],"UNKNOWN_OUTCOME":["結果未知","Unknown outcome","Résultat inconnu","結果不明","Resultado desconocido","अज्ञात परिणाम"],"STARTED / UNKNOWN":["已開始・結果未知","Started · outcome unknown","Démarré · résultat inconnu","開始済み・結果不明","Iniciado · resultado desconocido","शुरू · परिणाम अज्ञात"]};
const words={
 artifactGrant:['Artifact 房間授權','Artifact room access','Accès Artifact à une conversation','Artifact ルームのアクセス','Acceso de Artifact a una sala','Artifact कक्ष की पहुँच'],
 artifactAllow:['建立短期授權','Issue temporary grant','Créer un accès temporaire','一時アクセスを発行','Crear permiso temporal','अस्थायी अनुमति जारी करें'],
 artifactSession:['連線 Agent','Connected agent','Agent connecté','接続済みエージェント','Agente conectado','कनेक्टेड एजेंट'],
 artifactChooseAgent:['選擇連線 Agent','Select a connected agent','Choisir un agent connecté','接続済みエージェントを選択','Elige un agente conectado','कनेक्टेड एजेंट चुनें'],
 artifactGrantEmpty:['沒有有效的 Artifact 房間授權。','No active Artifact room grants.','Aucun accès Artifact actif.','有効な Artifact のルームアクセスはありません。','No hay permisos activos de Artifact.','कोई सक्रिय Artifact कक्ष अनुमति नहीं है।'],
 artifactGrantScope:['僅限目前分頁的指定聊天室；切換聊天室或關閉分頁即失效。','Only for the selected room in this tab. Switching rooms or closing the tab ends access.','Limité à cette conversation et à cet onglet. Changer de conversation ou fermer l’onglet coupe l’accès.','このタブの指定ルームのみ。ルームの切替やタブを閉じると失効します。','Solo para la sala seleccionada en esta pestaña. Cambiar de sala o cerrar la pestaña anula el acceso.','केवल इस टैब के चुने गए कक्ष के लिए। कक्ष बदलने या टैब बंद करने पर पहुँच समाप्त हो जाती है।'],
 artifactGrantConsent:['授權選定 Agent 透過 artifact_cli 讀取、建立、修改、匯出或刪除此聊天室的 Artifact 文件。命令權限仍有效；此授權不是 OAuth 權杖，也不允許存取本機掛載。','Allow the selected agent to read, create, change, export, or delete Artifact documents in this room through artifact_cli. Command permissions still apply. This is not an OAuth token and does not allow access to mounted files.','Autorise cet agent à lire, créer, modifier, exporter ou supprimer les documents Artifact de cette conversation via artifact_cli. Les permissions de commande restent actives. Ce n’est pas un jeton OAuth et aucun fichier monté n’est accessible.','選択したエージェントが artifact_cli で、このルームの Artifact 文書を読み取り、作成、変更、出力、削除できます。コマンド権限は引き続き適用されます。OAuth トークンではなく、マウントファイルにアクセスできません。','Permite que el agente lea, cree, cambie, exporte o elimine documentos Artifact de esta sala con artifact_cli. Se aplican los permisos de comando. No es un token OAuth ni da acceso a archivos montados.','चुना एजेंट artifact_cli से इस कक्ष के Artifact दस्तावेज़ पढ़, बना, बदल, निर्यात या हटा सकता है। कमांड अनुमतियाँ लागू रहती हैं। यह OAuth टोकन नहीं है और माउंट की गई फ़ाइलों तक पहुँच नहीं देता।'],
 artifactGrantPass:['只將這組憑證作為 artifact_cli 的 grant 參數傳給選定 Agent。關閉後不再顯示。','Share this only with the selected agent as the grant argument to artifact_cli. It will not be shown again after closing.','Transmettez ce code uniquement à l’agent sélectionné dans le paramètre grant de artifact_cli. Il ne sera plus affiché une fois fermé.','選択したエージェントの artifact_cli の grant 引数にだけこのコードを渡してください。閉じると再表示されません。','Comparte este código solo con el agente elegido como parámetro grant de artifact_cli. No volverá a mostrarse al cerrar.','यह कोड केवल चुने एजेंट को artifact_cli के grant पैरामीटर के रूप में दें। बंद करने के बाद यह फिर नहीं दिखेगा।'],
 artifactGrantSecret:['房間授權憑證','Room grant secret','Code d’accès à la conversation','ルームアクセスコード','Código de acceso a la sala','कक्ष अनुमति कोड'],
 artifactGrantCopy:['複製授權憑證','Copy grant','Copier le code','アクセスコードをコピー','Copiar código','अनुमति कोड कॉपी करें'],
 artifactGrantCopied:['已複製。','Copied.','Copié.','コピーしました。','Copiado.','कॉपी किया गया।'],
 artifactGrantCopyFailed:['無法複製。可顯示憑證後手動複製。','Could not copy. Reveal the grant to copy it manually.','Copie impossible. Affichez le code pour le copier manuellement.','コピーできません。コードを表示して手動でコピーしてください。','No se pudo copiar. Muestra el código para copiarlo manualmente.','कॉपी नहीं हो सका। कोड दिखाकर स्वयं कॉपी करें।'],
 artifactGrantShow:['顯示','Reveal','Afficher','表示','Mostrar','दिखाएँ'],
 artifactGrantHide:['隱藏','Hide','Masquer','非表示','Ocultar','छिपाएँ'],
 artifactGrantExpires:['有效期限','Expires','Expiration','有効期限','Caduca','समाप्ति'],
 artifactGrantSeconds:['最長 {n} 秒','Up to {n} seconds','Jusqu’à {n} secondes','最大 {n} 秒','Hasta {n} segundos','अधिकतम {n} सेकंड'],
 artifactGrantRevoke:['撤銷授權','Revoke grant','Révoquer l’accès','アクセスを取り消す','Revocar permiso','अनुमति रद्द करें'],
 artifactGrantRevokeHelp:['選定 Agent 將失去這項 Artifact 房間授權，不影響 WPS 或其他房間。','The selected agent loses this Artifact room access. WPS and other rooms are unaffected.','L’agent perd cet accès Artifact. WPS et les autres conversations ne sont pas affectés.','選択したエージェントのこの Artifact アクセスを取り消します。WPS や他のルームには影響しません。','El agente pierde este acceso de Artifact. No afecta a WPS ni a otras salas.','चुने एजेंट की इस Artifact कक्ष तक पहुँच हटेगी। WPS या अन्य कक्ष प्रभावित नहीं होंगे।'],
 artifactGrantChanged:['目前聊天室或 Agent 已變更，請重新確認。','The active room or agent changed. Confirm again.','La conversation ou l’agent actif a changé. Confirmez de nouveau.','ルームまたはエージェントが変更されました。再確認してください。','La sala o el agente activo ha cambiado. Confirma de nuevo.','सक्रिय कक्ष या एजेंट बदल गया है। फिर पुष्टि करें।'],
 artifactGrantIssueFailed:['無法建立房間授權。','Could not issue room access.','Impossible de créer cet accès.','ルームアクセスを発行できませんでした。','No se pudo crear el acceso a la sala.','कक्ष की अनुमति जारी नहीं हो सकी।'],
 artifactGrantRevokeFailed:['無法撤銷房間授權。','Could not revoke room access.','Impossible de révoquer cet accès.','ルームアクセスを取り消せませんでした。','No se pudo revocar el acceso a la sala.','कक्ष की अनुमति रद्द नहीं हो सकी।'],
 artifactContent:['Markdown 內容（另行傳送，不放進命令）','Markdown content (sent separately from the command)','Contenu Markdown (envoyé hors commande)','Markdown の内容（コマンドとは別送）','Contenido Markdown (enviado aparte del comando)','Markdown सामग्री (कमांड से अलग भेजी जाती है)'],
 artifactOpenChat:['請先開啟要操作的聊天室，再回到網頁命令功能。','Open the target chat room before returning to Web commands.','Ouvrez la conversation cible avant de revenir aux commandes web.','対象のチャットルームを開いてから Web コマンドに戻ってください。','Abre la sala de chat antes de volver a los comandos web.','वेब कमांड पर लौटने से पहले लक्षित चैट कक्ष खोलें।'],
 artifactRoom:['聊天室','Chat room','Conversation','チャットルーム','Sala de chat','चैट कक्ष'],
 artifactId:['文件 ID','Artifact ID','ID du document','文書 ID','ID de documento','दस्तावेज़ ID'],
 deviceAgents:['當前裝置已綁定 Agent 列表','Agents linked to this device','Agents liés à cet appareil','この端末の連携 Agent','Agentes de este dispositivo','इस डिवाइस से जुड़े एजेंट'],
 deviceRevoke:['撤銷該裝置所有 Agent','Revoke all device agents','Révoquer tous les agents','端末の全 Agent を解除','Revocar agentes del dispositivo','डिवाइस के सभी एजेंट रद्द करें'],
 accountReset:['恢復帳號初始狀態','Reset account WPS','Réinitialiser le compte WPS','アカウントの WPS を初期化','Restablecer cuenta WPS','खाते का WPS रीसेट करें'],
 noAgents:['當前裝置尚未綁定 Agent','No linked agents','Aucun agent lié','連携 Agent なし','Sin agentes vinculados','कोई एजेंट जुड़ा नहीं है'],
 online:['在線','Online','En ligne','オンライン','En línea','ऑनलाइन'],
 offline:['離線','Offline','Hors ligne','オフライン','Sin conexión','ऑफ़लाइन'],
 confirm:['確認','Confirm','Confirmer','確認','Confirmar','पुष्टि करें'],
 revokeOneHelp:['僅撤銷此 Agent 的授權。正在執行或等待授權的任務不會被強制中斷。','Revoke only this agent. Claimed tasks block revocation.','Révoquer cet agent uniquement. Les tâches prises bloquent la révocation.','この Agent のみ解除します。取得済みタスクがある場合は解除できません。','Revocar solo este agente. Las tareas asignadas impiden revocar.','केवल इस एजेंट को रद्द करें। लिए गए कार्य रद्द करने से रोकते हैं।'],
 revokeDeviceHelp:['撤銷當前裝置全部 Agent，不影響其他裝置。正在執行的任務會阻止撤銷。','Revoke all agents on this device only. Claimed tasks block revocation.','Révoquer les agents de cet appareil uniquement. Les tâches prises bloquent la révocation.','この端末の全 Agent を解除します。取得済みタスクがある場合は解除できません。','Revocar agentes solo de este dispositivo. Las tareas asignadas impiden revocar.','केवल इस डिवाइस के एजेंट रद्द करें। लिए गए कार्य रद्द करने से रोकते हैं।'],
 resetAccountHelp:['撤銷帳號所有裝置的 Agent，恢復遠端及當前裝置 WPS 預設參數。不刪除帳號、檔案、掛載或 RWXD。正在執行的任務會阻止重置。','Revoke agents on all devices and reset remote and current-device WPS settings. Keeps account, files, mounts and RWXD. Claimed tasks block reset.','Révoquer tous les agents et rétablir les réglages WPS distants et locaux. Compte, fichiers, montages et RWXD conservés. Les tâches prises bloquent la réinitialisation.','全端末の Agent を解除し、遠隔と現在の端末の WPS 設定を初期化します。アカウント、ファイル、マウント、RWXD は保持します。取得済みタスクがある場合は不可。','Revocar todos los agentes y restablecer WPS remoto y local. Conserva cuenta, archivos, montajes y RWXD. Las tareas asignadas impiden restablecer.','सभी एजेंट रद्द करें और दूरस्थ व वर्तमान डिवाइस WPS सेटिंग रीसेट करें। खाता, फ़ाइलें, माउंट और RWXD सुरक्षित हैं। लिए गए कार्य रीसेट रोकते हैं।'],
 taskClaimed:['仍有已領取的任務，請等待完成後重試。','A task is already claimed. Wait for completion.','Une tâche est prise. Attendez sa fin.','取得済みタスクの終了を待ってください。','Hay una tarea asignada. Espera a que termine.','एक कार्य लिया जा चुका है। पूरा होने तक प्रतीक्षा करें।'],

 browserApproval:['瀏覽器讀寫授權','Browser read/write permission','Autorisation de lecture/écriture','ブラウザーの読み書き許可','Permiso de lectura/escritura','ब्राउज़र पढ़ने/लिखने की अनुमति'],
 browserGrant:['重新授權','Grant browser access','Autoriser l’accès','アクセスを許可','Conceder acceso','अनुमति दें'],
 executor:["執行器", "Executor", "Exécuteur", "実行エンジン", "Ejecutor", "निष्पादक"],
 encoding:["編碼", "Encoding", "Encodage", "エンコード", "Codificación", "एन्कोडिंग"],
 approvalData:["資料", "Data", "Données", "データ", "Datos", "डेटा"],
 agentSession:["代理工作階段", "Agent session", "Session de l’agent", "エージェントのセッション", "Sesión del agente", "एजेंट सत्र"],
 agentUnavailable:["暫時無法連線至代理服務。", "The agent service is unavailable.", "Le service agent est indisponible.", "エージェントサービスを利用できません。", "El servicio del agente no está disponible.", "एजेंट सेवा उपलब्ध नहीं है।"],
 mountUnavailable:["無法讀取已掛載的路徑。", "Mounted paths are unavailable.", "Les chemins montés ne sont pas accessibles.", "マウント先にアクセスできません。", "No se puede acceder a las rutas montadas.", "माउंट किए गए पथ उपलब्ध नहीं हैं।"],
 commitInProgress:["正在寫入，無法取消。", "The write is in progress and cannot be canceled.", "L’écriture est en cours et ne peut pas être annulée.", "書き込み中はキャンセルできません。", "No se puede cancelar mientras se escribe.", "लिखते समय रद्द नहीं किया जा सकता।"],
 operationError:["操作失敗。", "The operation failed.", "L’opération a échoué.", "操作に失敗しました。", "La operación falló.", "कार्रवाई विफल रही।"],
 writeGranted:["已取得瀏覽器寫入權限。", "Browser write access granted.", "Écriture autorisée par le navigateur.", "ブラウザーの書き込みを許可しました。", "El navegador autorizó la escritura.", "ब्राउज़र ने लिखने की अनुमति दी।"],
 writeNotGranted:["尚未取得瀏覽器寫入權限。", "Browser write access was not granted.", "Écriture non autorisée par le navigateur.", "ブラウザーの書き込みは許可されていません。", "El navegador no autorizó la escritura.", "ब्राउज़र ने लिखने की अनुमति नहीं दी।"],
 logStatus:["日誌狀態", "Log status", "État du journal", "ログの状態", "Estado del registro", "लॉग की स्थिति"],
 faq:["常見問題", "FAQ", "Questions fréquentes", "よくある質問", "Preguntas frecuentes", "सामान्य प्रश्न"],
 faqTasksUnit:["項任務", "tasks", "tâches", "タスク", "tareas", "कार्य"],
 faqDone:["完成", "Done", "Terminé", "完了", "Listo", "पूर्ण"],
 faqClose:["關閉", "Close", "Fermer", "閉じる", "Cerrar", "बंद करें"],
 faqEndpoint:["MCP URL 是什麼？", "What is the MCP URL?", "À quoi sert l’URL MCP ?", "MCP URL とは？", "¿Qué es la URL MCP?", "MCP URL क्या है?"],
 faqAuthentication:["自動驗證怎麼運作？", "How does automatic authentication work?", "Comment fonctionne l’authentification automatique ?", "自動認証はどう動きますか？", "¿Cómo funciona la autenticación automática?", "स्वचालित प्रमाणीकरण कैसे काम करता है?"],
 faqLifetimes:["Session 和任務期限有什麼不同？", "How do session and task lifetimes differ?", "Quelle différence entre les durées de session et de tâche ?", "セッションとタスクの期限の違いは？", "¿En qué se diferencian los plazos de sesión y tarea?", "सत्र और कार्य की अवधि में क्या अंतर है?"],
 faqDirectRange:["本地 Direct 可設為 1–64 MiB；恢復預設會填入 8 MiB。", "Local Direct accepts 1–64 MiB. Restore defaults sets it to 8 MiB.", "Direct local : de 1 à 64 MiB. La valeur rétablie par défaut est de 8 MiB.", "ローカル Direct の範囲は 1～64 MiB、初期値は 8 MiB です。", "Direct local admite de 1 a 64 MiB. Al restablecer, vuelve a 8 MiB.", "स्थानीय Direct की सीमा 1–64 MiB है। डिफ़ॉल्ट मान 8 MiB है।"],
 faqCapacity:["MCP 和 Direct 的容量限制是什麼？", "What are the MCP and Direct limits?", "Quelles sont les limites MCP et Direct ?", "MCP と Direct の容量制限は？", "¿Cuáles son los límites de MCP y Direct?", "MCP और Direct की क्षमता सीमाएँ क्या हैं?"],
 faqExecution:["能同時執行幾項任務？命令何時逾時？", "How many tasks can run, and when do commands time out?", "Combien de tâches peuvent s’exécuter et quand une commande expire-t-elle ?", "同時実行数とコマンドのタイムアウトは？", "¿Cuántas tareas se ejecutan a la vez y cuándo vence un comando?", "कितने कार्य साथ चल सकते हैं और कमांड कब समय सीमा पार करता है?"],
 faqConnection:["無法授權或連線怎麼辦？", "What should I check if authorization or connection fails?", "Que vérifier si l’autorisation ou la connexion échoue ?", "承認や接続ができないときは？", "¿Qué revisar si falla la autorización o la conexión?", "अनुमति या कनेक्शन विफल हो तो क्या जाँचें?"],
 faqConnectionHelp:["確認已登入、MCP URL 正確且網路可用。本地檔案仍需透過瀏覽器授權。", "Check sign-in, the MCP URL, and your network. Local files still require browser permission.", "Vérifiez la connexion au compte, l’URL MCP et le réseau. Les fichiers locaux nécessitent toujours l’autorisation du navigateur.", "ログイン、MCP URL、ネットワークを確認してください。ローカルファイルにはブラウザーの許可が必要です。", "Comprueba la sesión, la URL MCP y la red. Los archivos locales siguen requiriendo permiso del navegador.", "साइन-इन, MCP URL और नेटवर्क की जाँच करें। स्थानीय फ़ाइलों के लिए ब्राउज़र की अनुमति अब भी आवश्यक है।"],
 refreshShort:['刷新','Refresh','Actualiser','更新','Recargar','रीफ़्रेश'],
 unifyShort:['權限','Rights','Droits','権限','Permisos','अधिकार'],
 downloadShort:['下載','Download','Télécharger','取得','Descargar','डाउनलोड'],
 copyUrl:['複製','Copy','Copier','コピー','Copiar','कॉपी'],
 mcp:['MCP 設定','MCP settings','Réglages MCP','MCP 設定','Ajustes MCP','MCP सेटिंग्स'],
 autoAuth:['自動驗證','Automatic','Automatique','自動認証','Automática','स्वचालित'],
 authLabel:['驗證方式','Authorization','Autorisation','認証方式','Autorización','प्रमाणीकरण'],
 authHelp:['OAuth 自動授權：首次連接須同意；客戶端自動取得與更新憑證。','OAuth: consent once; the client obtains and refreshes credentials.','OAuth : consentement initial, jetons renouvelés automatiquement.','OAuth：初回承認後、クライアントがトークンを更新。','OAuth: consentimiento inicial y renovación automática.','OAuth: पहली बार सहमति, टोकन स्वतः नवीनीकृत।'],
 urlHelp:['唯一 MCP 入口，可複製完整網址。','MCP endpoint; copy its full URL.','Point MCP, URL complète copiable.','MCP 接続先。URL をコピー可能。','Punto MCP, URL copiable.','MCP पता, पूरा URL कॉपी करें।'],
 sessionMinutes:['Session 期限','Session TTL','Durée session','セッション期限','Duración sesión','सत्र अवधि'],
 sessionHelp:['新 Session 的有效期限；5–1440 分鐘。','New session lifetime: 5–1440 minutes.','Durée : 5–1440 minutes.','新規セッション：5–1440分。','Duración: 5–1440 minutos.','नया सत्र: 5–1440 मिनट।'],
 taskSeconds:['任務期限','Task TTL','Durée tâche','タスク期限','Duración tarea','कार्य अवधि'],
 taskHelp:['新任務有效期限；30–1800 秒，逾期不自動回滾文件。','New task lifetime: 30–1800 seconds; expiry does not roll back writes.','30–1800 s ; pas de restauration automatique.','30–1800秒。期限切れでも書込は復元しない。','30–1800 s; no revierte escrituras.','30–1800 सेकंड; लिखाई वापस नहीं होती।'],
 parallel:['並行上限','Parallel limit','Limite parallèle','同時実行上限','Límite paralelo','समांतर सीमा'],
 parallelHelp:['目前只允許一項執行中任務，避免同一文件操作互相干擾。','One active task; protects against overlapping file operations.','Une tâche active pour éviter les conflits.','同時に1件。ファイル操作の競合を防止。','Una tarea activa; evita conflictos.','एक सक्रिय कार्य, फ़ाइल टकराव रोकता है।'],
 jsonLimit:['MCP 傳輸上限','MCP JSON limit','Limite JSON MCP','MCP JSON 上限','Límite JSON MCP','MCP JSON सीमा'],
 jsonHelp:['單次 MCP 請求 JSON 上限：1–8 MiB，含編碼開銷。','Request JSON: 1–8 MiB including encoding.','JSON : 1–8 Mio, encodage inclus.','JSON 要求：1–8 MiB、符号化込み。','JSON: 1–8 MiB con codificación.','JSON अनुरोध: 1–8 MiB, एन्कोडिंग सहित।'],
 directShort:['Direct 容量','Direct limit','Limite Direct','Direct 上限','Límite Direct','Direct सीमा'],
 timeoutShort:['命令逾時','Command timeout','Délai commande','コマンド期限','Tiempo comando','कमांड समय'],
 timeoutHelp:['命令執行期限（1–300 秒），不計瀏覽器授權等待；遠端任務仍受有效期限限制。','Execution timeout (1–300 s), excluding browser permission wait; remote expiry still applies.','Délai d’exécution (1–300 s), hors attente d’autorisation du navigateur ; l’expiration distante reste applicable.','実行期限（1–300秒）。ブラウザーの許可待ちは除外しますが、リモートタスクの期限は有効です。','Tiempo de ejecución (1–300 s), sin contar la espera de permiso del navegador; se mantiene el vencimiento remoto.','निष्पादन समय सीमा (1–300 सेकंड); ब्राउज़र अनुमति की प्रतीक्षा अलग है, दूरस्थ कार्य की समाप्ति सीमा लागू रहती है।'],
 resetSettings:['恢復預設','Reset defaults','Valeurs par défaut','初期値','Restablecer','डिफ़ॉल्ट'],
 waiting:['尚未授權','Not authorized','Non autorisé','未承認','Sin autorización','अधिकृत नहीं'],

 issue:['建立 Agent Session','Create Agent Session','Créer une session Agent','Agent Session を作成','Crear sesión Agent','Agent सत्र बनाएँ'],
 revoke:['撤銷','Revoke','Révoquer','取り消す','Revocar','रद्द करें'],
 copy:['複製憑證','Copy token','Copier le jeton','トークンをコピー','Copiar token','टोकन कॉपी करें'],
 reserved:['尚未實作','Not implemented','Non implémenté','未実装','No implementado','अभी लागू नहीं'],
 tree:['命令樹','Command tree','Arbre des commandes','コマンドツリー','Árbol de comandos','कमांड ट्री'],
 logs:['執行紀錄','Execution history','Historique','実行履歴','Historial','निष्पादन इतिहास'],
 settings:['設定','Settings','Paramètres','設定','Ajustes','सेटिंग्स'],
 search:['搜尋命令或介紹','Search commands','Rechercher des commandes','コマンド検索','Buscar comandos','कमांड खोजें'],
 refresh:['重新整理','Refresh','Actualiser','更新','Actualizar','रीफ़्रेश'],
 unify:['統一權限設定','Set all permissions','Droits globaux','権限一括設定','Permisos globales','सभी अनुमतियाँ'],
 download:['下載CLI命令清單','Download CLI command list','Télécharger la liste CLI','CLI 一覧を取得','Descargar lista CLI','CLI सूची डाउनलोड'],
 all:['全部','All','Tous','すべて','Todos','सभी'],
 AUTO:['白名單','Allowlist','Liste blanche','許可リスト','Lista permitida','अनुमति सूची'],
 QUERY:['詢問','Ask','Demander','確認','Preguntar','पूछें'],
 DENY:['黑名單','Blocklist','Liste noire','拒否リスト','Lista bloqueada','अवरोध सूची'],
 save:['儲存','Save','Enregistrer','保存','Guardar','सहेजें'],
 cascade:['儲存並繼承','Save & inherit','Enregistrer et hériter','保存して継承','Guardar y heredar','सहेजें और विरासत दें'],
 limit:['Direct 單次資料上限（MiB）','Direct limit (MiB)','Limite Direct (MiB)','Direct 上限 (MiB)','Límite Direct (MiB)','Direct सीमा (MiB)'],
 timeout:['命令逾時（秒）','Timeout (seconds)','Délai (secondes)','タイムアウト (秒)','Tiempo límite (s)','समय सीमा (सेकंड)'],
 help:['Direct 命令？','Direct commands?','Commandes Direct ?','Direct コマンド？','¿Comandos Direct?','Direct कमांड?'],
 explain:['Direct：單次有界處理 KB～MB 級文件；超限拒絕。Streaming：未來獨立 Plugin，分段處理 MB～TB 級文件，目前不會自動切換。','Direct handles bounded KB–MB files in one request; oversize requests are rejected. Streaming (MB–TB) is a future plugin; no automatic fallback.','Direct traite les fichiers Ko–Mo en une requête bornée. Les fichiers trop grands sont refusés. Streaming (Mo–To) viendra plus tard, sans basculement automatique.','Direct は KB～MB のファイルを上限付きで処理します。超過時は拒否。MB～TB の Streaming は将来のプラグインで、自動切替はありません。','Direct procesa archivos KB–MB con límite. Rechaza excesos. Streaming (MB–TB) será un plugin futuro sin cambio automático.','Direct एक बार में सीमित KB–MB फ़ाइलें संसाधित करता है। सीमा से अधिक अनुरोध अस्वीकृत हैं। Streaming (MB–TB) भविष्य का प्लगइन है; स्वतः बदलाव नहीं।'],
 empty:['無執行紀錄','No execution records','Aucun historique','実行履歴なし','Sin registros','कोई रिकॉर्ड नहीं'],
 logsearch:['搜尋命令、任務 ID','Search command or task ID','Chercher commande ou ID','コマンド・ID 検索','Buscar comando o ID','कमांड या ID खोजें'],
 approval:['命令授權申請','Command authorization','Autorisation de commande','コマンド承認','Autorizar comando','कमांड अनुमति'],
 resourceApproval:['文件權限申請','Resource authorization','Autorisation de ressource','ファイル権限の確認','Autorizar recurso','संसाधन अनुमति'],
 source:['申請來源','Requester','Demandeur','要求元','Solicitante','अनुरोधकर्ता'],
 scope:['資源範圍','Resource scope','Ressource','対象リソース','Recurso','संसाधन'],
 reject:['拒絕','Reject','Refuser','拒否','Rechazar','अस्वीकार'],
 once:['僅本次','Once','Une fois','今回のみ','Solo esta vez','केवल एक बार'],
 always:['一律允許','Always allow','Toujours autoriser','常に許可','Permitir siempre','हमेशा अनुमति'],
 grant:['加入白名單','Add to allowlist','Liste blanche','許可リストに追加','Añadir a lista','अनुमति सूची में जोड़ें'],
 close:['關閉','Close','Fermer','閉じる','Cerrar','बंद करें'],
 cancel:['取消','Cancel','Annuler','取消','Cancelar','रद्द करें'],
 run:['執行','Run','Exécuter','実行','Ejecutar','चलाएँ'],
 cli:['CLI 命令','CLI command','Commande CLI','CLI コマンド','Comando CLI','CLI कमांड'],
 mounted:['掛載資源','Mounted resources','Ressources montées','マウント済み','Recursos montados','माउंट संसाधन'],
 native:['瀏覽器寫入授權','Browser write access','Accès en écriture','ブラウザー書込許可','Permiso de escritura','ब्राउज़र लेखन अनुमति'],
 choose:['選擇資源','Select resource','Choisir une ressource','リソースを選択','Elegir recurso','संसाधन चुनें'],
 saved:['已儲存','Saved','Enregistré','保存済み','Guardado','सहेजा गया'],
 scoped:['範圍白名單','Scoped grants','Autorisations ciblées','範囲付き許可','Permisos acotados','सीमित अनुमतियाँ'],
};
Object.assign(words,{deleteHistory:['刪除執行紀錄','Delete history','Supprimer l’historique','履歴を削除','Eliminar historial','इतिहास हटाएँ'],deleteHistoryConfirm:['刪除符合搜尋的已結束紀錄？','Delete matching finished records?','Supprimer les entrées terminées ?','一致する終了済み履歴を削除しますか？','¿Eliminar registros finalizados?','मिलते हुए पूर्ण रिकॉर्ड हटाएँ?']});
const icons={trash:'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13 M10 10v7 M14 10v7',faq:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M9 9a3 3 0 1 1 4 3l-1 2 M12 17h.01',close:'M6 6l12 12 M18 6L6 18',copy:'M8 8h12v12H8z M16 8V4H4v12h4',save:'M4 3h13l3 3v15H4z M8 3v7h8V3 M8 21v-7h8v7',revoke:'M6 12h12 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18',tree:'M3 4h6v6H3z M6 10v10h9 M6 14h9 M15 12h6v4h-6z M15 18h6v4h-6z',logs:'M5 3h14v18H5z M8 8h8 M8 12h8 M8 16h5',settings:'M3 6h18 M3 12h18 M3 18h18 M8 3v6 M16 9v6 M10 15v6',terminal:'M3 4h18v16H3z M7 8l4 4-4 4 M14 16h4',folder:'M3 6h7l2 3h9v11H3z',refresh:'M20 8a8 8 0 1 0 0 8 M20 3v5h-5',download:'M12 3v12m-5-5 5 5 5-5 M4 16v5h16v-5',AUTO:'M12 3l8 3v6c0 5-8 9-8 9s-8-4-8-9V6z M8 12l3 3 5-6',DENY:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M6 6l12 12',QUERY:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M9 9a3 3 0 1 1 4 3l-1 2 M12 17h.01'};
function icon(k){const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'),p=document.createElementNS(svg.namespaceURI,'path');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');p.setAttribute('d',icons[k]);svg.append(p);return svg;}
const el=(tag,txt,cls)=>{const x=document.createElement(tag);if(txt!==undefined)x.textContent=txt;if(cls)x.className=cls;return x;};
export function mountWpsPanel(host,{core,mounts,readLogs,removeLogs,agent,executeArtifact,artifactBindingContext,issueArtifactBinding,revokeArtifactBinding,listArtifactBindings,language=0}){
 let lang=language,tab='tree',draft,target,pending=null,disposed=false;
 const open=new Set(UI_COMMANDS.flatMap(c=>lineage(c.id).slice(0,-1))),details=new Set();
 const leaf=new Map(UI_COMMANDS.map(c=>[c.id,c])),branches=new Map(ARTIFACT_ROOTS.map(c=>[c.id,c]));
 const locale=()=>['zh','en','fr','ja','es','hi'][lang]||'en';
 const t=k=>words[k]?.[lang]||k;
 const statusName=k=>logStatuses[k]?.[lang]||k;
 const desc=c=>commandDescription(c,locale());
 const root=el('div',undefined,'wps-panel');host.append(root);
 root.innerHTML='<nav class="wps-tabs"></nav><section data-tab="tree"><div class="wps-bar"><input data-id="search" type="search"></div><div class="wps-four"><button data-id="refresh"></button><button data-id="unify"></button><button data-id="download"></button><select data-id="state"></select></div><div data-id="tree"></div><details class="wps-cli"><summary data-word="cli"></summary><form data-id="form"><label data-word="cli" class="wps-sr"></label><textarea data-id="input" rows="2" spellcheck="false" required placeholder="wps direct system status"></textarea><div class="wps-cli-payload" data-id="payloadRow" hidden><label for="wps-artifact-content" data-word="artifactContent"></label><textarea id="wps-artifact-content" data-id="payload" rows="4" spellcheck="false"></textarea></div><div class="wps-bar" data-id="mountControls"><select data-id="mounts"></select><button type="button" data-id="native" data-word="native"></button></div><div class="wps-actions"><button type="submit" data-id="run" data-word="run"></button><button type="button" data-id="cancel" data-word="cancel" hidden></button></div></form><pre data-id="output" role="status" hidden></pre></details></section><section data-tab="logs" hidden><div class="wps-bar"><input type="search" data-id="logsearch"><select data-id="filter"></select><button type="button" data-id="deleteHistory" class="wps-history-delete"></button></div><div data-id="logs"></div><dialog data-id="deleteHistoryDialog" class="wps-settings-faq"><h3 data-word="deleteHistory"></h3><p data-id="deleteHistoryMessage"></p><div class="wps-actions"><button type="button" data-id="deleteHistoryCancel" data-word="cancel" autofocus></button><button type="button" data-id="deleteHistoryConfirm" data-word="confirm"></button></div></dialog></section><section data-tab="settings" class="wps-settings-tab" hidden><form data-id="settings" class="wps-settings" aria-labelledby="wps-settings-title"><div class="wps-settings-head"><h3 id="wps-settings-title" data-word="mcp"></h3><div class="wps-settings-auth"><span data-word="authLabel" class="wps-sr"></span><span class="wps-settings-badge" data-word="autoAuth"></span><button type="button" class="wps-setting-control wps-setting-action" data-id="faqOpen" aria-haspopup="dialog" aria-controls="wps-faq-dialog"><span data-word="faq"></span></button></div></div><div class="wps-setting-field"><label for="wps-endpoint">MCP URL</label><div class="wps-setting-urlrow"><input type="text" id="wps-endpoint" data-id="mcpurl" class="wps-url" readonly spellcheck="false"><button type="button" class="wps-setting-control wps-setting-icon" data-id="copyurl"></button></div></div><div class="wps-settings-grid"><div class="wps-setting-field"><label for="wps-session"><span data-word="sessionMinutes"></span> <small>(min)</small></label><div class="wps-setting-entry"><input id="wps-session" data-id="session_minutes" type="number" min="5" max="1440" required></div></div><div class="wps-setting-field"><label for="wps-task"><span data-word="taskSeconds"></span> <small>(sec)</small></label><div class="wps-setting-entry"><input id="wps-task" data-id="task_seconds" type="number" min="30" max="1800" required></div></div><div class="wps-setting-field"><label for="wps-json"><span data-word="jsonLimit"></span> <small>(MiB)</small></label><div class="wps-setting-entry"><input id="wps-json" data-id="json_mib" type="number" min="1" max="8" required></div></div><div class="wps-setting-field"><label for="wps-direct"><span data-word="directShort"></span> <small>(MiB)</small></label><div class="wps-setting-entry"><input id="wps-direct" data-id="limit" type="number" min="1" max="64" required></div></div><div class="wps-setting-field"><label for="wps-timeout"><span data-word="timeoutShort"></span> <small>(sec)</small></label><div class="wps-setting-entry"><input id="wps-timeout" data-id="timeout" type="number" min="1" max="300" required></div></div><div class="wps-setting-field"><span id="wps-parallel-label"><span data-word="parallel"></span> <small>(<span data-word="faqTasksUnit"></span>)</small></span><div class="wps-setting-entry"><input type="text" value="1" readonly aria-labelledby="wps-parallel-label"></div></div></div><div class="wps-settings-actions"><button type="button" class="wps-setting-control wps-setting-action" data-id="resetSettings"><span data-word="resetSettings"></span></button><button type="submit" class="wps-setting-control wps-setting-action" data-id="saveSettings"><span data-word="save"></span></button></div></form><div class="wps-agent"><div class="wps-settings-status"><b data-word="deviceAgents"></b><small data-id="agentcount"></small></div><div class="wps-agent-list" data-id="agentlist"></div><p class="wps-sr" data-id="agentstatus" role="status"></p><div class="wps-settings-actions"><button type="button" class="wps-setting-control wps-setting-action" data-id="revoke"><span data-word="deviceRevoke"></span></button><button type="button" class="wps-setting-control wps-setting-action" data-id="accountReset"><span data-word="accountReset"></span></button></div></div><div class="wps-artifact-bindings" data-id="artifactBindings" hidden><div class="wps-settings-status"><b data-word="artifactGrant"></b></div><p data-word="artifactGrantScope"></p><p data-id="artifactRoomNeeded" data-word="artifactOpenChat" hidden></p><div class="wps-setting-field"><label for="wps-artifact-session" data-word="artifactSession"></label><div class="wps-artifact-binding-controls"><select id="wps-artifact-session" data-id="artifactSession"></select><button type="button" class="wps-setting-control" data-id="artifactAsk" data-word="artifactAllow"></button></div></div><div class="wps-agent-list" data-id="artifactBindingList"></div><p data-id="artifactBindingStatus" role="status" hidden></p></div><dialog data-id="artifactConsent" class="wps-settings-faq" aria-labelledby="wps-artifact-consent-title"><h3 id="wps-artifact-consent-title" data-id="artifactConsentTitle"></h3><dl data-id="artifactConsentScope"></dl><p data-id="artifactConsentText"></p><div class="wps-settings-actions"><button type="button" class="wps-setting-control" data-id="artifactConsentCancel" data-word="cancel" autofocus></button><button type="button" class="wps-setting-control" data-id="artifactConsentConfirm" data-word="confirm"></button></div></dialog><dialog data-id="artifactSecret" class="wps-settings-faq" aria-labelledby="wps-artifact-secret-title"><h3 id="wps-artifact-secret-title" data-word="artifactGrantSecret"></h3><p data-word="artifactGrantPass"></p><p data-id="artifactSecretExpiry"></p><input type="password" data-id="artifactGrantValue" readonly autocomplete="off" spellcheck="false"><p data-id="artifactSecretStatus" role="status"></p><div class="wps-artifact-secret-actions"><button type="button" class="wps-setting-control" data-id="artifactReveal" data-word="artifactGrantShow" aria-pressed="false"></button><button type="button" class="wps-setting-control" data-id="artifactCopy" data-word="artifactGrantCopy"></button><button type="button" class="wps-setting-control" data-id="artifactDone" data-word="close" autofocus></button></div></dialog><dialog data-id="agentConfirm" class="wps-settings-faq" aria-labelledby="wps-agent-confirm-title"><h3 id="wps-agent-confirm-title" data-id="agentConfirmTitle"></h3><p data-id="agentConfirmHelp"></p><div class="wps-settings-actions"><button type="button" class="wps-setting-control" data-id="agentCancel" data-word="cancel" autofocus></button><button type="button" class="wps-setting-control" data-id="agentApply" data-word="confirm"></button></div></dialog><dialog id="wps-faq-dialog" class="wps-settings-faq" data-id="faqDialog" aria-labelledby="wps-faq-title"><div class="wps-faq-head"><h3 id="wps-faq-title" data-word="faq"></h3><button type="button" class="wps-setting-control wps-setting-icon" data-id="faqClose" autofocus></button></div><div class="wps-faq-list"><details><summary data-word="faqEndpoint"></summary><p data-word="urlHelp"></p></details><details><summary data-word="faqAuthentication"></summary><p data-word="authHelp"></p></details><details><summary data-word="faqLifetimes"></summary><p data-word="sessionHelp"></p><p data-word="taskHelp"></p></details><details><summary data-word="faqCapacity"></summary><p data-word="jsonHelp"></p><p data-word="faqDirectRange"></p><p data-word="explain"></p></details><details><summary data-word="faqExecution"></summary><p data-word="parallelHelp"></p><p data-word="timeoutHelp"></p></details><details><summary data-word="faqConnection"></summary><p data-word="faqConnectionHelp"></p></details></div><button type="button" class="wps-setting-control wps-faq-done" data-id="faqDone" data-word="faqDone"></button></dialog></section><p data-id="notice" role="status"></p><dialog data-id="editor"><div class="wps-bar"><code data-id="editpath"></code><button class="wps-close" data-id="close">×</button></div><div class="wps-choices" data-id="choices"></div><div class="wps-actions"><button data-id="cascade" data-word="cascade"></button><button data-id="save" data-word="save"></button></div></dialog><dialog data-id="auth"><div class="wps-bar"><b data-id="authTitle"></b><button class="wps-close" data-id="rejectX">×</button></div><code data-id="authcmd"></code><dl data-id="authinfo"></dl><div class="wps-actions"><button data-id="reject" data-word="reject"></button><button data-id="once" data-word="once"></button><button data-id="always"></button></div></dialog>';
 const $=id=>root.querySelector('[data-id="'+id+'"]');
 function btn(label,fn,glyph){const b=el('button');b.type='button';if(glyph)b.append(icon(glyph));b.append(document.createTextNode(label));b.onclick=fn;return b;}
 const locales=['zh-TW','en','fr','ja','es','hi'];
 const stateText={ARTIFACT_OPEN_CHAT_FIRST:'artifactOpenChat',AGENT_UNAVAILABLE:'agentUnavailable',MOUNT_LOST:'mountUnavailable',BROWSER_PERMISSION_REQUIRED:'writeNotGranted',COMMIT_IN_PROGRESS:'commitInProgress',TASK_ALREADY_CLAIMED:'taskClaimed',granted:'writeGranted',denied:'writeNotGranted',prompt:'writeNotGranted'};
 let noticeValue='',agentRows=[],agentError=true,agentTimer,agentLoading=false,agentRevision=0,managementBusy=false,confirmAction=null;
 function showNotice(){const code=noticeValue;const key=stateText[code];$('notice').textContent=!code?'':key?(t(key)+(/^[A-Z_]+$/.test(code)?' · '+code:'')):/^[A-Z][A-Z0-9_]*$|Error$/.test(code)?t('operationError')+' · '+code:Object.hasOwn(words,code)?t(code):code;}
 function notice(v){noticeValue=String(v??'');showNotice();}
 async function runSafe(fn){try{await fn();}catch(e){notice(e.code||'ERROR');}}
 function labelButton(id,k,glyph){const short=['refresh','unify','download'].includes(k);$(id).replaceChildren(icon(glyph),el('span',t(short?k+'Short':k)));if(short){$(id).title=t(k);$(id).setAttribute('aria-label',t(k));}}
 function select(id,values){const s=$(id),old=s.value;s.replaceChildren(...values.map(([v,txt])=>{const o=el('option',txt);o.value=v;return o;}));s.value=values.some(([v])=>v===old)?old:values[0][0];}
 function renderTree(){
  const state=core.state(),q=$('search').value.trim().toLocaleLowerCase(),filter=$('state').value;
  const matched=UI_COMMANDS.filter(c=>(!q||[c.id,desc(c),usage(c),...lineage(c.id).map(id=>branches.has(id)?desc(branches.get(id)):'')].join(' ').toLocaleLowerCase().includes(q))&&(!filter||core.effective(c.id,state)===filter));
  const list=$('tree'),hierarchy=new Map();list.replaceChildren();
  for(const command of matched){
   let parent='';
   for(const id of lineage(command.id)){
    if(!hierarchy.has(parent))hierarchy.set(parent,new Set());
    hierarchy.get(parent).add(id);parent=id;
   }
  }
  function row(id,level){
   const isLeaf=leaf.has(id),set=isLeaf?details:open;
   const expanded=set.has(id)||(!isLeaf&&Boolean(q||filter));
   const descriptor=leaf.get(id)||branches.get(id);
   const segment=id.split(' ').at(-1),label=id==='wps direct'?'Direct (d)':segment;
   const r=el('div',undefined,'wps-row');r.style.setProperty('--depth',level);r.dataset.command=id;
   const b=btn((level>=2?(expanded?'⌄ ':'› '):'')+label,()=>{set.has(id)?set.delete(id):set.add(id);renderTree();},level===0?'terminal':isLeaf?undefined:'folder');
   b.className='wps-name';b.setAttribute('aria-expanded',String(expanded));if(descriptor&&desc(descriptor)){const blurb=desc(descriptor);b.title=blurb;b.append(el('small',blurb));}
   const mode=core.effective(id,state),p=btn(mode,()=>edit(id));p.className='wps-mode';p.dataset.mode=mode;p.title=t(mode);
   const count=state.grants.filter(g=>g.command===id).length;if(count){p.title+=' · '+t('scoped')+': '+count;p.append(el('small',' · '+count));}
   r.append(b,p);list.append(r);
   if(expanded&&isLeaf)list.append(el('code',usage(descriptor),'wps-usage'));
   if(expanded&&!isLeaf){
    for(const child of hierarchy.get(id)||[])row(child,level+1);
    if(id==='wps'&&!q&&!filter)for(const [name,alias] of [['Stream','s'],['Collab','c']]){const r=el('div',undefined,'wps-row');r.style.setProperty('--depth',1);r.append(el('span',name+' ('+alias+')'),el('small',t('reserved')));list.append(r);}
   }
  }
  for(const id of hierarchy.get('')||[])row(id,0);
 }
 function edit(id){target=id;draft=core.effective(id);$('editpath').textContent=id;$('cascade').hidden=leaf.has(id);$('save').hidden=id==='wps';renderChoices();$('editor').showModal();}
 function renderChoices(){
  $('choices').replaceChildren(...['DENY','QUERY','AUTO'].map(mode=>{const b=btn(mode,()=>{draft=mode;renderChoices();},mode);b.append(el('small',t(mode)));b.setAttribute('aria-pressed',String(draft===mode));return b;}));
 }
 function save(cascade){runSafe(async()=>{await core.setRule(target,draft,cascade);$('editor').close();renderTree();notice('saved');});}
 let deletable=[];
 function renderLogs(){
  deletable=[];
  const q=$('logsearch').value.trim().toLowerCase(),f=$('filter').value,l=$('logs');
  const opened=new Set([...l.querySelectorAll('details[open]')].map(d=>d.dataset.operation));l.replaceChildren();
  const events=readLogs().filter(e=>['COMMAND_START','COMMAND_END','ARTIFACT_START','ARTIFACT_END'].includes(e.event_type));
  const seen=new Set();
  for(const e of events){
   if(seen.has(e.operation_id))continue;seen.add(e.operation_id);
   const artifact=e.event_type.startsWith('ARTIFACT_'),denied=['ARTIFACT_DENIED','COMMAND_DENIED','APPROVAL_DENIED','POLICY_CHANGED'];
   const status=e.status==='STARTED'?'STARTED / UNKNOWN':artifact&&denied.includes(e.error_code)?'DENIED':artifact&&['CANCELLED','ARTIFACT_CANCELLED'].includes(e.error_code)?'CANCELLED':e.status;
   if(f&&status!==f||q&&!([e.attributes?.command,e.operation_id,e.attributes?.artifact_id,e.task_id,e.attributes?.source_channel].join(' ')).toLowerCase().includes(q))continue;
   if(e.event_type==='COMMAND_END'||e.event_type==='ARTIFACT_END')deletable.push(...events.filter(x=>x.operation_id===e.operation_id).map(x=>x.event_id));
   const d=el('details',undefined,'wps-record'),s=el('summary');d.dataset.operation=e.operation_id;d.open=opened.has(e.operation_id);
   s.append(el('time',new Date(e.timestamp_utc).toLocaleTimeString(locales[lang]||'en')),el('code',e.attributes?.command||'—'),el('span',statusName(status)));s.lastElementChild.title=status;
   d.append(s,el('pre',JSON.stringify({time:e.timestamp_utc,task:e.task_id||e.operation_id,command_id:e.command_id,operation_id:e.operation_id,actor_id:e.actor_id,source_channel:e.attributes?.source_channel,artifact_id:e.attributes?.artifact_id,status,error:e.error_code,duration_ms:e.duration_ms,source:e.attributes?.source,location:e.attributes?.location||e.attributes?.source,bytes:e.attributes?.bytes,remote_task_id:e.attributes?.remote_task_id,queued_at:e.attributes?.queued_at,claimed_at:e.attributes?.claimed_at,queue_ms:e.attributes?.queue_ms,permission_wait_ms:e.attributes?.permission_wait_ms,execution_ms:e.attributes?.execution_ms,remote_expires_at:e.attributes?.remote_expires_at,browser_connection:e.attributes?.browser_connection},null,2)));l.append(d);
  }
  $('deleteHistory').disabled=!removeLogs||!deletable.length;
  if(!l.children.length)l.append(el('p',t('empty')));
 }
 function renderTab(){
  for(const b of root.querySelectorAll('.wps-tabs button'))b.setAttribute('aria-pressed',String(b.dataset.tab===tab));
  for(const p of root.querySelectorAll('section[data-tab]'))p.hidden=p.dataset.tab!==tab;
  if(tab==='logs')renderLogs();clearTimeout(agentTimer);if(tab==='settings'&&agent){refreshAgents();loadSettings();}else clearArtifactSecret();
 }
 async function reloadMounts(){
  try{const rows=await mounts.list();select('mounts',[['',t('choose')],...rows.map(r=>[r.id,r.name+' · '+r.id])]);}catch{notice('MOUNT_LOST');}
 }
 function localize(){
  root.querySelectorAll('[data-word]').forEach(x=>x.textContent=t(x.dataset.word));
  root.querySelector('.wps-tabs').replaceChildren(...['tree','logs','settings'].map(k=>{const b=btn(t(k),()=>{tab=k;renderTab();notice('');},k);b.dataset.tab=k;b.title=t(k);return b;}));
  for(const [id,k,glyph] of [['refresh','refresh','refresh'],['unify','unify','settings'],['download','download','download']])labelButton(id,k,glyph);
  for(const id of ['search','logsearch']){$(id).placeholder=t(id);$(id).setAttribute('aria-label',t(id));}
  for(const id of ['close','rejectX'])$(id).setAttribute('aria-label',t('close'));
  $('input').setAttribute('aria-label',t('cli'));$('mounts').setAttribute('aria-label',t('mounted'));
  $('faqClose').setAttribute('aria-label',t('faqClose'));$('copyurl').setAttribute('aria-label',t('copyUrl')+' · MCP URL');$('copyurl').title=t('copyUrl')+' · MCP URL';$('state').setAttribute('aria-label',t('all'));
  select('state',[['',t('all')],...['AUTO','QUERY','DENY'].map(k=>[k,t(k)])]);
  $('filter').setAttribute('aria-label',t('logStatus'));
  $('deleteHistory').replaceChildren(icon('trash'));$('deleteHistory').title=t('deleteHistory');$('deleteHistory').setAttribute('aria-label',t('deleteHistory'));
  select('filter',[['',t('all')],...Object.keys(logStatuses).map(k=>[k,statusName(k)])]);
  $('artifactGrantValue').setAttribute('aria-label',t('artifactGrantSecret'));renderTree();renderTab();reloadMounts();showAgent();showArtifactBindings();showNotice();
 }
 function authorization(detail){
  if(disposed||pending)return Promise.resolve('reject');
  $('authTitle').dataset.word=detail.kind==='browser'?'browserApproval':detail.kind==='resource'?'resourceApproval':'approval';$('authTitle').textContent=t($('authTitle').dataset.word);
  $('authcmd').textContent=detail.request.command;
  const args=detail.request.args,artifact=detail.kind==='artifact-command';
  const rows=artifact?[['source',detail.request.source],['artifactRoom',args.room],['artifactId',args.id||'—']]:
   [['source',detail.agentSession?'MCP · '+detail.agentSession:detail.actorId],['scope',[args.resource,args.path].filter(Boolean).join(' / ')||'—']];
  if(detail.operation)rows.push(['RWXD',detail.operation]);
  if(args.executor)rows.push(['executor',args.executor]);
  if(args.encoding)rows.push(['encoding',args.encoding]);
  if(args.data!==undefined)rows.push(['approvalData',args.data.length>4096?args.data.slice(0,4096)+'… ('+args.data.length+')':args.data]);
  $('authinfo').replaceChildren(...rows.flatMap(([k,v])=>{const label=el('dt',t(k));label.dataset.word=k;return [label,el('dd',v)];}));
  $('always').hidden=!artifact&&detail.kind!=='command';$('once').dataset.word=detail.kind==='browser'?'browserGrant':'once';$('once').textContent=t($('once').dataset.word);$('always').replaceChildren(el('span',t('always')),el('small',t('grant')));
  return new Promise(resolve=>{const timer=setTimeout(()=>finish('reject'),Math.max(0,detail.deadlineMs));pending={resolve,timer,requestPermission:detail.requestPermission};$('auth').showModal();});
 }
 function finish(choice){if(!pending)return;const p=pending;pending=null;clearTimeout(p.timer);$('auth').close();p.resolve(choice);}
 $('reject').onclick=$('rejectX').onclick=()=>finish('reject');$('once').onclick=async()=>{
  const p=pending;if(!p?.requestPermission){finish('once');return;}
  $('once').disabled=true;
  try{const result=await p.requestPermission();if(pending===p)finish(result==='granted'?'once':'reject');}
  catch{if(pending===p)finish('reject');}finally{$('once').disabled=false;}
 };$('always').onclick=()=>finish('always');$('auth').oncancel=e=>{e.preventDefault();finish('reject');};
 $('close').onclick=()=>$('editor').close();$('save').onclick=()=>save(false);$('cascade').onclick=()=>save(true);
 $('search').oninput=$('state').onchange=()=>runSafe(renderTree);
 $('refresh').onclick=()=>{open.clear();for(const c of UI_COMMANDS)for(const id of lineage(c.id).slice(0,-1))open.add(id);details.clear();$('search').value='';$('state').value='';runSafe(renderTree);};
 $('unify').onclick=()=>runSafe(()=>edit('wps'));
 $('download').onclick=()=>{const url=URL.createObjectURL(new Blob([exportCommandCatalog(locale())],{type:'text/markdown;charset=utf-8'}));const a=el('a');a.href=url;a.download='cluster-cli.md';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
 function showAgent(){
  $('agentstatus').textContent=agentError?t('agentUnavailable'):agentRows.length?t('agentSession'):t('waiting');
  $('agentcount').textContent=agentError?'—':String(agentRows.length);
  const list=$('agentlist');list.replaceChildren();
  $('revoke').disabled=agentError||managementBusy;
  $('accountReset').disabled=agentError||managementBusy;
  if(agentError||!agentRows.length){list.append(el('p',t(agentError?'agentUnavailable':'noAgents'),'wps-agent-empty'));return;}
  for(const row of agentRows){
   const entry=el('div',undefined,'wps-agent-row'),info=el('div',undefined,'wps-agent-identity');
   info.append(el('strong',row.name),el('small',row.id.slice(0,8)+'…'+row.id.slice(-4)));
   const state=el('span',t(row.online?'online':'offline'),'wps-agent-state');state.dataset.online=String(!!row.online);
   const revoke=btn(t('revoke'),()=>askManagement('one',row),'revoke');revoke.className='wps-setting-control';revoke.disabled=managementBusy;
   entry.append(info,state,revoke);list.append(entry);
  }
 }
 async function refreshAgents(){
  clearTimeout(agentTimer);if(disposed||tab!=='settings'||agentLoading||!agent)return;
  agentLoading=true;const revision=agentRevision;try{const rows=await agent.list();if(revision===agentRevision){agentRows=rows;agentError=false;}}catch{if(revision===agentRevision)agentError=true;}finally{agentLoading=false;if(!disposed){showAgent();showArtifactBindings();if(tab==='settings')agentTimer=setTimeout(refreshAgents,revision===agentRevision?15000:0);}}
 }
 function askManagement(kind,row){
  confirmAction={kind,row};
  $('agentConfirmTitle').textContent=kind==='one'?t('revoke')+' '+row.name:t(kind==='device'?'deviceRevoke':'accountReset');
  $('agentConfirmHelp').textContent=t(kind==='one'?'revokeOneHelp':kind==='device'?'revokeDeviceHelp':'resetAccountHelp');
  $('agentConfirm').showModal();
 }
 $('agentCancel').onclick=()=>$('agentConfirm').close();
 $('agentApply').onclick=async()=>{
  if(managementBusy||!confirmAction)return;
  const {kind,row}=confirmAction;managementBusy=true;$('agentApply').disabled=true;$('agentCancel').disabled=true;showAgent();
  try{
   if(kind==='one')await agent.revokeOne(row.id);
   else if(kind==='device')await agent.revoke();
   else {await agent.resetAccount();await core.setSettings({limitMiB:8,timeoutSec:30});$('resetSettings').click();remoteReady=false;await loadSettings();}
   agentRevision++;agentRows=kind==='one'?agentRows.filter(x=>x.id!==row.id):[];agentError=false;
   $('agentConfirm').close();notice('saved');
  }catch(e){$('agentConfirm').close();notice(e.code||'ERROR');}
  finally{managementBusy=false;$('agentApply').disabled=false;$('agentCancel').disabled=false;showAgent();await refreshAgents();}
 };
 $('agentConfirm').oncancel=e=>{if(managementBusy)e.preventDefault();};
 const artifactBindingsEnabled=Boolean(agent&&artifactBindingContext&&issueArtifactBinding&&revokeArtifactBinding&&listArtifactBindings);
 let artifactBindingBusy=false,artifactConsent=null,artifactSecretTimer=0,artifactBindingStatus='',artifactSecretId=null;
 const dateLabel=value=>{const time=new Date(value);return Number.isFinite(+time)?time.toLocaleString(locales[lang]||'en'):'—';};
 const roomOf=value=>value?.roomId??value?.room_id??value?.room;
 function artifactContext(){
  if(!artifactBindingsEnabled)return null;
  try{const value=artifactBindingContext();return typeof roomOf(value)==='string'&&roomOf(value)?value:null;}catch{return null;}
 }
 function artifactMeta(){
  if(!artifactBindingsEnabled)return [];
  try{return listArtifactBindings().filter(item=>typeof item?.binding_id==='string'&&Date.parse(item.expires_at)>Date.now());}catch{return [];}
 }
 function usableArtifactAgents(){return agentError?[]:agentRows.filter(row=>typeof row.id==='string'&&typeof row.channel==='string'&&Date.parse(row.expires_at)>Date.now());}
 function consentScope(room,agentText,expiry){
  $('artifactConsentScope').replaceChildren(...[['artifactRoom',room],['artifactSession',agentText],['artifactGrantExpires',expiry]].flatMap(([key,value])=>[el('dt',t(key)),el('dd',value)]));
 }
 function showArtifactBindings(){
  if(!artifactBindingsEnabled)return;
  $('artifactBindings').hidden=false;
  const room=artifactContext(),rows=usableArtifactAgents();
  $('artifactRoomNeeded').hidden=!!room;
  select('artifactSession',[['',t('artifactChooseAgent')],...rows.map(row=>[row.id,row.name+' · '+row.id.slice(-8)])]);
  $('artifactAsk').disabled=artifactBindingBusy||!room||!$('artifactSession').value;
  const list=$('artifactBindingList'),items=artifactMeta();
  if(artifactSecretId&&!items.some(item=>item.binding_id===artifactSecretId))clearArtifactSecret();
  list.replaceChildren();
  if(!items.length)list.append(el('p',t('artifactGrantEmpty'),'wps-agent-empty'));
  for(const item of items){
   const row=el('div',undefined,'wps-artifact-binding-row'),info=el('div',undefined,'wps-agent-identity');
   const sessionId=item.session_id??item.sessionId;
   const name=agentRows.find(row=>row.id===sessionId)?.name||sessionId?.slice(-8)||'—';
   const title=item.title||item.room_title||(roomOf(item)===roomOf(room)?room?.title:null)||roomOf(item)||t('artifactRoom');
   info.append(el('strong',String(title)),el('small',name),el('small',t('artifactGrantExpires')+': '+dateLabel(item.expires_at)));
   const button=btn(t('artifactGrantRevoke'),()=>{
    artifactConsent={kind:'revoke',id:item.binding_id};
    $('artifactConsentTitle').textContent=t('artifactGrantRevoke');
    $('artifactConsentText').textContent=t('artifactGrantRevokeHelp');
    consentScope(String(title),name,dateLabel(item.expires_at));
    $('artifactConsent').showModal();
   },'revoke');
   button.className='wps-setting-control';button.disabled=artifactBindingBusy;
   row.append(info,button);list.append(row);
  }
  $('artifactBindingStatus').textContent=artifactBindingStatus?t(artifactBindingStatus):'';
  $('artifactBindingStatus').hidden=!artifactBindingStatus;
 }
 function clearArtifactSecret(){
  clearTimeout(artifactSecretTimer);artifactSecretId=null;$('artifactGrantValue').value='';$('artifactGrantValue').type='password';
  $('artifactReveal').dataset.word='artifactGrantShow';$('artifactReveal').textContent=t('artifactGrantShow');$('artifactReveal').setAttribute('aria-pressed','false');
  $('artifactSecretStatus').textContent='';$('artifactSecretExpiry').textContent='';
  if($('artifactSecret').open)$('artifactSecret').close();
 }
 $('artifactSession').onchange=showArtifactBindings;
 $('artifactAsk').onclick=()=>{
  if(artifactBindingBusy)return;
  const room=artifactContext(),row=usableArtifactAgents().find(row=>row.id===$('artifactSession').value);
  if(!room||!row)return;
  const limit=Number(room.ttlSeconds??room.ttl_seconds??room.maxTtlSeconds);
  if(!Number.isFinite(limit)||limit<=0){artifactBindingStatus='artifactGrantChanged';showArtifactBindings();return;}
  artifactConsent={kind:'issue',roomId:roomOf(room),sessionId:row.id,channel:row.channel};
  $('artifactConsentTitle').textContent=t('artifactAllow');
  $('artifactConsentText').textContent=t('artifactGrantConsent');
  consentScope(room.title||t('artifactRoom'),row.name+' · '+row.id.slice(-8),t('artifactGrantSeconds').replace('{n}',String(limit)));
  $('artifactConsent').showModal();
 };
 $('artifactConsent').onclose=()=>{if(!$('artifactConsent').open)artifactConsent=null;};
 $('artifactConsent').oncancel=e=>{if(artifactBindingBusy)e.preventDefault();};
 $('artifactConsentCancel').onclick=()=>$('artifactConsent').close();
 $('artifactConsentConfirm').onclick=async()=>{
  if(artifactBindingBusy||!artifactConsent)return;
  const request=artifactConsent;artifactBindingBusy=true;
  $('artifactConsentConfirm').disabled=$('artifactConsentCancel').disabled=true;
  artifactBindingStatus='';showArtifactBindings();
  try{
   if(request.kind==='revoke'){await revokeArtifactBinding(request.id);$('artifactConsent').close();return;}
   const row=usableArtifactAgents().find(row=>row.id===request.sessionId&&row.channel===request.channel);
   if(!row||roomOf(artifactContext())!==request.roomId){artifactBindingStatus='artifactGrantChanged';$('artifactConsent').close();return;}
   const grant=await issueArtifactBinding({sessionId:request.sessionId,channel:request.channel,roomId:request.roomId});
   $('artifactConsent').close();
   const expiry=Date.parse(grant?.expires_at);
   if(disposed||tab!=='settings'||roomOf(artifactContext())!==request.roomId||(roomOf(grant)&&roomOf(grant)!==request.roomId)||typeof grant?.binding_id!=='string'||typeof grant?.grant!=='string'||!grant.grant||!(expiry>Date.now())){
    if(typeof grant?.binding_id==='string')try{await revokeArtifactBinding(grant.binding_id);}catch{}
    artifactBindingStatus='artifactGrantChanged';return;
   }
   clearArtifactSecret();artifactSecretId=grant.binding_id;$('artifactGrantValue').value=grant.grant;
   $('artifactSecretExpiry').textContent=t('artifactGrantExpires')+': '+dateLabel(grant.expires_at);
   $('artifactSecret').showModal();artifactSecretTimer=setTimeout(clearArtifactSecret,Math.max(0,expiry-Date.now()));
  }catch{
   if($('artifactConsent').open)$('artifactConsent').close();
   artifactBindingStatus=request.kind==='issue'?'artifactGrantIssueFailed':'artifactGrantRevokeFailed';
  }finally{
   artifactBindingBusy=false;$('artifactConsentConfirm').disabled=$('artifactConsentCancel').disabled=false;
   if(!disposed)showArtifactBindings();
  }
 };
 $('artifactReveal').onclick=()=>{
  const field=$('artifactGrantValue'),pressed=field.type==='password';
  if(!field.value)return;
  field.type=pressed?'text':'password';$('artifactReveal').dataset.word=pressed?'artifactGrantHide':'artifactGrantShow';
  $('artifactReveal').textContent=t($('artifactReveal').dataset.word);$('artifactReveal').setAttribute('aria-pressed',String(pressed));
 };
 $('artifactCopy').onclick=async()=>{
  const value=$('artifactGrantValue').value;if(!$('artifactSecret').open||!value)return;
  try{await navigator.clipboard.writeText(value);if($('artifactSecret').open)$('artifactSecretStatus').textContent=t('artifactGrantCopied');}
  catch{if($('artifactSecret').open)$('artifactSecretStatus').textContent=t('artifactGrantCopyFailed');}
 };
 $('artifactDone').onclick=clearArtifactSecret;
 $('artifactSecret').oncancel=e=>{e.preventDefault();clearArtifactSecret();};
 $('artifactSecret').onclose=()=>{if(!$('artifactSecret').open)clearArtifactSecret();};
 const remoteKeys=['session_minutes','task_seconds','json_mib'];
 let remoteReady=false,remoteLoading=false;
 async function loadSettings(){if(remoteLoading||remoteReady)return;remoteLoading=true;try{const x=await agent.settings();for(const k of remoteKeys)$(k).value=x[k];remoteReady=true;$('saveSettings').disabled=false;}catch{remoteReady=false;$('saveSettings').disabled=true;notice('AGENT_UNAVAILABLE');}finally{remoteLoading=false;}}
 for(const [id,glyph] of [['copyurl','copy'],['faqOpen','faq'],['faqClose','close'],['resetSettings','refresh'],['saveSettings','save'],['revoke','revoke'],['accountReset','refresh']])$(id).prepend(icon(glyph));
 $('mcpurl').value=location.origin+'/mcp';$('mcpurl').title=$('mcpurl').value;
 $('copyurl').onclick=()=>runSafe(()=>navigator.clipboard.writeText($('mcpurl').value));
 $('faqOpen').onclick=()=>$('faqDialog').showModal();
 for(const id of ['faqClose','faqDone'])$(id).onclick=()=>$('faqDialog').close();
 $('revoke').onclick=()=>askManagement('device');$('accountReset').onclick=()=>askManagement('account');
 if(!agent)root.querySelector('.wps-agent').hidden=true;
 $('filter').onchange=$('logsearch').oninput=renderLogs;
 let deleteSnapshot=[];
 $('deleteHistory').onclick=()=>{renderLogs();deleteSnapshot=[...new Set(deletable)];if(deleteSnapshot.length){$('deleteHistoryMessage').textContent=t('deleteHistoryConfirm');$('deleteHistoryDialog').showModal();}};
 $('deleteHistoryCancel').onclick=()=>$('deleteHistoryDialog').close();
 $('deleteHistoryDialog').addEventListener('close',()=>{deleteSnapshot=[];});
 $('deleteHistoryConfirm').onclick=()=>{const ids=deleteSnapshot;$('deleteHistoryDialog').close();if(ids.length&&!removeLogs(ids))notice('ERROR');renderLogs();};
 const settings=core.state().settings;$('limit').value=settings.limitMiB;$('timeout').value=settings.timeoutSec;
 $('saveSettings').disabled=true;
 $('resetSettings').onclick=()=>{for(const [k,v] of Object.entries({session_minutes:60,task_seconds:360,json_mib:8,limit:8,timeout:30}))$(k).value=v;};
 $('settings').onsubmit=e=>{e.preventDefault();if(!remoteReady)return;runSafe(async()=>{await agent.setSettings(Object.fromEntries(remoteKeys.map(k=>[k,+$(k).value])));await core.setSettings({limitMiB:+$('limit').value,timeoutSec:+$('timeout').value});notice('saved');});};
 let artifactRun=null;
 const artifactInput=()=>/^\s*artifact(?:\s|$)/.test($('input').value);
 const payloadCommand=()=>leaf.get($('input').value.trim().split(/\s+/,3).join(' '))?.required?.includes('content-ref');
 function syncInput(){
  const artifact=artifactInput();
  $('payloadRow').hidden=!artifact||!payloadCommand();$('mountControls').hidden=artifact;
 }
 $('input').oninput=syncInput;
 $('cancel').onclick=()=>{if(artifactRun){artifactRun.abort();$('cancel').disabled=true;}else if(core.cancel()){$('cancel').disabled=true;}else notice('COMMIT_IN_PROGRESS');};
 $('form').onsubmit=async e=>{
  e.preventDefault();if($('run').disabled)return;
  $('run').disabled=true;$('cancel').hidden=false;$('cancel').disabled=false;$('output').hidden=true;
  try{
   let command=$('input').value;
   let result;
   if(artifactInput()){
    artifactRun=new AbortController();
    if(!executeArtifact)result={status:'ERROR',error:'ARTIFACT_UNAVAILABLE'};
    else {
     let content;
     if(!$('payloadRow').hidden){
      const ref=command.match(/(?:^|\s)--content-ref\s+(?:"(content_[a-zA-Z0-9_-]+)"|'(content_[a-zA-Z0-9_-]+)'|(content_[a-zA-Z0-9_-]+))(?=\s|$)/);
      if(!ref&&!/(?:^|\s)--content-ref(?:\s|$)/.test(command))command+=' --content-ref content_inline';
      content=ref?{ref:ref[1]||ref[2]||ref[3],text:$('payload').value}:$('payload').value;
     }
     result=await executeArtifact({command,content,signal:artifactRun.signal});
    }
    if(result?.status==='SUCCESS'){$('payload').value='';notice('');}
    else if(result?.error?.code==='ARTIFACT_OPEN_CHAT_FIRST')notice(result.error.code);
   }else result=await core.execute(command);
   $('output').textContent=JSON.stringify(result,null,2);$('output').hidden=false;renderTree();
  }catch(error){notice(error?.code||(artifactRun?.signal.aborted?'CANCELLED':'ERROR'));}
  finally{artifactRun=null;$('run').disabled=false;$('cancel').hidden=true;}
 };
 $('mounts').onchange=()=>{const id=$('mounts').value;if(id&&(!$('input').value||$('input').value==='wps system status'))$('input').value='wps fold list --resource '+JSON.stringify(id);};
 $('native').onclick=async()=>{try{if(!$('mounts').value)return;notice(await mounts.requestWrite($('mounts').value));}catch(e){notice(e.code||e.name||'ERROR');}};
 root.querySelector('.wps-cli').ontoggle=()=>{if(root.querySelector('.wps-cli').open)reloadMounts();};
 const policyChanged=e=>{if(e.key===core.policyStorageKey)runSafe(renderTree);};
 window.addEventListener('storage',policyChanged);
 syncInput();localize();
 return Object.freeze({authorization,refreshHistory(){if(tab==='logs')renderLogs();},setLanguage(i){lang=i;localize();},refresh(){reloadMounts();showArtifactBindings();if(tab==='logs')renderLogs();else if(tab==='tree')runSafe(renderTree);},dispose(){disposed=true;clearArtifactSecret();window.removeEventListener('storage',policyChanged);artifactRun?.abort();clearTimeout(agentTimer);finish('reject');root.remove();}});
}
