import {defaultPluginRegistry} from '../plugin-core/registry.mjs';
import {factorKeys} from '../collab/factor.mjs';
import {artifactCliRegistry} from '../artifact/cli.mjs';
// Main definitions: one registry drives parsing, UI and export. No shell expansion.
export const DEFAULTS=Object.freeze({limitMiB:8,timeoutSec:30});
export const LIMITS=Object.freeze({limitMiB:64,timeoutSec:300});
export const VERSION='1.0';
const descriptions={
 'file.read':['Read a file','讀取文件','Lire un fichier','ファイルを読む','Leer archivo','फ़ाइल पढ़ें'],
 'file.create':['Create a new file','建立新文件','Créer un nouveau fichier','新規ファイル作成','Crear archivo nuevo','नई फ़ाइल बनाएँ'],
 'file.write':['Write a file','寫入文件','Écrire un fichier','ファイルを書く','Escribir archivo','फ़ाइल लिखें'],
 'file.execute':['Run registered SHA-256 task','執行受控 SHA-256 任務','Calculer SHA-256','SHA-256 を計算','Calcular SHA-256','SHA-256 गणना'],
 'file.delete':['Delete a file','刪除文件','Supprimer un fichier','ファイルを削除','Eliminar archivo','फ़ाइल हटाएँ'],
 'fold.list':['List directory','列出資料夾內容','Lister le dossier','フォルダー一覧','Listar carpeta','फ़ोल्डर सूची'],
 'fold.create':['Create directory','建立資料夾','Créer un dossier','フォルダー作成','Crear carpeta','फ़ोल्डर बनाएँ'],
 'permission.get':['Read RWXD configuration','查詢 RWXD 配置','Lire les droits RWXD','RWXD 権限を確認','Consultar RWXD','RWXD जाँच'],
 'mount.list':['List mounted resources','查詢掛載清單','Lister les montages','マウント一覧','Listar montajes','माउंट सूची'],
 'system.status':['Show engine status','查詢 WPS 狀態','État du moteur','エンジン状態','Estado del motor','इंजन स्थिति'],
 'command.list':['List registered commands','列出註冊命令','Lister les commandes','コマンド一覧','Listar comandos','कमांड सूची']
};
const streamSpecs={
 open:['size','sha256','if-version'],read:['offset','length'],write:['session','index','offset','sha256','data'],
 status:['session'],checkpoint:['session'],pause:['session'],resume:['session'],commit:['session','idempotency-key'],cancel:['session'],close:['session']
};
const streamCommands=Object.entries(streamSpecs).map(([name,fields])=>Object.freeze({
 id:'wps stream '+name,action:'stream.'+name,operation:name==='read'?'R':'RW',engine:'WPS',mode:'STREAM',version:VERSION,
 required:Object.freeze(['resource',...fields]),optional:Object.freeze(['path']),
 description:Object.freeze(['File stream','文件串流','Flux de fichier','ファイル転送','Flujo de archivo','फ़ाइल स्ट्रीम'].map(x=>x+' · '+name))
}));
Object.assign(descriptions,{
 'document.index':['Index Markdown headings','建立 Markdown 標題索引','Indexer les titres','見出し索引','Indexar títulos','शीर्षक सूचकांक'],
 'document.search':['Search Markdown','搜尋 Markdown','Rechercher Markdown','Markdown 検索','Buscar Markdown','Markdown खोजें'],
 'document.patch':['Patch Markdown','局部修改 Markdown','Modifier Markdown','Markdown 部分修正','Editar Markdown','Markdown संपादन'],
 'fold.delete':['Delete empty folder','刪除空目錄','Supprimer le dossier vide','空フォルダ削除','Eliminar carpeta vacía','खाली फ़ोल्डर हटाएँ'],
 'file.inspect':['Inspect file','檢視文件版本','Inspecter le fichier','ファイル情報','Inspeccionar archivo','फ़ाइल जाँचें'],
 'file.append':['Append text','追加文字','Ajouter du texte','追記','Añadir texto','पाठ जोड़ें']
});
const definitions=[
 ['document.index','R',['resource','path'],['offset','if-version']],
 ['document.search','R',['resource','path','query'],['offset','if-version']],
 ['document.patch','RW',['resource','path','offset','length','data','if-version'],[]],
 ['fold.delete','D',['resource','path','confirm'],[]],
 ['file.inspect','R',['resource'],['path']],
 ['file.append','RW',['resource','data','if-version'],['path']],
 ['file.read','R',['resource'],['path','encoding','offset','length','if-version']],
 ['file.create','WX',['resource','path'],['data','encoding']],
 ['file.write','W',['resource','data'],['path','encoding','if-version']],
 ['file.execute','X',['resource','executor'],['path']],
 ['file.delete','D',['resource','confirm'],['path','if-version']],
 ['fold.list','R',['resource'],['path']],
 ['fold.create','W',['resource','path'],[]],
 ['permission.get',null,['resource'],['path']],
 ['mount.list',null,[],[]],['system.status',null,[],[]],['command.list',null,[],['root','query','offset','limit']]
];
const factorCommands=Object.entries({
 list:[[],[]],get:[['name'],[]],inspect:[[],[]],
 validate:[[],factorKeys],set:[[],[...factorKeys,'if-revision']],reset:[['scope'],['if-revision']]
}).map(([name,[required,optional]])=>Object.freeze({
 id:'wps collab factor '+name,action:'factor.'+name,operation:null,engine:'WPS',mode:'COLLAB',version:VERSION,
 requiresConsent:['set','reset'].includes(name),
 required:Object.freeze(required),optional:Object.freeze(optional),
 description:Object.freeze(['Collab factors','協作參數','Paramètres de collaboration','協調パラメータ','Parámetros de colaboración','सहयोग पैरामीटर'].map(x=>x+' · '+name))
}));
const runtimeCommands=Object.entries({
 status:[[],[]],create:[['prompt','budget'],['profile','mode','capabilities','operation-id']],inspect:[['tree-id'],[]],
 run:[['tree-id'],['drain']],stop:[['tree-id'],[]]
}).map(([name,[required,optional]])=>Object.freeze({
 id:'wps collab runtime '+name,action:'runtime.'+name,operation:null,engine:'WPS',mode:'COLLAB',version:VERSION,
 requiresConsent:['create','run','stop'].includes(name),
 required:Object.freeze(required),optional:Object.freeze(optional),
 description:Object.freeze(['Collaboration runtime','協作執行環境','Exécution collaborative','協調ランタイム','Runtime de colaboración','सहयोग रनटाइम'].map((x,i)=>x+' · '+name+(name==='create'?[' · budget auto (AUTONOMOUS)',' · 自動預算 auto（自主模式）',' · budget auto (autonome)',' · 自動予算 auto（自律）',' · presupuesto auto (autónomo)',' · स्वतः बजट auto (स्वायत्त)'][i]:'')))
}));
// Owner-local and fenced browser Agent merge share the staged stream engine.
const mergeSpecs={prepare:[['base','base-sha256','data'],[]],...Object.fromEntries(Object.entries(streamSpecs).filter(([name])=>name!=='read').map(([name,fields])=>[name,[name==='commit'?[...fields,'if-version','sha256']:fields,[]]])),reconcile:[['session'],[]]};
const mergeCommands=Object.entries(mergeSpecs).map(([name,[required,optional]])=>Object.freeze({
 id:'wps collab merge '+name,action:'merge.'+name,operation:'RW',engine:'WPS',mode:'COLLAB',version:VERSION,
 requiresConsent:name==='commit',required:Object.freeze(['resource',...required]),optional:Object.freeze(['path',...optional]),
 description:Object.freeze(['Owner-local file merge','本機擁有者文件合併','Fusion locale de fichiers','ローカルファイル結合','Fusión local de archivos','स्थानीय फ़ाइल विलय'].map(x=>x+' · '+name))
}));
// Separate remote leaves: existing owner grants cannot silently authorize an
// OAuth agent to prepare, inspect or publish a mounted transaction.
const remoteMergeCommands=mergeCommands.map(c=>Object.freeze({...c,
 id:c.id.replace(' merge ',' remote-merge '),requiresConsent:true,
 description:Object.freeze(['MCP session-scoped merge','MCP 工作階段合併','Fusion MCP par session','MCP セッション結合','Fusión MCP por sesión','MCP सत्र विलय'].map(x=>x+' · '+c.action.slice(6)))
}));
const remoteCrudCommands=['create','delete'].flatMap(kind=>Object.entries({
 open:kind==='create'?['size','sha256']:['if-version'],
 ...(kind==='create'?{write:['session','index','offset','sha256','data'],pause:['session'],resume:['session']}:{ }),
 status:['session'],checkpoint:['session'],commit:['session','idempotency-key',kind==='create'?'sha256':'if-version'],
 reconcile:['session'],cancel:['session'],close:['session']
}).map(([phase,fields])=>Object.freeze({
 id:'wps collab remote-'+kind+' '+phase,action:'merge.'+kind+'.'+phase,operation:kind==='create'?'RWX':'RD',engine:'WPS',mode:'COLLAB',version:VERSION,
 requiresConsent:true,required:Object.freeze(['resource','path',...fields]),optional:Object.freeze([]),
 description:Object.freeze(['MCP staged '+kind,'MCP 交易式'+(kind==='create'?'建立':'刪除'),'MCP '+kind+' transactionnel','MCP トランザクション '+kind,'MCP '+kind+' transaccional','MCP लेनदेन '+kind].map(x=>x+' · '+phase))
})));
// Same transaction phases, separate policy leaves for verified browser agents.
const agentCrudCommands=remoteCrudCommands.map(c=>Object.freeze({...c,
 id:c.id.replace(' remote-',' agent-'),
 description:Object.freeze(['Agent staged CRUD','Agent 交易式建立／刪除','CRUD transactionnel agent','エージェント取引操作','CRUD transaccional del agente','एजेंट लेनदेन संचालन'].map(x=>x+' · '+c.action.slice(6)))
}));
const remoteArtifactCommands=Object.entries({room:[[],[]],run:[['room','command'],['content-base64']],reference:[['room','command'],[]],'template-read':[['room','command'],[]]}).map(([phase,[required,optional]])=>Object.freeze({
 id:'wps collab remote-artifact '+phase,action:'remoteArtifact.'+phase,operation:null,engine:'WPS',mode:'COLLAB',version:VERSION,requiresConsent:true,
 required:Object.freeze(required),optional:Object.freeze(optional),description:Object.freeze(['MCP scoped chat artifact','MCP 聊天室文件','Artefact de chat MCP','MCP チャット資料','Artefacto de chat MCP','MCP चैट आर्टिफैक्ट'].map(x=>x+' · '+phase))
}));
const mapSpecs={
 'list':[[],['cursor','limit'],'R'],'info':[['note'],[],'R'],
 'node create':[['note','if-version','data'],[],'W'],'node read':[['note','id'],[],'R'],
 'node update':[['note','id','if-version','name'],[],'W'],'node delete':[['note','id','if-version'],[],'D'],
 'node move':[['note','id','if-version','x','y'],[],'W'],'node batch':[['note','if-version','data'],[],'W'],
 'tree read':[['note'],['cursor','limit'],'R'],'tree query':[['note','id'],['cursor','limit','direction'],'R'],
 'chat read':[['note','id'],['cursor','limit','seq','offset','length'],'R'],'attachment list':[['note'],['cursor','limit'],'R'],
 'attachment read':[['note','id'],['offset','length','file'],'R'],
 'permission get':[['note'],['id'],'R'],'permission set':[['note','policy','confirm'],['id'],'X'],
 'permission unify':[['policy','confirm','count'],[],'X']
};
const mapDescriptions={
 'node create':['Create chat node; attachments require a local user upload','建立聊天室節點；附件由使用者本機上傳','Créer un chat ; joindre un fichier via import local','チャットノード作成；添付はユーザーがアップロード','Crear nodo de chat; los adjuntos requieren carga local','चैट नोड बनाएँ; अटैचमेंट के लिए स्थानीय अपलोड आवश्यक है'],
 'attachment read':['Read attachment byte range using note RWXD; legacy references also require source access','按位元組範圍讀取附件（沿用筆記 RWXD；舊引用另需來源權限）','Lire les octets avec les droits de la note ; les anciennes références exigent aussi les droits source','ノートのRWXDで添付のバイト範囲を読み取る（旧参照は元の権限も必要）','Leer bytes con RWXD de la nota; las referencias antiguas requieren acceso de origen','नोट के RWXD से अटैचमेंट पढ़ें; पुराने संदर्भों को स्रोत अनुमति भी चाहिए'],
 'permission get':['Read permission; uploads inherit the note','查詢權限；上傳附件沿用筆記權限','Lire les droits ; les fichiers importés héritent de la note','権限確認；アップロード添付はノートから継承','Consultar permisos; los archivos cargados heredan los de la nota','अनुमति पढ़ें; अपलोड नोट की अनुमति पाते हैं'],
 'permission set':['Set note permissions; no separate permission for uploads','設定筆記權限；上傳附件無獨立權限','Définir les droits de la note ; aucun droit séparé pour les imports','ノート権限を設定；アップロード添付の個別権限なし','Configurar derechos de la nota; sin permisos separados para cargas','नोट की अनुमति सेट करें; अपलोड की अलग अनुमति नहीं है']
};
export const MINDMAP_COMMANDS=Object.freeze(Object.entries(mapSpecs).map(([path,[required,optional,operation]])=>Object.freeze({
 id:'MindMap '+path,action:'mindmap.'+path.replace(' ','.'),operation,engine:'MindMap',mode:'MINDMAP',version:VERSION,
 required:Object.freeze(required),optional:Object.freeze(optional),
 requiresConsent:path.startsWith('permission ')&&path!=='permission get',
 description:Object.freeze(mapDescriptions[path]||['MindMap local graph','本機心智圖','Carte mentale locale','ローカルマップ','Mapa mental local','स्थानीय माइंडमैप'].map(x=>x+' · '+path))
})));
const agentCommands=Object.entries({
 spawn:[['tree-id','prompt','budget'],['parent','capabilities','depends','priority','context','auto-terminate','operation-id']],
 dispatch:[['tree-id','agent-id','prompt'],['parent','depends','priority','context','operation-id']],
 await:[['tree-id','task-ids'],['timeout-ms']],
 collect:[['tree-id','task-ids'],[]],
 status:[['tree-id'],[]],
 cancel:[['tree-id','task-id'],['reason']],
 terminate:[['tree-id','agent-id'],[]],
 list:[['tree-id'],[]],
}).map(([name,[required,optional]])=>Object.freeze({
 id:'wps collab agent '+name,action:'agent.'+name,operation:null,engine:'WPS',mode:'COLLAB',version:VERSION,
 requiresConsent:false,
 required:Object.freeze(required),optional:Object.freeze(optional),
 description:Object.freeze(['Autonomous subagent','自主子代理','Sous-agent autonome','自律サブエージェント','Subagente autónomo','स्वायत्त सब-एजेंट'].map((x,i)=>x+' · '+name+(name==='spawn'?[' · budget auto',' · 自動預算 auto',' · budget auto',' · 自動予算 auto',' · presupuesto auto',' · स्वतः बजट auto'][i]:name==='await'?[' · await actual results',' · 等待實際結果',' · attendre les résultats',' · 実際の結果を待つ',' · esperar resultados',' · परिणामों की प्रतीक्षा'][i]:'')))
}));
const lpsSystemSpecs={
 register:[['id'],['name','description','source','executable','kind','fixed-args','arg-schema','working-dir','allowed-dirs','timeout-sec'],null],
 unregister:[['id'],[],null],
 list:[[],['filter','query'],null],
 inspect:[['id'],[],null],
 status:[[],['device'],null],
 execute:[['id'],['device','args','working-dir','if-version','git-repo','branch','non-idempotent','operation-id','command-revision','trace-id','agent-id'],'X'],
};
const lpsSystemDescriptions={
 register:['Register an LPS ROOT command before executing it; fixed-args is a JSON string array, arg-schema is a JSON object. PowerShell scripts: use powershell.exe with -NoProfile, -Command and one fixed script argument.','先註冊 LPS ROOT 命令再執行；fixed-args 為 JSON 字串陣列，arg-schema 為 JSON 物件。PowerShell 腳本以 powershell.exe、-NoProfile、-Command 及單一固定腳本參數註冊。','Enregistrer la commande ROOT LPS avant exécution ; fixed-args : tableau JSON de chaînes, arg-schema : objet JSON.','実行前に LPS ROOT コマンドを登録。fixed-args は JSON 文字列配列、arg-schema は JSON オブジェクト。','Registrar el comando ROOT LPS antes de ejecutar; fixed-args es una matriz JSON de cadenas, arg-schema un objeto JSON.','चलाने से पहले LPS ROOT कमांड पंजीकृत करें; fixed-args JSON स्ट्रिंग सरणी, arg-schema JSON ऑब्जेक्ट है।'],
 unregister:['Unregister an LPS ROOT command','解除註冊 LPS ROOT 命令','Désinscrire une commande ROOT LPS','LPS ROOT コマンドの登録を解除','Anular registro de comando ROOT LPS','LPS ROOT कमांड हटाएँ'],
 list:['List registered LPS ROOT commands','列出已註冊的 LPS ROOT 命令','Lister les commandes ROOT LPS','登録済み LPS ROOT コマンド一覧','Listar comandos ROOT LPS','पंजीकृत LPS ROOT कमांड सूची'],
 inspect:['Inspect an LPS ROOT command','檢視 LPS ROOT 命令詳情','Inspecter une commande ROOT LPS','LPS ROOT コマンド詳細を確認','Inspeccionar comando ROOT LPS','LPS ROOT कमांड जाँचें'],
 status:['Show bound LPS device and session status','查詢已綁定 LPS 裝置與 Session 狀態','Afficher l’état des appareils et sessions LPS','LPS 端末とセッション状態を表示','Mostrar estado de dispositivos y sesiones LPS','LPS डिवाइस और सत्र स्थिति दिखाएँ'],
 execute:['Execute only after register succeeds; use the same id and an authorized bound device','register 成功後才以相同 ID 在已授權的綁定裝置執行','Exécuter une commande ROOT LPS sur un appareil lié','バインド済み端末で LPS ROOT コマンドを実行','Ejecutar comando ROOT LPS en un dispositivo vinculado','बाउंड डिवाइस पर LPS ROOT कमांड चलाएँ'],
};
const lpsSystemCommands=Object.entries(lpsSystemSpecs).map(([name,[required,optional,operation]])=>Object.freeze({
 id:'wps direct system lps '+name,action:'system.lps.'+name,operation,engine:'WPS',mode:'DIRECT',version:VERSION,
 required:Object.freeze(required),optional:Object.freeze(optional),
 description:Object.freeze(lpsSystemDescriptions[name]),
}));
export const COMMANDS=Object.freeze(definitions.map(([action,operation,required,optional])=>Object.freeze({
 id:'wps direct '+action.replace('.',' '),action,operation,engine:'WPS',mode:'DIRECT',version:VERSION,
 required:Object.freeze(required),optional:Object.freeze(optional),description:Object.freeze(descriptions[action])
})).concat(streamCommands,factorCommands,runtimeCommands,agentCommands,mergeCommands,remoteMergeCommands,remoteCrudCommands,agentCrudCommands,remoteArtifactCommands,lpsSystemCommands));
export const MODES=Object.freeze({direct:'direct',d:'direct',stream:'stream',s:'stream',collab:'collab',c:'collab'});
export function canonical(id){
 if(typeof id!=='string')return id;
 const parts=id.split(' ');
 // Keep persisted policy and command IDs compatible with the existing registry.
 if(parts[0]==='wps'&&parts[1]==='extension')return ['ext',...parts.slice(2)].join(' ');
 if(parts[0].toLowerCase()==='mindmap')return ['MindMap',...parts.slice(1)].join(' ');if(parts[0]!=='wps'||parts.length===1)return id;
 const mode=Object.hasOwn(MODES,parts[1])?MODES[parts[1]]:null;
 return mode?['wps',mode,...parts.slice(2)].join(' '):['wps','direct',...parts.slice(1)].join(' ');
}
const extensionCommands=new Map();
const EXT_MOD_RE=/^[a-z0-9][a-z0-9._-]{1,63}$/;
const EXT_ACTION_RE=/^[a-z][a-z0-9-]{0,31}$/;
const EXT_FLAG_RE=/^[a-z][a-z0-9-]{0,31}$/;
export const isExtensionCommandId=id=>typeof id==='string'&&/^ext(?: [a-z0-9][a-z0-9._-]{0,63}){0,2}$/.test(id);
export function unregisterExtensionCommands(moduleId){
 for(const [id,entry] of extensionCommands)if(entry.moduleId===moduleId)extensionCommands.delete(id);
}
export function validateExtensionCommands(moduleId,specs=[]){
 if(!EXT_MOD_RE.test(moduleId||'')||!Array.isArray(specs))throw fail('INVALID_ARGUMENT');
 const seen=new Set();
 const prepared=[];
 for(const raw of specs){
  if(!raw||!EXT_ACTION_RE.test(raw.action||''))throw fail('INVALID_ARGUMENT');
  const id='ext '+moduleId+' '+raw.action;
  if(seen.has(id))throw fail('DUPLICATE_COMMAND');
  const existing=extensionCommands.get(id);
  if(existing&&existing.moduleId!==moduleId)throw fail('DUPLICATE_COMMAND');
  seen.add(id);
  const req=Array.isArray(raw.required)?raw.required.filter(k=>EXT_FLAG_RE.test(k)):[];
  const opt=Array.isArray(raw.optional)?raw.optional.filter(k=>EXT_FLAG_RE.test(k)&&!req.includes(k)):[];
  const rwxd=typeof raw.rwxd==='string'&&/^[RWXD]{1,4}$/.test(raw.rwxd)?raw.rwxd:'X';
  const desc=raw.description&&typeof raw.description==='object'&&!Array.isArray(raw.description)?Object.freeze({...raw.description}):String(raw.description||raw.action);
  prepared.push(Object.freeze({
   id,action:'ext.'+moduleId+'.'+raw.action,moduleId,extAction:raw.action,
   operation:rwxd,rwxd,engine:'Extension',mode:'EXTENSION',version:VERSION,
   requiresConsent:Boolean(raw.requiresConsent),
   required:Object.freeze(req),optional:Object.freeze(opt),
   description:desc,
   displayPath:'wps extension '+moduleId+' '+raw.action,
   usage:['wps extension '+moduleId+' '+raw.action,...req.map(p=>'--'+p+' <'+p+'>'),...opt.map(p=>'[--'+p+' <'+p+'>]')].join(' '),
  }));
 }
 return Object.freeze(prepared);
}
export function registerExtensionCommands(moduleId,specs=[]){
 const prepared=validateExtensionCommands(moduleId,specs);
 unregisterExtensionCommands(moduleId);
 for(const entry of prepared)extensionCommands.set(entry.id,entry);
 return prepared;
}
export const getExtensionCommands=()=>Object.freeze([...extensionCommands.values()]);
export const getAllUiCommands=()=>Object.freeze([...UI_COMMANDS,...extensionCommands.values()]);
export const getAllNodes=()=>Object.freeze([...new Set([...nodes,...[...extensionCommands.values()].flatMap(c=>lineage(c.id))])]);
export const commandFor=id=>{const cid=canonical(id);return [...COMMANDS,...MINDMAP_COMMANDS].find(c=>c.id===cid)||extensionCommands.get(cid)||undefined;};
export const lineage=id=>canonical(id).split(' ').map((_,i,a)=>a.slice(0,i+1).join(' '));
// The catalog is compiled from each registered plugin; WPS's parser remains WPS-only.
export const ARTIFACT_ROOTS=Object.freeze(artifactCliRegistry.nodes.map(spec=>Object.freeze({...spec,id:spec.path})));
const MD_ACTIONS=Object.freeze(['document.index','document.search','document.patch','file.read','file.inspect','file.append','file.create','file.write','file.delete','fold.list','fold.create','fold.delete']);
const MD_VERSION_REQUIRED=Object.freeze(['file.write','file.delete','file.append']);
export const PLUGIN_COMMANDS=Object.freeze(defaultPluginRegistry.commands.map(spec=>Object.freeze({...spec,commandId:spec.id,id:spec.path,operation:spec.rwxd,engine:'Plugin',mode:'PLUGIN'})));
const policyCommands=Object.freeze([...COMMANDS,...MINDMAP_COMMANDS,...artifactCliRegistry.commands.map(spec=>Object.freeze({...spec,commandId:spec.id,id:spec.path})),...PLUGIN_COMMANDS]);
// Aliases are for discovery and execution through the internal parser only.
// They share their backing WPS policy and never create separate permission keys.
export const MOUNTED_MD_COMMANDS=Object.freeze(COMMANDS.filter(c=>c.mode==='DIRECT'&&MD_ACTIONS.includes(c.action)).map(c=>{
 const required=Object.freeze([...new Set([...c.required,...(c.action.startsWith('file.')?['path']:[]),...(MD_VERSION_REQUIRED.includes(c.action)?['if-version']:[])])]);
 return Object.freeze({...c,id:'md '+c.action.replace('.',' '),policyId:c.id,internalOnly:true,
  required,optional:Object.freeze(c.optional.filter(key=>!required.includes(key)&&key!=='encoding'))});
}));
const PDF_ACTIONS=Object.freeze(['file.inspect','file.read','file.create','file.write','file.delete']);
export const MOUNTED_PDF_COMMANDS=Object.freeze(COMMANDS.filter(c=>c.mode==='DIRECT'&&PDF_ACTIONS.includes(c.action)).map(c=>{
 const required=Object.freeze([...new Set([...c.required,'path',...(['file.write','file.delete'].includes(c.action)?['if-version']:[]),...(c.action==='file.create'?['data']:[])])]);
 return Object.freeze({...c,id:'pdf '+c.action.replace('.',' '),policyId:c.id,internalOnly:true,required,
  optional:Object.freeze(c.optional.filter(key=>!required.includes(key)&&key!=='encoding'))});
}));
export const UI_COMMANDS=Object.freeze([...policyCommands,...MOUNTED_MD_COMMANDS,...MOUNTED_PDF_COMMANDS]);
export const registeredCommandFor=id=>{const cid=canonical(id);return policyCommands.find(c=>c.id===cid)||extensionCommands.get(cid)||undefined;};
export const nodes=Object.freeze([...new Set([...policyCommands.flatMap(c=>lineage(c.id)),...ARTIFACT_ROOTS.map(c=>c.id),'wps stream','wps collab'])]);
const LOCALES=Object.freeze(['en','zh','fr','ja','es','hi']);
export const commandDescription=(c,locale='en')=>Array.isArray(c.description)?c.description[LOCALES.indexOf(locale)]||c.description[0]:c.description?.[locale]||c.description?.en||'';
export const fail=(code,diagnostic=null)=>Object.assign(new Error(code),{code,...(diagnostic?{diagnostic}:{})});
export function usage(c){return c.usage||[c.id,...c.required.map(p=>'--'+p+' '+({confirm:'yes',executor:'sha256'}[p]||'<'+p+'>')),...c.optional.map(p=>'[--'+p+' <'+p+'>]')].join(' ');}
const directNotes=Object.freeze(['Modes: direct (d), stream (s), collab (c, factors and authenticated owner/claimed-MCP read-only runtime). Owner-local merge and separately authorized MCP remote-merge use the verified Stream writer; staging is isolated by OAuth session. Legacy wps FATHER CHILD syntax maps only to Direct.', 'Only registered commands are executable. Mounted md/pdf aliases are also accepted by authenticated claimed MCP tasks and share their WPS policy. Artifact room commands are not mounted aliases. Resource RWXD and browser permissions remain mandatory.', '', '## Remote queue control (MCP only)', '`wps direct task cancel --task-id UUID --force`', 'Cancel only the submitting Agent Session’s QUEUED task. CLAIMED / WAITING_FOR_PERMISSION / RUNNING cannot be cancelled. The control command is not executed by the local browser CLI.']);
export const internalCommandLabel=(locale='en')=>['Internal only','僅供內部使用','Interne uniquement','内部専用','Solo uso interno','केवल आंतरिक'][LOCALES.indexOf(locale)]||'Internal only';
export const chatOnlyLabel=(locale='en')=>['Chat only · explicit permission policy','僅限 Chat · 依明確權限設定','Chat uniquement · politique explicite','チャット専用・明示的な権限設定','Solo Chat · política explícita','केवल चैट · स्पष्ट अनुमति नीति'][LOCALES.indexOf(locale)]||'Chat only · explicit permission policy';
export const pluginScopeLabel=(c,locale='en')=>{
 const labels={en:['Chat','Web CLI','MCP','not available','explicit consent'],zh:['Chat','網頁 CLI','MCP','不支援','須明確同意'],fr:['Chat','CLI Web','MCP','indisponible','consentement explicite'],ja:['Chat','Web CLI','MCP','利用不可','明示的な同意'],es:['Chat','CLI Web','MCP','no disponible','consentimiento explícito'],hi:['Chat','वेब CLI','MCP','उपलब्ध नहीं','स्पष्ट सहमति']};
 const [chat,web,mcp,no,consent]=labels[locale]||labels.en;
 const provider=['Provider required','需設定供應商','Fournisseur requis','プロバイダ設定が必要','Proveedor requerido','प्रदाता आवश्यक'][LOCALES.indexOf(locale)]||'Provider required';
 return [chat,web,c.sources.mcp?mcp:mcp+': '+no,'RWXD: '+c.rwxd,...(c.requiresConsent?[consent]:[]),...(c.requiresProvider?[provider]:[])].join(' · ');
};
export const extensionScopeLabel=(locale='en')=>({
 en:'Browser host required · MCP unavailable',
 zh:'需要網頁宿主 · MCP 不支援',
 fr:'Hôte navigateur requis · MCP indisponible',
 ja:'ブラウザーホストが必要 · MCP 利用不可',
 es:'Requiere navegador · MCP no disponible',
 hi:'ब्राउज़र होस्ट आवश्यक · MCP उपलब्ध नहीं',
})[locale]||'Browser host required · MCP unavailable';
const docCommands=(commands,locale)=>commands.flatMap(c=>['## '+(c.displayPath??c.id),commandDescription(c,locale),...(c.engine==='Extension'?[extensionScopeLabel(locale),'`'+c.id+'`']:[]),...(c.internalOnly?[internalCommandLabel(locale)+' · `'+c.policyId+'`']:[]),...(c.chatOnly?[chatOnlyLabel(locale)]:[]),...(c.engine==='Plugin'?[pluginScopeLabel(c,locale)]:[]),'','`'+usage(c)+'`','']);
export const exportCommands=()=>['# Cluster WPS Direct CLI','',...docCommands(COMMANDS,'en'),...directNotes].join('\n');
export const exportCommandCatalog=(locale='en')=>['# Cluster CLI','',...docCommands(getAllUiCommands(),locale),...directNotes].join('\n');
const safeWord=w=>String(w||'').replace(/[^A-Za-z0-9_.-]/g,'').slice(0,32);
const safeCmdPath=arr=>arr.slice(0,4).map(safeWord).filter(Boolean).join(' ');
export function parse(text,maxMiB=DEFAULTS.limitMiB,{internal=false}={}){
 if(typeof text!=='string'||text.length>(/^wps\s+(?:(?:s|stream)\s+write|(?:c|collab)\s+(?:merge|remote-merge|remote-create|agent-create)\s+write)\s/.test(text)?2:maxMiB)*1048576+16384)throw fail('DIRECT_LIMIT_EXCEEDED');
 const words=[];let token='',quoted=null,inToken=false;
 const lpsJson=/^\s*wps\s+(?:(?:direct|d)\s+)?system\s+lps\s+(?:register|execute)\b/.test(text);
 const jsonFlags=new Set(['--fixed-args','--arg-schema','--allowed-dirs','--args']);
 // A single-quoted or bare JSON value is a JSON literal, not a shell string.
 // In particular D:\\ and embedded PowerShell quotes must survive unchanged.
 function readJsonToken(start){
  const wrapper=text[start]==="'"?"'":null,begin=start+(wrapper?1:0);
  if(!['[','{'].includes(text[begin]))return null;
  const stack=[];let string=false,escaped=false;
  for(let j=begin;j<text.length;j++){
   const ch=text[j];
   if(string){if(escaped){escaped=false;continue}if(ch==='\\'){escaped=true;continue}if(ch==='"')string=false;continue}
   if(ch==='"'){string=true;continue}
   if(ch==='['||ch==='{')stack.push(ch==='['?']':'}');
   else if(ch===']'||ch==='}'){
    if(stack.pop()!==ch)break;
    if(!stack.length){
     const end=j+(wrapper?1:0);
     if(wrapper&&text[end]!==wrapper||end+1<text.length&&!/\s/.test(text[end+1]))break;
     return {value:text.slice(begin,j+1),end};
    }
   }
  }
  throw fail('INVALID_ARGUMENT',{command_path:'wps direct system lps',schema_version:VERSION,invalid_fields:[words.at(-1).slice(2)],reason_code:'INVALID_JSON_ARGUMENT'});
 }
 for(let i=0;i<text.length;i++){
  const ch=text[i];
  if(lpsJson&&!quoted&&!inToken&&jsonFlags.has(words.at(-1))&&["'",'[','{'].includes(ch)){
   const value=readJsonToken(i);if(value){words.push(value.value);i=value.end;continue;}
  }
  if(quoted){if(ch===quoted){quoted=null;continue;}if(ch==='\\'&&[quoted,'\\'].includes(text[i+1])){token+=text[++i];continue;}token+=ch;}
  else if(ch==='"'||ch==="'"){quoted=ch;inToken=true;}
  else if(/\s/.test(ch)){if(inToken){words.push(token);token='';inToken=false;if(words.length>32)throw fail('INVALID_ARGUMENT');}}
  else {token+=ch;inToken=true;}
 }
 if(quoted)throw fail('INVALID_ARGUMENT');if(inToken)words.push(token);
 if(words[0]==='wps'&&words[1]==='extension')words.splice(0,2,'ext');
 const isExt=words[0]==='ext';
 if(isExt){
  const c=extensionCommands.get(words.slice(0,3).join(' '));
  if(!c)throw fail('UNKNOWN_COMMAND',{command_path:safeCmdPath(words.slice(0,3)),schema_version:VERSION,reason_code:'UNKNOWN_COMMAND'});
  const args=Object.create(null),keys=[...c.required,...c.optional];
  let position=0;
  for(let i=3;i<words.length;i++){
   let k,v;
   if(words[i].startsWith('--')){k=words[i].slice(2);if(++i>=words.length)throw fail('INVALID_ARGUMENT',{command_path:c.id,schema_version:VERSION,invalid_fields:[safeWord(k)],missing:[],reason_code:'MISSING_FLAG_VALUE'});v=words[i];}
   else {while(Object.hasOwn(args,keys[position]))position++;k=keys[position++];v=words[i];}
   if(!keys.includes(k)||Object.hasOwn(args,k))throw fail('INVALID_ARGUMENT',{command_path:c.id,schema_version:VERSION,invalid_fields:[safeWord(k||'positional')],missing:[],reason_code:Object.hasOwn(args,k)?'DUPLICATE_FLAG':'INVALID_FLAG'});args[k]=v;
  }
  const missing=c.required.filter(k=>!Object.hasOwn(args,k));
  if(missing.length)throw fail('INVALID_ARGUMENT',{command_path:c.id,schema_version:VERSION,missing,invalid_fields:[],reason_code:'MISSING_REQUIRED_FLAGS'});
  return Object.freeze({api_version:VERSION,engine:c.engine,mode:c.mode,action:c.action,command:c.id,moduleId:c.moduleId,extAction:c.extAction,args:Object.freeze(args)});
 }
 const md=internal&&words[0]==='md',pdf=internal&&words[0]==='pdf';
 if(md||pdf){
  if(!['file','fold','document'].includes(words[1]))throw fail('UNKNOWN_COMMAND',{command_path:safeCmdPath(words),schema_version:VERSION,reason_code:'UNKNOWN_COMMAND'});
  words.splice(0,1,'wps','direct');
 }
 const mindmap=words[0]?.toLowerCase()==='mindmap';
 if(mindmap)words[0]='MindMap';
 if(!mindmap&&words[0]!=='wps')throw fail('UNKNOWN_COMMAND',{command_path:safeCmdPath(words),schema_version:VERSION,reason_code:'UNKNOWN_COMMAND'});
 const mode=mindmap?'mindmap':Object.hasOwn(MODES,words[1])?MODES[words[1]]:null;
 if(mode==='collab'&&(!['factor','runtime','agent','merge','remote-merge','remote-create','remote-delete','agent-create','agent-delete','remote-artifact'].includes(words[2])||!commandFor(['wps','collab',...words.slice(2,4)].join(' ')))||mode==='stream'&&!Object.hasOwn(streamSpecs,words[2]))throw fail('MODE_NOT_IMPLEMENTED',{command_path:safeCmdPath(words),schema_version:VERSION,requested_mode:mode,expected_modes:mode==='collab'?['direct','stream']:['direct','collab'],reason_code:'UNSUPPORTED_MODE_COMMAND'});
 if(!mindmap){if(!mode)words.splice(1,0,'direct');else words[1]=mode;}
 const depth=mindmap?(['list','info'].includes(words[1])?2:3):mode==='stream'?3:(words[2]==='system'&&words[3]==='lps')?5:4;
 const c=commandFor(words.slice(0,depth).join(' '));if(!c)throw fail('UNKNOWN_COMMAND',{command_path:safeCmdPath(words.slice(0,depth)),schema_version:VERSION,reason_code:'UNKNOWN_COMMAND'});
 // Positionals in schema order (resource, data/executor where applicable), or named flags.
 const args=Object.create(null),keys=[...c.required,...c.optional];
 let position=0;
 for(let i=depth;i<words.length;i++){
  let k,v;
  if(words[i].startsWith('--')){k=words[i].slice(2);if(++i>=words.length)throw fail('INVALID_ARGUMENT',{command_path:c.id,schema_version:VERSION,invalid_fields:[safeWord(k)],missing:[],reason_code:'MISSING_FLAG_VALUE'});v=words[i];}
  else {while(Object.hasOwn(args,keys[position]))position++;k=keys[position++];v=words[i];}
  if(!keys.includes(k)||Object.hasOwn(args,k))throw fail('INVALID_ARGUMENT',{command_path:c.id,schema_version:VERSION,invalid_fields:[safeWord(k||'positional')],missing:[],reason_code:Object.hasOwn(args,k)?'DUPLICATE_FLAG':'INVALID_FLAG'});args[k]=v;
 }
 const missing=c.required.filter(k=>!Object.hasOwn(args,k));
 if(missing.length)throw fail('INVALID_ARGUMENT',{command_path:c.id,schema_version:VERSION,missing,invalid_fields:[],reason_code:'MISSING_REQUIRED_FLAGS'});
 if(mindmap){if(text.length>128*1024||args.note!==undefined&&!/^[a-zA-Z0-9_-]{1,128}$/.test(args.note)||args.id!==undefined&&!/^[a-zA-Z0-9_-]{1,128}$/.test(args.id))throw fail('INVALID_ARGUMENT',{command_path:c.id,schema_version:VERSION,invalid_fields:['note/id'],missing:[],reason_code:'INVALID_FLAG'});return Object.freeze({api_version:VERSION,engine:c.engine,mode:c.mode,action:c.action,command:c.id,args:Object.freeze(args)});}
 if(['runtime.create','agent.spawn'].includes(c.action)&&args.budget!=='auto'&&(!/^\d+$/.test(args.budget||'')||!Number.isSafeInteger(Number(args.budget))))throw fail('INVALID_ARGUMENT',{command_path:c.id,schema_version:VERSION,invalid_fields:['budget'],reason_code:'INVALID_BUDGET'});
 if(c.action==='agent.await'&&args['timeout-ms']!==undefined&&(!/^\d+$/.test(args['timeout-ms'])||!Number.isSafeInteger(Number(args['timeout-ms']))||Number(args['timeout-ms'])<=0))throw fail('INVALID_ARGUMENT',{command_path:c.id,schema_version:VERSION,invalid_fields:['timeout-ms'],reason_code:'INVALID_TIMEOUT'});
 if(args.resource!==undefined&&(!args.resource||args.resource.length>512||args.resource.startsWith('child:')))throw fail('INVALID_ARGUMENT',{command_path:c.id,schema_version:VERSION,invalid_fields:['resource'],missing:[],reason_code:'INVALID_FLAG'});
 if(args.path!==undefined&&(args.path.length>4096||args.path.split('/').some(p=>!p||p==='.'||p==='..'||/[\\\x00-\x1f\x7f]/.test(p))||args.path.split('/').length>128))throw fail('INVALID_PATH');
 if(args.encoding!==undefined&&!['utf8','base64'].includes(args.encoding))throw fail('UNSUPPORTED_ENCODING');
 if(args.encoding==='base64'&&args.data!==undefined&&(args.data.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(args.data)))throw fail('INVALID_ARGUMENT',{command_path:c.id,schema_version:VERSION,invalid_fields:['data'],missing:[],reason_code:'INVALID_FLAG'});
 if(args.executor!==undefined&&args.executor!=='sha256')throw fail('NOT_SUPPORTED');
 if(args.confirm!==undefined&&args.confirm!=='yes')throw fail('CONFIRMATION_REQUIRED');
 if(mode!=='stream'&&!['merge.write','merge.create.write'].includes(c.action)&&args.data!==undefined&&new TextEncoder().encode(args.data).byteLength>maxMiB*1048576)throw fail('DIRECT_LIMIT_EXCEEDED');
 if(c.action==='merge.prepare'&&new TextEncoder().encode(args.base).length>maxMiB*1048576)throw fail('DIRECT_LIMIT_EXCEEDED');
 if(c.action==='merge.commit'&&(!/^[a-f0-9]{64}$/.test(args.sha256)||!/^[a-f0-9]{64}$/.test(args['if-version'])))throw fail('VERSION_REQUIRED');
 if(c.action.startsWith('document.')&&!/\.(md|markdown)$/i.test(args.path||''))throw fail('INVALID_PATH');
 if(md){
  if(!MD_ACTIONS.includes(c.action))throw fail('UNKNOWN_COMMAND',{command_path:safeCmdPath(words.slice(0,depth)),schema_version:VERSION,reason_code:'UNKNOWN_COMMAND'});
  if(c.action.startsWith('file.')&&(!/\.(md|markdown)$/i.test(args.path||'')||args.encoding==='base64'))throw fail('INVALID_PATH');
  if(MD_VERSION_REQUIRED.includes(c.action)&&!args['if-version'])throw fail('VERSION_REQUIRED');
 }
 if(pdf){
  if(!PDF_ACTIONS.includes(c.action))throw fail('UNKNOWN_COMMAND');
  if(!/\.pdf$/i.test(args.path||''))throw fail('INVALID_PATH');
  if(['file.write','file.delete'].includes(c.action)&&!/^[a-f0-9]{64}$/.test(args['if-version']||''))throw fail('VERSION_REQUIRED');
  if(['file.read','file.create','file.write'].includes(c.action)){
   if(args.encoding!==undefined&&args.encoding!=='base64')throw fail('UNSUPPORTED_ENCODING');
   args.encoding='base64';
  }
  if(['file.create','file.write'].includes(c.action)&&(!args.data||args.data.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(args.data)))throw fail('INVALID_ARGUMENT');
 }
 return Object.freeze({...(md?{md:true}:{}),...(pdf?{pdf:true}:{}),api_version:VERSION,engine:c.engine,mode:c.mode,action:c.action,command:c.id,args:Object.freeze(args)});
}


// Only commands whose execution is already scoped to browser-mounted data.
 // The trusted Chat host can use its local room authority for these actions;
 // all LPS, Collab, extension and provider routes keep live cloud authority.
export function isLocalChatWpsCommand(text){
 try{
  const spec=parse(text,64,{internal:true});
  return spec.engine==='WPS'&&((spec.mode==='DIRECT'&&(/^(file|fold|document)\./.test(spec.action)||['mount.list','command.list','system.status'].includes(spec.action)))||spec.mode==='STREAM'&&spec.action.startsWith('stream.'));
 }catch{return false;}
}
