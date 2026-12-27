// Trusted MainCore registrations. A catalog snapshot is a description of existing
// ports, not a command authorization or proof that a browser, DB or provider is healthy.
import {relayAuthorityStatus} from '../lps-command-authority.mjs';
import {POLICY,ADMIN_POLICY} from '../core/main-core.mjs';
import {configured as googleConfigured} from '../google-store.mjs';
import {dataOperationBudget,deriveExecutionPolicy,probeBudget} from './database/adaptive.mjs';
import {bootstrapRegistry,expectedIdentity,endpointIdentity} from './database/registry.mjs';
import {CHAT_POLICY,TRANSFER_POLICY,PROFILE_VERSION,COLLAB_FACTOR,LPS_POLICY,CODE_EDITOR_POLICY,RENDER_POLICY,EXTENSION_POLICY} from '../../../modules/core/ai-main-core.mjs';
import {DEFAULTS,LIMITS} from '../../../modules/command-core/registry.mjs';

const L=(zh,en,fr,ja,es,hi)=>({'zh-TW':zh,en,fr,ja,es,hi});
const icon=name=>({kind:'system',name});
const metrics=()=>[
 {id:'latency_ms',name:L('延遲','Latency','Latence','遅延','Latencia','विलंब'),value:null,precision:2,order:1,unit:'ms'},
 {id:'success_count',name:L('觀測成功次數','Observed successes','Succès observés','観測成功回数','Éxitos observados','देखी गई सफलताएँ'),value:null,precision:0,order:2},
 {id:'error_count',name:L('觀測錯誤次數','Observed errors','Erreurs observées','観測エラー回数','Errores observados','देखी गई त्रुटियाँ'),value:null,precision:0,order:3}
];
const registered=new WeakSet();
export function registerMainCoreCatalogs(env,catalogs){
 if(registered.has(catalogs))return;
 const providers=catalogs.providers.forModule('main-core');
 const parameters=catalogs.parameters.forModule('main-core');
 const service=(parent,id,name,description,status,metadata={})=>providers.registerService(parent,{id,name,description,status,metadata,icon:icon('service'),metrics:metrics()});
 const category=L('本機執行環境','Local runtime','Exécution locale','ローカル実行環境','Runtime local','स्थानीय रनटाइम');
 const local=L('取決於授權的瀏覽器及本機狀態；伺服器未觀測','Depends on authorized browser and local state; no server observation','Dépend du navigateur autorisé ; aucune observation serveur','許可済みブラウザーとローカル状態に依存、サーバー観測なし','Depende del navegador autorizado; sin observación del servidor','अधिकृत ब्राउज़र और स्थानीय स्थिति पर निर्भर; सर्वर अवलोकन नहीं');
 const localMeta={executionScope:'browser-local',observation:'not-observed',durableAfterBrowserClose:false};
 const authConfigured=googleConfigured(env);
 service('google','google.oauth',L('Google OAuth 登入','Google OAuth sign-in','Connexion Google OAuth','Google OAuth ログイン','Inicio de sesión Google OAuth','Google OAuth साइन-इन'),
  L('既有 Google OAuth、ID Token 驗證及帳戶會話入口','Existing Google OAuth, ID token validation and account session entry','Google OAuth, validation du jeton ID et session existants','既存の Google OAuth、ID トークン検証、アカウントセッション','Google OAuth, validación ID y sesión de cuenta existentes','मौजूदा Google OAuth, ID टोकन सत्यापन और खाता सत्र'),
  authConfigured?'UNKNOWN':'UNCONFIGURED',{executionScope:'worker',configuration:'deployment',observation:'not-observed'});
 providers.registerProvider({id:'browser-native',name:L('瀏覽器原生服務','Browser native services','Services natifs du navigateur','ブラウザー標準サービス','Servicios nativos del navegador','ब्राउज़र मूल सेवाएँ'),description:local,category,status:'UNKNOWN',icon:icon('provider'),metrics:metrics(),metadata:localMeta});
 service('browser-native','browser.native_fs',L('本機文件掛載','Native file mounts','Montages de fichiers natifs','ローカルファイルマウント','Montajes nativos de archivos','मूल फ़ाइल माउंट'),local,'UNKNOWN',localMeta);
 service('browser-native','browser.indexeddb',L('IndexedDB 本機存儲','IndexedDB local storage','Stockage local IndexedDB','IndexedDB ローカル保管','Almacenamiento local IndexedDB','IndexedDB स्थानीय संग्रहण'),local,'UNKNOWN',localMeta);
 service('browser-native','browser.web_locks',L('Web Locks 互斥鎖','Web Locks arbitration','Arbitrage Web Locks','Web Locks 排他制御','Arbitraje Web Locks','Web Locks मध्यस्थता'),local,'UNKNOWN',localMeta);
 service('browser-native','browser.wps',L('WPS 本機命令服務','WPS local command service','Service WPS local','WPS ローカルコマンドサービス','Servicio de comandos WPS local','WPS स्थानीय कमांड सेवा'),local,'UNKNOWN',localMeta);
 const desktop=L('Windows PowerShell 本機執行','Windows PowerShell local execution','Exécution locale Windows PowerShell','Windows PowerShell のローカル実行','Ejecución local en Windows PowerShell','Windows PowerShell स्थानीय निष्पादन');
 const relay=L('已連結裝置的任務中繼','Task relay for paired devices','Relais des tâches des appareils associés','ペアリング済み機器へのタスク中継','Retransmisión de tareas para dispositivos emparejados','युग्मित उपकरणों के लिए कार्य रिले');
 const unobserved={observation:'not-observed'};
 const relayAuthority=relayAuthorityStatus(env);
 const relayConfigured=Boolean(endpointIdentity(env.O2_DATABASE_URL)&&env.O2_FLOW_KEY);
 providers.registerProvider({id:'windows-native',name:desktop,description:local,category,status:'UNKNOWN',icon:icon('provider'),metrics:metrics(),metadata:unobserved});
 service('windows-native','windows.powershell',desktop,local,'UNKNOWN',{...unobserved,executionScope:'windows-daemon'});
 service('cloudflare','cluster.lps_relay',relay,relay,relayConfigured?'UNKNOWN':'UNCONFIGURED',{...unobserved,executionScope:'worker-relay',authority:'OWNER_STORE_UNVERIFIED',deploymentAllowlist:relayAuthority});
 service('browser-native','browser.viewer',L('本機文件檢視','Local document viewing','Affichage local des documents','ローカル文書表示','Visualización local de documentos','स्थानीय दस्तावेज़ देखना'),local,'UNKNOWN',localMeta);
 // This describes the Cluster gateway, not a second Neon database inventory.
 const entries=bootstrapRegistry(env);
 const gatewayConfigured=!!endpointIdentity(env.O2_DATABASE_URL)&&entries.some(entry=>entry.configuration==='configured');
 const gatewayEnabled=env.DATABASE_PLUGIN_ENABLED!=='0';
 const configuredStatus=gatewayEnabled?(gatewayConfigured?'UNKNOWN':'UNCONFIGURED'):'DISABLED';
 providers.registerProvider({id:'cluster-db-gateway',name:L('Cluster 資料庫 Gateway','Cluster database gateway','Passerelle de base de données Cluster','Cluster DB ゲートウェイ','Pasarela de base de datos Cluster','Cluster डेटाबेस गेटवे'),description:L('既有資料庫路由及權限入口；節點健康以 Database 管理介面為準','Existing database routing and authorization; see Database for node health','Routage et autorisation existants ; état des nœuds dans Database','既存 DB ルーティングと認証、ノード状態は Database を参照','Enrutamiento y autorización existentes; estado en Database','मौजूदा डेटाबेस रूटिंग और अनुमति; नोड स्वास्थ्य Database में देखें'),status:configuredStatus,category:'Gateway',icon:icon('database'),metrics:metrics(),metadata:{observation:'not-observed',nodeHealthSource:'database-admin'}});
 service('cluster-db-gateway','cluster.db_gateway',L('資料庫服務路由','Database service routing','Routage de service DB','DB サービスルーティング','Enrutamiento de servicios DB','डेटाबेस सेवा रूटिंग'),L('以已配置且驗證的資料庫及既有權限政策處理請求','Routes through the configured and verified database under existing policy','Routage via une base configurée, vérifiée et autorisée','検証済み DB と既存ポリシーで要求を処理','Enruta por una base configurada y verificada con la política','कॉन्फ़िगर और सत्यापित डेटाबेस व नीति से अनुरोध'),configuredStatus,{observation:'not-observed'});
 const neonHttp=L('Neon PostgreSQL HTTP','Neon PostgreSQL HTTP','Neon PostgreSQL HTTP','Neon PostgreSQL HTTP','Neon PostgreSQL HTTP','Neon PostgreSQL HTTP');
 service('cluster-db-gateway','cluster.db00_neon',neonHttp,L('DB00 的既有有狀態連線','Existing stateful DB00 connection','Connexion historique DB00 avec état','既存の DB00 状態接続','Conexión existente a DB00 con estado','DB00 का मौजूदा स्थितियुक्त कनेक्शन'),endpointIdentity(env.O2_DATABASE_URL)?'UNKNOWN':'UNCONFIGURED',
  {provider:'Neon',cluster:'DB00',driver:'postgresql-http',configurationBinding:'O2_DATABASE_URL'});
 const db02=entries.find(entry=>entry.id==='DB02');
 const authorityConfigured=gatewayEnabled&&env.DATABASE_PLUGIN_SCHEDULER_ENABLED==='1'&&env.DATABASE_PLUGIN_STATE_ENABLED==='1'&&!!endpointIdentity(env.O2_DATABASE_URL)&&db02?.configuration==='configured'&&!!expectedIdentity(env,db02);
 service('cluster-db-gateway','cluster.db02_authority',L('DB02 狀態權威','DB02 state authority','Autorité d’état DB02','DB02 状態権限','Autoridad de estado DB02','DB02 स्थिति प्राधिकरण'),L('既有有狀態儲存與原子執行權；未主動探測','Existing state store and atomic execution authority; not probed','Stockage d’état et autorité atomique ; non sondés','既存状態ストアと原子的な実行権限、未確認','Almacén de estado y autoridad atómica; sin sondeo','मौजूदा स्थिति भंडार और परमाणु प्राधिकरण; जाँच नहीं की गई'),!gatewayEnabled?'DISABLED':authorityConfigured?'UNKNOWN':'UNCONFIGURED',{observation:'not-observed'});
 const nativeSearch=(parent,id,brand,protocol,configurationBindings)=>{
  const status=env.O2_NATIVE_WEB_SEARCH==='0'?'DISABLED':configurationBindings.some(key=>env[key])?'UNKNOWN':'UNCONFIGURED';
  if(parent==='anthropic')providers.registerProvider({id:parent,name:brand,status,icon:icon('provider')});
  service(parent,id,L('原生網路搜尋','Native web search','Recherche Web native','ネイティブウェブ検索','Búsqueda web nativa','मूल वेब खोज'),brand,status,
   {protocol,configurationBindings,credentialScope:'deployment',featureParameter:'core.runtime.native_web_search'});
 };
 nativeSearch('openai','openai.native_search','OpenAI','openai_responses',['OPENAI_API_KEY','O2_CHAT_WEB_KEY']);
 nativeSearch('anthropic','anthropic.native_search','Anthropic','anthropic_messages',['ANTHROPIC_API_KEY']);
 nativeSearch('google','google.gemini_search','Google Gemini','gemini_generate_content',['GEMINI_API_KEY']);
 const cats={
  'core.identity':L('身份及會話','Identity & sessions','Identité et sessions','認証・セッション','Identidad y sesiones','पहचान और सत्र'),
  'core.wps':L('WPS／掛載安全上限','WPS / mount safety ceilings','Limites WPS / montage','WPS・マウント上限','Límites WPS / montaje','WPS / माउंट सुरक्षा सीमाएँ'),
  'core.runtime':L('執行與模型 Profile','Runtime & model profile','Exécution et profil modèle','実行とモデルプロファイル','Runtime y perfil del modelo','रनटाइम और मॉडल प्रोफ़ाइल'),
  'core.lps':desktop,
  'core.viewer':L('文件檢視器','Document Viewer','Visionneuse de documents','文書ビューア','Visor de documentos','दस्तावेज़ व्यूअर'),
  'core.database':L('資料庫執行','Database execution','Exécution de la base','データベース実行','Ejecución de base de datos','डेटाबेस निष्पादन'),
  'core.logs':L('日誌及觀測','Logs & observations','Journaux et observations','ログ・観測','Registros y observaciones','लॉग और अवलोकन')
 };
 for(const [id,name] of Object.entries(cats))parameters.registerCategory({id,name,icon:icon('category')});
 const fixed=L('唯讀：現有 MainCore／命令契約','Read-only: current MainCore / command contract','Lecture seule : MainCore / contrat de commande','読取専用：現行 MainCore・コマンド契約','Solo lectura: MainCore / contrato de comandos','केवल पढ़ने योग्य: मौजूदा MainCore / कमांड अनुबंध');
 const deployment=L('唯讀部署配置','Read-only deployment configuration','Configuration de déploiement en lecture seule','読み取り専用のデプロイ設定','Configuración de despliegue de solo lectura','केवल-पठनीय परिनियोजन कॉन्फ़िगरेशन');
 const item=(id,categoryId,name,value,unit)=>({id,categoryId,name,type:Number.isSafeInteger(value)?'integer':typeof value==='boolean'?'boolean':'string',currentValue:value,defaultValue:value,unit,mutable:false,exportable:false,applyMode:fixed,icon:icon('parameter')});
 const deployed=(id,category,label,value,unit)=>{
  const {defaultValue,...row}=item(id,category,label,value,unit);
  return {...row,applyMode:deployment};
 };
 const execution=deriveExecutionPolicy(env);
 const dbParam=(name,label,value,unit)=>deployed('core.database.'+name,'core.database',label,value,unit);
 parameters.registerParameters([
  dbParam('probe_budget_ms',L('探測部署上限','Deployment probe ceiling','Plafond de sonde','プローブ上限','Límite de sondeo','जाँच की सीमा'),probeBudget(env)??'INVALID','ms'),
  dbParam('operation_budget_ms',L('操作部署上限','Deployment operation ceiling','Plafond d’opération','操作上限','Límite de operación','संचालन की सीमा'),execution.operationBudgetMs,'ms'),
  dbParam('db01_data_budget_ms',L('DB01 資料面期限','DB01 data deadline','Délai des données DB01','DB01 データ処理期限','Plazo de datos DB01','DB01 डेटा समय सीमा'),dataOperationBudget(env)??(env.DATABASE_PLUGIN_OPERATION_BUDGET_MS?'INVALID':'MISSING'),'ms'),
  dbParam('concurrency_ceiling',L('併發上限','Concurrency ceiling','Plafond de concurrence','同時実行上限','Límite de concurrencia','समवर्ती सीमा'),execution.maxConcurrency),
  dbParam('retry_ceiling',L('重試上限','Retry ceiling','Plafond des tentatives','再試行上限','Límite de reintentos','पुनः प्रयास सीमा'),execution.maxRetries),
  dbParam('queue_depth',L('候列上限','Queue depth ceiling','Capacité maximale de la file','キュー上限','Límite de cola','कतार सीमा'),execution.maxQueueDepth),
  dbParam('batch_size',L('批次上限','Batch size ceiling','Taille de lot maximale','バッチサイズ上限','Tamaño máximo de lote','बैच आकार सीमा'),execution.maxBatchSize),
  dbParam('permit_ttl_ms',L('許可證期限','Permit lifetime','Durée du permis','許可の有効期間','Vigencia del permiso','परमिट की अवधि'),execution.permitTtlMs,'ms'),
  dbParam('profile_ttl_ms',L('效能樣本有效期','Performance profile lifetime','Durée du profil de performance','性能プロファイルの有効期間','Vigencia del perfil de rendimiento','प्रदर्शन प्रोफ़ाइल की अवधि'),execution.profileTtlMs,'ms'),
  dbParam('scheduler_enabled',L('排程器啟用','Scheduler enabled','Planificateur activé','スケジューラー有効','Planificador habilitado','शेड्यूलर सक्षम'),gatewayEnabled&&env.DATABASE_PLUGIN_SCHEDULER_ENABLED==='1'),
  deployed('core.runtime.native_web_search','core.runtime',L('原生網路搜尋啟用','Native web search enabled','Recherche Web native activée','ネイティブウェブ検索有効','Búsqueda web nativa habilitada','मूल वेब खोज सक्षम'),env.O2_NATIVE_WEB_SEARCH!=='0'),
  item('core.identity.visitor_ttl_seconds','core.identity',L('訪客 TTL','Visitor TTL','TTL visiteur','訪問者 TTL','TTL visitante','आगंतुक TTL'),POLICY.visitorSeconds,'s'),
  item('core.identity.admin_session_ttl_seconds','core.identity',L('管理員會話 TTL','Admin session TTL','TTL session admin','管理者セッション TTL','TTL sesión administrador','व्यवस्थापक सत्र TTL'),ADMIN_POLICY.sessionSeconds,'s'),
  item('core.wps.default_command_bytes_mib','core.wps',L('WPS 預設命令大小','WPS default command size','Taille WPS par défaut','WPS 既定コマンドサイズ','Tamaño WPS predeterminado','WPS डिफ़ॉल्ट कमांड आकार'),DEFAULTS.limitMiB,'MiB'),
  item('core.wps.command_bytes_ceiling_mib','core.wps',L('WPS 命令大小上限','WPS command size ceiling','Plafond commande WPS','WPS コマンドサイズ上限','Límite tamaño WPS','WPS कमांड आकार सीमा'),LIMITS.limitMiB,'MiB'),
  item('core.wps.command_timeout_ceiling_seconds','core.wps',L('WPS 命令逾時上限','WPS command timeout ceiling','Délai max WPS','WPS コマンド時間上限','Tiempo límite WPS','WPS कमांड समय सीमा'),LIMITS.timeoutSec,'s'),
  item('core.wps.stream_chunk_bytes','core.wps',L('Stream 分塊大小','Stream chunk bytes','Bloc Stream','Stream チャンクサイズ','Tamaño bloque Stream','Stream खंड बाइट'),TRANSFER_POLICY.chunkBytes,'bytes'),
  item('core.wps.stream_staging_bytes','core.wps',L('Stream 暫存上限','Stream staging limit','Limite temporaire Stream','Stream 一時保存上限','Límite temporal Stream','Stream अस्थायी सीमा'),TRANSFER_POLICY.stageBytes,'bytes'),
  item('core.runtime.profile_version','core.runtime',L('Profile 版本','Profile version','Version profil','プロファイル版','Versión perfil','प्रोफ़ाइल संस्करण'),PROFILE_VERSION,undefined),
  item('core.runtime.collab_lease_ceiling_seconds','core.runtime',L('協作租約上限','Collab lease ceiling','Plafond bail collaboratif','協作リース上限','Límite concesión colaborativa','सहयोग लीज़ सीमा'),COLLAB_FACTOR.leaseSeconds.max,'s'),
  item('core.runtime.chat_checkpoint_ms','core.runtime',L('Chat 本機 checkpoint 間隔','Chat local checkpoint interval','Intervalle checkpoint Chat','Chat ローカルチェックポイント間隔','Intervalo checkpoint Chat','Chat स्थानीय चेकपॉइंट अंतराल'),CHAT_POLICY.streamCheckpointMs,'ms'),
  item('core.lps.heartbeat_stale_seconds','core.lps',L('裝置心跳失效門檻','Heartbeat staleness threshold','Seuil de péremption du signal','ハートビート有効期限','Umbral de caducidad del latido','हार्टबीट की समय सीमा'),LPS_POLICY.heartbeatStaleSec,'s'),
  item('core.lps.pairing_ttl_seconds','core.lps',L('配對有效期','Pairing lifetime','Durée de l’association','ペアリング有効期間','Duración del emparejamiento','युग्मन की अवधि'),LPS_POLICY.pairingTokenTtlSec,'s'),
  item('core.lps.result_stream_ceiling','core.lps',L('中繼單流輸出上限','Relay output ceiling per stream','Limite de sortie par flux du relais','中継ストリームの出力上限','Límite de salida por flujo del relé','रिले की प्रति स्ट्रीम आउटपुट सीमा'),LPS_POLICY.maxOutputBytes,'bytes'),
  item('core.viewer.extension_edit_ceiling','core.viewer',L('模組編輯上限','Module edit limit','Limite d’édition du module','モジュール編集上限','Límite de edición del módulo','मॉड्यूल संपादन सीमा'),CODE_EDITOR_POLICY.maxEditableBytes,'bytes'),
  item('core.viewer.markdown_source_preview','core.viewer',L('Markdown 大檔來源預覽','Large Markdown source preview','Aperçu source Markdown volumineux','大きい Markdown のソースプレビュー','Vista previa de Markdown grande','बड़ी Markdown फ़ाइल का पूर्वावलोकन'),RENDER_POLICY.markdownSourcePreviewBytes,'bytes'),
  item('core.viewer.bridge_timeout','core.viewer',L('擴充橋接期限','Extension bridge deadline','Délai du pont d’extension','拡張ブリッジの期限','Plazo del puente de extensiones','एक्सटेंशन ब्रिज की समय सीमा'),EXTENSION_POLICY.bridgeTimeoutMs,'ms'),
  item('core.logs.read_limit','core.logs',L('日誌讀取批次','Log read batch','Lot lecture journal','ログ読み取りバッチ','Lote lectura registro','लॉग पठन बैच'),POLICY.logLimit,undefined),
  item('core.logs.write_batch','core.logs',L('日誌寫入批次','Log write batch','Lot écriture journal','ログ書き込みバッチ','Lote escritura registro','लॉग लेखन बैच'),POLICY.logWriteBatch,undefined)
 ]);
 registered.add(catalogs);
}
