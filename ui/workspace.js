// Search popup labels use the same language index as the workspace.
// Native top-layer dialogs are tracked by the same guard as the Chat iframe.
const workspaceModalGuard=import('/assets/chat/modal-interaction.mjs').then(({createModalInteraction})=>{
 const guard=createModalInteraction(document);
 addEventListener('pagehide',e=>{if(!e.persisted)guard.dispose()},{once:true});
 return guard;
}).catch(()=>null); // Native modal focus and backdrop still provide isolation.
window.addEventListener('message',event=>{
 if(event.origin!==location.origin||event.data?.type!=='cluster.metering.unit')return;
 const unit=event.data.unit==='USD'?'USD':'TOKEN';
 try{localStorage.setItem('cluster.metering.unit',unit);}catch{}
 for(const frame of document.querySelectorAll('iframe')){
  if(frame.contentWindow!==event.source)try{frame.contentWindow?.postMessage({type:'cluster.metering.unit',unit},location.origin);}catch{}
 }
});
const $=id=>document.getElementById(id),data=[],esc=s=>String(s??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const dict={demo:['示範資料','Demo data','Données de démonstration','デモデータ','Datos de ejemplo','डेमो डेटा'],volume:['時間分類圖','Event volume','Volume des événements','イベント分布','Volumen de eventos','इवेंट वितरण'],search:['搜尋','Search','Recherche','検索','Buscar','खोज'],reset:['清除篩選','Clear filters','Effacer','クリア','Limpiar','फ़िल्टर हटाएँ'],export:['匯出搜尋結果','Export results','Exporter les résultats','検索結果を出力','Exportar resultados','परिणाम निर्यात'],list:['日誌列表','Log list','Journal','ログ一覧','Registro','लॉग सूची'],total:['事件總數','Events','Événements','イベント','Eventos','इवेंट'],errors:['錯誤','Errors','Erreurs','エラー','Errores','त्रुटियाँ'],runs:['事件鏈','Chains','Chaînes','チェーン','Cadenas','चेन'],detail:['詳細內容','Details','Détails','詳細','Detalles','विवरण'],chain:['事件鏈追蹤','Event chain','Chaîne causale','イベント追跡','Cadena causal','इवेंट चेन'],empty:['沒有符合的紀錄','No matching logs','Aucun résultat','該当なし','Sin resultados','कोई परिणाम नहीं'],raw:['原始資料','Raw data','Données brutes','生データ','Datos brutos','मूल डेटा']};dict.log=["日誌","Log","Journal","ログ","Registro","लॉग"];dict.permissions=["本地文件 權限與掛載", "Local files — Permissions & mounts", "Fichiers locaux — Droits et montages", "ローカルファイル — 権限とマウント", "Archivos locales — Permisos y montajes", "स्थानीय फ़ाइलें — अनुमतियाँ और माउंट"];dict.localFiles=["本地文件", "Local files", "Fichiers locaux", "ローカルファイル", "Archivos locales", "स्थानीय फ़ाइलें"];dict.permissionsMounts=["權限與掛載", "Permissions & mounts", "Droits et montages", "権限とマウント", "Permisos y montajes", "अनुमतियाँ और माउंट"];dict.permissionPending=["權限模組尚未接入","Permission module not connected","Module non connecté","権限モジュール未接続","Módulo no conectado","अनुमति मॉड्यूल जुड़ा नहीं है"];dict.logout=["登出","Sign out","Déconnexion","ログアウト","Cerrar sesión","साइन आउट"];Object.assign(dict,{"language":["語言","Language","Langue","言語","Idioma","भाषा"],"navigation":["側邊選單","Navigation","Navigation","ナビゲーション","Navegación","नेविगेशन"],"expandNav":["展開側邊欄","Expand navigation","Développer la navigation","ナビを開く","Expandir navegación","नेविगेशन खोलें"],"collapseNav":["收合側邊欄","Collapse navigation","Réduire la navigation","ナビを閉じる","Contraer navegación","नेविगेशन बंद करें"],"resizeNav":["收合或調整側邊欄","Collapse or resize navigation","Réduire ou redimensionner","ナビを閉じる・サイズ変更","Contraer o redimensionar","नेविगेशन का आकार बदलें"],"range":["UTC+8 · 目前載入範圍","UTC+8 · Loaded range","UTC+8 · Plage chargée","UTC+8 · 読み込み範囲","UTC+8 · Rango cargado","UTC+8 · लोड की गई सीमा"],"userScope":["使用者日誌","User log","Journal utilisateur","ユーザーログ","Registro de usuario","उपयोगकर्ता लॉग"],"systemScope":["系統日誌","System log","Journal système","システムログ","Registro del sistema","सिस्टम लॉग"],"refresh":["重新整理","Refresh","Actualiser","更新","Actualizar","रीफ़्रेश"],"checking":["確認 Session…","Checking session…","Vérification…","セッション確認中…","Verificando…","सत्र जाँच…"],"sessionError":["無法確認 Session","Session unavailable","Session indisponible","セッション確認不可","Sesión no disponible","सत्र अनुपलब्ध"],"loading":["載入中…","Loading…","Chargement…","読み込み中…","Cargando…","लोड हो रहा है…"],"localHint":["本機紀錄 · 最近 1000 筆","Local logs · Latest 1000","Journaux locaux · 1000 derniers","ローカルログ · 最新1000件","Registros locales · Últimos 1000","स्थानीय लॉग · नवीनतम 1000"],"localUnavailable":["本機儲存不可用 · 僅保留此頁","Local storage unavailable · This page only","Stockage local indisponible · Cette page uniquement","ローカル保存不可 · このページのみ","Almacenamiento local no disponible · Solo esta página","स्थानीय संग्रह अनुपलब्ध · केवल यह पृष्ठ"],"systemHint":["自身系統紀錄 · 最近 250 筆","Own system logs · Latest 250","Journaux système personnels · 250 derniers","自分のシステムログ · 最新250件","Registros propios del sistema · Últimos 250","अपने सिस्टम लॉग · नवीनतम 250"],"loadError":["無法載入，請重新整理。","Unable to load. Please refresh.","Chargement impossible. Actualisez.","読み込み失敗。更新してください。","No se pudo cargar. Actualiza.","लोड नहीं हुआ। रीफ़्रेश करें।"],"renewError":["訪客 Session 暫時無法續期，請重試。","Unable to renew visitor session. Try again.","Renouvellement de session impossible. Réessayez.","ゲストセッション更新不可。再試行してください。","No se pudo renovar la sesión. Inténtalo de nuevo.","अतिथि सत्र नवीनीकरण विफल। पुनः प्रयास करें।"],"logoutError":["登出失敗，請重試。","Sign out failed. Try again.","Échec de déconnexion. Réessayez.","ログアウト失敗。再試行してください。","Error al cerrar sesión. Inténtalo de nuevo.","साइन आउट विफल। पुनः प्रयास करें।"],"notLoaded":["尚未載入","Not loaded","Non chargé","未読み込み","Sin cargar","लोड नहीं हुआ"],"close":["關閉","Close","Fermer","閉じる","Cerrar","बंद करें"],"type":["篩選類型","Filter type","Type de filtre","フィルターの種類","Tipo de filtro","फ़िल्टर प्रकार"],"addFilter":["新增篩選","Add filter","Ajouter un filtre","フィルター追加","Añadir filtro","फ़िल्टर जोड़ें"],"removeLabel":["移除標註","Remove label","Supprimer le repère","ラベル削除","Quitar etiqueta","लेबल हटाएँ"],"color":["標註顏色","Label color","Couleur du repère","ラベル色","Color de etiqueta","लेबल का रंग"],"prev":["上一頁","Previous page","Page précédente","前のページ","Página anterior","पिछला पृष्ठ"],"next":["下一頁","Next page","Page suivante","次のページ","Página siguiente","अगला पृष्ठ"],"saturation":["飽和度與亮度","Saturation and brightness","Saturation et luminosité","彩度と明度","Saturación y brillo","संतृप्ति और चमक"],"hue":["色相","Hue","Teinte","色相","Tono","रंगत"],"red":["紅","Red","Rouge","赤","Rojo","लाल"],"green":["綠","Green","Vert","緑","Verde","हरा"],"blue":["藍","Blue","Bleu","青","Azul","नीला"],"type_ALL":["全部","All","Tout","すべて","Todo","सभी"],"type_HTTP":["HTTP","HTTP","HTTP","HTTP","HTTP","HTTP"],"type_TIME":["時間","Time","Heure","時間","Hora","समय"],"type_USER ID":["使用者 ID","User ID","ID utilisateur","ユーザー ID","ID de usuario","यूज़र ID"],"type_Category":["分類","Category","Catégorie","カテゴリ","Categoría","श्रेणी"],"type_Plugin":["插件","Plugin","Extension","プラグイン","Complemento","प्लगइन"],"type_Task":["任務","Task","Tâche","タスク","Tarea","कार्य"],"type_Error Code":["錯誤碼","Error code","Code d’erreur","エラーコード","Código de error","त्रुटि कोड"],"type_Chain Run ID":["事件鏈 ID","Chain run ID","ID de chaîne","チェーン ID","ID de cadena","चेन ID"],"type_Severity":["嚴重程度","Severity","Gravité","重大度","Gravedad","गंभीरता"],"type_Trace ID":["追蹤 ID","Trace ID","ID de trace","トレース ID","ID de traza","ट्रेस ID"],"type_Operation ID":["操作 ID","Operation ID","ID d’opération","操作 ID","ID de operación","ऑपरेशन ID"]});
Object.assign(dict,{"logTools":["搜尋工具","Search tools","Outils de recherche","検索ツール","Herramientas de búsqueda","खोज उपकरण"],"logActionHelp":["選擇要執行的操作","Choose an action","Choisissez une action","操作を選択","Elige una acción","कार्रवाई चुनें"],"logSearchOnly":["檢索","Filter only","Filtrer uniquement","絞り込みのみ","Solo filtrar","केवल फ़िल्टर"],"logMarkOnly":["標註","Label only","Étiqueter uniquement","ラベルのみ","Solo etiquetar","केवल लेबल"],"logBoth":["檢索並標註","Filter and label","Filtrer et étiqueter","絞り込みとラベル","Filtrar y etiquetar","फ़िल्टर और लेबल"],"logCancel":["取消","Cancel","Annuler","キャンセル","Cancelar","रद्द करें"],"logConfirm":["確認","Confirm","Confirmer","確認","Confirmar","पुष्टि करें"],"logCondition":["條件組合","Condition logic","Logique des conditions","条件の組み合わせ","Lógica de filtros","शर्तों का संयोजन"],"logRun":["執行","Run","Exécuter","実行","Ejecutar","चलाएँ"],"logClear":["清除","Clear","Effacer","消去","Limpiar","साफ़ करें"],"logClearNote":["清除篩選不會刪除標註或日誌。","Clearing filters keeps labels and logs.","Effacer les filtres conserve les étiquettes et les journaux.","絞り込みを解除してもラベルとログは残ります。","Se conservan las etiquetas y los registros.","फ़िल्टर हटाने से लेबल या लॉग नहीं मिटते।"],"logDone":["完成","Done","Terminé","完了","Listo","पूर्ण"]});
Object.assign(dict,{mapActions:['節點管理','Node management','Gestion des nœuds','ノード管理','Gestionar nodos','नोड प्रबंधन'],notes:['筆記','Notes','Notes','ノート','Notas','नोट्स'],mapBack:['返回心智圖','Back to map','Retour à la carte','マップに戻る','Volver al mapa','मानचित्र पर वापस'],noteBack:['返回筆記','Back to notes','Retour aux notes','ノートに戻る','Volver a notas','नोट्स पर वापस']});
Object.assign(dict,{commandsPermissions:['命令與權限','Commands & permissions','Commandes et droits','コマンドと権限','Comandos y permisos','कमांड और अनुमतियाँ'],wps:['網頁命令功能','Web commands','Commandes web','Web コマンド','Comandos web','वेब कमांड'],lps:['本地命令功能','Local commands','Commandes locales','ローカルコマンド','Comandos locales','स्थानीय कमांड'],extensions:['擴充模組','Extensions','Extensions','拡張モジュール','Extensiones','एक्सटेंशन'],extApiList:['可用 API 清單','Available APIs','API disponibles','利用可能な API','APIs disponibles','उपलब्ध APIs'],extModules:['已掛載模組','Installed modules','Modules installés','インストール済み','Módulos instalados','इंस्टॉल मॉड्यूल']});
Object.assign(dict,{
 'type_Type':['類型','Type','Type','種類','Tipo','प्रकार'],
 exportShort:['匯出','Export','Exporter','出力','Exportar','निर्यात'],
 deleteShort:['刪除','Delete','Supprimer','削除','Eliminar','हटाएँ'],
 deleteResults:['刪除搜尋結果','Delete results','Supprimer les résultats','検索結果を削除','Eliminar resultados','परिणाम हटाएँ'],
 deleteConfirm:['確定刪除這些本機紀錄？','Delete these local records?','Supprimer ces journaux locaux ?','ローカル記録を削除しますか？','¿Eliminar estos registros locales?','ये स्थानीय रिकॉर्ड हटाएँ?'],
 deleteError:['刪除失敗，請重試。','Deletion failed. Try again.','Échec de suppression. Réessayez.','削除できませんでした。再試行してください。','Error al eliminar. Reintenta.','हटाना विफल। फिर प्रयास करें।']
});
Object.assign(dict,{
 collapseToolbar:['收合工具欄','Collapse toolbar','Replier la barre d’outils','ツールバーを折りたたむ','Contraer barra de herramientas','टूलबार समेटें'],
 resizeNav:['調整側邊欄寬度','Resize Explorer','Redimensionner l’explorateur','サイドバーの幅を調整','Ajustar ancho del explorador','साइडबार की चौड़ाई बदलें'],
 chatHistory:['聊天歷史','Chat history','Historique des discussions','チャット履歴','Historial de chats','चैट इतिहास'],
 chatName:['聊天名稱','Chat title','Titre du chat','チャット名','Nombre del chat','चैट का नाम'],
 newChat:['新對話','New chat','Nouvelle discussion','新しいチャット','Nuevo chat','नई चैट'],
 expandToolbar:['展開工具欄','Expand toolbar','Déployer la barre d’outils','ツールバーを展開','Expandir barra de herramientas','टूलबार खोलें']
});
Object.assign(dict,{
 databaseManagement:['資料庫管理','Database management','Gestion des bases','データベース管理','Gestión de bases','डेटाबेस प्रबंधन'],
 databaseLogin:['管理員登入','Administrator sign in','Connexion administrateur','管理者ログイン','Inicio de administrador','व्यवस्थापक लॉगिन'],
 databasePassword:['管理員密碼','Administrator password','Mot de passe administrateur','管理者パスワード','Contraseña de administrador','व्यवस्थापक पासवर्ड'],
 databaseSignIn:['登入','Sign in','Connexion','ログイン','Iniciar sesión','लॉगिन'],
 databaseDenied:['密碼錯誤或登入失敗。','Login failed.','Échec de connexion.','ログインできません。','Error de inicio.','लॉगिन विफल।'],
 databaseRate:['登入次數過多，請稍後再試。','Too many attempts; try later.','Trop de tentatives ; réessayez plus tard.','試行回数が多すぎます。後で再試行してください。','Demasiados intentos; inténtalo más tarde.','बहुत अधिक प्रयास; बाद में फिर कोशिश करें।'],
 databaseUnavailable:['管理服務未就緒，請核對部署。','Administrator service unavailable.','Service administrateur indisponible.','管理サービスを利用できません。','Servicio no disponible.','व्यवस्थापक सेवा उपलब्ध नहीं है।'],
 databaseRange:['UTC+8 · 近期統計（有限）','UTC+8 · Recent statistics (bounded)','UTC+8 · Statistiques récentes (limitées)','UTC+8 · 最近の統計（上限あり）','UTC+8 · Estadísticas recientes (limitadas)','UTC+8 · हाल के आँकड़े (सीमित)'],
 databaseHint:['全域系統日誌 · 按需載入 · 唯讀','Global system logs · On demand · Read only','Journaux système globaux · À la demande · Lecture seule','全システムログ · 必要時取得 · 読み取り専用','Registros globales · Bajo demanda · Solo lectura','वैश्विक सिस्टम लॉग · माँग पर · केवल पढ़ें'],
 databaseMore:['載入更多','Load more','Charger plus','さらに表示','Cargar más','और लोड करें'],
 databaseExportNext:['匯出下一批','Export next batch','Exporter la suite','次のバッチを出力','Exportar siguiente lote','अगला बैच निर्यात करें'],
 databaseExportDone:['已完成所有符合條件的紀錄匯出。','All matching log batches exported.','Tous les lots correspondants sont exportés.','一致するログをすべて出力しました。','Se exportaron todos los lotes coincidentes.','सभी मेल खाने वाले लॉग बैच निर्यात हुए।'],
 databaseExportMore:['已匯出本批，可再次點擊匯出下一批。','Batch exported; click again for the next batch.','Lot exporté ; cliquez pour le suivant.','出力しました。次のバッチも出力できます。','Lote exportado; pulsa para el siguiente.','बैच निर्यात हुआ; अगला बैच पाने के लिए क्लिक करें।'],
 databaseScanMore:['本批沒有符合紀錄，下一頁可繼續搜尋。','No matches in this batch; use Next to continue.','Aucun résultat dans ce lot ; continuez.','この範囲に一致なし。次へ進んでください。','Sin coincidencias en este lote; continúa.','इस बैच में मेल नहीं; आगे बढ़ें।'],
 databaseExportScan:['本批無符合紀錄，可繼續下一批。','No matches in this batch; continue export.','Aucun résultat dans ce lot ; continuez.','一致なし。次のバッチへ。','Sin coincidencias en este lote; continúa.','इस बैच में मेल नहीं; आगे बढ़ें।'],
 databaseCapped:['達統計上限','Scan cap reached','Limite atteinte','集計上限到達','Límite alcanzado','सीमा पूरी'],
 databaseFilterLimit:['篩選條件超過上限。','Too many filters.','Trop de filtres.','フィルターが多すぎます。','Demasiados filtros.','बहुत अधिक फ़िल्टर।']
});
const adminMode=location.pathname==='/database';
const adminState={key:null,config:null,controller:null,more:false,head:null,tail:null,top:null,summary:null,loading:false,exporting:false,exportCursor:null,chainEpoch:0,status:null};
let account, collector, scope=adminMode?'system':'user', revision=0,lastActivity=Date.now(),logLoaded=false;
const queryControl=()=>$('type').value==='Type'?$('typeQuery'):$('query');
function syncQuery(){const isType=$('type').value==='Type';$('query').hidden=isType;$('typeQuery').hidden=!isType;$('typeQuery').options[0].textContent=tr('type_ALL');}
const tr=k=>dict[k]?.[+$('lang').value]||k;
const typeName=id=>dict['type_'+id]?tr('type_'+id):id;
let adminRowsMarkup=null;
let statusKey='loading',profileName=null,profileKey='checking';
function showStatus(key){statusKey=key;$('loadStatus').textContent=tr(key)}
function showProfile(){const name=profileName??tr(profileKey);$('profile').textContent=name;$('profile').title=name;}
const sidebarUI=createWorkspaceSidebar({body:document.body,panel:$('sidebar'),divider:$('sidebarDivider'),dismiss:$('sidebarDismiss'),toggle:$('explorerToggle'),label:tr});
function localizeControls(){document.querySelectorAll('[data-label]').forEach(el=>{const label=tr(el.dataset.label);el.setAttribute('aria-label',label);el.title=label});document.querySelectorAll('[data-lang-choice]').forEach(el=>el.setAttribute('aria-pressed',String(el.dataset.langChoice===$('lang').value)));for(const opt of $('type').options)opt.textContent=typeName(opt.value);sidebarUI.localize();showStatus(statusKey);showProfile()}
let filters=[],filterAnd=false,filterKey=null,page=0,filtered=[],searchTimer;const local=d=>new Date(Date.parse(d)+28800000).toISOString().slice(0,19);const cats=['EC','HTTP','PERF','SECURITY'];let colors={};function rgb(h){return h.match(/\w\w/g).map(x=>parseInt(x,16))}function lum(a){return a.map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((s,x,i)=>s+x*[.2126,.7152,.0722][i],0)}function contrast(a,b){let x=lum(a),y=lum(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)}function mix(a,b,t){return a.map((x,i)=>Math.round(x*(1-t)+b[i]*t))}function css(a){return `rgb(${a.join(',')})`}function theme(){const {safe}=ClusterPalette.apply($('bg').value);colors={EC:safe(rgb($('accent').value)),HTTP:safe([60,145,230]),PERF:safe([30,170,130]),SECURITY:safe([210,150,40])};render()}
let marks=[],marksKey;function restoreMarks(){try{marks=JSON.parse(localStorage.getItem(marksKey)||'[]').filter(m=>typeof m.q==='string'&&typeof m.type==='string'&&/^#[0-9a-f]{6}$/i.test(m.color))}catch{marks=[]}};function saveMarks(){try{if(marksKey)localStorage.setItem(marksKey,JSON.stringify(marks))}catch{}}function group(e){let i=marks.findIndex(m=>match(e,m));return i<0?'other':String(i)}function markInk(c){let b=rgb($('bg').value),f=contrast(b,[0,0,0])>contrast(b,[255,255,255])?[0,0,0]:[255,255,255];for(let i=0;i<=100;i++){let a=mix(rgb(c),f,i/100);if(contrast(a,b)>=4.5)return css(a)}return css(f)}function eventInk(e){let i=group(e);return i==='other'?'var(--muted)':markInk(marks[+i].color)}
Object.assign(dict,{register:['註冊標註','Register label','Créer un repère','ラベル登録','Registrar etiqueta','लेबल जोड़ें'],other:['未標註','Unmarked','Non marqué','未分類','Sin etiqueta','बिना लेबल']});
// Declarative registry: stable IDs are shared by search and saved labels.
const LOG_SCHEMA={version:1,types:[
['Type',e=>[e.severity==='ERROR'||e.error_code||['ERROR','UNKNOWN_OUTCOME','DENIED','REJECTED'].includes(e.status)?'ERROR Log':'',e.category==='HTTP'?'HTTP Log':''].join('|')],['ALL',e=>JSON.stringify(e)],['HTTP',e=>e.category==='HTTP'?[e.attributes?.method,e.attributes?.status_code,e.attributes?.route].join(' '):null],['TIME',e=>local(e.timestamp_utc)],['USER ID',e=>e.actor_id],['Category',e=>e.category],['Plugin',e=>e.plugin_id],['Task',e=>e.task_id],['Error Code',e=>e.error_code],['Chain Run ID',e=>e.chain_run_id],['Severity',e=>e.severity],['Trace ID',e=>e.trace_id],['Operation ID',e=>e.operation_id]],fields:['event_id','actor_id','timestamp_utc','plugin_id','task_id','status','duration_ms','error_code','source','HTTP']};
function registerLogType(id,read){if(LOG_SCHEMA.types.some(t=>t[0]===id))throw Error('Duplicate TYPE');LOG_SCHEMA.types.push([id,read]);refreshTypes()}
function refreshTypes(){let el=$('type'),old=el.value;el.replaceChildren(...LOG_SCHEMA.types.map(([id])=>new Option(typeName(id),id)));if(LOG_SCHEMA.types.some(t=>t[0]===old))el.value=old}
refreshTypes();
function match(e,f){if(f.hour!==undefined)return +local(e.timestamp_utc).slice(11,13)===f.hour;let t=LOG_SCHEMA.types.find(t=>t[0]===f.type);return !!t&&String(t[1](e)??'').toLowerCase().includes(f.q.toLowerCase())}
const fieldLabels={"event_id":["事件 ID","Event ID","ID d’événement","イベント ID","ID del evento","इवेंट ID"],"timestamp_utc":["時間（UTC）","Time (UTC)","Heure (UTC)","時刻 (UTC)","Hora (UTC)","समय (UTC)"],"category":["分類","Category","Catégorie","カテゴリ","Categoría","श्रेणी"],"severity":["嚴重程度","Severity","Gravité","重要度","Gravedad","गंभीरता"],"event_type":["事件類型","Event type","Type d’événement","イベント種別","Tipo de evento","इवेंट प्रकार"],"task_id":["任務 ID","Task ID","ID de tâche","タスク ID","ID de tarea","कार्य ID"],"plugin_id":["插件 ID","Plugin ID","ID d’extension","プラグイン ID","ID del complemento","प्लगइन ID"],"actor_id":["使用者 ID","User ID","ID utilisateur","ユーザー ID","ID del usuario","उपयोगकर्ता ID"],"status":["狀態","Status","État","状態","Estado","स्थिति"],"duration_ms":["耗時（毫秒）","Duration (ms)","Durée (ms)","所要時間 (ms)","Duración (ms)","अवधि (ms)"],"error_code":["錯誤碼","Error code","Code d’erreur","エラーコード","Código de error","त्रुटि कोड"],"message":["訊息","Message","Message","メッセージ","Mensaje","संदेश"],"chain_run_id":["事件鏈 ID","Chain run ID","ID de chaîne","チェーン ID","ID de cadena","चेन ID"],"trace_id":["追蹤 ID","Trace ID","ID de trace","トレース ID","ID de traza","ट्रेस ID"],"operation_id":["操作 ID","Operation ID","ID d’opération","操作 ID","ID de operación","ऑपरेशन ID"],"source":["來源","Source","Source","ソース","Origen","स्रोत"]};
function fieldName(key){return fieldLabels[key]?.[+$('lang').value]||key}
function detailFields(e){let a=e.attributes||{},v={...e,source:a.source,HTTP:a.status_code};delete v.attributes;let keys=[...new Set([...LOG_SCHEMA.fields,...Object.keys(v)])];return [...keys.map(k=>[k,v[k]]),...Object.entries(a).filter(([k])=>k!=='source'&&k!=='status_code').map(([k,v])=>['attributes.'+k,v])].map(([k,v])=>[k,typeof v==='object'&&v!==null?JSON.stringify(v):v])}
function node(e){return `<div class="node" style="border-left-color:${e.severity==='ERROR'?'var(--error)':eventInk(e)}"><b>${esc(e.message)}</b> · ${esc(e.status)}<br><small>${esc(e.task_id)} · ${esc(e.duration_ms)} ms · ${esc(e.event_id)}</small>${e.error_code?`<div class="err">${esc(e.error_code)} · ${esc(e.attributes?.source)}</div>`:''}</div>`}function chain(e){let a=data.filter(x=>e.chain_run_id&&x.chain_run_id===e.chain_run_id);return a.length===6?node(a[0])+'<div class="arrow">↓</div>'+node(a[1])+'<div class="arrow">↙　↘</div><div class="branch">'+node(a[2])+node(a[3])+'</div><div class="arrow">↘　↙</div>'+node(a[4])+'<div class="arrow">↓</div>'+node(a[5]):a.map(node).join(' ')||'—'}
function repeatKey(e){return JSON.stringify([e.category,e.event_type,e.task_id,e.message,e.error_code,e.attributes])}
function matchesSet(e,set){return !set.length||(filterAnd?set.every(f=>match(e,f)):set.some(f=>match(e,f)));}
function render(){if(filterKey)try{localStorage.setItem(filterKey,JSON.stringify({and:filterAnd,filters}))}catch{};$("filterAnd").checked=filterAnd;$("filterMode").textContent=filterAnd?"AND":"OR";let opened=new Set([...document.querySelectorAll('.entry[open]')].map(x=>x.dataset.event));document.documentElement.lang=['zh-TW','en','fr','ja','es','hi'][+$('lang').value];document.querySelectorAll('[data-t]').forEach(x=>x.textContent=tr(x.dataset.t));localizeControls();if(adminMode){const range=document.querySelector('[data-t="range"]');range.textContent=tr('databaseRange')+(adminState.summary?.hours?' · '+adminState.summary.hours+'h':'')+(adminState.summary?.truncated?' · '+tr('databaseCapped'):'');$('export').querySelector('span').textContent=tr(adminState.exportCursor?'databaseExportNext':'exportShort');}$('query').placeholder=$('type').value==='TIME'?'2026-12-18T13':$('type').value==='HTTP'?'GET / 503 /data':tr('search');syncQuery();let active=[...filters];if(queryControl().value.trim())active.push({type:$('type').value,q:queryControl().value.trim()});if(adminMode&&account&&!['database-management','provider','parameter'].includes(document.body.dataset.workspaceView))ensureAdminQuery(active);filtered=adminMode?data:data.filter(e=>matchesSet(e,active));$('export').disabled=!logLoaded||(!adminMode&&!filtered.length)||(adminMode&&adminState.exporting);$('deleteResults').hidden=scope!=='user';$('deleteResults').disabled=!logLoaded||scope!=='user'||!filtered.some(e=>e.event_id);let m=adminMode?[[tr('total'),adminState.summary?.total??'—'],['HTTP',adminState.summary?.http??'—'],[tr('errors'),adminState.summary?.errors??'—'],[tr('runs'),adminState.summary?.runs??'—']]:[[tr('total'),filtered.length],['HTTP',filtered.filter(e=>e.category==='HTTP').length],[tr('errors'),filtered.filter(e=>e.severity==='ERROR').length],[tr('runs'),new Set(filtered.map(e=>e.chain_run_id).filter(Boolean)).size]];$('metrics').innerHTML=m.map(([k,v])=>`<div><small>${k}</small><strong>${v}</strong></div>`).join('');let b=Array.from({length:24},(_,h)=>data.filter(e=>matchesSet(e,active.filter(f=>f.hour===undefined))&&+local(e.timestamp_utc).slice(11,13)===h)),barCount=(h,key)=>adminMode?(adminState.summary?.bins||[]).filter(x=>x.hour===h&&(key===undefined||x.label===key)).reduce((n,x)=>n+Number(x.n),0):key===undefined?b[h].length:b[h].filter(e=>group(e)===key).length,max=Math.max(1,...b.map((x,h)=>barCount(h)));$('bars').innerHTML=b.map((a,h)=>`<button class="bucket ${filters.some(f=>f.hour===h)?'active':''}" data-hour="${h}" title="${h}:00 · ${barCount(h)}"><span class="stack">${[...marks.map((m,i)=>String(i)),"other"].map(c=>`<span style="background:${c==='other'?'var(--muted)':markInk(marks[+c].color)};height:${barCount(h,c)/max*130}px"></span>`).join('')}</span><span class="tick">${String(h).padStart(2,'0')}</span></button>`).join('');$('legend').innerHTML=marks.map((m,i)=>`<span class="legendTag"><button type="button" data-mark="${i}"><i class="dot" style="background:${markInk(m.color)}"></i><span>${esc(typeName(m.type))}: ${esc(m.q)}</span></button><button type="button" data-delete-mark="${i}" aria-label="${esc(tr('removeLabel'))}">×</button></span>`).join('')+`<span><i class="dot" style="background:var(--muted)"></i>${tr('other')}</span>`;$('chips').innerHTML=filters.map((f,i)=>`<button data-remove="${i}">${esc(typeName(f.type))}: ${esc(f.q)} ×</button>`).join('');let counts=new Map();for(const e of filtered){let k=repeatKey(e);counts.set(k,(counts.get(k)||0)+1)}let pages=Math.max(1,Math.ceil(filtered.length/25));if(!adminMode)page=Math.min(page,pages-1);$('page').textContent=adminMode?String(page+1):`${page+1} / ${pages}`;$('prev').disabled=page===0||(adminMode&&adminState.loading);$('next').disabled=adminMode?!adminState.more||adminState.loading:page>=pages-1;$('count').textContent=filtered.length;const rowsMarkup=(adminMode?filtered:filtered.slice(page*25,page*25+25)).map(e=>`<details class="entry" data-event="${esc(e.event_id)}" ${!adminMode&&opened.has(e.event_id)?'open':''}><summary><small>${local(e.timestamp_utc).slice(11)}</small><b style="color:${eventInk(e)}">${esc(e.category)}</b><span class="message ${e.severity==='ERROR'?'err':''}">${esc(e.message)} ${counts.get(repeatKey(e))>1?'×'+counts.get(repeatKey(e)):''}</span><small class="actor">${esc(e.actor_id)}</small></summary><div class="detail"><h2>${tr('detail')}</h2><div class="fields">${detailFields(e).map(([k,v])=>`<div><small title="${esc(k)}">${esc(fieldName(k))}</small><div>${esc(v)}</div></div>`).join('')}</div><details ${adminMode?'data-chain="'+esc(e.chain_run_id??'')+'"':''}><summary>${tr('chain')}</summary>${adminMode?'<div data-chain-content>—</div>':chain(e)}</details><details><summary>${tr('raw')}</summary><pre>${esc(JSON.stringify(e,null,2))}</pre></details></div></details>`).join('')||`<p style="padding:16px">${tr(adminMode&&adminState.more?'databaseScanMore':'empty')}</p>`;
if(!adminMode||adminRowsMarkup!==rowsMarkup){
 $('rows').innerHTML=rowsMarkup;
 if(adminMode){
  adminRowsMarkup=rowsMarkup;
  for(const row of $('rows').querySelectorAll('.entry'))if(opened.has(row.dataset.event))row.open=true;
 }
}
}
$('filterAnd').onchange=()=>{filterAnd=$('filterAnd').checked;page=0;render()};$('query').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();addLogCondition('search')}};$('query').oninput=()=>{page=0;clearTimeout(searchTimer);searchTimer=setTimeout(render,120)};$('typeQuery').onchange=()=>{page=0;render()};$('type').onchange=()=>{page=0;$('query').value='';$('typeQuery').value='';render()};$('chips').onclick=e=>{if(e.target.dataset.remove!==undefined){filters.splice(+e.target.dataset.remove,1);render()}};$('bars').onclick=e=>{let x=e.target.closest('[data-hour]');if(x){let same=filters.some(f=>f.hour===+x.dataset.hour);filters=filters.filter(f=>f.hour===undefined);if(!same)filters.push({type:'TIME',q:x.dataset.hour+':00',hour:+x.dataset.hour});page=0;render()}};$('reset').onclick=()=>{filters=[];$('query').value='';$('typeQuery').value='';page=0;render()};$('prev').onclick=()=>{if(adminMode){void adminNavigate(true);return;}page--;render()};$('next').onclick=()=>{if(adminMode){void adminNavigate(false);return;}page++;render()};$('lang').onchange=()=>{try{localStorage.setItem('cluster-o2-lang',$('lang').value)}catch{}render()};$('bg').oninput=$('accent').oninput=theme;$('export').onclick=()=>{if(adminMode){void exportAdmin();return;}render();if(!logLoaded||!filtered.length)return;const snapshot=filtered.slice();let u=URL.createObjectURL(new Blob([snapshot.map(e=>JSON.stringify(e)).join('\n')+'\n'],{type:'application/x-ndjson'}));let a=document.createElement('a');a.href=u;a.download='cluster-log-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+snapshot.length+'.jsonl';a.click();setTimeout(()=>URL.revokeObjectURL(u),1000)};theme();
Object.assign(dict,{settings:['設定','Settings','Paramètres','設定','Ajustes','सेटिंग्स'],language:['語言','Language','Langue','言語','Idioma','भाषा'],palette:['介面配色','Interface colors','Couleurs','配色','Colores','रंग'],custom:['自訂配色','Custom colors','Couleurs personnalisées','カスタム配色','Colores personalizados','कस्टम रंग'],back:['返回預設配色','Back to presets','Retour aux préréglages','プリセットに戻る','Volver a preajustes','प्रीसेट पर लौटें']});
const presets=[['#141414',['黑','Black','Noir','黒','Negro','काला']],['#f5f5f5',['白','White','Blanc','白','Blanco','सफेद']],['#d6dadd',['晨霧灰','Mist gray','Gris brume','霧灰','Gris niebla','धूसर']],['#d9e7ee',['霧霾藍','Mist blue','Bleu brume','霧青','Azul niebla','नीला']],['#dfe7d4',['抹茶綠','Matcha','Matcha','抹茶','Matcha','हरा']],['#e7e0ef',['薰衣草','Lavender','Lavande','ラベンダー','Lavanda','लैवेंडर']],['#f7f4e6',['暖米色','Warm beige','Beige chaud','暖ベージュ','Beige cálido','बेज']],['#efdadd',['珊瑚粉','Coral pink','Rose corail','珊瑚ピンク','Rosa coral','गुलाबी']],['#100719',['極夜紫','Polar purple','Violet polaire','極夜紫','Violeta polar','बैंगनी']]];
let hsv=[0,0,.96];const hex=a=>'#'+a.map(v=>Math.round(v).toString(16).padStart(2,'0')).join('');function toHSV(a){let [r,g,b]=a.map(x=>x/255),v=Math.max(r,g,b),d=v-Math.min(r,g,b),h=d===0?0:v===r?((g-b)/d+6)%6:v===g?(b-r)/d+2:(r-g)/d+4;return [h*60,v?d/v:0,v]}
function fromHSV([h,s,v]){let f=n=>{let k=(n+h/60)%6;return 255*(v-v*s*Math.max(0,Math.min(k,4-k,1)))};return [f(5),f(3),f(1)].map(Math.round)}
function apply(a){$('bg').value=hex(a);let f=contrast(a,[255,255,255])>contrast(a,[0,0,0])?[255,255,255]:[0,0,0];$('accent').value=hex(mix(a,f,.62));try{localStorage.setItem('cluster-o2-palette',hex(a))}catch{}theme();drawPal()}
let appearanceDialog;
function drawPal(){let custom=!$('customPanel').hidden;$('palTitle').textContent=tr(custom?'custom':'palette');$('palGrid').innerHTML=presets.map(([c,n],i)=>{let a=rgb(c),f=contrast(a,[255,255,255])>contrast(a,[0,0,0])?[255,255,255]:[0,0,0],ink=css(f),mid=css(mix(a,f,.45));return `<button class="palitem" data-preset="${i}" aria-pressed="${c===$('bg').value}"><div class="swatch ${c===$('bg').value?'selected':''}" style="background:${c};color:${ink}">${c===$('bg').value?'<span style="position:absolute;right:6px;top:3px">✓</span>':''}<i style="width:42%;background:${ink}"></i><div class="mini" style="background:${css(mix(a,f,.07))}"><i style="width:65%;background:${ink}"></i><i style="width:45%;background:${mid}"></i><i style="width:25%;margin-left:auto;background:${mid};height:7px;border-radius:8px"></i></div></div><span>${n[+$('lang').value]}</span></button>`}).join('');appearanceDialog?.refresh()}
function sync(){let a=fromHSV(hsv);['r','g','b'].forEach((k,i)=>$(k).value=a[i]);$('hue').value=Math.round(hsv[0])%360;$('sv').style.background=`linear-gradient(to top,#000,transparent),linear-gradient(to right,#fff,transparent),hsl(${hsv[0]},100%,50%)`;$('cursor').style.left=hsv[1]*100+'%';$('cursor').style.top=(1-hsv[2])*100+'%'}
function mode(c){$('presets').hidden=c;$('customPanel').hidden=!c;$('paletteDialog').classList.toggle('customdialog',c);if(c){hsv=toHSV(rgb($('bg').value));sync()}drawPal()}
$('paletteOpen').onclick=()=>{settingsOpen(false);appearanceDialog.reset();$('paletteDialog').showModal()};$('palClose').onclick=()=>$('paletteDialog').close();$('customOpen').onclick=()=>mode(true);$('back').onclick=()=>mode(false);$('palGrid').onclick=e=>{let b=e.target.closest('[data-preset]');if(b)apply(rgb(presets[+b.dataset.preset][0]))};$('hue').oninput=()=>{hsv[0]=+$('hue').value;sync();apply(fromHSV(hsv))};function pick(e){let r=$('sv').getBoundingClientRect(),cl=x=>Math.max(0,Math.min(1,x));hsv[1]=cl((e.clientX-r.left)/r.width);hsv[2]=1-cl((e.clientY-r.top)/r.height);sync();apply(fromHSV(hsv))}$('sv').onpointerdown=e=>{$('sv').setPointerCapture(e.pointerId);pick(e)};$('sv').onpointermove=e=>{if($('sv').hasPointerCapture(e.pointerId))pick(e)};$('sv').onkeydown=e=>{if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return;e.preventDefault();let i=e.key==='ArrowLeft'||e.key==='ArrowRight'?1:2;hsv[i]=Math.max(0,Math.min(1,hsv[i]+(['ArrowRight','ArrowUp'].includes(e.key)?.02:-.02)));sync();apply(fromHSV(hsv))};['r','g','b'].forEach(k=>$(k).onchange=()=>{let a=['r','g','b'].map(k=>Math.max(0,Math.min(255,Math.round(+$(k).value||0))));hsv=toHSV(a);sync();apply(a)});$('lang').onchange=()=>{try{localStorage.setItem('cluster-o2-lang',$('lang').value)}catch{}render();drawPal();$('languageDialog').close()};document.querySelectorAll('[data-lang-choice]').forEach(button=>button.onclick=()=>{$('lang').value=button.dataset.langChoice;$('lang').dispatchEvent(new Event('change'))});try{let l=localStorage.getItem('cluster-o2-lang');if(/^[0-5]$/.test(l||''))$('lang').value=l}catch{};let saved;try{saved=localStorage.getItem('cluster-o2-palette')}catch{}apply(rgb(/^#[0-9a-f]{6}$/i.test(saved||'')?saved:'#000000'));
ClusterStyle.restore();
appearanceDialog=ClusterStyle.bindDialog({language:()=>+$('lang').value,showPalette:()=>mode(false)});

try{const lang=localStorage.getItem('cluster-o2-lang');if(/^[0-5]$/.test(lang||''))$('lang').value=lang}catch{};render();
Object.assign(dict,{chat:['聊天室','Chat','Discussion','チャット','Chat','चैट'],permissionUnavailable:['權限模組無法載入','Permission module unavailable','Module indisponible','権限モジュール利用不可','Módulo no disponible','अनुमति मॉड्यूल अनुपलब्ध']});
let loadingJobs=new Map(),showTimer,hideTimer,shownAt=0;
function progressJob(total,immediate=false){const key=Symbol();loadingJobs.set(key,{done:0,total});clearTimeout(hideTimer);if(loadingJobs.size===1&&$('globalLoader').hidden){clearTimeout(showTimer);showTimer=setTimeout(()=>{if(loadingJobs.size){$('globalLoader').hidden=false;shownAt=performance.now();updateLoading()}},160);}if(immediate&&$('globalLoader').hidden){clearTimeout(showTimer);$('globalLoader').hidden=false;shownAt=performance.now()}updateLoading();return {step(){const job=loadingJobs.get(key);if(job){job.done=Math.min(job.total,job.done+1);updateLoading();}},finish(){loadingJobs.delete(key);if(loadingJobs.size)updateLoading();else{clearTimeout(showTimer);window.clusterProgress?.(1,1);if(!$('globalLoader').hidden){$('globalProgress').value=100;$('globalPercent').textContent='100%';hideTimer=setTimeout(()=>{if(!loadingJobs.size)$('globalLoader').hidden=true},Math.max(0,250-(performance.now()-shownAt)));}}}};}
function updateLoading(){let done=0,total=0;for(const j of loadingJobs.values()){done+=j.done;total+=j.total;}if(!total)return;const p=Math.round(done/total*100);$('globalProgress').value=p;$('globalPercent').textContent=p+'%';window.clusterProgress?.(done,total);}
let permissionWorkspace=null,permissionLoading=null,permissionEpoch=0,workspaceViewKey=null;
let extensionWorkspace=null,extensionLoading=null,extensionEpoch=0,activeExtModuleId=null,extSidebarEntries=[];
if('scrollRestoration' in history)history.scrollRestoration='manual';
function closePermissions(){closeNotes();mapStorePromise?.then(s=>s.close()).catch(()=>{});mapStorePromise=null;noteChat=null;$('chatFrame').contentWindow?.clusterChatDispose?.();permissionEpoch++;permissionLoading=null;permissionWorkspace?.dispose();permissionWorkspace=null;$('permissionHost').replaceChildren();$('wpsHost').replaceChildren();$('lpsHost').replaceChildren();extensionEpoch++;extensionWorkspace?.dispose();extensionWorkspace=null;activeExtModuleId=null;extSidebarEntries=[];$('extensionModuleNav')?.replaceChildren();$('extensionModuleWorkspace')?.replaceChildren();}
const signOutEventKey='cluster-o2:session-signed-out';
const accountScope=account=>JSON.stringify([account.kind||'google',account.id]);
Object.assign(dict,{
 fullPermission:['開放完全權限','Full permissions','Autorisations complètes','全権限を許可','Permisos completos','पूर्ण अनुमतियाँ'],
 fullPermissionConfirm:['啟用後，已授權的普通命令及掛載資料操作可略過一般權限詢問與拒絕。帳號、模組授權、原生檔案、付費及安全限制仍生效。確定啟用？','Enable full permissions? Ordinary command and mounted-resource policies may be bypassed; identity, module grants, native access, billing and safety checks remain enforced.','Activer les autorisations complètes ? Les règles ordinaires peuvent être ignorées ; identité, modules, accès natif, facturation et sécurité restent contrôlés.','全権限を許可しますか？通常の操作規則を省略しますが、本人確認、モジュール、ネイティブアクセス、課金、安全制限は維持します。','¿Activar permisos completos? Se omiten las reglas ordinarias; identidad, módulos, acceso nativo, facturación y seguridad se mantienen.','पूर्ण अनुमतियाँ चालू करें? सामान्य नियम छोड़े जा सकते हैं; पहचान, मॉड्यूल, मूल फ़ाइल पहुँच, भुगतान और सुरक्षा लागू रहेंगे।'],
 lpsFullPermissionConfirm:['同時允許同帳號任何登入裝置在下列已配對電腦註冊及執行 LPS 命令，不再逐次確認，包含可能的寫入與刪除。未列出的電腦不會獲得授權：','Also allow this account to register and execute LPS commands on the paired PCs below without per-command confirmation, including possible writes and deletes. Unlisted PCs are not authorized:','Autoriser aussi les commandes LPS sur les PC associés ci-dessous sans confirmation individuelle, écriture et suppression possibles. Les autres PC ne sont pas autorisés :','次のペアリング済み PC で LPS コマンドを個別確認なしに登録・実行（書き込み・削除を含む可能性）。一覧外の PC は承認しません：','También permitir registrar y ejecutar comandos LPS en estos PC vinculados sin confirmación individual, con posible escritura o borrado. Los demás PC no se autorizan:','इन युग्मित PC पर बिना हर बार पुष्टि के LPS आदेश पंजीकृत व निष्पादित करने दें, लेखन/हटाना संभव है। अन्य PC अधिकृत नहीं होंगे:'],
 fullPermissionError:['無法更新完全權限，請重試。','Unable to update full permissions.','Impossible de modifier les autorisations.','権限を更新できません。','No se pudieron actualizar los permisos.','अनुमतियाँ अपडेट नहीं हुईं।']
});
let fullModePending=false;
async function permissionPolicyFor(actor){
 const {createPolicy}=await import('/assets/command-core/policy.mjs');
 if(!account||adminMode||accountScope(account)!==actor)throw Error('SESSION_CLOSED');
 return createPolicy({storage:localStorage,actorId:actor});
}
async function lpsFullClient(){
 if(account?.kind==='visitor')return null;
 const {createLpsClient}=await import('/assets/lps/gateway.mjs');
 return createLpsClient();
}
async function refreshFullMode(){
 const button=$('fullPermissionToggle');
 button.hidden=adminMode||!account;
 if(button.hidden){button.disabled=true;button.setAttribute('aria-checked','false');return;}
 const actor=accountScope(account);try{
  const policy=await permissionPolicyFor(actor),state=policy.read();
  const client=await lpsFullClient();const full=client?await client.fullStatus().catch(()=>null):null;
  if(!account||accountScope(account)!==actor)return;
  button.setAttribute('aria-checked',String(state.fullPermission||Boolean(full?.device_ids?.length)));
  button.disabled=fullModePending;
 }catch{button.disabled=true;button.setAttribute('aria-checked','false');}
}
$('fullPermissionToggle').onclick=async event=>{
 if(!event.isTrusted||adminMode||!account||fullModePending)return;
 const actor=accountScope(account);fullModePending=true;$('fullPermissionToggle').disabled=true;
 try{
  const policy=await permissionPolicyFor(actor),initial=policy.read(),client=await lpsFullClient();
  const full=client?await client.fullStatus().catch(()=>null):null;
  const enable=!initial.fullPermission&&!full?.device_ids?.length;
  const devices=client&&enable?await client.listDevices().catch(()=>[]):[];
  const targets=devices.filter(d=>d.bound&&!d.revoked&&d.status!=='UNBOUND');
  const prompt=tr('fullPermissionConfirm')+(targets.length?'\n\n'+tr('lpsFullPermissionConfirm')+'\n'+targets.map(d=>d.name+' · '+d.device_id).join('\n'):'');
  if(enable&&!window.confirm(prompt))return;
  const session=await api('auth/session');
  if(!account||accountScope(account)!==actor||account.id!==session.id)throw Error('SESSION_CLOSED');
  if(!navigator.locks?.request)throw Error('POLICY_UNAVAILABLE');
  if(client&&(targets.length||full?.device_ids?.length)){
   if(!full)throw Error('LPS_AUTHORITY_UNAVAILABLE');
   await client.setFullAuthority({deviceIds:enable?targets.map(d=>d.device_id):[],expectedGeneration:full.generation});
  }
  await navigator.locks.request('cluster-o2:wps-policy:'+actor,()=>{
   if(!account||accountScope(account)!==actor)throw Error('SESSION_CLOSED');
   const state=policy.setFullPermission(enable,initial.revision);
   collector?.addEvent({plugin_id:'command-core',task_id:'policy.full-permission',category:'SECURITY',event_type:'FULL_PERMISSION_UPDATED',status:'SUCCESS',message:'User changed full-permission mode.',attributes:{source:'ui/workspace.js',enabled:state.fullPermission,revision:state.revision}});
  });
  permissionWorkspace?.refreshWps();
 }catch{showStatus('fullPermissionError');}
 finally{fullModePending=false;void refreshFullMode();}
};
addEventListener('storage',event=>{if(account&&!adminMode&&event.key==='cluster-o2:commands:'+accountScope(account))void refreshFullMode();});

function leaveSession(){
 account=null;
 void refreshFullMode();
 closePermissions();
 location.replace('/signin');
}
addEventListener('storage',event=>{
 if(event.key!==signOutEventKey||!event.newValue||!account||adminMode)return;
 let signOut;
 try{signOut=JSON.parse(event.newValue);}catch{return;}
 if(signOut?.scope===accountScope(account)&&Number.isFinite(signOut.at)&&signOut.at>=performance.timeOrigin)leaveSession();
});
let currentPage='logs';
Object.assign(dict,{adminProvider:['供應商','Providers','Fournisseurs','プロバイダー','Proveedores','प्रदाता'],adminParameter:['參數','Parameters','Paramètres','パラメーター','Parámetros','पैरामीटर']});
dict.adminSystem=['管理員系統','Admin system','Administration','管理者システム','Administración','प्रशासन'];
const catalogPages=['provider','parameter','adminSystem'];
let adminCatalog=null,catalogEpoch=0;
function closeAdminCatalog(){++catalogEpoch;adminCatalog?.dispose();adminCatalog=null;}
async function openAdminCatalog(page){
 const epoch=++catalogEpoch;
 if(!$('adminCatalogStyle')){
  const link=document.createElement('link');link.id='adminCatalogStyle';link.rel='stylesheet';link.href='/assets/admin-catalog.css';document.head.append(link);
 }
 try{
  const {mountAdminCatalog}=await import('/assets/admin-catalog.mjs');
  if(epoch!==catalogEpoch||currentPage!==page||!account)return;
  adminCatalog=mountAdminCatalog($(page+'Workspace'),{page,request:adminRequest,language:()=>+$('lang').value});
 }catch{if(epoch===catalogEpoch)$(page+'Workspace').textContent=tr('databaseUnavailable');}
}
let databaseManagement=null,databaseManagementEpoch=0;
function closeDatabaseManagement(){++databaseManagementEpoch;databaseManagement?.dispose();databaseManagement=null;}
async function openDatabaseManagement(){
 if(!adminMode||!account||databaseManagement)return;
 const epoch=++databaseManagementEpoch;
 try{
  if(!document.getElementById('databaseManagementStyle')){
   const link=document.createElement('link');link.id='databaseManagementStyle';link.rel='stylesheet';link.href='/assets/database-management.css';document.head.append(link);
  }
  const {mountDatabaseManagement}=await import('/assets/database-management.mjs');
  if(epoch!==databaseManagementEpoch||!account||currentPage!=='database-management')return;
  databaseManagement=mountDatabaseManagement($('databaseWorkspace'),{request:adminRequest,language:()=>+$('lang').value});
 }catch{if(epoch===databaseManagementEpoch)$('databaseWorkspace').textContent=tr('databaseUnavailable');}
}

let noteWorkspace=null,noteEpoch=0,noteEditorOpen=false,noteBackPending=false,noteMapName='',noteMapPanelOpen=false;
let noteChat=null,noteChatBusy=false,noteChatSuspended=false,noteAttachmentOpened=false,mapStorePromise=null;
const noteChatVisible=()=>currentPage==='notes'&&noteChat?.type==='chat'&&!noteChatSuspended;
const noteAttachmentVisible=()=>currentPage==='notes'&&noteChat?.type==='attachment'&&!noteChatSuspended;
const chatVisible=()=>currentPage==='chat'||noteChatVisible();
const chatFrameVisible=()=>chatVisible()||noteAttachmentVisible();
// A same-document history entry lets Android's native Back (and browser Back)
// return to the note list without leaving the authenticated workspace.
// The marker contains no account or document data. Sidebar switches keep the
// per-tab note position; a Back while another plugin is visible leaves it alone.
const noteHistoryKey='clusterNoteEditor';
function syncNoteToolbar(){
 const show=currentPage==='notes'&&noteEditorOpen&&!noteChatVisible();
 $('workspaceNoteBack').hidden=!show;
 const title=$('workspaceMapName'),toggle=$('workspaceMapToggle');
 document.body.toggleAttribute('data-map-toolbar',show);
 title.hidden=toggle.hidden=!show;
 title.textContent=show?noteMapName:'';title.title=show?noteMapName:'';
 toggle.setAttribute('aria-expanded',String(show&&noteMapPanelOpen));
}
function noteMapPanelChanged(open){noteMapPanelOpen=Boolean(open);syncNoteToolbar()}
$('workspaceMapToggle').onclick=()=>{if(currentPage==='notes'&&noteEditorOpen&&!noteChat)noteWorkspace?.toggleMapPanel()};
function noteEditorChanged(open,state){
 if(!open&&state?.ready&&!state.restoring&&noteChat&&currentPage==='notes'){noteChat=null;saveMapRoute();mapSurface()}
 noteEditorOpen=open;noteMapName=open?state?.name||'':'';if(!open)noteMapPanelOpen=false;syncNoteToolbar();
 if(currentPage==='notes'&&open&&!history.state?.[noteHistoryKey]){
  try{history.pushState({...history.state,[noteHistoryKey]:true},'');}catch{/* toolbar still works if history is unavailable */}
 }
}
$('workspaceNoteBack').onclick=()=>{
 if(currentPage!=='notes'||!noteEditorOpen||noteBackPending)return;
 if(history.state?.[noteHistoryKey]){
  noteBackPending=true;history.back();
 }else noteWorkspace?.returnToList();
};
addEventListener('popstate',e=>{
 noteBackPending=false;
 if(currentPage==='notes'&&noteChat&&!e.state?.clusterMindMapChat){void returnFromMapChat(false);return}
 if(currentPage==='notes'&&!e.state?.[noteHistoryKey])noteWorkspace?.returnToList();
});
function closeNotes(){
 noteEpoch++;noteWorkspace?.dispose();noteWorkspace=null;noteEditorOpen=false;noteMapName='';noteMapPanelOpen=false;syncNoteToolbar();
}
async function openNotes(){
 if(noteWorkspace){noteWorkspace.refreshBackup?.();return;}
 const epoch=++noteEpoch;
 try{
  const [{attachMindMapNote},interaction]=await Promise.all([import('/assets/mind-map-note/index.mjs'),workspaceModalGuard]);
  if(epoch===noteEpoch&&currentPage==='notes'&&account&&!adminMode)
   noteWorkspace=attachMindMapNote($('notesWorkspace'),{accountId:JSON.stringify([account.kind||'google',account.id]),language:+$('lang').value,interaction,onEditorChange:noteEditorChanged,mapHost:{auditBackup:(event,status,code)=>collector?.addEvent({plugin_id:'mind-map-note',task_id:'mindmap.backup',event_type:event,category:'EC',status,message:'MindMap backup lifecycle.',attributes:{source:'modules/mind-map-note/backup-store.mjs',...(code?{error_code:code}:{})}}),openMounts:()=>openModule('permissions',{preventDefault(){}}),startLoading:()=>progressJob(2,true),onPanelChange:noteMapPanelChanged,getChats:mapChatStore,auditRecycle:event=>collector?.addEvent({plugin_id:'mind-map-note',task_id:'mindmap.recycle',event_type:event,category:'EC',status:'SUCCESS',message:'MindMap recycle operation committed.',attributes:{source:'modules/mind-map-note/recycle.mjs'}}),openChat:openMapChat,openAttachment:openMapAttachment,downloadAttachment:downloadMapAttachment,renameChat:renameMapChat,resolveTitles:resolveMapTitles,ensureChat:async n=>(await mapChatStore()).ensureMapRoom(n),onGraphChange:()=>void checkMapRoute(),audit:revision=>collector?.addEvent({plugin_id:'mind-map-note',task_id:'mindmap.graph',event_type:'MINDMAP_GRAPH_COMMIT',category:'EC',status:'SUCCESS',message:'MindMap graph committed.',attributes:{revision,source:'modules/mind-map-note/canvas.mjs'}})}});
   if(epoch===noteEpoch&&currentPage==='notes'&&!noteChat)void restoreMapRoute();
 }catch{
  if(epoch===noteEpoch&&currentPage==='notes')collector?.add('NOTE_INIT_FAILED','Mind Map Note initialization failed.');
 }
}
const mapActor=()=>JSON.stringify([account.kind||'google',account.id]);
async function mapChatStore(){
 if(!account||adminMode)throw Error('SESSION_CLOSED');
 if(!mapStorePromise){const actor=mapActor();mapStorePromise=import('/assets/chat/storage.mjs').then(m=>m.openChatStore(actor)).catch(e=>{mapStorePromise=null;throw e})}
 return mapStorePromise;
}
async function resolveMapTitles(nodes){
 if(!nodes.some(n=>n.type==='chat'))return nodes;const store=await mapChatStore();return Promise.all(nodes.map(async n=>n.type==='chat'?{...n,name:await store.mapTitle(n.chatId,{note:n.note,node:n.id})||n.name}:n));
}
async function renameMapChat(node,name){if($('chatWorkspace').dataset.chatState==='ready'){if(!await $('chatFrame').contentWindow.clusterMindMapRename(node,name))throw Error('CHAT_BUSY');return}const store=await mapChatStore();if(await store.mapTitle(node.chatId,{note:node.note,node:node.id})!==null)await store.rename(node.chatId,name)}
async function saveMapChatTitle(roomId,name,scope){
 if(!account||!scope||!scope.note||!scope.node)return;const match=[null,scope.note,scope.node];
 const actor=mapActor();let db;
 try{
  const [{openDb},{createGraphStore}]=await Promise.all([import('/assets/mind-map-note/loading.mjs'),import('/assets/mind-map-note/graph.mjs')]);db=await openDb();
  if(!account||mapActor()!==actor)return;
  const g=createGraphStore(db,actor,match[1],{onCommit:revision=>{try{const c=new BroadcastChannel('cluster-o2:mindmap:'+JSON.stringify([actor,match[1]]));c.postMessage({revision});c.close()}catch{}}});
  const r=await g.read(match[2]);if(r.node.chatId!==roomId||r.node.name===name)return;await g.mutate(r.revision,[{op:'rename',id:match[2],name:name.slice(0,120)}]);
 }catch{/* concurrent graph edit remains authoritative; canvas resolves committed Chat title */}finally{db?.close()}
}
const mapRouteKey=()=> 'cluster-o2:map-chat-route:'+mapActor();
function saveMapRoute(){if(!account)return;try{if(noteChat)sessionStorage.setItem(mapRouteKey(),JSON.stringify({note:noteChat.node.note,id:noteChat.node.id,type:noteChat.type}));else sessionStorage.removeItem(mapRouteKey())}catch{}}
async function restoreMapRoute(){
 if(noteChat||noteChatBusy||!account||currentPage!=='notes')return;
 let loc;try{loc=JSON.parse(sessionStorage.getItem(mapRouteKey())||'null')}catch{return}if(!loc)return;
 const actor=mapActor(),epoch=noteEpoch;let db;
 try{const [{openDb},{createGraphStore}]=await Promise.all([import('/assets/mind-map-note/loading.mjs'),import('/assets/mind-map-note/graph.mjs')]);db=await openDb();const {node}=await createGraphStore(db,actor,loc.note).read(loc.id);
  if(!account||mapActor()!==actor||currentPage!=='notes'||noteEpoch!==epoch||noteChat)return;
  noteChat={node,type:node.type};noteChatSuspended=true;await resumeMapChat();
 }catch{if(account&&mapActor()===actor&&currentPage==='notes')saveMapRoute()}finally{db?.close()}
}
async function currentMapNode(node){
 const actor=mapActor(),[{openDb},{createGraphStore}]=await Promise.all([import('/assets/mind-map-note/loading.mjs'),import('/assets/mind-map-note/graph.mjs')]);const db=await openDb();try{const r=await createGraphStore(db,actor,node.note).read(node.id);if(!account||mapActor()!==actor)throw Error('SESSION_CLOSED');return r.node}finally{db.close()}
}
async function checkMapRoute(){const saved=noteChat;if(!saved||currentPage!=='notes')return;try{await currentMapNode(saved.node)}catch{if(noteChat===saved&&!noteChatBusy)await returnFromMapChat()}}
async function waitMapFrame(){
 openChat();for(let i=0;i<250;i++){if($('chatWorkspace').dataset.chatState==='ready')return $('chatFrame').contentWindow;if($('chatWorkspace').dataset.chatState==='error')break;await new Promise(r=>setTimeout(r,100))}
 throw Error('CHAT_UNAVAILABLE');
}
function syncMapAttachmentLayer(){
 const overlay=noteAttachmentVisible(),frame=$('chatFrame');
 document.body.toggleAttribute('data-map-attachment',overlay);
 frame.contentWindow?.clusterMindMapOverlay?.(overlay,getComputedStyle(document.documentElement).colorScheme);
 $('notesWorkspace').inert=overlay;
}
function mapSurface(){
 syncMapAttachmentLayer();
 $('notesWorkspace').hidden=currentPage!=='notes'||noteChatVisible();
 $('chatWorkspace').hidden=!chatFrameVisible();
 $('chatFrame').contentWindow?.clusterChatSurfaceVisible?.(chatVisible());
 syncNoteToolbar();syncChatToolbar();syncChatModal();
}
async function openMapChat(node){
 if(currentPage!=='notes'||noteChatBusy)return;
 noteChatBusy=true;
 try{const frame=await waitMapFrame();if(currentPage!=='notes')return;
  if(!await frame.clusterMindMapRoom(node))throw Error('CHAT_BUSY');
  noteChat={type:'chat',node};noteChatSuspended=false;saveMapRoute();if(!history.state?.clusterMindMapChat)history.pushState({...history.state,clusterMindMapChat:true},'');mapSurface();
 }finally{noteChatBusy=false}
}
async function leaveMapRoom(){try{const frame=await waitMapFrame();const ok=await frame.clusterMindMapRoom(null);if(ok&&noteChat)noteChatSuspended=true;return ok}catch{return false}}
async function resumeMapChat(){
 if(!noteChat||noteChatBusy)return;const saved=noteChat;noteChatBusy=true;
 try{saved.node=await currentMapNode(saved.node);const frame=await waitMapFrame();if(currentPage!=='notes'||noteChat!==saved)return;
  if(saved.type==='chat'&&!await frame.clusterMindMapRoom(saved.node))throw Error('CHAT_BUSY');
  if(saved.type==='attachment'){noteChatSuspended=false;mapSurface();const opened=await frame.clusterMindMapPreview(saved.node);if(noteChat!==saved||currentPage!=='notes')return;if(!opened)throw Error('CHAT_ATTACHMENT_MISSING')}
  noteChatSuspended=false;
  if(!history.state?.clusterMindMapChat)history.pushState({...history.state,[noteHistoryKey]:true,clusterMindMapChat:true},'');mapSurface();
 }catch{if(noteChat===saved){noteChat=null;saveMapRoute();mapSurface()}}finally{noteChatBusy=false;syncChatModal()}
}
async function returnFromMapChat(useHistory=true){
 if(!noteChat||noteChatBusy&&noteChat.type!=='attachment')return;
 // Leave the frame on its existing background room lifecycle; switching to
 // regular Chat explicitly restores the ordinary room and its scroll anchor.
 const wasAttachment=noteChat.type==='attachment';noteChat=null;noteChatSuspended=false;noteAttachmentOpened=false;if(wasAttachment)$('chatFrame').contentWindow?.clusterMindMapClosePreview?.();saveMapRoute();mapSurface();if(useHistory&&history.state?.clusterMindMapChat)history.back();
}
$('workspaceMapBack').onclick=()=>void returnFromMapChat();
async function withMapGraph(node,fn){
 const actor=mapActor(),[{openDb},{createGraphStore}]=await Promise.all([import('/assets/mind-map-note/loading.mjs'),import('/assets/mind-map-note/graph.mjs')]);
 const db=await openDb();
 try{if(!account||mapActor()!==actor)throw Error('SESSION_CLOSED');return await fn(createGraphStore(db,actor,node.note),actor)}finally{db.close()}
}
async function downloadMapAttachment(node){
 const current=await currentMapNode(node),actor=mapActor(),store=await mapChatStore();
 let blob,name;
 if(current.ownedFile){
  const {ownedFiles}=await import('/assets/mind-map-note/graph.mjs'),rows=ownedFiles(current);
  const read=f=>withMapGraph(current,g=>g.ownedChunks(current.id,store.mindMapFileCodec(current.note,current.id,f.version,f.id),0,f.size,f.id)).then(r=>r.parts);
  if(rows.length>1){const {buildNativeFilesZip,nativeFileNames}=await import('/assets/chat/history-zip.mjs');blob=await buildNativeFilesZip(rows,read);name=nativeFileNames([current.name+'.zip'])[0]}
  else{const f=rows[0];name=f.name;blob=new Blob(await read(f),{type:f.type||'application/octet-stream'})}
 }else{
  const f=await store.attachmentDescriptor(current.ref.roomId,current.ref.seq,current.ref.fileId);name=f.name;
  if(f._chunked)blob=await store.markdownBlob(current.ref.roomId,f);else{const x=await store.file(current.ref.roomId,f),raw=atob(x.data.split(',')[1]);blob=new Blob([Uint8Array.from(raw,c=>c.charCodeAt(0))],{type:f.type})}
 }
 if(!account||mapActor()!==actor||currentPage!=='notes')throw Error('SESSION_CLOSED');
 const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
async function openMapAttachment(node){
 if(currentPage!=='notes'||noteChatBusy)return;noteChatBusy=true;let pushed=false,route;
 try{const frame=await waitMapFrame();if(currentPage!=='notes')return;
  node=await currentMapNode(node);if(currentPage!=='notes')return;
  route=noteChat={type:'attachment',node};noteChatSuspended=false;saveMapRoute();
  if(!history.state?.clusterMindMapChat){history.pushState({...history.state,clusterMindMapChat:true},'');pushed=true}mapSurface();
  const opened=await frame.clusterMindMapPreview(node);if(noteChat!==route||currentPage!=='notes')return;if(!opened)throw Error('MINDMAP_ATTACHMENT_MISSING');
 }catch(e){if(route&&(noteChat!==route||currentPage!=='notes'))return;noteChat=null;noteChatSuspended=false;noteAttachmentOpened=false;saveMapRoute();mapSurface();if(pushed&&history.state?.clusterMindMapChat)history.replaceState({...history.state,clusterMindMapChat:false},'');throw e}finally{noteChatBusy=false;syncChatModal()}
}
const commandPages=new Set(['logs','permissions','wps','lps']);
function setSidebarGroup(toggleId,itemsId,open){
 $(toggleId).setAttribute('aria-expanded',String(open));$(itemsId).hidden=!open;
}
function syncCommandNav(page){
 if(adminMode||$('commandNavGroup').hidden)return;
 const active=commandPages.has(page);$('commandToggle').toggleAttribute('data-current',active);
}
function switchPage(page){
 const restricted=['database-management',...catalogPages];
 if(adminMode&&(!['logs',...restricted].includes(page)||restricted.includes(page)&&!account)||!adminMode&&restricted.includes(page)||page==='notes'&&!account)return;
 if(catalogPages.includes(currentPage)&&page!==currentPage)closeAdminCatalog();
 if(currentPage==='database-management'&&page!=='database-management')closeDatabaseManagement();
 if(currentPage==='notes'&&page!=='notes'){if(noteAttachmentVisible()){$('chatFrame').contentWindow?.clusterMindMapClosePreview?.();noteChatSuspended=true;noteAttachmentOpened=false}if(noteWorkspace?.hasBackground?.())noteWorkspace.suspend();else closeNotes()}
 if(currentPage==='permissions'&&page!=='permissions')permissionWorkspace?.savePosition();
 if(currentPage==='ext-modules'&&page!=='ext-modules')extensionWorkspace?.closeGuide();
 if(currentPage==='ext-view'&&page!=='ext-view'){extensionWorkspace?.unmountUiFrame();activeExtModuleId=null;}
 currentPage=page;document.body.dataset.workspaceView=page;syncMapAttachmentLayer();
 if(workspaceViewKey&&page!=='ext-view')try{localStorage.setItem(workspaceViewKey,page)}catch{}
 for(const [key,main,nav] of [['chat','chatWorkspace','chatNav'],['notes','notesWorkspace','notesNav'],['logs','logPage','logNav'],['database-management','databaseWorkspace','databaseManagementNav'],['provider','providerWorkspace','providerNav'],['parameter','parameterWorkspace','parameterNav'],['adminSystem','adminSystemWorkspace','adminSystemNav'],['permissions','permissionWorkspace','permissionNav'],['wps','wpsWorkspace','wpsNav'],['lps','lpsWorkspace','lpsNav']]){
  $(main).hidden=key==='chat'?!chatFrameVisible():key==='notes'?page!=='notes'||noteChatVisible():key!==page;if(key===page)$(nav).setAttribute('aria-current','page');else $(nav).removeAttribute('aria-current');
 }
 syncCommandNav(page);
 $('extensionWorkspace').hidden=!(page==='ext-api'||page==='ext-modules');
 $('extensionModuleWorkspace').hidden=page!=='ext-view';
 if(page==='ext-api')$('extApiNav')?.setAttribute('aria-current','page');else $('extApiNav')?.removeAttribute('aria-current');
 if(page==='ext-modules')$('extModulesNav')?.setAttribute('aria-current','page');else $('extModulesNav')?.removeAttribute('aria-current');
 renderExtensionModuleNav(extSidebarEntries);
 $('chatFrame').contentWindow?.clusterChatSurfaceVisible?.(chatVisible());
 syncNoteToolbar();syncChatToolbar();syncChatModal();if(page==='permissions')permissionWorkspace?.restorePosition();else {window.scrollTo(0,0);if(page==='wps')permissionWorkspace?.refreshWps();else if(page==='lps')permissionWorkspace?.refreshLps();else if(page==='chat')openChat();else if(page==='notes'){void openNotes();if(noteChat)void resumeMapChat();}else if(page==='logs'&&account)load();else if(page==='database-management')void openDatabaseManagement();else if(catalogPages.includes(page)&&!adminCatalog)void openAdminCatalog(page);}
}
const EXT_ICON_PATHS={
 api:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M8 14l-2 2 2 2M16 14l2 2-2 2M13 13l-2 6"/>',
 terminal:'<rect x="2" y="3" width="20" height="18" rx="2"/><path d="m6 9 4 3-4 3M12 16h5"/>',
 layers:'<path d="m12 2 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 17l9 5 9-5"/>',
 file:'<path d="M6 2h8l5 5v15H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z"/><path d="M14 2v6h5M8 13h8M8 17h6"/>',
 modules:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M17.5 14v7m-3.5-3.5h7"/>',
};
function extLabel(value){
 if(typeof value==='string')return value;
 if(!value||typeof value!=='object')return '';
 const key=['zh','en','fr','ja','es','hi'][+$('lang').value]||'zh';
 return value[key]||value.zh||value.en||Object.values(value)[0]||'';
}
function renderExtensionModuleNav(entries){
 extSidebarEntries=Array.isArray(entries)?entries:[];
 const container=$('extensionModuleNav');
 if(!container)return;
 container.replaceChildren();
 for(const item of extSidebarEntries){
  const btn=document.createElement('button');
  btn.type='button';
  btn.className='ext-nav-item';
  btn.dataset.extModuleId=item.id;
  if(currentPage==='ext-view'&&activeExtModuleId===item.id)btn.setAttribute('aria-current','page');
  const iconSvg=EXT_ICON_PATHS[item.sidebar?.icon]||EXT_ICON_PATHS.modules;
  btn.innerHTML=`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${iconSvg}</svg>`;
  const label=document.createElement('span');
  label.textContent=extLabel(item.sidebar?.title||item.name||item.id);
  btn.append(label);
  btn.onclick=()=>void openExtensionPage('ext-view',item.id);
  container.append(btn);
 }
}
async function loadExtensionSidebarMetadata(){
 if(!account||adminMode)return;
 const actor=JSON.stringify([account.kind||'google',account.id]),epoch=extensionEpoch;
 try{
  const {readEnabledSidebarMetadata}=await import('/assets/extensions/storage.mjs');
  const entries=await readEnabledSidebarMetadata(actor);
  if(epoch===extensionEpoch&&account)renderExtensionModuleNav(entries);
 }catch(err){
  collector?.add('EXT_STORAGE_UNAVAILABLE',err?.code||'STORAGE_UNAVAILABLE');
 }
}
async function ensureExtensionWorkspace(){
 if(extensionWorkspace)return extensionWorkspace;
 if(extensionLoading)return extensionLoading;
 const epoch=extensionEpoch,owner=account,actor=JSON.stringify([owner.kind||'google',owner.id]);
 const live=()=>epoch===extensionEpoch&&account?.id===owner.id&&account?.kind===owner.kind;
 const job=(async()=>{
  try{
   if(!document.querySelector('link[href="/assets/extensions/panel.css"]')){
    const link=document.createElement('link');link.rel='stylesheet';link.href='/assets/extensions/panel.css';document.head.append(link);
   }
   for(const href of ['/assets/chat/attachment-cards.css','/assets/chat/code-editor.css']){
    if(!document.querySelector('link[href="'+href+'"]')){const link=document.createElement('link');link.rel='stylesheet';link.href=href;document.head.append(link);}
   }
   const {mountExtensionPanel}=await import('/assets/extensions/panel.mjs');
   if(!live())return null;
   const mounted=await mountExtensionPanel($('extensionHost'),{
    actorId:actor,
    modalGuard:await workspaceModalGuard,
    clusterVersion:document.querySelector('.brand-version')?.textContent?.trim()||null,
    getPermissionMode:async()=>{if(!live())throw Error('SESSION_CLOSED');const s=(await permissionPolicyFor(actor)).read();return {enabled:s.fullPermission,revision:s.revision};},
    language:+$('lang').value,
    audit:event=>collector?.addEvent(event),
    getPaletteVars:()=>ClusterPalette.derive($('bg').value).vars,
    getStyle:()=>ClusterStyle.getCurrent(),
    commandCoreHooks:{
     refreshWps:()=>permissionWorkspace?.refreshWps(),
     viewer:async(apiId,payload,scope)=>{
      const workspace=await ensurePermissionWorkspace();
      if(!live()||!workspace)throw Object.assign(Error('VIEWER_UNAVAILABLE'),{code:'VIEWER_UNAVAILABLE'});
      return workspace.viewer(apiId,payload,scope);
     },
     listMounts:async(payload,extra={})=>{
      const workspace=await ensurePermissionWorkspace();
      if(!live()||!workspace)throw Object.assign(Error('MOUNT_UNAVAILABLE'),{code:'MOUNT_UNAVAILABLE'});
      return workspace.listAuthorizedMounts(payload,extra);
     },
     executeWps:async(command,extra={})=>{
      const workspace=await ensurePermissionWorkspace();
      if(!live()||!workspace)throw Object.assign(Error('WPS_UNAVAILABLE'),{code:'WPS_UNAVAILABLE'});
      return workspace.executeWps(command,extra);
     },
    },
    chatAiHooks:{
     createServices:async({actorId:scopeActor,audit:extAudit,pickDocuments,approveDocumentCloud})=>{
      const [{openChatStore},{createChatService},{createExtensionAiService},{resolveProfile}]=await Promise.all([
       import('/assets/chat/storage.mjs'),
       import('/assets/chat/chat-service.mjs'),
       import('/assets/chat/extension-ai-service.mjs'),
       import('/assets/core/ai-profile.mjs'),
      ]);
      let cachedStore=null;
      const getStore=async()=>cachedStore||(cachedStore=await openChatStore(scopeActor));
      const storeProxy={
       list:async()=>{const s=await getStore();const rows=await s.summaries();return Array.isArray(rows)?rows.map(r=>({id:r.id,name:r.title||'',updatedAt:r.time??null,hasActiveTask:r.taskStatus==='RUNNING'})):[];},
       get:async id=>{const s=await getStore();const res=await s.read(id);return res?.room||res||null;},
       file:async(id,f)=>(await getStore()).file(id,f),
       save:async room=>{
        const s=await getStore();
        const lease=await s.claim?.(room.id,{waitMs:1500});
        if(!lease)throw Object.assign(Error('CHAT_ROOM_BUSY'),{code:'CHAT_ROOM_BUSY'});
        try{return await s.save(room,{keepActive:true});}finally{s.release?.(room.id);}
       },
       remove:async id=>(await getStore()).remove?.([id],{requireUnclaimed:true}),
      };
      const chatService=createChatService({store:storeProxy,actorId:scopeActor,audit:extAudit});
      const aiService=createExtensionAiService({actorId:scopeActor,resolveProfile,pickDocuments,approveDocumentCloud,request:(body,signal)=>{
       if(!live())throw Object.assign(Error('PERMISSION_DENIED'),{code:'PERMISSION_DENIED'});
       return chatRequest(body,signal);
      }});
      return {chatService,aiService};
     },
    },
    onSidebarChange:entries=>{if(live())renderExtensionModuleNav(entries);},
   });
   if(!live()){mounted.dispose();return null;}
   extensionWorkspace=mounted;
   mounted.syncTheme(ClusterPalette.derive($('bg').value).vars,ClusterStyle.getCurrent());
   return mounted;
  }catch{
   if(live())collector?.add('EXT_INIT_FAILED','Extension manager initialization failed.');
   return null;
  }finally{
   if(extensionLoading===job)extensionLoading=null;
  }
 })();
 extensionLoading=job;
 return job;
}
async function openExtensionPage(page,moduleId=null){
 if(!account||adminMode)return;
 activeExtModuleId=page==='ext-view'?moduleId:null;
 if(document.body.hasAttribute('data-sidebar-overlay'))navOpen(false);
 switchPage(page);
 const ws=await ensureExtensionWorkspace();
 if(!ws||currentPage!==page)return;
 if(page==='ext-api')ws.setView('api');
 else if(page==='ext-modules')ws.setView('modules');
 else if(page==='ext-view'&&moduleId){
  if(activeExtModuleId!==moduleId)return;
  try{await ws.mountUiFrame($('extensionModuleWorkspace'),moduleId);if(currentPage===page&&activeExtModuleId===moduleId)ws.syncTheme(ClusterPalette.derive($('bg').value).vars,ClusterStyle.getCurrent());}
  catch(err){collector?.add('EXT_MOUNT_FAILED',err?.code||'EXT_MOUNT_FAILED');switchPage('ext-modules');}
 }
}
async function hydrateExtensionCliMetadata(){
 if(!account||adminMode||extensionWorkspace)return;
 const actor=JSON.stringify([account.kind||'google',account.id]),epoch=extensionEpoch;
 try{
  const [{readEnabledCliMetadata},{registerExtensionCommands}]=await Promise.all([
   import('/assets/extensions/storage.mjs'),
   import('/assets/command-core/registry.mjs'),
  ]);
  const rows=await readEnabledCliMetadata(actor);
  if(epoch!==extensionEpoch||extensionWorkspace||!account)return;
  for(const row of rows){
   try{registerExtensionCommands(row.moduleId,row.cli);}catch{}
  }
  permissionWorkspace?.refreshWps();
 }catch(err){
  collector?.add('EXT_STORAGE_UNAVAILABLE',err?.code||'STORAGE_UNAVAILABLE');
 }
}
async function ensurePermissionWorkspace(){
 if(!account||adminMode)return null;
 if(permissionWorkspace)return permissionWorkspace;
 if(permissionLoading)return permissionLoading;
 const progress=progressJob(3),epoch=permissionEpoch,owner=account,log=collector;
 const live=()=>epoch===permissionEpoch&&account?.id===owner.id&&account?.kind===owner.kind;
 const job=(async()=>{
  try{
   const {createPermissionWorkspace}=await import('/assets/permission-host.mjs');progress.step();
   if(!live())return null;
   const attached=await createPermissionWorkspace({account:owner,language:+$('lang').value,document,collector:log,executeExtensionCli:async(request,ctx)=>{const ws=await ensureExtensionWorkspace();if(!ws)throw Object.assign(Error('EXTENSION_CLI_UNAVAILABLE'),{code:'EXTENSION_CLI_UNAVAILABLE'});return ws.manager.invokeCli(request,ctx);},verifyPluginSession:async()=>{if(!live())throw Error('SESSION_CLOSED');const session=await api('auth/session');if(!live()||session.id!==owner.id)throw Error('SESSION_CLOSED');return true;},executeArtifact:options=>{
    const execute=$('chatFrame').contentWindow?.clusterArtifactWeb;
    if(!live()||typeof execute!=='function'||$('chatWorkspace').dataset.chatState!=='ready')
     return {status:'ERROR',command:null,artifact_id:null,version:null,size:null,sha256:null,error:{code:'ARTIFACT_OPEN_CHAT_FIRST'}};
    return execute(options);
   },onProgress:()=>progress.step(),onEvent:(type,message)=>{if(live())log?.addEvent({plugin_id:'agent-bridge',task_id:'agent.connection',category:'SECURITY',event_type:type,status:/FAILED|DISCONNECTED/.test(type)?'ERROR':'SUCCESS',message,attributes:{source:'ui/agent-bridge.mjs'}})}});
   if(!live()){attached.dispose();return null;}
   permissionWorkspace=attached;attached.setLanguage(+$('lang').value);
   return attached;
  }catch{if(live())log?.add('WPS_AGENT_INIT_FAILED','Browser agent initialization failed.');return null;}
  finally{if(permissionLoading===job)permissionLoading=null;progress.finish();}
 })();
 permissionLoading=job;
 return job;
}
async function openModule(page,e){
 e.preventDefault();
 if(!account||adminMode)return;
 switchPage(page);
 if(page==='wps'&&!extensionWorkspace)void hydrateExtensionCliMetadata();
 const epoch=permissionEpoch;
 const errors=['permissionError','wpsError','lpsError'].map($);
 for(const error of errors)error.hidden=true;
 try{
  const workspace=await ensurePermissionWorkspace();
  if(epoch!==permissionEpoch)return;
  if(!workspace)throw Error('WPS_UNAVAILABLE');
  await workspace.mountViews({host:$('permissionHost'),wpsHost:$('wpsHost'),lpsHost:$('lpsHost')});
  if(epoch!==permissionEpoch)return;
  if(currentPage==='permissions')workspace.restorePosition();
  if(currentPage==='wps')workspace.refreshWps();
  if(currentPage==='lps')workspace.refreshLps();
 }catch{
  if(epoch===permissionEpoch)for(const error of errors)error.hidden=false;
 }
}
// Session recovery can resume the existing MCP bridge without opening any view.
function recoverAgent(){
 if(!account||adminMode)return;
 try{
  if(localStorage.getItem('cluster-o2:oauth-channel:'+JSON.stringify([account.kind||'google',account.id]))){
   void ensurePermissionWorkspace().then(workspace=>workspace?.startAgent()).catch(()=>{});
  }
 }catch{}
}
addEventListener('storage',e=>{if(e.key?.startsWith('cluster-o2:oauth-channel:'))recoverAgent();});
addEventListener('online',recoverAgent);addEventListener('focus',recoverAgent);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)recoverAgent();});
setInterval(recoverAgent,30000);
let chatStartupEpoch=0,chatThemeStamp='',chatWatchdog,chatOldTab=false;
const chatBootText=[['聊天室載入中','無法載入聊天室','重試'],['Loading chat','Could not load chat','Retry'],['Chargement du chat','Impossible de charger le chat','Réessayer'],['チャットを読み込み中','チャットを読み込めません','再試行'],['Cargando chat','No se pudo cargar el chat','Reintentar'],['चैट लोड हो रही है','चैट लोड नहीं हो सकी','फिर कोशिश करें']];
const chatOldTabText=['請關閉或重新整理仍在使用舊版的聊天室分頁，再試一次。','Refresh or close older chat tabs, then retry.','Actualisez ou fermez les anciens onglets de chat, puis réessayez.','旧版のチャットタブを更新するか閉じて、再試行してください。','Actualiza o cierra las pestañas antiguas del chat y vuelve a intentarlo.','पुराने चैट टैब फिर लोड करें या बंद करें, फिर कोशिश करें।'];
function syncChatTheme(){
 const frame=$('chatFrame'),panel=$('chatWorkspace'),language=+$('lang').value,bg=$('bg').value;
 const words=chatBootText[language]||chatBootText[1];
 const label=panel.dataset.chatState==='error'&&chatOldTab?(chatOldTabText[language]||chatOldTabText[1]):words[panel.dataset.chatState==='error'?1:0];
 if($('chatStartupText').textContent!==label)$('chatStartupText').textContent=label;
 if($('chatRetry').textContent!==words[2])$('chatRetry').textContent=words[2];
 const style=ClusterStyle.getCurrent(),stamp=language+':'+bg+':'+style+':'+JSON.stringify(ClusterStyle.getSettings('starlight'));
 if(stamp!==chatThemeStamp&&frame.contentDocument?.body?.dataset.ready==='true'){
  chatThemeStamp=stamp;
  frame.contentWindow?.clusterChatTheme?.(language,ClusterPalette.derive(bg).vars,style);
  if(noteAttachmentVisible())syncMapAttachmentLayer();
 }
}
// A native modal inside an iframe cannot cover or block the parent workspace chrome.
// The toolbar edits the title, while the frame owns the room draft and persistence.
let chatChrome=null,titleComposing=false;
const workspaceTitle=$('workspaceChatName');
function syncChatToolbar(){
 const show=chatVisible()&&$('chatWorkspace').dataset.chatState==='ready'&&Boolean(chatChrome?.view);
 const room=show&&chatChrome.view==='chat';
 document.body.toggleAttribute('data-chat-toolbar',show);
 document.body.toggleAttribute('data-chat-library-toolbar',show&&!room);
 workspaceTitle.hidden=!show;
 $('workspaceHistory').hidden=$('workspaceNewChat').hidden=!room||noteChatVisible();
 $('workspaceMapBack').hidden=!noteChatVisible();
 document.body.toggleAttribute('data-map-chat',noteChatVisible());
 if(!show)return;
 const kind=room?'text':'search',label=room?tr('chatName'):chatChrome.label;
 if(workspaceTitle.type!==kind){titleComposing=false;workspaceTitle.type=kind}
 workspaceTitle.readOnly=Boolean(room&&chatChrome.readonly);
 workspaceTitle.placeholder=label;
 workspaceTitle.setAttribute('aria-label',label);
 workspaceTitle.title=room?(chatChrome.value||label):label;
 if(!titleComposing&&workspaceTitle.value!==chatChrome.value)workspaceTitle.value=chatChrome.value;
}
function chatToolbarAction(action,value){
 if(!chatVisible()||!document.body.hasAttribute('data-chat-toolbar'))return;
 $('chatFrame').contentWindow?.clusterChatToolbarAction?.(action,value);
}
function forwardToolbarInput(){
 if(chatChrome?.view==='chat')chatToolbarAction('title-input',workspaceTitle.value);
 else if(chatChrome){
  chatChrome.value=workspaceTitle.value;
  chatToolbarAction('library-input',workspaceTitle.value);
 }
}
workspaceTitle.oninput=forwardToolbarInput;
workspaceTitle.oncompositionstart=()=>{titleComposing=true};
workspaceTitle.oncompositionend=()=>{
 titleComposing=false;
 forwardToolbarInput();
 if(chatChrome?.view==='chat'&&document.activeElement!==workspaceTitle)chatToolbarAction('title-commit');
};
workspaceTitle.onblur=()=>{
 if(chatChrome?.view==='chat'&&!titleComposing)chatToolbarAction('title-commit');
};
workspaceTitle.onkeydown=e=>{
 if(chatChrome?.view==='chat'&&e.key==='Enter'&&!titleComposing&&!e.isComposing&&e.keyCode!==229){
  e.preventDefault();workspaceTitle.blur();
 }
};
$('workspaceHistory').onclick=()=>chatToolbarAction('history');
$('workspaceNewChat').onclick=()=>chatToolbarAction('new');
$('lang').addEventListener('change',syncChatToolbar);
let chatModalObserver;
let chatDocumentScroll=null;
function syncChatModal(){
 const panel=$('chatWorkspace'),frame=$('chatFrame');
 const overlay=noteAttachmentVisible(),doc=chatFrameVisible()&&panel.dataset.chatState==='ready'?frame.contentDocument:null;
 const open=Boolean(doc?.querySelector('dialog:modal'));
 if(overlay){
  if(open)noteAttachmentOpened=true;
  else if(noteAttachmentOpened&&!noteChatBusy){noteAttachmentOpened=false;queueMicrotask(()=>{if(noteAttachmentVisible()&&!$('chatFrame').contentDocument?.querySelector('dialog:modal'))void returnFromMapChat()})}
 }
 const full=Boolean(doc?.querySelector('dialog.mdv:modal,dialog.textv:modal,dialog.codev:modal'));
 const wasFull=document.body.hasAttribute('data-chat-document');
 if(full&&!wasFull){
  const viewport=doc.getElementById('workspace');
  chatDocumentScroll=viewport?{viewport,top:viewport.scrollTop}:null;
 }
 document.body.toggleAttribute('data-chat-viewer',Boolean(doc?.querySelector('dialog[data-local-viewer]:modal')));
 document.body.toggleAttribute('data-chat-modal',open);
 document.body.toggleAttribute('data-chat-document',full);
 if(!full&&wasFull){
  const old=chatDocumentScroll;chatDocumentScroll=null;
  if(old?.viewport.isConnected&&doc===old.viewport.ownerDocument)old.viewport.scrollTop=old.top;
 }
 $('chatOuterScrim').hidden=!(open||overlay)||full;
 document.querySelector('body > header').inert=open||overlay;
 sidebarUI.block(open||overlay);
}
function observeChatModals(doc){
 chatModalObserver?.disconnect();
 // Observe dialog lifecycle, not the live transcript subtree.
 chatModalObserver=new MutationObserver(records=>{
  if(records.some(r=>r.type==='childList'))for(const dialog of doc.querySelectorAll('dialog'))chatModalObserver.observe(dialog,{attributes:true,attributeFilter:['open']});
  syncChatModal();
 });
 chatModalObserver.observe(doc.body,{childList:true});
 for(const dialog of doc.querySelectorAll('dialog'))chatModalObserver.observe(dialog,{attributes:true,attributeFilter:['open']});
}
function setChatStartup(state){
 const frame=$('chatFrame'),panel=$('chatWorkspace'),visible=state==='ready';
 panel.dataset.chatState=state;
 syncChatToolbar();
 if(!visible)chatModalObserver?.disconnect();
 syncChatModal();
 panel.setAttribute('aria-busy',String(state==='loading'));
 $('chatStartup').hidden=visible;$('chatRetry').hidden=state!=='error';
 if(visible){frame.removeAttribute('aria-hidden');frame.removeAttribute('tabindex')}
 else{frame.setAttribute('aria-hidden','true');frame.tabIndex=-1}
 syncChatTheme();
}
async function chatRequest(body,signal){return fetch('/api/v1/chat',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,actorId:account?.id}),signal});}
function openChat(retry=false){
 const frame=$('chatFrame');if(!account)return;
 if(frame.hasAttribute('src')&&!retry){syncChatTheme();return}
 const epoch=++chatStartupEpoch;
 chatThemeStamp='';chatOldTab=false;chatChrome=null;setChatStartup('loading');clearTimeout(chatWatchdog);
 chatWatchdog=setTimeout(()=>{if(epoch===chatStartupEpoch){chatStartupEpoch++;frame.onload=null;setChatStartup('error')}},25000);
 frame.onload=async()=>{
  if(epoch!==chatStartupEpoch)return;
  // Ignore the initial about:blank load if it was queued before setting src.
  if(frame.contentWindow?.location.pathname!=='/assets/chat/panel.html')return;
  frame.onload=null;
  try{
   const init=frame.contentWindow?.clusterChatInit;
   if(!init)throw Error('CHAT_MODULE_UNAVAILABLE');
   const owner=account;
   const localByok=owner.localByok?.enabled===true?structuredClone(owner.localByok):null;
   // The local authority is scoped to the authenticated in-memory workspace,
   // never to a command argument. Existing actor/room/permission guards remain.
   const verifyLocal=signal=>{
    signal?.throwIfAborted();
    if(!localByok||account!==owner||epoch!==chatStartupEpoch)throw Object.assign(Error('SESSION_CLOSED'),{code:'SESSION_CLOSED'});
    return true;
   };
   await init({actor:JSON.stringify([account.kind||'google',account.id]),language:+$('lang').value,palette:ClusterPalette.derive($('bg').value).vars,style:ClusterStyle.getCurrent(),
    toolbarState:state=>{if(epoch===chatStartupEpoch){chatChrome=state;syncChatToolbar();}},
    mindMapTitle:(roomId,name,scope)=>void saveMapChatTitle(roomId,name,scope),
    restoreHistoryFocus:()=>{
     if(epoch===chatStartupEpoch&&currentPage==='chat'&&!$('globalToolbar').inert){
      syncChatModal();
      if(!$('workspaceHistory').hidden)$('workspaceHistory').focus({preventScroll:true});
     }
    },
    localByok,request:chatRequest,quota:async()=>{const r=await chatRequest({op:'quota',model:'web'});const j=await r.json();if(!r.ok)throw Error('QUOTA_UNAVAILABLE');return j.output;},verify:async config=>{const r=await chatRequest({...config,op:'verify'});const j=await r.json();if(!r.ok)throw Object.assign(Error('API_ERROR'),{code:j.error?.code});return j.output;},
    audit:event=>{
     const ok=collector?.addEvent(event);
     if(event.plugin_id==='artifact')permissionWorkspace?.refreshArtifactHistory();
     return ok;
    },
    authorizePlugin:async detail=>{
     const actor=account?.id;
     if(!actor||detail.actorId!==JSON.stringify([account.kind||'google',actor])||detail.source!=='chat')throw Object.assign(Error('SESSION_CLOSED'),{code:'SESSION_CLOSED'});
     const verify=async()=>{detail.signal?.throwIfAborted();const session=await api('auth/session');if(account?.id!==actor||session.id!==actor)throw Object.assign(Error('SESSION_CLOSED'),{code:'SESSION_CLOSED'});detail.signal?.throwIfAborted();return true;};
     if(!permissionWorkspace)await ensurePermissionWorkspace();
     if(!permissionWorkspace)throw Object.assign(Error('PLUGIN_AUTH_NOT_CONFIGURED'),{code:'PLUGIN_AUTH_NOT_CONFIGURED'});
     return permissionWorkspace.authorizePlugin(detail,verify);
    },
    authorizeArtifact:async (detail,local=false)=>{
     const actor=account?.id;
     if(!actor||detail.actorId!==JSON.stringify([account.kind||'google',actor]))throw Object.assign(Error('SESSION_CLOSED'),{code:'SESSION_CLOSED'});
     const verify=async()=>{
      detail.signal?.throwIfAborted();
      if(local&&detail.source==='chat'&&!detail.agentSession)return verifyLocal(detail.signal);
      const session=await api('auth/session');
      if(account?.id!==actor||session.id!==actor)throw Object.assign(Error('SESSION_CLOSED'),{code:'SESSION_CLOSED'});
     };
     if(!permissionWorkspace)await ensurePermissionWorkspace();
     if(!permissionWorkspace)throw Object.assign(Error('ARTIFACT_UNAVAILABLE'),{code:'ARTIFACT_UNAVAILABLE'});
     return permissionWorkspace.authorizeArtifact(detail,verify);
    },
    collabRequest:async(body,signal,stream=false)=>{
     const actor=account?.id;if(!actor)throw Object.assign(Error('SESSION_CLOSED'),{code:'SESSION_CLOSED'});signal?.throwIfAborted();
     const response=await fetch('/api/v1/collab',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,actorId:actor}),signal});
     if(stream)return response;const data=await response.json();if(!response.ok)throw Object.assign(Error(data.error||'COLLAB_RUNTIME_UNAVAILABLE'),{code:data.error||'COLLAB_RUNTIME_UNAVAILABLE'});return data;
    },
    tool:async(command,signal,onProgress,extra={})=>{
     const actor=account.id;
     let local=false;
     if(extra.localByok===true&&localByok&&!extra.chatAgent?.lease){
      // Parse the complete registered command; no raw-prefix authorization.
      // Collab, LPS, Extension and Plugin routes retain live server authority.
      try{
       const {isLocalChatWpsCommand}=await import('/assets/command-core/registry.mjs');
       local=isLocalChatWpsCommand(command);
      }catch{}
     }
     const verify=async()=>{signal.throwIfAborted();if(local)return verifyLocal(signal);const current=await api('auth/session');if(current.id!==actor)throw Object.assign(Error('SESSION_CLOSED'),{code:'SESSION_CLOSED'});if(extra.chatAgent?.lease)await extra.chatAgent.verify();signal.throwIfAborted();};
     await verify();if(!permissionWorkspace)await ensurePermissionWorkspace();if(!permissionWorkspace)throw Error('WPS_UNAVAILABLE');
     return permissionWorkspace.executeChatWps(command,verify,onProgress,{...extra,signal});
    }});
   if(epoch!==chatStartupEpoch)return;
   const chatData=frame.contentDocument?.body?.dataset;
   if(chatData?.ready!=='true'){chatOldTab=chatData?.initError==='CHAT_CLOSE_OLD_TAB';throw Error('CHAT_STORAGE_UNAVAILABLE');}
   // Apply the current palette and sizing before showing a single chat frame.
   frame.contentWindow?.clusterChatSurfaceVisible?.(chatVisible());
   syncChatTheme();observeChatModals(frame.contentDocument);clearTimeout(chatWatchdog);setChatStartup('ready');
  }catch{
   if(epoch!==chatStartupEpoch)return;
   clearTimeout(chatWatchdog);collector?.add('CHAT_INIT_FAILED','Chat initialization failed.');setChatStartup('error');
  }
 };
 frame.src='/assets/chat/panel.html';
}
$('chatRetry').onclick=()=>openChat(true);
$('chatNav').onclick=async e=>{e.preventDefault();if(!account)return;if($('chatWorkspace').dataset.chatState==='ready'&&!(await leaveMapRoom()))return;switchPage('chat')};
$('notesNav').onclick=e=>{e.preventDefault();if(account)switchPage('notes')};
$('lang').addEventListener('change',syncChatTheme);$('bg').addEventListener('input',syncChatTheme);new MutationObserver(syncChatTheme).observe(document.documentElement,{attributes:true,attributeFilter:['style']});addEventListener('resize',syncChatTheme);
$('permissionNav').onclick=e=>openModule('permissions',e);$('wpsNav').onclick=e=>openModule('wps',e);$('lpsNav').onclick=e=>openModule('lps',e);
for(const [toggleId,itemsId] of [['commandToggle','commandItems'],['extensionToggle','extensionItems']]){
 $(toggleId).onclick=()=>setSidebarGroup(toggleId,itemsId,$(toggleId).getAttribute('aria-expanded')!=='true');
}
$('extApiNav').onclick=()=>void openExtensionPage('ext-api');
$('extModulesNav').onclick=()=>void openExtensionPage('ext-modules');
$('lang').addEventListener('change',()=>permissionWorkspace?.setLanguage(+$('lang').value));
$('lang').addEventListener('change',()=>noteWorkspace?.setLanguage(+$('lang').value));
$('lang').addEventListener('change',()=>{extensionWorkspace?.setLanguage(+$('lang').value);renderExtensionModuleNav(extSidebarEntries);});
$('bg').addEventListener('input',()=>extensionWorkspace?.syncTheme(ClusterPalette.derive($('bg').value).vars,ClusterStyle.getCurrent()));
new MutationObserver(()=>extensionWorkspace?.syncTheme(ClusterPalette.derive($('bg').value).vars,ClusterStyle.getCurrent())).observe(document.documentElement,{attributes:true,attributeFilter:['style']});
for(const event of ['cluster-style-change','cluster-style-settings-change'])document.addEventListener(event,()=>{syncChatTheme();extensionWorkspace?.syncTheme(ClusterPalette.derive($('bg').value).vars,ClusterStyle.getCurrent());});
addEventListener('pagehide',closePermissions);addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
const workspaceHeader=document.querySelector('body > header');
function syncNavAnchor(){
 const next=Math.max(0,workspaceHeader.getBoundingClientRect().bottom)+'px';
 const style=document.documentElement.style;
 if(style.getPropertyValue('--workspace-header-end')!==next)style.setProperty('--workspace-header-end',next);
}
new ResizeObserver(syncNavAnchor).observe(workspaceHeader);
function navOpen(open){sidebarUI.show(open)}
$('databaseManagementNav').onclick=e=>{e.preventDefault();switchPage('database-management')};
for(const page of catalogPages)$(page+'Nav').onclick=event=>{event.preventDefault();switchPage(page);};
$('lang').addEventListener('change',()=>{databaseManagement?.render();adminCatalog?.render();});
addEventListener('pagehide',closeDatabaseManagement);
$('logNav').onclick=e=>{e.preventDefault();switchPage('logs')};
function addLogCondition(kind){
 const query=queryControl(),q=query.value.trim(),type=$('type').value;
 if(!q){$('logAddDialog').close();query.focus();return}
 if(kind==='search'||kind==='both')filters.push({type,q});
 if(kind==='tag'||kind==='both'){
  const color=$('markColor').value,i=marks.findIndex(m=>m.type===type&&m.q.toLowerCase()===q.toLowerCase());
  if(i<0)marks.push({type,q,color});else marks[i].color=color;
  saveMarks();
 }
 $('logAddDialog').close();query.value='';page=0;render();
}
const logAction=()=>document.querySelector('input[name=logAction]:checked').value;
const syncLogAction=()=>{$('logColorRow').hidden=logAction()==='search'};
$('add').onclick=()=>{document.querySelector('input[name=logAction][value=search]').checked=true;syncLogAction();$('logAddDialog').showModal()};
document.querySelectorAll('input[name=logAction]').forEach(input=>input.addEventListener('change',syncLogAction));
$('logAddConfirm').onclick=()=>addLogCondition(logAction());
for(const id of ['logAddClose','logAddCancel'])$(id).onclick=()=>$('logAddDialog').close();
$('logTools').onclick=()=>$('logToolsDialog').showModal();
for(const id of ['logToolsClose','logToolsDone'])$(id).onclick=()=>$('logToolsDialog').close();
$('logToolsRefresh').onclick=()=>{$('logToolsDialog').close();$('refresh').click()};
$('reset').addEventListener('click',()=>$('logToolsDialog').close());
$('legend').onclick=e=>{let d=e.target.closest('[data-delete-mark]'),m=e.target.closest('[data-mark]');if(d){marks.splice(+d.dataset.deleteMark,1);saveMarks();render()}else if(m){let r=marks[+m.dataset.mark];$('type').value=r.type;$('query').value=r.q;$('markColor').value=r.color;page=0;render()}};
$('languageOpen').onclick=()=>{settingsOpen(false);$('languageDialog').showModal()};$('languageClose').onclick=()=>$('languageDialog').close();
function settingsOpen(open){if(open)void refreshFullMode();const menu=$('settingsMenu'),toggle=$('settingsToggle');if(!open&&menu.contains(document.activeElement))toggle.focus();menu.classList.toggle('open',open);menu.inert=!open;menu.setAttribute('aria-hidden',String(!open));toggle.setAttribute('aria-expanded',String(open))} $('settingsToggle').onclick=()=>settingsOpen(!$('settingsMenu').classList.contains('open'));document.addEventListener('click',e=>{if(!e.target.closest('.settingsWrap'))settingsOpen(false)});document.addEventListener('keydown',e=>{if(e.key==='Escape'&&$('settingsMenu').classList.contains('open')){settingsOpen(false);$('settingsToggle').focus()}});
// UI state shares the existing workspace local configuration; it is restored before first paint.
const globalToolbar=$('globalToolbar'),toolbarToggle=$('toolbarToggle');
let toolbarTransition=0;
function setToolbarCollapsed(collapsed,{persist=false}={}){
 const root=document.documentElement,generation=++toolbarTransition;
 // Closing the global toolbar also closes Explorer; expanding never reopens it.
 if(collapsed)navOpen(false);
 if(persist){
  globalToolbar.dataset.transitioning='';
  if(collapsed){settingsOpen(false);toolbarToggle.focus({preventScroll:true});}
 }
 root.dataset.toolbarCollapsed=String(collapsed);
 globalToolbar.inert=collapsed;
 globalToolbar.setAttribute('aria-hidden',String(collapsed));
 toolbarToggle.setAttribute('aria-expanded',String(!collapsed));
 toolbarToggle.dataset.label=collapsed?'expandToolbar':'collapseToolbar';
 toolbarToggle.setAttribute('aria-label',tr(toolbarToggle.dataset.label));
 toolbarToggle.title=tr(toolbarToggle.dataset.label);
 if(persist){
  try{localStorage.setItem('cluster-o2-toolbar-collapsed',String(collapsed));}catch{}
  // Read after changing the grid track; only the latest transition may unclip the settings menu.
  requestAnimationFrame(()=>{
   if(generation!==toolbarTransition)return;
   getComputedStyle(globalToolbar).gridTemplateRows;
   Promise.allSettled(globalToolbar.getAnimations().map(a=>a.finished)).then(()=>{
    if(generation===toolbarTransition){delete globalToolbar.dataset.transitioning;syncNavAnchor();}
   });
  });
 }
 syncNavAnchor();
}
setToolbarCollapsed(document.documentElement.dataset.toolbarCollapsed==='true');
toolbarToggle.onclick=()=>setToolbarCollapsed(document.documentElement.dataset.toolbarCollapsed!=='true',{persist:true});
// Management Linker: local USER logs never enter the network request body.

