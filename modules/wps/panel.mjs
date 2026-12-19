import {COMMANDS,usage,exportCommands} from '../command-core/registry.mjs';
const words={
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
const icons={tree:'M3 4h6v6H3z M6 10v10h9 M6 14h9 M15 12h6v4h-6z M15 18h6v4h-6z',logs:'M5 3h14v18H5z M8 8h8 M8 12h8 M8 16h5',settings:'M3 6h18 M3 12h18 M3 18h18 M8 3v6 M16 9v6 M10 15v6',terminal:'M3 4h18v16H3z M7 8l4 4-4 4 M14 16h4',folder:'M3 6h7l2 3h9v11H3z',refresh:'M20 8a8 8 0 1 0 0 8 M20 3v5h-5',download:'M12 3v12m-5-5 5 5 5-5 M4 16v5h16v-5',AUTO:'M12 3l8 3v6c0 5-8 9-8 9s-8-4-8-9V6z M8 12l3 3 5-6',DENY:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M6 6l12 12',QUERY:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M9 9a3 3 0 1 1 4 3l-1 2 M12 17h.01'};
function icon(k){const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'),p=document.createElementNS(svg.namespaceURI,'path');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');p.setAttribute('d',icons[k]);svg.append(p);return svg;}
const el=(tag,txt,cls)=>{const x=document.createElement(tag);if(txt!==undefined)x.textContent=txt;if(cls)x.className=cls;return x;};
export function mountWpsPanel(host,{core,mounts,readLogs,agent,language=0}){
 let lang=language,tab='tree',draft,target,pending=null,disposed=false;
 const open=new Set(['wps','wps direct',...COMMANDS.map(c=>c.id.split(' ').slice(0,3).join(' '))]),details=new Set();
 const t=k=>words[k]?.[lang]||k;
 const desc=c=>c.description[[1,0,2,3,4,5][lang]??0];
 const root=el('div',undefined,'wps-panel');host.append(root);
 root.innerHTML='<nav class="wps-tabs"></nav><section data-tab="tree"><div class="wps-bar"><input data-id="search" type="search"></div><div class="wps-four"><button data-id="refresh"></button><button data-id="unify"></button><button data-id="download"></button><select data-id="state"></select></div><div data-id="tree"></div><details class="wps-cli"><summary data-word="cli"></summary><form data-id="form"><label data-word="cli" class="wps-sr"></label><textarea data-id="input" rows="2" spellcheck="false" required placeholder="wps direct system status"></textarea><div class="wps-bar"><select data-id="mounts"></select><button type="button" data-id="native" data-word="native"></button></div><div class="wps-actions"><button type="submit" data-id="run" data-word="run"></button><button type="button" data-id="cancel" data-word="cancel" hidden></button></div></form><pre data-id="output" role="status" hidden></pre></details></section><section data-tab="logs" hidden><div class="wps-bar"><input type="search" data-id="logsearch"><select data-id="filter"></select></div><div data-id="logs"></div></section><section data-tab="settings" hidden><form data-id="settings"><label><span data-word="limit"></span><input data-id="limit" type="number" min="1" max="64" required></label><details class="wps-help"><summary data-id="help"></summary><p data-word="explain"></p></details><label><span data-word="timeout"></span><input data-id="timeout" type="number" min="1" max="300" required></label><button data-word="save"></button></form><div class="wps-agent"><b>Agent Session · MCP</b><code>/mcp</code><div class="wps-actions"><button data-id="issue" data-word="issue"></button><button data-id="revoke" data-word="revoke"></button></div><p data-id="agentstatus" role="status"></p><input data-id="agenttoken" readonly hidden aria-label="Agent Session Token"><button data-id="copy" data-word="copy" hidden></button></div></section><p data-id="notice" role="status"></p><dialog data-id="editor"><div class="wps-bar"><code data-id="editpath"></code><button class="wps-close" data-id="close">×</button></div><div class="wps-choices" data-id="choices"></div><div class="wps-actions"><button data-id="cascade" data-word="cascade"></button><button data-id="save" data-word="save"></button></div></dialog><dialog data-id="auth"><div class="wps-bar"><b data-id="authTitle"></b><button class="wps-close" data-id="rejectX">×</button></div><code data-id="authcmd"></code><dl data-id="authinfo"></dl><div class="wps-actions"><button data-id="reject" data-word="reject"></button><button data-id="once" data-word="once"></button><button data-id="always"></button></div></dialog>';
 const $=id=>root.querySelector('[data-id="'+id+'"]');
 function btn(label,fn,glyph){const b=el('button');b.type='button';if(glyph)b.append(icon(glyph));b.append(document.createTextNode(label));b.onclick=fn;return b;}
 function notice(v){$('notice').textContent=v;}
 async function runSafe(fn){try{await fn();}catch(e){notice(e.code||'ERROR');}}
 function labelButton(id,k,glyph){$(id).replaceChildren(icon(glyph),document.createTextNode(t(k)));}
 function select(id,values){const s=$(id),old=s.value;s.replaceChildren(...values.map(([v,txt])=>{const o=el('option',txt);o.value=v;return o;}));s.value=values.some(([v])=>v===old)?old:values[0][0];}
 function renderTree(){
  const state=core.state(),q=$('search').value.toLowerCase(),filter=$('state').value;
  const matched=COMMANDS.filter(c=>(!q||(c.id+' '+desc(c)+' '+usage(c)).toLowerCase().includes(q))&&(!filter||core.effective(c.id,state)===filter));
  const list=$('tree');list.replaceChildren();
  function row(id,level,label,kind,extra){
   const r=el('div',undefined,'wps-row');r.style.setProperty('--depth',level);
   const b=btn(label,()=>{const set=level===3?details:open;set.has(id)?set.delete(id):set.add(id);renderTree();},kind);
   b.className='wps-name';b.setAttribute('aria-expanded',String(level===3?details.has(id):open.has(id)));if(extra)b.append(el('small',extra));
   const mode=core.effective(id,state),p=btn(mode,()=>edit(id));p.className='wps-mode';p.dataset.mode=mode;p.title=t(mode);
   const count=state.grants.filter(g=>g.command===id).length;if(count){p.title+=' · '+t('scoped')+': '+count;p.append(el('small',' · '+count));}
   r.append(b,p);list.append(r);
  }
  row('wps',0,'wps','terminal');
  if(open.has('wps')||q||filter){
   row('wps direct',1,'Direct (d)','folder');
   if(open.has('wps direct')||q||filter)for(const father of [...new Set(matched.map(c=>c.id.split(' ')[2]))]){
    const prefix='wps direct '+father;row(prefix,2,(open.has(prefix)?'⌄ ':'› ')+father,'folder');
    if(open.has(prefix)||q||filter)for(const c of matched.filter(c=>c.id.startsWith(prefix+' '))){
     row(c.id,3,(details.has(c.id)?'⌄ ':'› ')+c.id.split(' ')[3],undefined,desc(c));
     if(details.has(c.id))list.append(el('code',usage(c),'wps-usage'));
    }
   }
   if(!q&&!filter)for(const [name,alias] of [['Stream','s'],['Collab','c']]){const r=el('div',undefined,'wps-row');r.style.setProperty('--depth',1);r.append(el('span',name+' ('+alias+')'),el('small',t('reserved')));list.append(r);}
  }
 }
 function edit(id){target=id;draft=core.effective(id);$('editpath').textContent=id;$('cascade').hidden=id.split(' ').length===4;$('save').hidden=id==='wps';renderChoices();$('editor').showModal();}
 function renderChoices(){
  $('choices').replaceChildren(...['DENY','QUERY','AUTO'].map(mode=>{const b=btn(mode,()=>{draft=mode;renderChoices();},mode);b.append(el('small',t(mode)));b.setAttribute('aria-pressed',String(draft===mode));return b;}));
 }
 function save(cascade){runSafe(async()=>{await core.setRule(target,draft,cascade);$('editor').close();renderTree();notice(t('saved'));});}
 function renderLogs(){
  const q=$('logsearch').value.toLowerCase(),f=$('filter').value,l=$('logs');l.replaceChildren();
  const events=readLogs().filter(e=>e.event_type==='COMMAND_START'||e.event_type==='COMMAND_END');
  const seen=new Set();
  for(const e of events){
   if(seen.has(e.operation_id))continue;seen.add(e.operation_id);
   const status=e.status==='STARTED'?'STARTED / UNKNOWN':e.status;
   if(f&&status!==f||q&&!((e.attributes?.command||'')+' '+e.operation_id).toLowerCase().includes(q))continue;
   const d=el('details',undefined,'wps-record'),s=el('summary');
   s.append(el('time',new Date(e.timestamp_utc).toLocaleTimeString()),el('code',e.attributes?.command||'—'),el('span',status));
   d.append(s,el('pre',JSON.stringify({task:e.operation_id,status,error:e.error_code,duration_ms:e.duration_ms,source:e.attributes?.source,bytes:e.attributes?.bytes},null,2)));l.append(d);
  }
  if(!l.children.length)l.append(el('p',t('empty')));
 }
 function renderTab(){
  for(const b of root.querySelectorAll('.wps-tabs button'))b.setAttribute('aria-pressed',String(b.dataset.tab===tab));
  for(const p of root.querySelectorAll('section[data-tab]'))p.hidden=p.dataset.tab!==tab;
  if(tab==='logs')renderLogs();if(tab==='settings'&&agent)agent.status().then(agentInfo).catch(()=>{$('agentstatus').textContent='AGENT_UNAVAILABLE';});
 }
 async function reloadMounts(){
  try{const rows=await mounts.list();select('mounts',[['',t('choose')],...rows.map(r=>[r.id,r.name+' · '+r.id])]);}catch{notice('MOUNT_LOST');}
 }
 function localize(){
  root.querySelectorAll('[data-word]').forEach(x=>x.textContent=t(x.dataset.word));
  root.querySelector('.wps-tabs').replaceChildren(...['tree','logs','settings'].map(k=>{const b=btn(t(k),()=>{tab=k;renderTab();notice('');},k);b.dataset.tab=k;return b;}));
  for(const [id,k,glyph] of [['refresh','refresh','refresh'],['unify','unify','settings'],['download','download','download'],['help','help','QUERY']])labelButton(id,k,glyph);
  for(const id of ['search','logsearch']){$(id).placeholder=t(id);$(id).setAttribute('aria-label',t(id));}
  for(const id of ['close','rejectX'])$(id).setAttribute('aria-label',t('close'));
  $('input').setAttribute('aria-label',t('cli'));$('mounts').setAttribute('aria-label',t('mounted'));
  select('state',[['',t('all')],...['AUTO','QUERY','DENY'].map(k=>[k,t(k)])]);
  select('filter',[['',t('all')],...['SUCCESS','DENIED','ERROR','CANCELLED','UNKNOWN_OUTCOME','STARTED / UNKNOWN'].map(k=>[k,k])]);
  renderTree();renderTab();reloadMounts();
 }
 function authorization(detail){
  if(disposed||pending)return Promise.resolve('reject');
  $('authTitle').textContent=t(detail.kind==='resource'?'resourceApproval':'approval');
  $('authcmd').textContent=detail.request.command;
  const args=detail.request.args,rows=[[t('source'),detail.agentSession?'MCP · '+detail.agentSession:detail.actorId],[t('scope'),[args.resource,args.path].filter(Boolean).join(' / ')||'—']];
  if(detail.operation)rows.push(['RWXD',detail.operation]);
  if(args.executor)rows.push(['Executor',args.executor]);
  if(args.encoding)rows.push(['Encoding',args.encoding]);
  if(args.data!==undefined)rows.push(['Data',args.data.length>4096?args.data.slice(0,4096)+'… ('+args.data.length+')':args.data]);
  $('authinfo').replaceChildren(...rows.flatMap(([k,v])=>[el('dt',k),el('dd',v)]));
  $('always').hidden=detail.kind==='resource';$('always').replaceChildren(el('span',t('always')),el('small',t('grant')));
  return new Promise(resolve=>{const timer=setTimeout(()=>finish('reject'),Math.max(0,detail.deadlineMs));pending={resolve,timer};$('auth').showModal();});
 }
 function finish(choice){if(!pending)return;const p=pending;pending=null;clearTimeout(p.timer);$('auth').close();p.resolve(choice);}
 $('reject').onclick=$('rejectX').onclick=()=>finish('reject');$('once').onclick=()=>finish('once');$('always').onclick=()=>finish('always');$('auth').oncancel=e=>{e.preventDefault();finish('reject');};
 $('close').onclick=()=>$('editor').close();$('save').onclick=()=>save(false);$('cascade').onclick=()=>save(true);
 $('search').oninput=$('state').onchange=()=>runSafe(renderTree);
 $('refresh').onclick=()=>{open.clear();details.clear();$('search').value='';$('state').value='';runSafe(renderTree);};
 $('unify').onclick=()=>runSafe(()=>edit('wps'));
 $('download').onclick=()=>{const url=URL.createObjectURL(new Blob([exportCommands()],{type:'text/markdown;charset=utf-8'}));const a=el('a');a.href=url;a.download='cluster-wps-cli.md';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
 function agentInfo(row){$('agentstatus').textContent=row?'Agent Session · '+new Date(row.expires_at).toLocaleString():'—';}
 $('issue').onclick=()=>runSafe(async()=>{const row=await agent.issue();agentInfo(row);$('agenttoken').value=row.token;$('agenttoken').hidden=$('copy').hidden=false;});
 $('revoke').onclick=()=>runSafe(async()=>{await agent.revoke();$('agenttoken').value='';$('agenttoken').hidden=$('copy').hidden=true;agentInfo(null);});
 $('copy').onclick=()=>runSafe(()=>navigator.clipboard.writeText($('agenttoken').value));
 if(!agent)root.querySelector('.wps-agent').hidden=true;
 $('filter').onchange=$('logsearch').oninput=renderLogs;
 const settings=core.state().settings;$('limit').value=settings.limitMiB;$('timeout').value=settings.timeoutSec;
 $('settings').onsubmit=e=>{e.preventDefault();runSafe(async()=>{await core.setSettings({limitMiB:+$('limit').value,timeoutSec:+$('timeout').value});notice(t('saved'));});};
 $('cancel').onclick=()=>{if(core.cancel()){$('cancel').disabled=true;}else notice('COMMIT_IN_PROGRESS');};
 $('form').onsubmit=async e=>{e.preventDefault();$('run').disabled=true;$('cancel').hidden=false;$('cancel').disabled=false;$('output').hidden=true;try{const result=await core.execute($('input').value);$('output').textContent=JSON.stringify(result,null,2);$('output').hidden=false;renderTree();}finally{$('run').disabled=false;$('cancel').hidden=true;}};
 $('mounts').onchange=()=>{const id=$('mounts').value;if(id&&(!$('input').value||$('input').value==='wps system status'))$('input').value='wps fold list --resource '+JSON.stringify(id);};
 $('native').onclick=async()=>{try{if(!$('mounts').value)return;notice(await mounts.requestWrite($('mounts').value));}catch(e){notice(e.code||e.name||'ERROR');}};
 root.querySelector('.wps-cli').ontoggle=()=>{if(root.querySelector('.wps-cli').open)reloadMounts();};
 localize();
 return Object.freeze({authorization,setLanguage(i){lang=i;localize();},refresh(){reloadMounts();if(tab==='logs')renderLogs();else if(tab==='tree')runSafe(renderTree);},dispose(){disposed=true;finish('reject');root.remove();}});
}
