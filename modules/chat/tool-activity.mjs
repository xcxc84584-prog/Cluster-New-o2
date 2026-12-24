// S6 (PRD-26..PRD-30): Unified Tool Activity Descriptor, 6-locale phase labels,
// per-task progress throttling, and accessible UI painting (shared across
// Imagine, Web, WPS, and Artifact without breaking existing PDF/Stream behavior).
import {IMAGINE_WEB_POLICY} from '../core/ai-main-core.mjs';

const LOCALES=['zh','en','fr','ja','es','hi'];
const phases={
 PDF_REVIEW_RENDERING:['準備頁面影像','Preparing a page image','Préparation de l’image de la page','ページ画像を準備中','Preparando la imagen de la página','पृष्ठ की छवि तैयार हो रही है'],
 PDF_REVIEW_PAGE_READY:['頁面影像已備妥','Page image ready','Image de la page prête','ページ画像の準備完了','Imagen de la página lista','पृष्ठ की छवि तैयार है'],
 PDF_SOURCE_SAVED:['原稿已儲存','Source saved','Source enregistrée','原稿を保存','Fuente guardada','स्रोत सहेजा गया'],
 PDF_TEMPLATE_LOADED:['已載入模板','Template loaded','Modèle chargé','テンプレート読込済み','Plantilla cargada','टेम्पलेट मिला'],
 PDF_COMMITTING:['提交中','Committing','Validation en cours','確定中','Confirmando','प्रतिबद्ध किया जा रहा है'],
 PDF_COMMITTED:['已提交','Committed','Validé','確定','Confirmado','प्रतिबद्ध'],
 PDF_EXPORTING:['附件匯出中','Exporting attachment','Export de la pièce jointe','添付ファイルを出力中','Exportando adjunto','अटैचमेंट निर्यात हो रहा है'],
 PDF_EXPORTED:['附件已匯出','Attachment exported','Pièce jointe exportée','添付ファイル出力済み','Adjunto exportado','अटैचमेंट निर्यात हुआ'],
 PDF_CANCELLED:['已取消','Cancelled','Annulé','キャンセル済み','Cancelado','रद्द'],
 PDF_REPAIR:['修復嘗試','Repair attempt','Tentative de réparation','修復試行','Intento de reparación','मरम्मत का प्रयास'],
 TYPST_LOADING:['載入排版引擎','Loading typesetter','Chargement du moteur','組版エンジン読込','Cargando motor','टाइपसेटर लोड हो रहा है'],
 TYPST_INIT:['初始化','Initializing','Initialisation','初期化','Inicializando','आरंभ'],
 TYPST_COMPILE:['編譯 PDF','Compiling PDF','Compilation PDF','PDF コンパイル','Compilando PDF','PDF संकलन'],
 VISUAL_CHECK:['排版檢查','Layout checks','Contrôle de mise en page','レイアウト検査','Revisión de diseño','लेआउट जाँच'],
 INSPECTING:['驗證頁面','Checking pages','Vérification des pages','ページ検証','Verificando páginas','पृष्ठ जाँच'],
 SLICING:['切片','Slicing','Découpage','分割','División','खंड बनाना'],
 REASSEMBLING:['重組','Reassembling','Réassemblage','再構成','Reconstrucción','पुनर्संयोजन'],
 TRANSFERRING:['已保存','Persisted','Enregistré','保存済み','Guardado','सहेजा गया'],
 VERIFYING:['驗證','Verifying','Vérification','検証','Verificación','सत्यापन'],
 WAIT_CHUNK:['等待切片','Waiting for chunks','En attente de blocs','待機中','Esperando bloques','खंड की प्रतीक्षा'],
 PAUSED:['已暫停','Paused','En pause','一時停止','Pausado','रुका'],
 COMMITTING:['提交中','Committing','Validation en cours','確定中','Confirmando','प्रतिबद्ध किया जा रहा है'],
 COMMITTED:['已提交','Committed','Validé','確定','Confirmado','प्रतिबद्ध'],
 // Imagine phases (PRD-27)
 VALIDATING_INPUT:['驗證輸入','Validating input','Validation de l’entrée','入力を検証中','Validando entrada','इनपुट जाँच रहा है'],
 PREPARING_PROVIDER:['準備模型供應商','Preparing provider','Préparation du fournisseur','プロバイダ準備中','Preparando proveedor','प्रदाता तैयार हो रहा है'],
 GENERATING:['生成圖片中','Generating image','Génération d’image','画像を生成中','Generando imagen','चित्र बन रहा है'],
 ANALYZING:['分析圖片中','Analyzing image','Analyse de l’image','画像を分析中','Analizando imagen','चित्र विश्लेषण'],
 EDITING:['編輯圖片中','Editing image','Édition de l’image','画像を編集中','Editando imagen','चित्र संपादन'],
 PROCESSING_IMAGE:['處理圖片中','Processing image','Traitement de l’image','画像を処理中','Procesando imagen','चित्र प्रसंस्करण'],
 SAVING_REFERENCE:['儲存圖片引用','Saving image reference','Enregistrement de la référence','参照を保存中','Guardando referencia','संदर्भ सहेजा जा रहा है'],
 PUBLISHING_TO_CHAT:['發布至聊天室','Publishing to chat','Publication dans le chat','チャットへ公開中','Publicando al chat','चैट में प्रकाशित'],
 // Web phases (PRD-28)
 RESOLVING_PROVIDER:['解析搜尋供應商','Resolving provider','Résolution du fournisseur','プロバイダ解決中','Resolviendo proveedor','प्रदाता खोज रहा है'],
 SEARCHING:['搜尋網路中','Searching web','Recherche Web','Web を検索中','Buscando en la web','वेब खोज रहा है'],
 CONNECTING:['建立安全連線','Connecting safely','Connexion sécurisée','安全に接続中','Conectando de forma segura','सुरक्षित कनेक्शन'],
 FETCHING:['擷取網頁中','Fetching page','Récupération de la page','ページを取得中','Obteniendo página','पृष्ठ ला रहा है'],
 EXTRACTING:['提取純文字與連結','Extracting content','Extraction du contenu','本文を抽出中','Extrayendo contenido','सामग्री निकाल रहा है'],
 NORMALIZING_RESULTS:['整理搜尋結果','Normalizing results','Normalisation des résultats','結果を整理中','Normalizando resultados','परिणाम व्यवस्थित'],
 PUBLISHING_SOURCES:['整理來源引用','Publishing sources','Publication des sources','ソースを公開中','Publicando fuentes','स्रोत प्रकाशित'],
 // Web calibration phases
 LOADING_DEFAULT:['載入預設設定','Loading default config','Chargement par défaut','既定設定を読込中','Cargando configuración','डिफ़ॉल्ट लोड हो रहा है'],
 VALIDATING_SCHEMA:['驗證設定結構','Validating schema','Validation du schéma','スキーマ検証中','Validando esquema','स्कीमा जाँच'],
 PROBING_PROVIDER:['探測供應商能力','Probing provider','Test du fournisseur','プロバイダを探索中','Sondeando proveedor','प्रदाता जांच रहा है'],
 ANALYZING_RESPONSE:['分析回應特徵','Analyzing response','Analyse de la réponse','応答を解析中','Analizando respuesta','प्रतिक्रिया विश्लेषण'],
 PROPOSING_MAPPING:['產生校準建議','Proposing mapping','Proposition de mappage','マッピングを提案中','Proponiendo mapeo','मैपिंग प्रस्तावित'],
 APPLYING_ON_CONFIRMATION:['套用校準設定','Applying config','Application de la config','設定を適用中','Aplicando configuración','विन्यास लागू'],
 // LPS phases (PR-25)
 LPS_CONNECTING:['連線本地裝置','Connecting device','Connexion à l’appareil','端末へ接続中','Conectando dispositivo','डिवाइस से जुड़ रहा है'],
 LPS_AUTHORIZING:['驗證 LPS 權限','Authorizing LPS','Autorisation LPS','LPS 権限を確認中','Autorizando LPS','LPS अनुमति जाँच'],
 LPS_EXECUTING:['本地執行中','Executing locally','Exécution locale','ローカル実行中','Ejecutando localmente','स्थानीय रूप से चल रहा है'],
 LPS_STREAMING:['串流輸出中','Streaming output','Diffusion de la sortie','出力を受信中','Transmitiendo salida','आउटपुट स्ट्रीम हो रहा है'],
 LPS_COMPLETED:['本地執行完成','Local run complete','Exécution terminée','ローカル実行完了','Ejecución completada','स्थानीय कार्य पूर्ण'],
 LPS_ERROR:['本地執行失敗','Local run failed','Échec local','ローカル実行失敗','Ejecución fallida','स्थानीय कार्य विफल'],
 LPS_EXPIRED:['裝置已到期','Device expired','Appareil expiré','端末の期限切れ','Dispositivo expirado','डिवाइस समाप्त'],
 DONE:['完成','Done','Terminé','完了','Listo','पूर्ण'],
};