const api=async path=>{
 let response;const started=performance.now();
 try{response=await fetch('/api/v1/'+path,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:'{}'});}
 catch(e){collector?.addEvent({plugin_id:'workspace',task_id:path,category:'HTTP',event_type:'REQUEST_END',status:'ERROR',error_code:'NETWORK_ERROR',message:'HTTP request failed.',duration_ms:performance.now()-started,attributes:{route:'/api/v1/'+path,method:'POST',source:'ui/workspace.js'}});throw e;}
 collector?.addEvent({plugin_id:'workspace',task_id:path,category:'HTTP',event_type:'REQUEST_END',status:response.ok?'SUCCESS':'ERROR',error_code:response.ok?null:'HTTP_ERROR',message:response.ok?'HTTP request completed.':'HTTP request failed.',duration_ms:performance.now()-started,attributes:{route:'/api/v1/'+path,method:'POST',status_code:response.status,source:'ui/workspace.js'}});
 if(response.status===401){location.replace('/signin');throw Error('AUTH_REQUIRED')}
 if(!response.ok)throw Error('UNAVAILABLE');
 return (await response.json()).output;
};
function renewOnActivity(event){
 if(!event.isTrusted||account?.kind!=='visitor'||Date.now()-lastActivity<300000)return;
 lastActivity=Date.now();
 api('auth/session').catch(()=>{showStatus('renewError')});
}
document.addEventListener('pointerdown',renewOnActivity,{passive:true});
document.addEventListener('keydown',renewOnActivity);
async function load(next=scope){
 if(!account)return;
 if(adminMode){await refreshAdmin();return;}
 const scopeChanged=scope!==next;
 scope=next;logLoaded=false;
 if(scopeChanged){data.length=0;page=0;}
 if($('logDeleteDialog').open)$('logDeleteDialog').close();
 render();const run=++revision,progress=progressJob(2);
 $('userTab').setAttribute('aria-pressed',String(scope==='user'));
 $('systemTab').setAttribute('aria-pressed',String(scope==='system'));
 $('refresh').disabled=true;
 showStatus('loading');
 try {
   const entries=scope==='user'?collector.read():await api('log/system');
   progress.step();if(run!==revision)return;
   data.splice(0,data.length,...entries);logLoaded=true;page=0;render();progress.step();
   showStatus(scope==='user'?(collector.persisted()?'localHint':'localUnavailable'):'systemHint');
 }catch{if(run===revision)showStatus('loadError')}
 finally{progress.finish();if(run===revision)$('refresh').disabled=false}
}
let deleteSnapshot=null;
$('deleteResults').onclick=()=>{
 render();if(!logLoaded||scope!=='user'||!collector)return;
 const ids=filtered.map(e=>e.event_id).filter(Boolean);
 if(!ids.length)return;
 deleteSnapshot={ids,owner:account.id};
 $('logDeleteMessage').textContent=tr('deleteConfirm')+' ('+ids.length+')';
 $('logDeleteDialog').showModal();
};
for(const id of ['logDeleteClose','logDeleteCancel'])$(id).onclick=()=>$('logDeleteDialog').close();
$('logDeleteDialog').addEventListener('close',()=>{deleteSnapshot=null;});
$('logDeleteConfirm').onclick=()=>{
 const snapshot=deleteSnapshot;$('logDeleteDialog').close();
 if(!snapshot||!logLoaded||scope!=='user'||snapshot.owner!==account?.id)return;
 if(!collector.remove(snapshot.ids)){showStatus('deleteError');return;}
 permissionWorkspace?.refreshWps();permissionWorkspace?.refreshLps();void load('user');
};
$('userTab').onclick=()=>{if(adminMode)return;collector?.add('LOG_SCOPE_USER','User log opened.');load('user')};
$('systemTab').onclick=()=>{collector?.add('LOG_SCOPE_SYSTEM','System log opened.');load('system')};
$('refresh').addEventListener('animationend',()=>$('refresh').classList.remove('refreshing'));
$('refresh').onclick=()=>{const button=$('refresh');button.classList.remove('refreshing');void button.offsetWidth;button.classList.add('refreshing');collector?.add('LOG_REFRESH','Log refreshed.');load()};
$('logout').onclick=async()=>{
 if(adminMode){try{await adminRequest('logout',{});adminLock();}catch{showStatus('logoutError');}return;}
 if(!account)return;
 const scope=accountScope(account);
 $('logout').disabled=true;
 try{
  collector?.add('SIGN_OUT','Sign out requested.');
  await api('auth/logout');
 }catch{
  $('logout').disabled=false;
  showStatus('logoutError');
  return;
 }
 try{
  localStorage.setItem(signOutEventKey,JSON.stringify({scope,at:Date.now()}));
  localStorage.removeItem(signOutEventKey);
 }catch{/* The server session has already been revoked. */}
 leaveSession();
};

