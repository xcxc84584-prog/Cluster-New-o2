import {getAllUiCommands,ARTIFACT_ROOTS,commandDescription,internalCommandLabel,chatOnlyLabel,pluginScopeLabel,lineage,usage,exportCommandCatalog} from '../command-core/registry.mjs';
const logStatuses={"SUCCESS":["成功","Succeeded","Réussi","成功","Correcto","सफल"],"DENIED":["已拒絕","Denied","Refusé","拒否","Denegado","अस्वीकृत"],"ERROR":["錯誤","Error","Erreur","エラー","Error","त्रुटि"],"CANCELLED":["已取消","Canceled","Annulé","キャンセル","Cancelado","रद्द"],"UNKNOWN_OUTCOME":["結果未知","Unknown outcome","Résultat inconnu","結果不明","Resultado desconocido","अज्ञात परिणाम"],"STARTED / UNKNOWN":["已開始・結果未知","Started · outcome unknown","Démarré · résultat inconnu","開始済み・結果不明","Iniciado · resultado desconocido","शुरू · परिणाम अज्ञात"]};
const words={
 lpsDevice:['執行裝置','Execution device','Appareil d’exécution','実行デバイス','Dispositivo de ejecución','निष्पादन डिवाइस'],
 lpsExecutable:['執行檔／命令','Executable / command','Exécutable / commande','実行ファイル／コマンド','Ejecutable / comando','निष्पादन योग्य / आदेश'],
 lpsArguments:['參數（依序）','Arguments (in order)','Arguments (dans l’ordre)','引数（順番）','Argumentos (en orden)','तर्क (क्रम में)'],
 lpsWorkdir:['工作目錄','Working directory','Répertoire de travail','作業ディレクトリ','Directorio de trabajo','कार्य निर्देशिका'],
 lpsTimeout:['逾時（秒）','Timeout (seconds)','Délai (secondes)','タイムアウト（秒）','Tiempo límite (segundos)','समय सीमा (सेकंड)'],
 lpsDefinition:['完整命令定義','Complete command definition','Définition complète','完全なコマンド定義','Definición completa','पूर्ण आदेश परिभाषा'],
 lpsPermission:['授權模式','Authorization mode','Mode d’autorisation','承認モード','Modo de autorización','अनुमति मोड'],
 lpsEnrollTitle:['LPS 裝置首次授權','First LPS device authorization','Première autorisation LPS','LPS デバイス初回承認','Primera autorización LPS','पहली LPS डिवाइस अनुमति'],
 lpsEnrollConfirm:['授權此裝置並執行','Authorize device and run','Autoriser et exécuter','デバイスを承認して実行','Autorizar y ejecutar','डिवाइस अधिकृत कर चलाएँ'],
 lpsEnrollNotice:['將下列完整命令定義與權限保存至帳號及指定執行裝置。AUTO 允許後續相同命令自動執行；QUERY 仍逐次詢問。','Save this complete command definition and permission for the account and the specified device. AUTO permits later matching calls; QUERY still asks each time.','Enregistrer la définition et la permission de cette commande pour le compte et cet appareil. AUTO permet les appels identiques suivants ; QUERY demande chaque fois.','コマンド定義と権限をアカウントおよび指定デバイスに保存します。AUTO は同じコマンドを自動実行し、QUERY は毎回確認します。','Guardar la definición y permiso del comando para esta cuenta y dispositivo. AUTO permite llamadas posteriores iguales; QUERY pregunta siempre.','इस आदेश की पूरी परिभाषा और अनुमति खाते व चुने डिवाइस में सहेजें। AUTO समान आगामी कॉल की अनुमति देता है; QUERY हर बार पूछता है。'],
 artifactVisionPage:['頁碼／修訂','Page / revision','Page / révision','ページ／リビジョン','Página / revisión','पृष्ठ / संशोधन'],
 artifactVisionConsent:['只將這一頁的影像傳給目前的 AI 模型，不傳整份 PDF。','Send only this page image to the current AI model, not the PDF.','Envoyer uniquement cette image au modèle IA, pas le PDF entier.','PDF 全体ではなく、このページ画像だけを現在の AI モデルに送信します。','Enviar solo la imagen de esta página al modelo de IA, no el PDF entero.','केवल इस पृष्ठ की छवि वर्तमान AI मॉडल को भेजें, पूरी PDF नहीं।'],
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
 extensionRoot:['擴充模組','Extensions','Extensions','拡張機能','Extensiones','एक्सटेंशन'],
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
 faqConnectionHelp:["確認已登入、MCP URL 正確且網路可用。本地檔案仍需透過瀏覽器授權。", "Check sign-in, the MCP URL, and your network. Local files still require browser permission.", "Vérifiez la connexion au compte, l’URL MCP et le réseau. Les fichiers locaux nécessitent toujours l’autorisation du navigateur.", "ログイン、MCP URL、ネットワークを確認してください。ローカルファイルにはブラウザーの許可が必要です。", "Comprueba la sesión, la URL MCP y la red. Los archivos locaux siguen requiriendo permiso del navegador.", "साइन-इन, MCP URL और नेटवर्क की जाँच करें। स्थानीय फ़ाइलों के लिए ब्राउज़र की अनुमति अब भी आवश्यक है।"],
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
// Approval is a trusted host surface. It can be opened while the command
// manager is unmounted and may serve both the CLI and background claim bridge.
export function createWpsApproval({document:doc,language=0}){
 let lang=language,pending=[],activeApproval=null,disposed=false;
 const t=k=>words[k]?.[lang]||k;
 const el=(tag,text)=>{const node=doc.createElement(tag);node.textContent=text;return node;};
 const overlay=doc.createElement('div');
 overlay.className='wps-panel wps-approval-host';
 overlay.innerHTML='<dialog data-id="auth" aria-labelledby="wps-approval-title"><div class="wps-bar"><b id="wps-approval-title" data-id="authTitle"></b><button class="wps-close" data-id="rejectX">×</button></div><code data-id="authcmd"></code><div class="wps-auth-scroll"><dl data-id="authinfo"></dl><p data-id="authnotice" hidden></p></div><div class="wps-actions"><button data-id="reject" data-word="reject" autofocus></button><button data-id="once" data-word="once"></button><button data-id="always"></button></div></dialog>';
 doc.body.append(overlay);
 const $=id=>overlay.querySelector('[data-id="'+id+'"]');
 const auth=$('auth');
 function setLanguage(i){
  lang=i;
  overlay.querySelectorAll('[data-word]').forEach(node=>{node.textContent=t(node.dataset.word);});
  $('rejectX').setAttribute('aria-label',t('close'));
  $('always').replaceChildren(el('span',t('always')),el('small',t('grant')));
 }
 function authorization(detail){
  if(disposed||pending.length>=16)return Promise.resolve('reject');
  return new Promise(resolve=>{
   const item={detail,resolve,timer:null};
   item.timer=setTimeout(()=>completeApproval(item,'reject'),Math.max(0,detail.deadlineMs));
   pending.push(item);activateApproval();
  });
 }
 function activateApproval(){
  if(activeApproval||disposed)return;
  activeApproval=pending.shift()||null;if(!activeApproval)return;
  const detail=activeApproval.detail,args=detail.request.args,artifact=detail.kind==='artifact-command',plugin=detail.kind==='plugin-command';
  $('authTitle').dataset.word=detail.kind==='browser'?'browserApproval':detail.kind==='resource'?'resourceApproval':detail.kind==='lps-authority-enroll'?'lpsEnrollTitle':'approval';$('authTitle').textContent=t($('authTitle').dataset.word);
  $('authcmd').textContent=detail.request.command;
  const isLps=detail.kind==='lps-command'||detail.kind==='lps-authority-enroll';
  auth.toggleAttribute('data-lps-approval',isLps);
  $('authnotice').hidden=detail.kind!=='lps-authority-enroll';
  $('authnotice').dataset.word='lpsEnrollNotice';$('authnotice').textContent=t('lpsEnrollNotice');
  const rows=plugin?[['source',detail.request.source],['scope',args.resource||'—'],['artifactRoom',args.room||'—']]:artifact?[['source',detail.request.source],['artifactRoom',args.room],['artifactId',args.id||'—']]:
   [['source',detail.agentSession?'MCP · '+detail.agentSession:detail.actorId],['scope',[args.resource,args.path].filter(Boolean).join(' / ')||'—']];
  if(detail.onceOnly&&artifact)rows.push(['artifactVisionPage',String(args.page)+' / '+String(args.revision)],['approvalData',t('artifactVisionConsent')]);
  if(isLps){
   rows.splice(1,1,['lpsDevice',[args.device_name,args.device].filter(Boolean).join(' · ')||'—']);
   rows.push(['lpsExecutable',args.executable||'—'],['lpsArguments',JSON.stringify(args.argv||[],null,2)],['lpsWorkdir',args.working_directory||'—'],['lpsTimeout',String(args.timeout_sec??'—')]);
   if(detail.kind==='lps-authority-enroll')rows.push(['lpsPermission',args.permission||'—'],['lpsDefinition',JSON.stringify({definition:args.definition,non_idempotent:args.non_idempotent},null,2)]);
  }
  if(detail.request.mode==='COLLAB')rows.push(['approvalData',Object.entries(args).map(([k,v])=>k+' = '+v).join('\n')]);
  if(detail.operation)rows.push(['RWXD',detail.operation]);
  if(detail.request.collabAgentScope){const s=detail.request.collabAgentScope;rows.push(['scope','Collab · '+s.treeId+' / '+s.agentId+' / '+s.fence]);}
  if(detail.request.action.startsWith('merge.')&&detail.request.action.endsWith('.commit')){
   rows.push(['approvalData','Session: '+args.session+'\nBase SHA-256: '+(args['if-version']??'—')+'\nTarget SHA-256: '+(args.sha256??'—')+'\nCommit key: '+args['idempotency-key']]);
  }
  if(args.executor)rows.push(['executor',args.executor]);
  if(args.encoding)rows.push(['encoding',args.encoding]);
  if(args.data!==undefined)rows.push(['approvalData',args.data.length>4096?args.data.slice(0,4096)+'… ('+args.data.length+')':args.data]);
  $('authinfo').replaceChildren(...rows.flatMap(([k,v])=>{const label=el('dt',t(k));label.dataset.word=k;const value=el('dd',v==null||v===''?'—':String(v));if(k==='lpsDefinition'||k==='lpsArguments')value.classList.add('wps-auth-code');return [label,value];}));
  $('always').hidden=!!detail.onceOnly||!artifact&&detail.kind!=='command';$('once').dataset.word=detail.kind==='browser'?'browserGrant':detail.kind==='lps-authority-enroll'?'lpsEnrollConfirm':'once';$('once').textContent=t($('once').dataset.word);$('always').replaceChildren(el('span',t('always')),el('small',t('grant')));$('once').disabled=false;
  try{
   const html=doc.documentElement;
   $('auth').toggleAttribute('data-reserve-gutter',html.clientWidth<doc.defaultView.innerWidth);
   $('auth').showModal();
  }catch{finish('reject');}
 }
 function completeApproval(item,choice){
  if(!item)return;
  clearTimeout(item.timer);
  if(activeApproval===item){
   activeApproval=null;if($('auth').open)$('auth').close();item.resolve(choice);
   setTimeout(activateApproval,0);return;
  }
  const index=pending.indexOf(item);
  if(index>=0){pending.splice(index,1);item.resolve(choice);}
 }
 function finish(choice){completeApproval(activeApproval,choice);}
 function cancelApprovals(){finish('reject');for(const item of [...pending])completeApproval(item,'reject');}
 $('reject').onclick=$('rejectX').onclick=()=>finish('reject');$('once').onclick=async()=>{
  const p=activeApproval;if(!p?.detail.requestPermission){finish('once');return;}
  $('once').disabled=true;
  try{const result=await p.detail.requestPermission();if(activeApproval===p)finish(result==='granted'?'once':'reject');}
  catch{if(activeApproval===p)finish('reject');}finally{$('once').disabled=false;}
 };$('always').onclick=()=>finish('always');auth.oncancel=e=>{e.preventDefault();finish('reject');};
 auth.onclose=()=>{if(!auth.open)finish('reject');};
 setLanguage(lang);
 return Object.freeze({authorization,setLanguage,dispose(){
  disposed=true;
  cancelApprovals();
  overlay.remove();
 }});
}

export function mountWpsPanel(host,{core,mounts,readLogs,removeLogs,agent,executeArtifact,language=0,approval}){
 let lang=language,tab='tree',draft,target,disposed=false;
 // Expansion is presentation state, independent of command policy. Scope it to
 // the existing actor-specific browser key. An explicit refresh persists closure.
 const memoryKey=core.policyStorageKey+':tree-expanded-v1';
 let currentCommands=getAllUiCommands();
 let branchIds=new Set(currentCommands.flatMap(c=>treePath(c).slice(0,-1)));
 let leafIds=new Set(currentCommands.map(c=>c.displayPath??c.id));
 let remembered;
 try{remembered=JSON.parse(localStorage.getItem(memoryKey)||'null')}catch{}
 const restore=(items,valid)=>new Set(Array.isArray(items)?items.filter(id=>valid.has(id)):[]);
 const open=restore(remembered?.open,branchIds),details=restore(remembered?.details,leafIds);
 function rememberTree(){try{localStorage.setItem(memoryKey,JSON.stringify({open:[...open],details:[...details]}))}catch{/* Keep in-session state when storage is unavailable. */}}
 rememberTree();
 let leaf=new Map(currentCommands.map(c=>[c.displayPath??c.id,c]));const branches=new Map(ARTIFACT_ROOTS.map(c=>[c.id,c]));
 const locale=()=>['zh','en','fr','ja','es','hi'][lang]||'en';
 const t=k=>words[k]?.[lang]||k;
 const statusName=k=>logStatuses[k]?.[lang]||k;
 const desc=c=>commandDescription(c,locale());
 const root=el('div',undefined,'wps-panel');host.append(root);
 root.innerHTML='<nav class="wps-tabs"></nav><section data-tab="tree" class="wps-tab-pane"><div class="wps-fixed-head"><div class="wps-bar"><input data-id="search" type="search"></div><div class="wps-four"><button data-id="refresh"></button><button data-id="unify"></button><button data-id="download"></button><select data-id="state"></select></div></div><div class="wps-scroll-frame" data-id="treeFrame" tabindex="0"><div data-id="tree"></div></div><details class="wps-cli wps-fixed-head"><summary data-word="cli"></summary><form data-id="form"><label data-word="cli" class="wps-sr"></label><textarea data-id="input" rows="2" spellcheck="false" required placeholder="wps direct system status"></textarea><div class="wps-cli-payload" data-id="payloadRow" hidden><label for="wps-artifact-content" data-word="artifactContent"></label><textarea id="wps-artifact-content" data-id="payload" rows="4" spellcheck="false"></textarea></div><div class="wps-bar" data-id="mountControls"><select data-id="mounts"></select><button type="button" data-id="native" data-word="native"></button></div><div class="wps-actions"><button type="submit" data-id="run" data-word="run"></button><button type="button" data-id="cancel" data-word="cancel" hidden></button></div></form><pre data-id="output" role="status" hidden></pre></details></section><section data-tab="logs" class="wps-tab-pane" hidden><div class="wps-bar wps-fixed-head"><input type="search" data-id="logsearch"><select data-id="filter"></select><button type="button" data-id="deleteHistory" class="wps-history-delete"></button></div><div class="wps-scroll-frame" data-id="logsFrame" tabindex="0"><div data-id="logs"></div></div><dialog data-id="deleteHistoryDialog" class="wps-settings-faq"><h3 data-word="deleteHistory"></h3><p data-id="deleteHistoryMessage"></p><div class="wps-actions"><button type="button" data-id="deleteHistoryCancel" data-word="cancel" autofocus></button><button type="button" data-id="deleteHistoryConfirm" data-word="confirm"></button></div></dialog></section><section data-tab="settings" class="wps-settings-tab" hidden><form data-id="settings" class="wps-settings" aria-labelledby="wps-settings-title"><div class="wps-settings-head"><h3 id="wps-settings-title" data-word="mcp"></h3><div class="wps-settings-auth"><span data-word="authLabel" class="wps-sr"></span><span class="wps-settings-badge" data-word="autoAuth"></span><button type="button" class="wps-setting-control wps-setting-action" data-id="faqOpen" aria-haspopup="dialog" aria-controls="wps-faq-dialog"><span data-word="faq"></span></button></div></div><div class="wps-setting-field"><label for="wps-endpoint">MCP URL</label><div class="wps-setting-urlrow"><input type="text" id="wps-endpoint" data-id="mcpurl" class="wps-url" readonly spellcheck="false"><button type="button" class="wps-setting-control wps-setting-icon" data-id="copyurl"></button></div></div><div class="wps-settings-grid"><div class="wps-setting-field"><label for="wps-session"><span data-word="sessionMinutes"></span> <small>(min)</small></label><div class="wps-setting-entry"><input id="wps-session" data-id="session_minutes" type="number" min="5" max="1440" required></div></div><div class="wps-setting-field"><label for="wps-task"><span data-word="taskSeconds"></span> <small>(sec)</small></label><div class="wps-setting-entry"><input id="wps-task" data-id="task_seconds" type="number" min="30" max="1800" required></div></div><div class="wps-setting-field"><label for="wps-json"><span data-word="jsonLimit"></span> <small>(MiB)</small></label><div class="wps-setting-entry"><input id="wps-json" data-id="json_mib" type="number" min="1" max="8" required></div></div><div class="wps-setting-field"><label for="wps-direct"><span data-word="directShort"></span> <small>(MiB)</small></label><div class="wps-setting-entry"><input id="wps-direct" data-id="limit" type="number" min="1" max="64" required></div></div><div class="wps-setting-field"><label for="wps-timeout"><span data-word="timeoutShort"></span> <small>(sec)</small></label><div class="wps-setting-entry"><input id="wps-timeout" data-id="timeout" type="number" min="1" max="300" required></div></div><div class="wps-setting-field"><span id="wps-parallel-label"><span data-word="parallel"></span> <small>(<span data-word="faqTasksUnit"></span>)</small></span><div class="wps-setting-entry"><input type="text" value="1" readonly aria-labelledby="wps-parallel-label"></div></div></div><div class="wps-settings-actions"><button type="button" class="wps-setting-control wps-setting-action" data-id="resetSettings"><span data-word="resetSettings"></span></button><button type="submit" class="wps-setting-control wps-setting-action" data-id="saveSettings"><span data-word="save"></span></button></div></form><div class="wps-agent"><div class="wps-settings-status"><b data-word="deviceAgents"></b><small data-id="agentcount"></small></div><div class="wps-agent-list" data-id="agentlist"></div><p class="wps-sr" data-id="agentstatus" role="status"></p><div class="wps-settings-actions"><button type="button" class="wps-setting-control wps-setting-action" data-id="revoke"><span data-word="deviceRevoke"></span></button><button type="button" class="wps-setting-control wps-setting-action" data-id="accountReset"><span data-word="accountReset"></span></button></div></div><dialog data-id="agentConfirm" class="wps-settings-faq" aria-labelledby="wps-agent-confirm-title"><h3 id="wps-agent-confirm-title" data-id="agentConfirmTitle"></h3><p data-id="agentConfirmHelp"></p><div class="wps-settings-actions"><button type="button" class="wps-setting-control" data-id="agentCancel" data-word="cancel" autofocus></button><button type="button" class="wps-setting-control" data-id="agentApply" data-word="confirm"></button></div></dialog><dialog id="wps-faq-dialog" class="wps-settings-faq" data-id="faqDialog" aria-labelledby="wps-faq-title"><div class="wps-faq-head"><h3 id="wps-faq-title" data-word="faq"></h3><button type="button" class="wps-setting-control wps-setting-icon" data-id="faqClose" autofocus></button></div><div class="wps-faq-list"><details><summary data-word="faqEndpoint"></summary><p data-word="urlHelp"></p></details><details><summary data-word="faqAuthentication"></summary><p data-word="authHelp"></p></details><details><summary data-word="faqLifetimes"></summary><p data-word="sessionHelp"></p><p data-word="taskHelp"></p></details><details><summary data-word="faqCapacity"></summary><p data-word="jsonHelp"></p><p data-word="faqDirectRange"></p><p data-word="explain"></p></details><details><summary data-word="faqExecution"></summary><p data-word="parallelHelp"></p><p data-word="timeoutHelp"></p></details><details><summary data-word="faqConnection"></summary><p data-word="faqConnectionHelp"></p></details></div><button type="button" class="wps-setting-control wps-faq-done" data-id="faqDone" data-word="faqDone"></button></dialog></section><p data-id="notice" role="status"></p><dialog data-id="editor"><div class="wps-bar"><code data-id="editpath"></code><button class="wps-close" data-id="close">×</button></div><div class="wps-choices" data-id="choices"></div><p data-id="consentWarning" hidden></p><div class="wps-actions"><button data-id="cascade" data-word="cascade"></button><button data-id="save" data-word="save"></button></div></dialog>';
 const ownApproval=approval?null:createWpsApproval({document:host.ownerDocument,language});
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
 function treePath(command){return command.displayPath?command.displayPath.split(' ').map((_,i,parts)=>parts.slice(0,i+1).join(' ')):lineage(command.id);}
 const commandLabel=id=>id==='wps extension'?t('extensionRoot'):id==='wps direct'?'Direct (d)':id==='wps stream'?'Stream (s)':id==='wps collab'?'Collab (c)':id.split(' ').at(-1);
 function renderTree(){
  currentCommands=getAllUiCommands();
  branchIds=new Set(currentCommands.flatMap(c=>treePath(c).slice(0,-1)));
  leafIds=new Set(currentCommands.map(c=>c.displayPath??c.id));
  leaf=new Map(currentCommands.map(c=>[c.displayPath??c.id,c]));
  const state=core.state(),q=$('search').value.trim().toLocaleLowerCase(),filter=$('state').value;
  const matched=currentCommands.filter(c=>(!q||[c.id,desc(c),usage(c),...treePath(c).flatMap(id=>[commandLabel(id),branches.has(id)?desc(branches.get(id)):''])].join(' ').toLocaleLowerCase().includes(q))&&(!filter||core.effective(c.policyId??c.id,state)===filter));
  const list=$('tree'),hierarchy=new Map();list.replaceChildren();
  for(const command of matched){
   let parent='';
   for(const id of treePath(command)){
    if(!hierarchy.has(parent))hierarchy.set(parent,new Set());
    hierarchy.get(parent).add(id);parent=id;
   }
  }
  function row(id,level){
   const isLeaf=leaf.has(id),set=isLeaf?details:open;
   const expanded=set.has(id)||(!isLeaf&&Boolean(q||filter));
   const descriptor=leaf.get(id)||branches.get(id);
   const label=commandLabel(id);
   const r=el('div',undefined,'wps-row');r.style.setProperty('--depth',level);r.dataset.command=id;
   const b=btn((level>=2?(expanded?'⌄ ':'› '):'')+label,()=>{set.has(id)?set.delete(id):set.add(id);rememberTree();renderTree();},level===0?'terminal':isLeaf?undefined:'folder');
   b.className='wps-name';b.setAttribute('aria-expanded',String(expanded));if(descriptor&&desc(descriptor)){const blurb=desc(descriptor);b.title=blurb;b.append(el('small',blurb));}
   const policyId=descriptor?.policyId??descriptor?.id??id;
   r.append(b);
   if(['md','pdf'].includes(id)||!isLeaf&&/^(?:md|pdf) /.test(id)){
    if(['md','pdf'].includes(id))r.append(el('small',internalCommandLabel(locale())));
   }else{
    const mode=core.effective(policyId,state),p=btn(mode,()=>edit(id,policyId));p.className='wps-mode';p.dataset.mode=mode;p.title=t(mode);
    const count=state.grants.filter(g=>g.command===policyId).length;if(count){p.title+=' · '+t('scoped')+': '+count;p.append(el('small',' · '+count));}
    r.append(p);
   }
   list.append(r);
   if(expanded&&isLeaf){
    list.append(el('code',usage(descriptor),'wps-usage'));
    if(descriptor.engine==='Plugin')list.append(el('small',pluginScopeLabel(descriptor,locale()),'wps-usage'));
    if(descriptor.chatOnly)list.append(el('small',chatOnlyLabel(locale()),'wps-usage'));
    if(descriptor.internalOnly)list.append(el('small',internalCommandLabel(locale())+' · '+policyId,'wps-usage'));
   }
   if(expanded&&!isLeaf){
    for(const child of hierarchy.get(id)||[])row(child,level+1);
   }
  }
  for(const id of hierarchy.get('')||[])row(id,0);
 }
 function edit(id,policyId=id){target=policyId;draft=core.effective(policyId);$('editpath').textContent=id===policyId?id:id+' → '+policyId;$('cascade').hidden=leaf.has(id);$('save').hidden=id==='wps';renderChoices();$('editor').showModal();}
 function renderChoices(){
  // Only a saved explicit leaf AUTO can dispense with consent. Make the
  // data-disclosure consequence visible before the owner saves that choice.
  const release=target==='artifact pdf review-page'&&draft==='AUTO';
  const warning=$('consentWarning');warning.hidden=!release;
  warning.textContent=['自動允許將符合當前 Chat 任務及版本的 PDF 頁面影像傳給模型，不再逐頁詢問。','Automatically send PDF page images from the current Chat task and revision to the model without asking per page.','Envoi automatique au modèle des images PDF de la tâche et version Chat actuelles, sans confirmation par page.','現在のチャットタスクと版の PDF ページ画像を、ページごとの確認なしでモデルに送信します。','Envía automáticamente al modelo imágenes PDF de la tarea y revisión actuales, sin preguntar por página.','वर्तमान चैट कार्य और संस्करण की PDF पृष्ठ छवियाँ बिना प्रत्येक पृष्ठ की पुष्टि के मॉडल को भेजें।'][lang]||'';
  $('choices').replaceChildren(...['DENY','QUERY','AUTO'].map(mode=>{const b=btn(mode,()=>{draft=mode;renderChoices();},mode);b.append(el('small',t(mode)));b.setAttribute('aria-pressed',String(draft===mode));if(mode==='AUTO'&&leaf.get(target)?.engine==='Plugin'&&leaf.get(target).requiresConsent)b.disabled=true;return b;}));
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
  if(tab==='logs')renderLogs();clearTimeout(agentTimer);if(tab==='settings'&&agent){refreshAgents();loadSettings();}
 }
 async function reloadMounts(){
  try{const rows=await mounts.list();select('mounts',[['',t('choose')],...rows.map(r=>[r.id,r.name+' · '+r.id])]);}catch{notice('MOUNT_LOST');}
 }
 function localize(){
  root.querySelectorAll('[data-word]').forEach(x=>x.textContent=t(x.dataset.word));
  ownApproval?.setLanguage(lang);
  root.querySelector('.wps-tabs').replaceChildren(...['tree','logs','settings'].map(k=>{const b=btn(t(k),()=>{tab=k;renderTab();notice('');},k);b.dataset.tab=k;b.title=t(k);return b;}));
  for(const [id,k,glyph] of [['refresh','refresh','refresh'],['unify','unify','settings'],['download','download','download']])labelButton(id,k,glyph);
  for(const id of ['search','logsearch']){$(id).placeholder=t(id);$(id).setAttribute('aria-label',t(id));}
  $('close').setAttribute('aria-label',t('close'));
  $('input').setAttribute('aria-label',t('cli'));$('mounts').setAttribute('aria-label',t('mounted'));
  $('faqClose').setAttribute('aria-label',t('faqClose'));$('copyurl').setAttribute('aria-label',t('copyUrl')+' · MCP URL');$('copyurl').title=t('copyUrl')+' · MCP URL';$('state').setAttribute('aria-label',t('all'));
  select('state',[['',t('all')],...['AUTO','QUERY','DENY'].map(k=>[k,t(k)])]);
  $('filter').setAttribute('aria-label',t('logStatus'));
  $('deleteHistory').replaceChildren(icon('trash'));$('deleteHistory').title=t('deleteHistory');$('deleteHistory').setAttribute('aria-label',t('deleteHistory'));
  select('filter',[['',t('all')],...Object.keys(logStatuses).map(k=>[k,statusName(k)])]);
  renderTree();renderTab();reloadMounts();showAgent();showNotice();syncInput();
 }
 $('close').onclick=()=>$('editor').close();$('save').onclick=()=>save(false);$('cascade').onclick=()=>save(true);
 $('search').oninput=$('state').onchange=()=>runSafe(renderTree);
 $('refresh').onclick=()=>{open.clear();details.clear();rememberTree();$('search').value='';$('state').value='';runSafe(renderTree);};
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
  agentLoading=true;const revision=agentRevision;try{const rows=await agent.list();if(revision===agentRevision){agentRows=rows;agentError=false;}}catch{if(revision===agentRevision)agentError=true;}finally{agentLoading=false;if(!disposed){showAgent();if(tab==='settings')agentTimer=setTimeout(refreshAgents,revision===agentRevision?15000:0);}}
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
 let artifactRun=null,payloadMode=null;
 const artifactInput=()=>/^\s*artifact(?:\s|$)/.test($('input').value);
 const pluginInput=()=>/^\s*(?:imagine|web)(?:\s|$)/.test($('input').value);
 const pluginPayload=()=>{const parts=$('input').value.trim().split(/\s+/);const spec=leaf.get(parts.slice(0,3).join(' '))||leaf.get(parts.slice(0,2).join(' '));return spec?.engine==='Plugin'&&[...spec.required,...spec.optional].some(k=>['body-ref','config-ref','mask-ref'].includes(k));};
 const payloadCommand=()=>{const command=$('input').value.trim();const parts=command.split(/\s+/);const spec=leaf.get(parts.slice(0,['template','reference'].includes(parts[2])?4:3).join(' '));return spec?.required?.includes('content-ref')||spec?.optional?.includes('content-ref')&&/(?:^|\s)--content-ref(?:\s|$)/.test(command);};
 function syncInput(){
  const artifact=artifactInput(),plugin=pluginInput();
  const mode=plugin?'plugin':artifact?'artifact':null;if(mode!==payloadMode){$('payload').value='';payloadMode=mode;}
  $('payloadRow').hidden=!(artifact&&payloadCommand()||plugin&&pluginPayload());$('mountControls').hidden=artifact||plugin;
  $('payloadRow').querySelector('label').textContent=plugin?['JSON 資料','JSON payload','Données JSON','JSON データ','Datos JSON','JSON डेटा'][lang]:t('artifactContent');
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
     let uploads;
     if(/^\s*artifact\s+pdf\s+template\s+register-upload(?:\s|$)/.test(command)){
      // Only the user's trusted CLI submit opens the existing native picker.
      if(typeof window.showOpenFilePicker==='function'){
       const selected=await window.showOpenFilePicker({multiple:true});
       uploads=await Promise.all(selected.map(handle=>handle.getFile()));
      }else{
       uploads=await new Promise((resolve,reject)=>{
        const input=document.createElement('input');input.type='file';input.multiple=true;input.hidden=true;
        const clean=()=>input.remove();
        input.addEventListener('change',()=>{const files=Array.from(input.files);clean();resolve(files)},{once:true});
        input.addEventListener('cancel',()=>{clean();reject(Object.assign(Error('CANCELLED'),{code:'CANCELLED'}))},{once:true});
        artifactRun.signal.addEventListener('abort',()=>{clean();reject(Object.assign(Error('CANCELLED'),{code:'CANCELLED'}))},{once:true});
        document.body.append(input);input.click();
       });
      }
     }
     result=await executeArtifact({command,content,uploads,signal:artifactRun.signal});
    }
    if(result?.status==='SUCCESS'){$('payload').value='';notice('');}
    else if(result?.error?.code==='ARTIFACT_OPEN_CHAT_FIRST')notice(result.error.code);
   }else{
    let payload=null;
    if(pluginInput()&&!$('payloadRow').hidden&&$('payload').value.trim()){
     try{payload=JSON.parse($('payload').value);if(!payload||typeof payload!=='object'||Array.isArray(payload))throw Error();}catch{throw Object.assign(Error('PLUGIN_INVALID_ARGUMENTS'),{code:'PLUGIN_INVALID_ARGUMENTS'});}
    }
    result=await core.execute(command,{owner:true,payload});
    if(pluginInput()&&result.status==='SUCCESS')$('payload').value='';
   }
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
 return Object.freeze({authorization:(approval??ownApproval).authorization,refreshHistory(){if(tab==='logs')renderLogs();},setLanguage(i){lang=i;localize();},refresh(){reloadMounts();if(tab==='logs')renderLogs();else if(tab==='tree')runSafe(renderTree);},dispose(){disposed=true;window.removeEventListener('storage',policyChanged);artifactRun?.abort();clearTimeout(agentTimer);ownApproval?.dispose();root.remove();}});
}