const TOOL_ICONS=Object.freeze({
 'imagine.generate':'sparkles',
 'imagine.analyze':'eye',
 'imagine.edit':'sliders',
 'imagine.inspect':'image',
 'imagine.convert':'image',
 'imagine.resize':'image',
 'imagine.crop':'image',
 'web.search':'search',
 'web.fetch':'globe',
 'web.extract':'file-text',
 'web.http.get':'globe',
 'web.http.post':'globe',
 'web.model_server.calibrate':'wrench',
 'web.model_server.test':'wrench',
 'lps':'terminal',
 'default':'tool',
});

const STATE_VALUES=new Set(['queued','running','processing','done','stopped','error']);
const STATE_RANK=Object.freeze({queued:0,running:1,processing:1,done:2,stopped:2,error:2});
const TERMINAL_ACTIVITY_STATES=new Set(['done','stopped','error']);

const ICON_PATHS=Object.freeze({
 sparkles:'M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0 1.3-1.3L12 3z',
 eye:'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7zm10-3a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
 sliders:'M4 6h16M4 12h16M4 18h16M9 4v4M15 10v4M10 16v4',
 image:'M4 5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5zm4 4a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm12 8-4.5-4.5a1 1 0 0 0-1.4 0L9 17.6',
 search:'M11 4a7 7 0 1 0 4.95 11.95L20 20',
 globe:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18',
 'file-text':'M6 3h8l4 4v14H6V3zm8 0v4h4M9 12h6M9 16h6',
 wrench:'M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2-2 2.5-2.5z',
 terminal:'M3 4h18v16H3z M7 8l4 4-4 4 M13 16h4 M9 20h6',
 check:'M5 13l4 4L19 7',
 alert:'M12 9v4m0 4h.01M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
 tool:'M12 6v6l4 2M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z',
});