(async()=>{if(adminMode){await initAdmin();return;}const progress=progressJob(3);try{
 account=await api('auth/session');progress.step();void refreshFullMode();
 profileName=account.name;showProfile();$('permissionNav').hidden=false;$('wpsNav').hidden=false;$('lpsNav').hidden=false;$('chatNav').hidden=false;$('notesNav').hidden=false;$('commandItems').prepend($('logNav'));$('commandNavGroup').hidden=false;$('extensionNavGroup').hidden=false;void loadExtensionSidebarMetadata();
 collector=createUserLog(account.id);marksKey='cluster-o2:marks:'+account.id;restoreMarks();filterKey='cluster-o2:filters:'+account.id;try{const saved=JSON.parse(localStorage.getItem(filterKey)||'{}');filterAnd=saved.and===true;filters=Array.isArray(saved.filters)?saved.filters.filter(f=>f&&typeof f.type==='string'&&typeof f.q==='string'):[]}catch{};progress.step();
 // Recycled numeric IDs never access an older generation's local history.
 if(account.kind==='visitor')try{const key='cluster-o2:last-visitor',old=localStorage.getItem(key);if(old&&old!==account.id){localStorage.removeItem('cluster-o2:user-log:'+old);localStorage.removeItem('cluster-o2:marks:'+old);}localStorage.setItem(key,account.id)}catch{}
 collector.add('WORKSPACE_OPEN','Workspace opened.');$('logout').disabled=false;workspaceViewKey='cluster-o2:workspace-view:'+JSON.stringify([account.kind||'google',account.id]);let resume='logs';try{resume=localStorage.getItem(workspaceViewKey)}catch{}if(['chat','notes'].includes(resume)){switchPage(resume)}else if(['permissions','wps','lps'].includes(resume)){await openModule(resume,{preventDefault(){}});}else if(['ext-api','ext-modules'].includes(resume)){await openExtensionPage(resume);}else{syncCommandNav('logs');recoverAgent();}await load();progress.step();
}catch{profileKey='sessionError';showProfile();showStatus('notLoaded');}finally{progress.finish();}})();



