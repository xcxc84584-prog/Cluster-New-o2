// Mounted only on the authenticated /database management page.
const strings={
  pendingBatches:['待處理請求','Pending requests','Requêtes en attente','待機リクエスト','Solicitudes pendientes','लंबित अनुरोध'],
  nodeCount:['節點數','Node count','Nombre de nœuds','ノード数','Número de nodos','नोड संख्या'],
  remainingCapacity:['剩餘容量','Remaining capacity','Capacité restante','残り容量','Capacidad restante','शेष क्षमता'],
  waitingBatches:['等待批次','Queued batches','Lots en attente','待機バッチ','Lotes en cola','कतारबद्ध बैच'],
  activeBatches:['執行批次','Running batches','Lots en cours','実行中バッチ','Lotes activos','चल रहे बैच'],
  director:['前導器','Director','Ordonnanceur','スケジューラ','Planificador','नियोजक'],
  routeRules:['路由規則','Routing rules','Règles de routage','ルーティング規則','Reglas de rutas','रूटिंग नियम'],
  type:['類型','Type','Type','種類','Tipo','प्रकार'],
  generalData:['一般資料','General data','Données générales','一般データ','Datos generales','सामान्य डेटा'],
  stateCacheIndex:['有狀態 / 快取 / 索引','State / cache / index','État / cache / index','状態 / キャッシュ / 索引','Estado / caché / índice','स्थिति / कैश / इंडेक्स'],
  addNode:['新增節點','Add node','Ajouter un nœud','ノードを追加','Añadir nodo','नोड जोड़ें'],
  nodeOps:['節點登錄由維運命令執行','Register nodes through the maintenance command','Enregistrer les nœuds via la commande de maintenance','ノード登録は運用コマンドで行います','Registrar nodos con el comando de mantenimiento','नोड पंजीकरण रखरखाव कमांड से करें'],
  createBackup:['建立備份','Create backup','Créer une sauvegarde','バックアップ作成','Crear copia','बैकअप बनाएँ'],
  restoreBackup:['還原備份','Restore backup','Restaurer la sauvegarde','バックアップ復元','Restaurar copia','बैकअप बहाल करें'],
  activeSessions:['有效 Session','Active sessions','Sessions actives','有効セッション','Sesiones activas','सक्रिय सत्र'],
  cacheHit:['快取命中率','Cache hit rate','Taux de succès du cache','キャッシュ命中率','Tasa de aciertos','कैश हिट दर'],
  indexCount:['索引數量','Index count','Nombre d’index','索引数','Número de índices','इंडेक्स संख्या'],
  syncDelay:['同步延遲','Sync delay','Retard de synchronisation','同期遅延','Retraso de sincronización','सिंक विलंब'],
  sharding:['分片','Sharding','Partitionnement','シャーディング','Fragmentación','शार्डिंग'],
  virtualShards:['虛擬分片','Virtual shards','Partitions virtuelles','仮想シャード','Fragmentos virtuales','वर्चुअल शार्ड'],
  activeNodes:['活躍節點','Active nodes','Nœuds actifs','稼働ノード','Nodos activos','सक्रिय नोड'],
  routeVersion:['路由版本','Route version','Version de route','ルート版','Versión de ruta','रूट संस्करण'],
  activeMigrations:['進行中遷移','Active migrations','Migrations actives','実行中移行','Migraciones activas','सक्रिय माइग्रेशन'],
  shardId:['分片 ID','Shard ID','ID partition','シャード ID','ID fragmento','शार्ड ID'],
  hashRange:['雜湊範圍','Hash range','Plage hash','ハッシュ範囲','Rango hash','हैश सीमा'],
  ownerNode:['權威節點','Owner node','Nœud propriétaire','所有ノード','Nodo propietario','स्वामी नोड'],
  authorityEpoch:['權威世代','Epoch','Époque','エポック','Época','युग'],
  migrationState:['遷移狀態','Migration','Migration','移行状態','Migración','माइग्रेशन'],
  writeAuthority:['寫入權威','Writable','Écriture','書込可否','Escritura','लेखन योग्य'],
  fenced:['已隔離','Fenced','Isolé','隔離中','Aislado','अवरुद्ध'],
  writable:['可寫','Writable','Modifiable','書込可','Escribible','लेखन योग्य'],
  controlDegraded:['控制面暫時降級，沿用既有權威快取服務中','Control plane degraded; serving with cached shard authority','Plan de contrôle dégradé; autorité en cache active','制御面が低下中・キャッシュ権限で継続','Plano de control degradado; usando autoridad en caché','नियंत्रण तल अवनत; कैश्ड प्राधिकरण से सेवा जारी'],
  routeCacheHitRate:['路由快取命中率','Route cache hit rate','Taux de cache de route','ルートキャッシュ命中率','Tasa caché de rutas','रूट कैश हिट दर'],
  shardLoad:['分片負載延遲','Shard load latency','Latence de partition','シャード負荷遅延','Latencia de fragmento','शार्ड लोड विलंब'],
  traffic:['分片流量','Shard traffic','Trafic de partition','シャード流量','Tráfico de fragmento','शार्ड ट्रैफिक'],
  syncLag:['同步落後事件','Sync lag events','Retard d’événements','同期遅延イベント','Retraso de eventos','सिंक विलंब घटनाएँ'],
  failures:['分片失敗數','Shard failures','Échecs de partition','シャード失敗数','Fallos de fragmento','शार्ड विफलताएँ'],
  shardDistribution:['分片分布','Shard distribution','Répartition des partitions','シャード分布','Distribución de fragmentos','शार्ड वितरण'],
  migrationsTitle:['遷移進度','Migration progress','Progression des migrations','移行進捗','Progreso de migraciones','माइग्रेशन प्रगति'],
  noMigrations:['目前無遷移紀錄','No migrations recorded','Aucune migration','移行記録なし','Sin migraciones','कोई माइग्रेशन नहीं'],
  clusterNode:['資料庫 / 節點','Database / node','Base / nœud','DB / ノード','Base / nodo','डेटाबेस / नोड'],
  clusters:['集群','Clusters','Clusters','クラスター','Clústeres','क्लस्टर'],
  scheduling:['調度','Scheduling','Planification','スケジューリング','Planificación','शेड्यूलिंग'],
  state:['狀態與索引','State & index','État et index','状態・索引','Estado e índice','स्थिति और इंडेक्स'],
  charts:['圖表','Charts','Graphiques','グラフ','Gráficos','चार्ट'],
  stateless:['無狀態集群','Stateless cluster','Cluster sans état','ステートレス','Sin estado','स्टेटलेस'],
  stateful:['有狀態資料庫','Stateful database','Base de données avec état','状態データベース','Base de datos con estado','स्थितियुक्त डेटाबेस'],
  legacySchema:['舊版資料庫適用既有契約','Legacy database uses its existing contract','Contrat existant pour la base historique','従来の契約を使用','Contrato existente de la base heredada','पुराने डेटाबेस का मौजूदा अनुबंध'],
  stale:['觀測已過期','Stale observation','Observation périmée','観測期限切れ','Observación caducada','पुराना अवलोकन'],
  passiveEstimate:['業務請求 · 本 Worker · JSON 位元組估算','Business requests · this Worker · estimated JSON bytes','Requêtes métier · ce Worker · octets JSON estimés','業務要求・この Worker・JSON バイト推定','Solicitudes de negocio · este Worker · bytes JSON estimados','व्यावसायिक अनुरोध · यह Worker · अनुमानित JSON बाइट'],
  observedInput:['估算輸入','Estimated input','Entrée estimée','推定入力','Entrada estimada','अनुमानित इनपुट'],
  observedOutput:['估算輸出','Estimated output','Sortie estimée','推定出力','Salida estimada','अनुमानित आउटपुट'],
  observedRequests:['請求次數','Requests','Requêtes','要求回数','Solicitudes','अनुरोध'],
  observedErrors:['請求失敗','Failed requests','Échecs de requête','要求失敗','Solicitudes fallidas','विफल अनुरोध'],
  storageMeasured:['資料庫實測存儲量','Measured database size','Taille mesurée de la base','データベース実測サイズ','Tamaño medido de la base','डेटाबेस का मापा आकार'],
  'state-index':['有狀態、快取、索引集群','State, cache & index cluster','Cluster état, cache et index','状態・キャッシュ・索引クラスター','Clúster de estado, caché e índice','स्थिति, कैश और इंडेक्स क्लस्टर'],
  'backup':['備份','Backup','Sauvegarde','バックアップ','Copia','बैकअप'],
  missing:['未配置','Not configured','Non configuré','未設定','Sin configurar','कॉन्फ़िगर नहीं'],
  invalid:['配置無效','Invalid configuration','Configuration invalide','設定が無効','Configuración inválida','अमान्य कॉन्फ़िगरेशन'],
  conflict:['連線配置衝突','Connection conflict','Conflit de connexion','接続設定の競合','Conflicto de conexión','कनेक्शन टकराव'],
  unknown:['待驗證','Unverified','Non vérifié','未検証','Sin verificar','सत्यापित नहीं'],
  healthy:['連線正常','Reachable','Accessible','接続正常','Conectado','कनेक्शन ठीक'],
  unavailable:['連線失敗','Unreachable','Inaccessible','接続失敗','Sin conexión','कनेक्शन विफल'],
  timeout:['探測超時','Probe timeout','Sonde expirée','タイムアウト','Sondeo agotado','जाँच समय समाप्त'],
  probe:['驗證','Verify','Vérifier','検証','Verificar','सत्यापित करें'],
  refresh:['刷新','Refresh','Actualiser','更新','Actualizar','ताज़ा करें'],
  loading:['載入中…','Loading…','Chargement…','読み込み中…','Cargando…','लोड हो रहा है…'],
  error:['載入失敗','Request failed','Requête échouée','取得失敗','Error de solicitud','अनुरोध विफल'],
  busy:['探測進行中','Probe in progress','Sonde en cours','検証中','Sondeando','जाँच जारी'],
  policy:['探測預算配置無效','Invalid probe budget','Budget de sonde invalide','探測予算が無効','Presupuesto inválido','अमान्य जाँच बजट'],
  budget:['探測硬上限','Probe safety ceiling','Plafond de sonde','探測上限','Límite de sondeo','जाँच की ऊपरी सीमा'],
  isolate:['目前 Worker 局部樣本','Current Worker samples','Échantillons du Worker','現在の Worker のサンプル','Muestras del Worker','वर्तमान Worker नमूने'],
  notReady:['尚未啟用','Not enabled','Non activé','未有効','No habilitado','सक्षम नहीं'],
  latency:['探測延遲','Probe latency','Latence de sonde','探測遅延','Latencia del sondeo','जाँच विलंब'],
  requests:['探測次數','Probe count','Nombre de sondes','探測回数','Cantidad de sondeos','जाँच संख्या'],
  errors:['探測失敗','Probe failures','Échecs de sonde','探測失敗','Fallos de sondeo','जाँच विफलताएँ'],
  timeoutMetric:['動態探測期限','Probe deadline','Délai de sonde','探測期限','Plazo de sondeo','जाँच समय सीमा'],
  module:['模塊','Module','Module','モジュール','Módulo','मॉड्यूल'],
  health:['健康檢查','Health check','Vérification santé','ヘルスチェック','Comprobar salud','स्वास्थ्य जाँच'],
  metric:['指標','Metric','Métrique','指標','Métrica','मेट्रिक'],
  cluster:['集群','Cluster','Cluster','クラスター','Clúster','क्लस्टर'],
  node:['節點','Node','Nœud','ノード','Nodo','नोड'],
  all:['全部','All','Tous','すべて','Todos','सभी'],
  time:['時間','Time','Période','期間','Tiempo','समय'],
  custom:['自訂','Custom','Personnalisé','カスタム','Personalizado','कस्टम'],
  from:['起始','From','Début','開始','Desde','से'],
  to:['結束','To','Fin','終了','Hasta','तक'],
  line:['線圖','Line chart','Courbe','折れ線','Líneas','लाइन चार्ट'],
  bar:['柱狀圖','Bar chart','Barres','棒グラフ','Barras','बार चार्ट'],
  empty:['沒有樣本','No samples','Aucun échantillon','サンプルなし','Sin muestras','नमूने नहीं'],
  invalidRange:['時間區間無效','Invalid time range','Période invalide','期間が無効','Intervalo inválido','अमान्य समय सीमा'],
  truncated:['僅保留近期樣本','Recent samples only','Échantillons récents','直近のサンプルのみ','Solo muestras recientes','केवल हाल के नमूने'],
  registry:['Registry','Registry','Registre','レジストリ','Registro','रजिस्ट्री'],
  registryVersion:['配置版本','Config version','Version de configuration','構成バージョン','Versión de configuración','कॉन्फ़िग संस्करण'],
  registryMatch:['配置相符','Config matches','Configuration conforme','構成一致','Configuración coincide','कॉन्फ़िग मेल खाता है'],
  registryMismatch:['配置不符','Config mismatch','Configuration différente','構成不一致','Configuración no coincide','कॉन्फ़िग मेल नहीं'],
  schemaVerified:['結構已驗證','Schema verified','Schéma vérifié','スキーマ検証済み','Esquema verificado','स्कीमा सत्यापित'],
  schemaMismatch:['結構身分不符','Schema identity mismatch','Identité de schéma différente','スキーマ識別不一致','Identidad de esquema no coincide','स्कीमा पहचान मेल नहीं'],
  schemaUnavailable:['結構無法驗證','Schema unavailable','Schéma indisponible','スキーマ検証不可','Esquema no disponible','स्कीमा अनुपलब्ध'],
  schema:['結構尚未驗證','Schema unverified','Schéma non vérifié','スキーマ未検証','Esquema sin verificar','स्कीमा सत्यापित नहीं'],
  title:['資料庫管理','Database management','Gestion des bases','データベース管理','Gestión de bases de datos','डेटाबेस प्रबंधन'],
  search:['搜尋集群或節點','Find a cluster or node','Chercher un cluster ou un nœud','クラスターまたはノードを検索','Buscar clúster o nodo','क्लस्टर या नोड खोजें'],
  noMatch:['找不到符合項目的節點','No matching nodes','Aucun nœud correspondant','一致するノードがありません','No hay nodos coincidentes','कोई मेल खाता नोड नहीं'],
  unverifiedNodes:['待驗證節點','Unverified nodes','Nœuds non vérifiés','未検証ノード','Nodos sin verificar','असत्यापित नोड'],
  lifetimeRegistered:['已登錄','Registered','Enregistré','登録済み','Registrado','पंजीकृत'],
  lifetimeValidating:['驗證中','Validating','En validation','検証中','En validación','सत्यापन जारी'],
  lifetimeReady:['已就緒','Ready','Prêt','準備完了','Listo','तैयार'],
  lifetimeDraining:['排空中','Draining','En vidange','ドレイン中','En drenaje','निकासी जारी'],
  lifetimeDisabled:['已停用','Disabled','Désactivé','無効','Desactivado','अक्षम'],
  partialInventory:['候選節點清單無法載入','Candidate inventory unavailable','Inventaire des candidats indisponible','候補の一覧を取得できません','Inventario de candidatos no disponible','उम्मीदवारों की सूची उपलब्ध नहीं'],
  execution:['執行','Execution','Exécution','実行','Ejecución','निष्पादन'],
  executionLatency:['執行延遲','Execution latency','Latence d’exécution','実行遅延','Latencia de ejecución','निष्पादन विलंब'],
  executionRequests:['執行請求','Execution requests','Demandes d’exécution','実行リクエスト','Solicitudes de ejecución','निष्पादन अनुरोध'],
  executionErrors:['執行失敗','Execution failures','Échecs d’exécution','実行失敗','Fallos de ejecución','निष्पादन विफलताएँ'],
  queueWait:['佇列等待','Queue wait','Attente en file','キュー待機','Espera en cola','कतार प्रतीक्षा'],
  permitLatency:['許可等待','Permit wait','Attente du permis','許可待機','Espera de permiso','अनुमति प्रतीक्षा'],
  batchSize:['批次大小','Batch size','Taille du lot','バッチサイズ','Tamaño del lote','बैच का आकार'],
  roundTrips:['SQL 往返嘗試','SQL round-trip attempts','Tentatives d’aller-retour SQL','SQL 往復の試行','Intentos de ida y vuelta SQL','SQL राउंड-ट्रिप प्रयास'],
  unknownResults:['結果未知','Unknown outcomes','Résultats inconnus','結果不明','Resultados desconocidos','अज्ञात परिणाम'],
  latest:['最新樣本','Latest sample','Dernier échantillon','最新サンプル','Última muestra','नवीनतम नमूना'],
  average:['平均','Average','Moyenne','平均','Promedio','औसत'],
  peak:['峰值','Peak','Maximum','ピーク','Máximo','अधिकतम'],
  total:['樣本合計','Sample total','Total des échantillons','サンプル合計','Total de muestras','नमूनों का योग'],
  backupStorage:['儲存使用量','Storage usage','Utilisation du stockage','ストレージ使用量','Uso de almacenamiento','भंडारण उपयोग'],
  lastBackup:['最近完成','Last completed','Dernière sauvegarde','最終完了','Última completada','अंतिम पूर्ण बैकअप'],
  nextDue:['下次到期','Next due','Prochaine échéance','次回の期限','Próximo vencimiento','अगली समय सीमा'],
  pendingBackup:['已擷取，待驗證','Captured, awaiting verification','Capturée, en attente de vérification','取得済み・検証待ち','Capturado, pendiente de verificación','कैप्चर पूरा, सत्यापन शेष'],
  noBackup:['尚無已驗證備份','No verified backup yet','Aucune sauvegarde vérifiée','検証済みのバックアップはありません','Aún no hay copias verificadas','अभी कोई सत्यापित बैकअप नहीं'],
  noBackupPolicy:['尚未配置備份來源','No backup sources configured','Aucune source de sauvegarde configurée','バックアップ元が未設定です','No hay orígenes de copia configurados','कोई बैकअप स्रोत कॉन्फ़िगर नहीं है'],
  backupOps:['備份由維運命令執行。此頁提供狀態查詢。','Backups run through the maintenance command. This page shows their status.','Les sauvegardes sont lancées par la commande de maintenance. Cette page affiche leur état.','バックアップは運用コマンドで実行します。このページでは状態を確認できます。','Las copias se ejecutan con el comando de mantenimiento. Aquí se consulta su estado.','बैकअप रखरखाव कमांड से चलते हैं। यह पेज उनकी स्थिति दिखाता है।'],
  backupFull:['全量','Full','Complète','完全','Completa','पूर्ण'],
  backupIncremental:['增量','Incremental','Incrémentielle','増分','Incremental','वृद्धिशील'],
  backupDifferential:['差異','Differential','Différentielle','差分','Diferencial','अंतर आधारित'],
  primary:['啟動節點','Bootstrap node','Nœud initial','初期ノード','Nodo inicial','आरंभिक नोड'],
  queueDepth:['目前等候','Currently queued','En attente','待機中','En espera','अभी कतार में'],
  runningCount:['目前執行','Currently running','En cours','実行中','En ejecución','अभी चल रहे हैं'],
  p95:['P95 延遲','P95 latency','Latence P95','P95 遅延','Latencia P95','P95 विलंब'],
  stateHistory:['Session、快取與索引統計尚未接入。','Session, cache and index statistics are unavailable.','Les statistiques de session, de cache et d’index sont indisponibles.','セッション、キャッシュ、索引の統計は未接続です。','Las estadísticas de sesiones, caché e índices no están disponibles.','सत्र, कैश और इंडेक्स के आँकड़े उपलब्ध नहीं हैं।'],
};
const svgNS='http://www.w3.org/2000/svg';
const icons={
  database:'M4 5v14c0 4 16 4 16 0V5M4 12c0 4 16 4 16 0M4 5c0-4 16-4 16 0s-16 4-16 0',
  add:'M12 5v14M5 12h14',
  create:'M12 3v12m-4-4 4 4 4-4M4 15v5h16v-5',
  restore:'M3 10a9 9 0 1 1 2 8M3 4v6h6M12 7v5l3 2',
  refresh:'M20 7v5h-5M4 17v-5h5M5.5 9A8 8 0 0 1 19 7l1 5M4 12l1 5a8 8 0 0 0 13.5-2',
  probe:'M5 12h4l3-7 3 14 3-7h2',
  line:'M3 3v18h18M6 15l5-6 4 4 5-7',
  bar:'M3 3v18h18M7 17v-5m5 5V7m5 10V4',
};
function el(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;}
function svg(tag,attrs){const n=document.createElementNS(svgNS,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v));return n;}
function icon(id){const n=svg('svg',{viewBox:'0 0 24 24','aria-hidden':'true'});n.append(svg('path',{d:icons[id],fill:'none',stroke:'currentColor','stroke-width':1.7,'stroke-linecap':'round','stroke-linejoin':'round'}));return n;}
function ring(nodes,status){
  const n=svg('svg',{viewBox:'0 0 20 20',class:'db-ring','aria-hidden':'true'});
  if(!nodes.length){n.append(svg('circle',{cx:10,cy:10,r:8,fill:'none',stroke:'var(--border)','stroke-width':3}));return n;}
  const length=2*Math.PI*8,segment=length/nodes.length,gap=nodes.length===1?0:Math.min(1.8,segment*.2);
  nodes.forEach((node,i)=>n.append(svg('circle',{cx:10,cy:10,r:8,fill:'none','stroke-width':3,stroke:'var(--db-'+status(node)+')',
    ...(nodes.length===1?{}:{'stroke-dasharray':`${segment-gap} ${length-(segment-gap)}`,'stroke-dashoffset':-i*segment,transform:'rotate(-90 10 10)'})})));
  return n;
}
const localDate=ms=>{const d=new Date(ms);return new Date(ms-d.getTimezoneOffset()*60000).toISOString().slice(0,16)};
const tabsOrder=['clusters','scheduling','state','backup','charts'];
const lifecycleLabels={REGISTERED:'lifetimeRegistered',VALIDATING:'lifetimeValidating',READY:'lifetimeReady',DRAINING:'lifetimeDraining',DISABLED:'lifetimeDisabled'};
const backupKinds={full:'backupFull',incremental:'backupIncremental',differential:'backupDifferential'};
const countMetrics=new Set(['requests','errors','unknown','roundTrips']);
const schemaLabel=seen=>({verified:'schemaVerified',mismatch:'schemaMismatch',unavailable:'schemaUnavailable','not-applicable':'legacySchema'})[seen?.schemaStatus]||'schema';
export function mountDatabaseManagement(root,{request,language}){
  let active='clusters',overview=null,observations=new Map(),controller=null,epoch=0,disposed=false,busy=false,message='',chartResult=null,registryResult=null,shardsResult=null;
  let inventoryWarning=false,backupResult=null,search='',probeIntent=null;
  const scrollByTab=new Map(),expanded=new Set(['DB01']);
  const chart={metric:'latency',module:'health',cluster:'all',node:'all',range:'86400000',from:localDate(Date.now()-86400000),to:localDate(Date.now()),type:'line'};
  const tr=k=>strings[k]?.[language()]||k;
  const date=ms=>new Date(ms).toLocaleString(document.documentElement.lang);
  const format=(value,options={})=>new Intl.NumberFormat(document.documentElement.lang,{maximumFractionDigits:1,...options}).format(value);
  function formatBytes(bytes){
    const units=['B','KiB','MiB','GiB','TiB','PiB','EiB'];
    let amount=Number(bytes),unit=0;
    while(amount>=1024&&unit<units.length-1){amount/=1024;unit++;}
    return format(amount)+' '+units[unit];
  }
  const metricLabel=(k,module=chart.module)=>tr(module==='execution'&&['latency','requests','errors'].includes(k)?'execution'+k[0].toUpperCase()+k.slice(1):({timeout:'timeoutMetric',unknown:'unknownResults',storageBytes:'storageMeasured'})[k]||k);
  const inventory=()=> (overview?.clusters||[]).map(cluster=>({...cluster,nodes:[...cluster.nodes,...(registryResult?.candidates||[])
    .filter(candidate=>candidate.cluster===cluster.id).map(candidate=>({...candidate,id:candidate.node,candidate:true}))]}));
  const cardHead=(title)=>{const head=el('div','db-cardhead');head.append(el('h2','',title));return head;};
  function figures(items,featured=false){
    const out=el('dl',featured?'db-figures db-figures-featured':'db-figures');
    for(const [label,value,detail] of items){const item=el('div');const data=el('dd','',value);if(detail!=null)data.append(el('small','db-figure-detail',detail));item.append(el('dt','',tr(label)),data);out.append(item);}
    return out;
  }
  function button(label,click,iconName){const b=el('button','db-button');b.type='button';b.dataset.dbFocus=label;if(iconName)b.append(icon(iconName));b.append(el('span','',tr(label)));b.onclick=click;return b;}
  function iconButton(label,click,iconName){const b=button(label,click,iconName);b.classList.add('db-icon-button');b.setAttribute('aria-label',tr(label));b.title=tr(label);return b;}
  function unavailableButton(label,iconName,reason){const b=button(label,null,iconName);b.disabled=true;b.title=tr(reason);b.setAttribute('aria-label',tr(label)+' · '+tr(reason));return b;}
  function select(label,value,options,change){
    const wrapper=el('label','db-field');wrapper.append(el('span','',tr(label)));
    const s=el('select');s.dataset.dbFocus=label;for(const [key,text] of options)s.add(new Option(text,key));s.value=value;s.onchange=()=>change(s.value);wrapper.append(s);return wrapper;
  }
  function nodeStatus(node){
    if(node.configuration!=='configured')return node.configuration;
    const seen=observations.get(node.id);
    const passive=node.passive;
    if(passive?.successRate===1&&Date.now()-passive.lastObservedAt<=60000&&passive.lastObservedAt>(seen?.observedAt??0))return 'healthy';
    if(seen&&!seen.stale)return seen.health;
    return 'unknown';
  }
  function nodeColor(node){const status=nodeStatus(node);return ['healthy','unknown','timeout','unavailable','missing','invalid','conflict'].includes(status)?status:'unknown';}
  async function run(op,body,apply,load=(signal)=>request('management-'+op,body,signal)){
    controller?.abort();const c=controller=new AbortController(),id=++epoch;busy=true;message='';render();
    try{const value=await load(c.signal);if(!disposed&&id===epoch)apply(value);}
    catch(e){if(!c.signal.aborted&&!disposed&&id===epoch)message=e.message==='DB_PLUGIN_BUSY'?'busy':e.message==='DB_PLUGIN_POLICY_INVALID'?'policy':['DB_PLUGIN_DISABLED','DB_PLUGIN_NOT_READY'].includes(e.message)?'notReady':'error';}
    finally{if(!disposed&&id===epoch){busy=false;render();}}
  }
  function setRegistry(value){
    const current=new Map((value?.candidates||[]).map(node=>[node.node,node]));
    for(const previous of registryResult?.candidates||[]){
      const next=current.get(previous.node);
      if(!next||next.version!==previous.version||next.configuration!==previous.configuration)observations.delete(previous.node);
    }
    registryResult=value;
  }
  const refresh=()=>run('overview',{},({value,registry})=>{
    overview=value;
    for(const cluster of value.clusters||[])for(const node of cluster.nodes||[])if(node.probe)applyObservation(node.probe);
    inventoryWarning=registry.status==='rejected';if(!inventoryWarning)setRegistry(registry.value);
  },async signal=>{
    const [summary,registry]=await Promise.allSettled([request('management-overview',{},signal),request('management-registry',{},signal)]);
    if(summary.status==='rejected')throw summary.reason;
    return {value:summary.value,registry};
  });
  function applyObservation(sample){
    if(sample.observedAt>=(observations.get(sample.id)?.observedAt??0))observations.set(sample.id,sample);
  }
  async function checkOnLoad(){
    await refresh();
    if(disposed||!overview)return;
    const c=probeIntent=new AbortController();
    try{
      const evidence=await request('management-probe-intent',{},c.signal);
      if(!disposed){
        for(const row of evidence.items||[])applyObservation(row);
        render();
      }
    }catch{/* Keep rendered data available when an optional probe fails. */}
  }
  const refreshBackup=()=>run('backups',{},value=>backupResult=value);
  const refreshShards=()=>run('shards',{},value=>shardsResult=value);
  function chartQuery(){
    const to=chart.range==='custom'?Date.parse(chart.to):Date.now();
    const from=chart.range==='custom'?Date.parse(chart.from):to-Number(chart.range);
    if(!Number.isFinite(from)||!Number.isFinite(to)||from>=to){message='invalidRange';chartResult=null;render();return;}
    chartResult=null;return run('metrics',{metric:chart.metric,module:chart.module,cluster:chart.cluster,node:chart.node,from,to},value=>chartResult=value);
  }
  function renderChart(body){
    const filter=el('div','db-filters');
    const change=(key,value)=>{
      chart[key]=value;
      if(key==='module'){chart.metric=value==='sharding'?'routeCacheHitRate':'latency';chart.node='all';}
      if(key==='cluster')chart.node='all';
      void chartQuery();
    };
    const isHealth=chart.module==='health';
    const isSharding=chart.module==='sharding';
    const scopeOptions=[['all',tr('all')]];
    for(const cluster of inventory()){
      if(isSharding&&cluster.id!=='DB02')continue;
      scopeOptions.push([cluster.id,cluster.id]);
      for(const node of cluster.nodes.filter(n=>!n.candidate||isHealth&&observations.has(n.id)||isSharding&&n.id.startsWith('DB02-')))scopeOptions.push([node.id,'　'+node.id]);
    }
    const metricChoices=isHealth?overview?.metrics||[]:isSharding?overview?.shardingMetrics||['routeCacheHitRate','shardLoad','traffic','syncLag','failures']:overview?.executionMetrics||[];
    filter.append(select('metric',chart.metric,metricChoices.map(k=>[k,metricLabel(k)]),v=>change('metric',v)),
      select('module',chart.module,[['health',tr('health')],['execution',tr('execution')],['sharding',tr('sharding')]],v=>change('module',v)),
      select('clusterNode',chart.node==='all'?chart.cluster:chart.node,scopeOptions,v=>{
        chart.cluster=v==='all'?'all':v.split('-')[0];chart.node=v.includes('-')?v:'all';void chartQuery();
      }),
      select('time',chart.range,[[3600000,1,'hour'],[21600000,6,'hour'],[86400000,24,'hour'],[604800000,7,'day'],[2592000000,30,'day']]
        .map(([ms,value,unit])=>[String(ms),format(value,{style:'unit',unit})]).concat([['custom',tr('custom')]]),v=>change('range',v)));
    if(chart.range==='custom'){
      const custom=el('div','db-chart-custom');
      for(const k of ['from','to']){const l=el('label','db-field');l.append(el('span','',tr(k)));const input=el('input');input.type='datetime-local';input.dataset.dbFocus=k;input.value=chart[k];input.onchange=()=>change(k,input.value);l.append(input);custom.append(l);}
      filter.append(custom);
    }
    const actions=el('div','db-actions');for(const type of ['bar','line']){const b=iconButton(type,()=>{chart.type=type;render();},type);b.setAttribute('aria-pressed',String(chart.type===type));actions.append(b);}
    body.append(filter);
    const card=el('div','db-chart');const header=cardHead(metricLabel(chart.metric));header.append(actions);card.append(header);
    card.append(el('small','db-chart-note',tr('isolate')+(chartResult?.truncated?' · '+tr('truncated'):'')));
    const points=(chartResult?.points||[]).filter(point=>Number.isFinite(point.at)&&Number.isFinite(point.value)&&point.value>=0);
    if(!points.length){card.append(el('p','db-empty',tr(busy?'loading':'empty')));body.append(card);return;}
    const unit=chartResult.unit==='ms'?' ms':'';
    const formatPoint=value=>chartResult.unit==='bytes'?formatBytes(value):chartResult.unit==='ratio'?format(value*100)+'%':format(value)+unit;
    const summary=points.reduce((sum,point)=>sum+point.value,0);
    const maximum=Math.max(...points.map(p=>p.value));
    const counter=countMetrics.has(chart.metric);
    card.append(figures([['latest',formatPoint(points.at(-1).value)],
      [counter?'total':'average',formatPoint(counter?summary:summary/points.length)],['peak',formatPoint(maximum)]],true));
    const w=700,h=260,left=64,right=24,top=16,bottom=36,max=Math.max(1,maximum);
    const start=Math.min(...points.map(x=>x.at)),end=Math.max(...points.map(x=>x.at));
    const x=at=>left+(end===start ? .5 : (at-start)/(end-start))*(w-left-right),y=v=>h-bottom-v/max*(h-top-bottom);
    const graph=svg('svg',{viewBox:`0 0 ${w} ${h}`,role:'img','aria-label':metricLabel(chart.metric)+' · '+chartResult.unit});
    for(let i=0;i<=4;i++){const v=max*i/4,yy=y(v);graph.append(svg('line',{x1:left,y1:yy,x2:w-right,y2:yy,stroke:'var(--border)'}));const t=svg('text',{x:left-7,y:yy+4,'text-anchor':'end',fill:'var(--muted)','font-size':13});t.textContent=format(v,{notation:'compact'});graph.append(t);}
    const ids=[...new Set(points.map(x=>x.node))];const colors=['var(--accent)','var(--db-healthy)','var(--db-timeout)','var(--error)','var(--fg)'];
    ids.forEach((id,i)=>{const series=points.filter(x=>x.node===id),color=colors[i%colors.length];
      if(chart.type==='line'&&series.length>1)graph.append(svg('polyline',{points:series.map(s=>`${x(s.at)},${y(s.value)}`).join(' '),fill:'none',stroke:color,'stroke-width':2}));
      for(const point of series){const bw=Math.min(18,(w-left-right)/Math.max(1,points.length,ids.length)*.65);
        const barX=Math.min(w-right-bw,Math.max(left,x(point.at)-bw/2+(i-(ids.length-1)/2)*bw));
        const mark=chart.type==='bar'?svg('rect',{x:barX,y:y(point.value),width:bw,height:Math.max(1,h-bottom-y(point.value)),fill:color}):svg('circle',{cx:x(point.at),cy:y(point.value),r:3,fill:color});
        const title=svg('title',{});title.textContent=id+' · '+date(point.at)+' · '+formatPoint(point.value);mark.append(title);graph.append(mark);}
    });
    const shortTime=new Intl.DateTimeFormat(document.documentElement.lang,end-start>=86400000?{month:'numeric',day:'numeric'}:{hour:'2-digit',minute:'2-digit'});
    for(const [at,xx,anchor] of start===end?[[start,x(start),'middle']]:[[start,left,'start'],[end,w-right,'end']]){const t=svg('text',{x:xx,y:h-10,'text-anchor':anchor,fill:'var(--muted)','font-size':13});t.textContent=shortTime.format(at);graph.append(t);}
    card.append(graph);const legend=el('div','db-legend');ids.forEach((id,i)=>{const item=el('span');const dot=el('i');dot.style.background=colors[i%colors.length];item.append(dot,document.createTextNode(id));legend.append(item);});card.append(legend);body.append(card);
  }
  function renderBackup(body){
    const card=el('section','db-card');const head=cardHead('DB03 · '+tr('backup'));
    head.prepend(icon('database'));head.append(ring(inventory().find(cluster=>cluster.id==='DB03')?.nodes||[],nodeColor));
    card.append(head);
    if(backupResult){
      const rows=backupResult.sources||[];
      if(!rows.length)card.append(el('p','db-empty',tr('noBackupPolicy')));
      for(const source of rows){
        const row=el('div','db-backup-row');const title=el('h3','',source.source);
        if(source.pending)title.append(el('span','db-badge',tr('pendingBackup')));
        row.append(title,figures([['backupStorage',formatBytes(source.usedBytes)+' / '+formatBytes(source.maxBytes)],
          ['lastBackup',source.completedAt?date(source.completedAt)+' · '+tr(backupKinds[source.kind]):tr('noBackup')],['nextDue',source.dueAt?date(source.dueAt):'—']]));
        card.append(row);
      }
    }
    const actions=el('div','db-backup-actions');actions.append(unavailableButton('createBackup','create','backupOps'),unavailableButton('restoreBackup','restore','backupOps'));
    card.append(actions,el('p','db-note',tr('backupOps')));body.append(card);
  }
  function showTab(key){
    if(active===key)return;
    scrollByTab.set(active,root.querySelector('.db-scroll')?.scrollTop||0);
    controller?.abort();++epoch;busy=false;message='';active=key;render(false);
    if(key==='charts')void chartQuery();else if(key==='backup')void refreshBackup();else if(key==='state')void refreshShards();else if(key==='scheduling'){if(!shardsResult)void refreshShards();else if(!overview)void refresh();}else if(!overview)void refresh();
  }
  function render(keepScroll=true){
    if(disposed)return;
    const focused=root.contains(document.activeElement)?document.activeElement:null;
    const focusKey=focused?.dataset.dbFocus;
    const caret=focusKey==='search'?[focused.selectionStart,focused.selectionEnd]:null;
    const top=el('div','db-heading');top.append(el('h1','',tr('title')));
    const reload=iconButton('refresh',active==='charts'?chartQuery:active==='backup'?refreshBackup:active==='state'?refreshShards:refresh,'refresh');reload.disabled=busy;top.append(reload);
    const tabs=el('div','db-tabs');tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label',tr('title'));
    for(const [index,key] of tabsOrder.entries()){
      const b=button(key,()=>showTab(key));b.id='database-tab-'+key;b.setAttribute('role','tab');b.setAttribute('aria-controls','database-panel');
      b.setAttribute('aria-selected',String(active===key));b.tabIndex=active===key?0:-1;
      b.onkeydown=event=>{
        const next=event.key==='ArrowRight'?(index+1)%tabsOrder.length:event.key==='ArrowLeft'?(index+tabsOrder.length-1)%tabsOrder.length:
          event.key==='Home'?0:event.key==='End'?tabsOrder.length-1:null;
        if(next===null)return;event.preventDefault();showTab(tabsOrder[next]);root.querySelector('#database-tab-'+tabsOrder[next])?.focus();
      };
      tabs.append(b);
    }
    const status=el('div','db-status',message?tr(message):busy?tr('loading'):'');status.setAttribute('role','status');status.hidden=!status.textContent;
    const body=el('div','db-scroll');body.id='database-panel';body.tabIndex=0;body.setAttribute('role','tabpanel');body.setAttribute('aria-labelledby','database-tab-'+active);
    const clusters=inventory(),nodes=clusters.flatMap(c=>c.nodes);
    const unverified=nodes.filter(node=>!node.legacy&&node.configuration==='configured'&&node.lifecycle!=='DISABLED'&&!observations.get(node.id)?.schemaVerified).length;
    const runtime=overview?.execution?.runtime;
    const overviewMetrics=figures([['clusters',overview?format(clusters.length):'—'],['unverifiedNodes',overview&&!inventoryWarning?format(unverified):'—'],['pendingBatches',runtime?format(runtime.queueDepth):'—']],true);
    overviewMetrics.classList.add('db-overview');
    const fixedSearch=el('div','db-search-row');
    if(active==='clusters'){
      const input=el('input','db-search');input.type='search';input.dataset.dbFocus='search';input.placeholder=tr('search');input.setAttribute('aria-label',tr('search'));
      input.value=search;input.oninput=()=>{search=input.value;render();};
      fixedSearch.append(input,unavailableButton('addNode','add','nodeOps'));
      if(inventoryWarning)body.append(el('p','db-note',tr('partialInventory')));
      const query=search.trim().toLocaleLowerCase(document.documentElement.lang);
      let visible=0;
      for(const cluster of clusters){
        const matches=value=>value.toLocaleLowerCase(document.documentElement.lang).includes(query);
        const listed=matches(cluster.id+' '+tr(cluster.role))?cluster.nodes:cluster.nodes.filter(node=>matches(node.id+' '+node.binding));
        if(!listed.length)continue;visible+=listed.length;
        const card=el('details','db-card db-cluster');card.dataset.cluster=cluster.id;card.open=!!query||expanded.has(cluster.id);
        card.ontoggle=()=>{if(card.isConnected&&!search.trim()){if(card.open)expanded.add(cluster.id);else expanded.delete(cluster.id);}};
        const head=el('summary','db-cardhead db-cluster-summary');const name=el('div','db-cluster-name');name.append(el('strong','',cluster.id),el('small','',tr(cluster.role)));
        head.append(icon('database'),name,ring(cluster.nodes,nodeColor));card.append(head);
        const details=el('div','db-cluster-body');
        details.append(figures([['nodeCount',inventoryWarning?'—':format(cluster.nodes.length)],['remainingCapacity','—'],['waitingBatches','—'],['activeBatches','—']]));
        const list=el('div','db-cluster-nodes');
        for(const node of listed){const row=el('div','db-node');const id=el('div','db-node-id');id.append(el('strong','',node.id),el('small','',node.binding));
          const state=el('div','db-node-state');const dot=el('i','db-led');dot.style.background='var(--db-'+nodeColor(node)+')';state.append(dot,el('span','',tr(nodeStatus(node))));
          id.append(el('span','db-badge',tr(node.candidate?lifecycleLabels[node.lifecycle]:'primary')));
          const seen=observations.get(node.id);if(seen?.observedAt){
            state.append(el('small','',date(seen.observedAt)+(seen.stale?' · '+tr('stale'):'')));
          }
          state.append(el('small','',tr(schemaLabel(seen))));
          const b=button('probe',()=>run('probe',{node:node.id},applyObservation),'probe');b.dataset.dbFocus=node.id;b.disabled=busy||node.configuration!=='configured'||node.candidate&&['REGISTERED','DISABLED'].includes(node.lifecycle);
          if(seen?.storage)state.append(el('small','',tr('storageMeasured')+' '+formatBytes(seen.storage.bytes)+' · '+date(seen.storage.at)));
          row.append(id,state,b);
          if(node.passive){
            const summary=node.passive;
            const amount=item=>item.bytes===null?'—':formatBytes(item.bytes);
            const coverage=item=>'('+format(item.samples)+'/'+format(summary.sampleCount)+')';
            // Keep the observation grid outside the narrow node-status column.
            const passive=el('div','db-node-observations');
            passive.append(el('small','db-observation-caption',tr('passiveEstimate')),figures([
              ['observedInput',amount(summary.input),coverage(summary.input)],
              ['observedOutput',amount(summary.output),coverage(summary.output)],
              ['p95',format(summary.p95Ms)+' ms'],['observedRequests',format(summary.sampleCount)],
              ['observedErrors',format(summary.errors)]
            ]));
            row.append(passive);
          }
          list.append(row);
        }details.append(list);card.append(details);body.append(card);
      }
      if(query&&!visible)body.append(el('p','db-empty',tr('noMatch')));
    }else if(active==='scheduling'){
      const card=el('section','db-card');card.append(cardHead(tr('director')));
      const runtime=overview?.execution?.runtime,profile=overview?.execution?.profile;
      card.append(figures([['queueDepth',runtime?format(runtime.queueDepth):'—'],['runningCount',runtime?format(runtime.activeInflight):'—'],['p95',profile?.sampleCount&&profile.p95Ms!=null?format(profile.p95Ms)+' ms':'—'],['budget',overview?.probeBudgetMs==null?'—':format(overview.probeBudgetMs)+' ms']]));
      const routes=el('div','db-route-table');routes.append(el('h2','',tr('routeRules')));
      const table=el('table'),thead=el('thead'),th=el('tr');th.append(el('th','',tr('type')),el('th','',tr('cluster')));thead.append(th);table.append(thead);
      const tbody=el('tbody');for(const [label,cluster] of [['generalData','DB01'],['state','DB00'],['stateCacheIndex','DB02'],['backup','DB03']]){const row=el('tr');row.append(el('td','',tr(label)),el('td','',cluster));tbody.append(row);}table.append(tbody);routes.append(table);card.append(routes);body.append(card);
      const registry=el('section','db-card'),head=cardHead(tr('registry'));
      head.append(el('span','muted',tr('registryVersion')+' · '+(registryResult?.registryVersion??'—')));
      const read=button('refresh',()=>{void run('registry',{},value=>{setRegistry(value);inventoryWarning=false;});},'refresh');read.disabled=busy;read.style.marginInlineStart='auto';head.append(read);registry.append(head);
      for(const node of registryResult?.nodes||[]){const detail=el('div','db-node');detail.append(el('strong','',node.node),el('span','',tr(node.configurationMatches?'registryMatch':'registryMismatch')),el('small','',node.version));registry.append(detail);}
      for(const node of registryResult?.candidates||[]){const detail=el('div','db-node');detail.append(el('strong','',node.node),el('span','',tr(lifecycleLabels[node.lifecycle])),el('small','',node.version));registry.append(detail);}
      if(shardsResult?.nodes?.length){
        const dist=el('div','db-route-table');dist.append(el('h2','',tr('shardDistribution')));
        const dt=el('table'),dh=el('thead'),dr=el('tr');for(const k of ['ownerNode','virtualShards','health'])dr.append(el('th','',tr(k)));dh.append(dr);dt.append(dh);
        const db=el('tbody'),counts=new Map();for(const s of shardsResult.shards||[])counts.set(s.ownerNode,(counts.get(s.ownerNode)||0)+1);
        for(const n of shardsResult.nodes){const trRow=el('tr');trRow.append(el('td','',n.nodeId),el('td','',format(counts.get(n.nodeId)||0)),el('td','',tr(n.healthStatus||'unknown')));db.append(trRow);}dt.append(db);dist.append(dt);registry.append(dist);
      }
      body.append(registry);
    }else if(active==='charts')renderChart(body);
    else if(active==='backup')renderBackup(body);
    else{
      const card=el('section','db-card');const head=cardHead('DB02 · '+tr('state')),obs=observations.get('DB02-01');
      const s=shardsResult,rm=s?.routeMetrics,activeMigs=(s?.migrations||[]).filter(m=>!['COMPLETED','ABORTED','FAILED'].includes(m.phase));
      const activeNodes=(s?.nodes||[]).filter(n=>n.lifecycle==='ACTIVE').length;
      const hitText=rm?format(rm.cacheHitRate*100,{maximumFractionDigits:1})+'%':'—';
      card.append(head,figures([
        ['activeNodes',s?format(activeNodes):'—'],
        ['virtualShards',s?format((s.shards||[]).length):'—'],
        ['routeVersion',s?String(s.routeVersion??'—'):'—'],
        ['routeCacheHitRate',hitText],
        ['activeMigrations',s?format(activeMigs.length):'—'],
        ['health',tr(obs?.health||'unknown')],
      ]));
      if(s?.controlPlaneDegraded)card.append(el('p','db-note',tr('controlDegraded')));
      if(s?.shards?.length){
        const wrap=el('div','db-route-table db-shard-scroll');
        const tbl=el('table'),th=el('thead'),hr=el('tr');
        for(const k of ['shardId','hashRange','ownerNode','authorityEpoch','migrationState','writeAuthority'])hr.append(el('th','',tr(k)));
        th.append(hr);tbl.append(th);
        const tb=el('tbody');
        for(const sh of s.shards){
          const r=el('tr');
          r.append(el('td','',String(sh.shardId)),el('td','',`${sh.hashLower}–${sh.hashUpper}`),el('td','',sh.ownerNode),el('td','',String(sh.authorityEpoch)),el('td','',sh.migrationState),el('td','',tr(sh.writeFenced?'fenced':'writable')));
          tb.append(r);
        }
        tbl.append(tb);wrap.append(tbl);card.append(wrap);
      }
      body.append(card);
      const migCard=el('section','db-card');migCard.append(cardHead(tr('migrationsTitle')));
      const migs=s?.migrations||[];
      if(!migs.length)migCard.append(el('p','db-note',tr('noMigrations')));
      else{
        const phases=['PREPARE','COPY','SYNC','VERIFY','FENCE','SWITCH','CLEANUP','COMPLETED'];
        for(const m of migs.slice(0,20)){
          const row=el('div','db-migration-row');
          const idx=Math.max(0,phases.indexOf(m.phase));
          const pctVal=m.phase==='COMPLETED'?100:['ABORTED','FAILED'].includes(m.phase)?0:Math.round(((idx+1)/phases.length)*100);
          row.append(el('strong','',`#${m.shardId} · ${m.sourceNode} → ${m.targetNode}`),el('span','db-badge',m.phase),el('small','',`${tr('syncLag')}: ${m.lagEvents??'0'}`));
          const prog=document.createElement('progress');prog.max=100;prog.value=pctVal;prog.setAttribute('aria-label',m.phase);row.append(prog);
          migCard.append(row);
        }
      }
      body.append(migCard);
    }
    const scroll=keepScroll?root.querySelector('.db-scroll')?.scrollTop||0:scrollByTab.get(active)||0;
    const tabScroll=root.querySelector('.db-tabs')?.scrollLeft||0;
    root.replaceChildren(top,overviewMetrics,tabs,status,...(active==='clusters'?[fixedSearch]:[]),body);body.scrollTop=scroll;
    tabs.scrollLeft=tabScroll;const selected=tabs.querySelector('[aria-selected=true]');
    if(selected){const outer=tabs.getBoundingClientRect(),inner=selected.getBoundingClientRect();
      if(inner.left<outer.left)tabs.scrollLeft-=outer.left-inner.left;
      if(inner.right>outer.right)tabs.scrollLeft+=inner.right-outer.right;
    }
    if(focusKey){
      const next=Array.from(root.querySelectorAll('[data-db-focus]')).find(e=>e.dataset.dbFocus===focusKey&&!e.disabled);
      next?.focus({preventScroll:true});if(next&&caret)next.setSelectionRange(...caret);
    }
  }
  render();void checkOnLoad();
  return {render,dispose(){disposed=true;++epoch;controller?.abort();probeIntent?.abort();observations.clear();chartResult=null;registryResult=null;shardsResult=null;root.replaceChildren();}};
}