export function activityIconPath(icon){
 return ICON_PATHS[icon]||ICON_PATHS.tool;
}

export function phaseLabel(phase,lang='en'){
 const row=phases[phase];
 if(!row)return '';
 const idx=LOCALES.indexOf(lang);
 return row[idx>=0?idx:1]||row[1];
}

export function formatActivitySummary(summary){
 if(summary===null||summary===undefined)return null;
 if(typeof summary==='string'){
  const sanitized=summary.replace(/(https?:\/\/[^\s?#]+)\?[^\s#]*/gi,'$1').trim();
  return sanitized?sanitized.slice(0,240):null;
 }
 if(typeof summary!=='object')return null;
 if(summary.kind==='image_result'&&Number.isSafeInteger(summary.count)){
  return `${summary.count} image(s)`;
 }
 if(summary.kind==='vision_analysis'&&typeof summary.text==='string'){
  return formatActivitySummary(summary.text);
 }
 if(Array.isArray(summary.results)){
  return `${summary.results.length} result(s)`;
 }
 if(typeof summary.title==='string'&&summary.title.trim()){
  return formatActivitySummary(summary.title);
 }
 if(typeof summary.url==='string'){
  try{
   const parsed=new URL(summary.url);
   return `${parsed.origin}${parsed.pathname}`.slice(0,240);
  }catch{
   return null;
  }
 }
 return null;
}

/**
 * PRD-11 / PRD-26: Normalize any tool event (Imagine, Web, WPS, Artifact) into the
 * pure data-driven Unified Tool Activity Descriptor including `started_at`.
 */
export function normalizeToolActivity(event={},lang='en'){
 const tool=String(event.tool||event.plugin||'tool');
 const action=String(event.action||'run');
 const rawState=String(event.state||'running').toLowerCase();
 const state=STATE_VALUES.has(rawState)?rawState:'running';
 const phase=typeof event.phase==='string'&&event.phase?event.phase:(state==='done'?'DONE':'');
 const label=phaseLabel(phase,lang)||String(event.label||phase||action);
 const key=`${tool}.${action}`;
 const icon=state==='done'?'check':state==='error'?'alert':(event.icon||TOOL_ICONS[key]||TOOL_ICONS[tool]||'tool');
 const done=Number.isSafeInteger(event.done)&&event.done>=0?event.done:null;
 const total=Number.isSafeInteger(event.total)&&event.total>0?event.total:null;
 const unit=typeof event.unit==='string'?event.unit:null;
 const summary=formatActivitySummary(event.summary);
 const error=event.error!=null?String(event.error).slice(0,240):null;
 const started_at=Number.isFinite(event.started_at)?event.started_at:(typeof event.started_at==='string'?event.started_at:null);
 const task_id=typeof event.task_id==='string'?event.task_id:null;
 const operation_id=typeof event.operation_id==='string'?event.operation_id:null;
 return Object.freeze({task_id,operation_id,tool,action,phase,state,label,icon,done,total,unit,summary,error,started_at});
}

/**
 * PRD-30 / Activity Motion Spec: Throttle high-frequency progress updates per task_id,
 * while guaranteeing terminal states (done, stopped, error) are never dropped.
 */
export function createActivityThrottle({intervalMs=IMAGINE_WEB_POLICY.activityThrottleMs,now=Date.now}={}){
 const lastEmit=new Map();
 return Object.freeze({
  shouldEmit(taskId,state){
   if(TERMINAL_ACTIVITY_STATES.has(String(state||'').toLowerCase())){
    lastEmit.delete(taskId);
    return true;
   }
   const t=now();
   const prev=lastEmit.get(taskId)??-Infinity;
   if(t-prev>=intervalMs){
    lastEmit.set(taskId,t);
    return true;
   }
   return false;
  },
 });
}

/**
 * PRD-13: Monotonic, task+phase deduplicating batch scheduler with rAF batching
 * and page visibility gating. Terminal states (`done`, `stopped`, `error`) always
 * flush immediately and can never regress.
 */
export function createActivityBatchScheduler({
 intervalMs=IMAGINE_WEB_POLICY.activityThrottleMs,
 onFlush=()=>{},
 isVisible=()=>typeof document==='undefined'||document.visibilityState!=='hidden',
 requestFrame=typeof requestAnimationFrame==='function'?requestAnimationFrame:null,
 now=Date.now,
}={}){
 const stateByTask=new Map(); // taskId -> latest monotonic descriptor
 const pending=new Map(); // taskId -> descriptor waiting to flush
 const lastPhaseKey=new Map(); // taskId -> `${phase}:${state}:${done}`
 const lastFlushAt=new Map(); // taskId -> ms
 let scheduled=false;
 let accepted=0,coalesced=0,regressedDropped=0,flushed=0,terminalFlushes=0;

 function flushPending({force=false}={}){
  scheduled=false;
  if(!pending.size)return;
  if(!force&&!isVisible())return;
  const batch=[...pending.values()];
  pending.clear();
  const ts=now();
  for(const row of batch){
   const id=row.task_id||'default';
   if(TERMINAL_ACTIVITY_STATES.has(row.state))lastFlushAt.delete(id);
   else lastFlushAt.set(id,ts);
  }
  flushed+=batch.length;
  onFlush(batch);
 }

 function scheduleFlush(){
  if(scheduled||!isVisible())return;
  scheduled=true;
  if(requestFrame){
   requestFrame(()=>flushPending());
  }else{
   queueMicrotask(()=>flushPending());
  }
 }

 return Object.freeze({
  push(rawEvent,lang='en'){
   accepted++;
   const desc=normalizeToolActivity(rawEvent,lang);
   const taskId=desc.task_id||'default';
   const prev=stateByTask.get(taskId);
   // Enforce monotonic state and done-count ordering per task.
   if(prev){
    const prevRank=STATE_RANK[prev.state]??0;
    const nextRank=STATE_RANK[desc.state]??0;
    if(nextRank<prevRank){
     regressedDropped++;
     return false;
    }
    if(nextRank===prevRank&&TERMINAL_ACTIVITY_STATES.has(prev.state)){
     regressedDropped++;
     return false;
    }
    if(prev.phase===desc.phase&&prev.total>0&&desc.total===prev.total&&prev.done!==null&&desc.done!==null&&desc.done<prev.done){
     regressedDropped++;
     return false;
    }
   }
   const dedupKey=`${desc.phase}:${desc.state}:${desc.done??''}:${desc.total??''}`;
   if(!TERMINAL_ACTIVITY_STATES.has(desc.state)&&lastPhaseKey.get(taskId)===dedupKey){
    coalesced++;
    return false;
   }
   lastPhaseKey.set(taskId,dedupKey);
   stateByTask.set(taskId,desc);

   if(TERMINAL_ACTIVITY_STATES.has(desc.state)){
    pending.set(taskId,desc);
    terminalFlushes++;
    flushPending({force:true});
    return true;
   }
   const ts=now();
   const last=lastFlushAt.get(taskId)??-Infinity;
   if(pending.has(taskId)||ts-last<intervalMs){
    coalesced++;
    pending.set(taskId,desc);
    scheduleFlush();
    return false;
   }
   pending.set(taskId,desc);
   scheduleFlush();
   return true;
  },
  flushNow(){
   flushPending({force:true});
  },
  onVisibilityChange(){
   if(isVisible())flushPending({force:true});
  },
  getLatest:taskId=>stateByTask.get(taskId)||null,
  getStats:()=>Object.freeze({accepted,coalesced,regressed_dropped:regressedDropped,flushed,terminal_flushes:terminalFlushes,pending:pending.size}),
 });
}

export function paintActivity(node,row,lang){
 if(!node||!row.phase||!Object.hasOwn(phases,row.phase))return;
 const label=phaseLabel(row.phase,lang);
 let detail=node.querySelector('.phase');
 if(!detail){detail=document.createElement('small');detail.className='phase';node.querySelector('div').append(detail)}
 const pdf=(row.phase.startsWith('PDF_')||row.phase.startsWith('TYPST_'))||['INSPECTING','VISUAL_CHECK'].includes(row.phase);
 const isImagine=row.tool==='imagine'||['VALIDATING_INPUT','PREPARING_PROVIDER','GENERATING','ANALYZING','EDITING','PROCESSING_IMAGE','SAVING_REFERENCE','PUBLISHING_TO_CHAT'].includes(row.phase);
 const isWeb=row.tool==='web'||['RESOLVING_PROVIDER','SEARCHING','CONNECTING','FETCHING','EXTRACTING','NORMALIZING_RESULTS','PUBLISHING_SOURCES','LOADING_DEFAULT','VALIDATING_SCHEMA','PROBING_PROVIDER','ANALYZING_RESPONSE','PROPOSING_MAPPING','APPLYING_ON_CONFIRMATION'].includes(row.phase);
 const isLps=row.tool==='lps'||String(row.phase).startsWith('LPS_');
 const prefix=pdf?'PDF · ':isImagine?'IMAGINE · ':isWeb?'WEB · ':isLps?'LPS · ':'STREAM · ';
 detail.textContent=prefix+label;
 detail.setAttribute('aria-live','polite');
 if(row.phase==='PDF_REPAIR'&&row.total>0){detail.append(' · '+row.done+' / '+row.total);return}
 if(row.total>0&&Number.isSafeInteger(row.done)&&row.done>=0&&row.done<=row.total){
  const bar=document.createElement('progress');bar.max=row.total;bar.value=row.done;bar.setAttribute('aria-label',label);
  const unitSuffix=row.unit?` ${row.unit}`:(pdf?'':' B');
  detail.append(' · '+Math.floor(100*row.done/row.total)+'% · '+row.done.toLocaleString()+' / '+row.total.toLocaleString()+unitSuffix,bar);
 }else if(row.state==='running'&&['PDF_COMMITTING','PDF_EXPORTING','PDF_REVIEW_RENDERING','GENERATING','SEARCHING','FETCHING','PROBING_PROVIDER','LPS_CONNECTING','LPS_EXECUTING','LPS_STREAMING'].includes(row.phase)){
  const bar=document.createElement('progress');bar.setAttribute('aria-label',label);detail.append(bar);
 }
 if((isImagine||isWeb)&&(row.summary||row.error)&&TERMINAL_ACTIVITY_STATES.has(row.state)){
  const text=row.error?String(row.error):(formatActivitySummary(row.summary)||'');
  if(text){
   let extra=node.querySelector('details.activity-details');
   if(!extra){
    extra=document.createElement('details');
    extra.className='activity-details';
    const sum=document.createElement('summary');
    extra.append(sum);
    node.querySelector('div').append(extra);
   }
   extra.querySelector('summary').textContent=text;
  }
 }
}