// Database admin transport/controller. The existing render() remains the single Log UI.
async function adminRequest(op,body={},signal){
 const response=await fetch('/api/v1/database/'+op,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});
 const result=await response.json();
 if(!response.ok){const err=Error(result.error?.code||'ADMIN_UNAVAILABLE');err.status=response.status;err.issues=result.error?.issues;
  if(response.status===401&&op!=='login'&&op!=='session'&&account)adminLock();
  throw err;}
 return result.output;
}
function unpackAdmin(packet){
 if(packet.version!==1||!Array.isArray(packet.bodies)||!Array.isArray(packet.items))throw Error('INVALID_LOG_PAGE');
 return packet.items.map(item=>({event:{...packet.bodies[item.body],...item.extra},cursor:item.cursor}));
}
function adminLock(message=''){
 account=null;closeDatabaseManagement();closeAdminCatalog();$('databaseManagementNav').hidden=true;for(const page of catalogPages)$(page+'Nav').hidden=true;if(['database-management',...catalogPages].includes(currentPage))switchPage('logs');adminState.controller?.abort();adminState.exportController?.abort();adminState.key=null;adminState.config=null;
 Object.assign(adminState,{loading:false,exporting:false,more:false,head:null,tail:null,top:null,summary:null,exportCursor:null});
 adminState.chainEpoch++;data.length=0;filtered=[];filters=[];marks=[];page=0;logLoaded=false;profileName=null;
 $('logout').disabled=true;$('refresh').disabled=true;$('query').value='';$('typeQuery').value='';
 $('databasePassword').value='';$('databaseLoginStatus').textContent=message?tr(message):'';
 settingsOpen(false);navOpen(false);render();showStatus('notLoaded');
 if(!$('databaseLogin').open)$('databaseLogin').showModal();
}
function adminReady(profile){
 account=profile;$('databaseManagementNav').hidden=false;for(const page of catalogPages)$(page+'Nav').hidden=false;profileName=profile.name;$('logout').disabled=false;$('refresh').disabled=false;
 $('query').maxLength=profile.limits.queryChars;scope='system';$('systemTab').setAttribute('aria-pressed','true');
 $('userTab').hidden=true;$('userTab').disabled=true;$('deleteResults').hidden=true;
 if($('databaseLogin').open)$('databaseLogin').close();$('databasePassword').value='';
 render();
}
async function initAdmin(){
 $('databaseManagementNav').classList.add('navitem');
 for(const page of catalogPages)$(page+'Nav').classList.add('navitem');
 document.querySelector('#logNav [data-t]').dataset.t='systemScope';
 const list=$('rows');list.tabIndex=0;list.setAttribute('aria-labelledby','logNav');
 list.addEventListener('scroll',()=>{
  if(list.scrollTop<=0||list.querySelector('.entry[open]'))return;
  const remaining=list.scrollHeight-list.clientHeight-list.scrollTop;
  if(remaining<=(account?.limits.scrollLookaheadPx??0))void adminNavigate(false);
 },{passive:true});
 $('databaseLogin').addEventListener('cancel',event=>event.preventDefault());
 $('databaseLoginForm').onsubmit=async event=>{
  event.preventDefault();const submit=$('databaseLoginSubmit'),field=$('databasePassword');
  if(submit.disabled)return;submit.disabled=true;$('databaseLoginStatus').textContent=tr('loading');
  const password=field.value;field.value='';
  try{adminReady(await adminRequest('login',{password}));}
  catch(e){$('databaseLoginStatus').textContent=tr(e.status===429?'databaseRate':e.status===401?'databaseDenied':'databaseUnavailable');field.focus();}
  finally{submit.disabled=false;}
 };
 try{adminReady(await adminRequest('session'));}
 catch(e){adminLock(e.status===401?'':'databaseUnavailable');}
}
function ensureAdminQuery(active){
 const config={filters:active.map(({type,q,hour})=>({type,q:q.trim(),...(hour===undefined?{}:{hour})})),and:filterAnd,
 marks:marks.map(({type,q})=>({type,q}))};
 const key=JSON.stringify(config);if(adminState.key===key)return;
 adminState.key=key;adminState.config=config;adminState.controller?.abort();adminState.exportController?.abort();
 adminState.chainEpoch++;Object.assign(adminState,{head:null,tail:null,top:null,summary:null,more:false,exportCursor:null,exporting:false});
 data.length=0;page=0;logLoaded=false;
 if(config.filters.length>account.limits.filters||config.marks.length>account.limits.filters){
  adminState.loading=false;showStatus('databaseFilterLimit');return;
 }
 void fetchAdminPage({initial:true});
}
function publishAdminPage(rows,more,number,head,tail){
 // At most one visible page plus the latest page is retained. Duplicate IDs are never redistributed.
 data.splice(0,data.length,...rows.map(x=>x.event));
 adminState.head=head;adminState.tail=tail;adminState.more=more;page=number;
 if(number===0)adminState.top={rows,more,head,tail};
 logLoaded=true;
}
async function fetchAdminPage({previous=false,initial=false,refresh=false}={}){
 if(!account||!adminState.config)return;
 if(!initial&&adminState.loading)return;
 const original=adminState.controller;original?.abort();
 const controller=new AbortController();adminState.controller=controller;adminState.loading=true;
 const config=adminState.config,top=adminState.top,limit=account.limits.page;
 const request={filters:config.filters,and:config.and};
 if(refresh)request.reconcile=(top?.rows??[]).map(x=>x.event.event_id);
 else if(!initial&&!refresh&&previous){request.after=adminState.head;request.previous=true;}
 else if(!initial&&!refresh)request.before=adminState.tail;
 const target=initial||refresh?0:previous?Math.max(0,page-1):page+1;
 $('refresh').disabled=true;showStatus('loading');$('next').disabled=true;$('prev').disabled=true;
 try{
  // Summary is a separate bounded query, never run during ordinary page navigation.
  const summaryPromise=(initial||refresh)?adminRequest('summary',{...config,fresh:refresh},controller.signal).then(value=>({value}),err=>({err})):null;
  const packet=await adminRequest('logs',request,controller.signal);
  if(controller.signal.aborted||adminState.controller!==controller)return;
  let rows=unpackAdmin(packet),more=packet.more,head=packet.head,tail=packet.next;
  if(refresh){
   // Reconcile against a fresh bounded first page instead of assuming an
   // event cannot commit below the previous time cursor.
   const byId=new Map([...(top?.rows??[]),...rows].map(x=>[x.event.event_id,x]));
   if(!Array.isArray(packet.order)||packet.order.length>limit||
      new Set(packet.order).size!==packet.order.length||packet.order.some(id=>!byId.has(id)))throw Error('INVALID_LOG_DELTA');
   rows=packet.order.map(id=>byId.get(id));
  }
  if(refresh)adminState.exportCursor=null;
  if(previous)more=true;
  publishAdminPage(rows,more,target,head,tail);render();
  $('rows').scrollTop=0;
  if(summaryPromise){const summary=await summaryPromise;if(controller.signal.aborted||adminState.controller!==controller)return;
   adminState.summary=summary.value??null;if(summary.err&&summary.err.name!=='AbortError')showStatus('loadError');}
  if(!summaryPromise||adminState.summary)showStatus(!rows.length&&more?'databaseScanMore':'databaseHint');
 }catch(e){if(!controller.signal.aborted&&adminState.controller===controller)showStatus('loadError');}
 finally{if(adminState.controller===controller&&!controller.signal.aborted){adminState.loading=false;$('refresh').disabled=false;render();}}
}
function adminNavigate(previous){
 if(adminState.loading||!logLoaded||!account)return;
 if(previous?page===0||!adminState.head:!adminState.more||!adminState.tail)return;
 return fetchAdminPage({previous});
}
function refreshAdmin(){return fetchAdminPage({refresh:true});}
async function exportAdmin(){
 if(!account||!logLoaded||adminState.exporting||!adminState.config)return;
 adminState.exporting=true;const controller=new AbortController();adminState.exportController=controller;render();
 try{
  const config=adminState.config,packet=await adminRequest('export',{filters:config.filters,and:config.and,before:adminState.exportCursor},controller.signal);
  if(controller.signal.aborted)return;
  const rows=unpackAdmin(packet);if(rows.length){
   const url=URL.createObjectURL(new Blob([rows.map(x=>JSON.stringify(x.event)).join('\n')+'\n'],{type:'application/x-ndjson'}));
   const a=document.createElement('a');a.href=url;a.download='cluster-system-log-'+new Date().toISOString().replace(/[:.]/g,'-')+'.jsonl';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  adminState.exportCursor=packet.more?packet.next:null;showStatus(packet.more?(rows.length?'databaseExportMore':'databaseExportScan'):'databaseExportDone');
 }catch(e){if(!controller.signal.aborted)showStatus('loadError');}
 finally{if(adminState.exportController===controller){adminState.exporting=false;render();}}
}
// Only an expanded chain requests its related occurrences, one bounded page at a time.
$('rows').addEventListener('toggle',event=>{
 const detail=event.target;
 if(!adminMode||!detail.open||!detail.matches('[data-chain]')||!detail.dataset.chain||detail.dataset.loaded)return;
 detail.dataset.loaded='1';const target=detail.querySelector('[data-chain-content]'),epoch=adminState.chainEpoch;
 const fetchChain=async before=>{
  target.textContent=tr('loading');
  try{
   const packet=await adminRequest('chain',{chain:detail.dataset.chain,before},adminState.controller?.signal);
   if(epoch!==adminState.chainEpoch||!detail.isConnected)return;
   target.innerHTML=unpackAdmin(packet).map(x=>node(x.event)).join(' ')||'—';
   if(packet.more){const button=document.createElement('button');button.textContent=tr('databaseMore');button.onclick=()=>fetchChain(packet.next);target.append(button);}
  }catch{if(detail.isConnected&&epoch===adminState.chainEpoch){target.textContent=tr('loadError');delete detail.dataset.loaded;}}
 };
 void fetchChain(null);
},true);
