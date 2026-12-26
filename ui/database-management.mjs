// Mounted only on the authenticated /database management page.
const strings={
  clusters:['集群','Clusters','Clusters','クラスター','Clústeres','क्लस्टर'],
  scheduling:['調度','Scheduling','Planification','スケジューリング','Planificación','शेड्यूलिंग'],
  state:['狀態與索引','State & index','État et index','状態・索引','Estado e índice','स्थिति और इंडेक्स'],
  charts:['圖表','Charts','Graphiques','グラフ','Gráficos','चार्ट'],
  stateless:['無狀態集群','Stateless cluster','Cluster sans état','ステートレス','Sin estado','स्टेटलेस'],
  'state-index':['有狀態集群','Stateful cluster','Cluster avec état','ステートフル','Con estado','स्टेटफुल'],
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
};
const svgNS='http://www.w3.org/2000/svg';
const icons={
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
    'stroke-dasharray':nodes.length===1?length:`${segment-gap} ${length-(segment-gap)}`,'stroke-dashoffset':-i*segment,transform:'rotate(-90 10 10)'})));
  return n;
}
const localDate=ms=>{const d=new Date(ms);return new Date(ms-d.getTimezoneOffset()*60000).toISOString().slice(0,16)};
export function mountDatabaseManagement(root,{request,language}){
  let active='clusters',overview=null,observations=new Map(),controller=null,epoch=0,disposed=false,busy=false,message='',chartResult=null,registryResult=null;
  const chart={metric:'latency',module:'health',cluster:'all',node:'all',range:'3600000',from:localDate(Date.now()-3600000),to:localDate(Date.now()),type:'line'};
  const tr=k=>strings[k]?.[language()]||k;
  const date=ms=>new Date(ms).toLocaleString(document.documentElement.lang);
  const metricLabel=k=>tr(k==='timeout'?'timeoutMetric':k);
  function button(label,click,iconName){const b=el('button','db-button');b.type='button';b.dataset.dbFocus=label;if(iconName)b.append(icon(iconName));b.append(el('span','',tr(label)));b.onclick=click;return b;}
  function select(label,value,options,change){
    const wrapper=el('label','db-field');wrapper.append(el('span','',tr(label)));
    const s=el('select');s.dataset.dbFocus=label;for(const [key,text] of options)s.add(new Option(text,key));s.value=value;s.onchange=()=>change(s.value);wrapper.append(s);return wrapper;
  }
  function nodeStatus(node){return node.configuration!=='configured'?node.configuration:(observations.get(node.id)?.health||'unknown');}
  function nodeColor(node){const status=nodeStatus(node);return ['healthy','unknown','timeout','unavailable','missing','invalid','conflict'].includes(status)?status:'unknown';}
  async function run(op,body,apply){
    controller?.abort();const c=controller=new AbortController(),id=++epoch;busy=true;message='';render();
    try{const value=await request('management-'+op,body,c.signal);if(!disposed&&id===epoch)apply(value);}
    catch(e){if(!c.signal.aborted&&!disposed&&id===epoch)message=e.message==='DB_PLUGIN_BUSY'?'busy':e.message==='DB_PLUGIN_POLICY_INVALID'?'policy':['DB_PLUGIN_DISABLED','DB_PLUGIN_NOT_READY'].includes(e.message)?'notReady':'error';}
    finally{if(!disposed&&id===epoch){busy=false;render();}}
  }
  const refresh=()=>run('overview',{},value=>{overview=value;observations.clear();});
  function chartQuery(){
    const to=chart.range==='custom'?Date.parse(chart.to):Date.now();
    const from=chart.range==='custom'?Date.parse(chart.from):to-Number(chart.range);
    if(!Number.isFinite(from)||!Number.isFinite(to)||from>=to){message='invalidRange';chartResult=null;render();return;}
    chartResult=null;return run('metrics',{metric:chart.metric,module:chart.module,cluster:chart.cluster,node:chart.node,from,to},value=>chartResult=value);
  }
  function renderChart(body){
    const filter=el('div','db-filters');
    const change=(key,value)=>{chart[key]=value;if(key==='cluster')chart.node='all';void chartQuery();};
    filter.append(select('metric',chart.metric,(overview?.metrics||[]).map(k=>[k,metricLabel(k)]),v=>change('metric',v)),
      select('module',chart.module,[['health',tr('health')]],v=>change('module',v)),
      select('cluster',chart.cluster,[['all',tr('all')],...(overview?.clusters||[]).map(c=>[c.id,c.id])],v=>change('cluster',v)),
      select('node',chart.node,[['all',tr('all')],...(overview?.clusters||[]).filter(c=>chart.cluster==='all'||c.id===chart.cluster).flatMap(c=>c.nodes.map(n=>[n.id,n.id]))],v=>change('node',v)),
      select('time',chart.range,[['900000', '15 min'],['3600000','1 h'],['86400000','24 h'],['604800000','7 d'],['custom',tr('custom')]],v=>change('range',v)));
    if(chart.range==='custom')for(const k of ['from','to']){const l=el('label','db-field');l.append(el('span','',tr(k)));const input=el('input');input.type='datetime-local';input.dataset.dbFocus=k;input.value=chart[k];input.onchange=()=>change(k,input.value);l.append(input);filter.append(l);}
    const actions=el('div','db-actions');for(const type of ['bar','line']){const b=button(type,()=>{chart.type=type;render();},type);b.setAttribute('aria-pressed',String(chart.type===type));actions.append(b);}
    actions.append(button('refresh',chartQuery,'refresh'));body.append(filter,actions);
    const card=el('div','db-chart');card.append(el('small','',tr('isolate')));
    if(chartResult?.truncated)card.append(el('small','',tr('truncated')));
    const points=chartResult?.points||[];
    if(!points.length){card.append(el('p','db-empty',tr(busy?'loading':'empty')));body.append(card);return;}
    const w=700,h=260,p=48;const max=Math.max(1,...points.map(x=>x.value)),start=Math.min(...points.map(x=>x.at)),end=Math.max(...points.map(x=>x.at));
    const x=at=>p+(end===start ? .5 : (at-start)/(end-start))*(w-2*p),y=v=>h-p-v/max*(h-2*p);
    const graph=svg('svg',{viewBox:`0 0 ${w} ${h}`,role:'img','aria-label':metricLabel(chart.metric)+' · '+chartResult.unit});
    for(let i=0;i<=4;i++){const v=max*i/4,yy=y(v);graph.append(svg('line',{x1:p,y1:yy,x2:w-p,y2:yy,stroke:'var(--border)'}));const t=svg('text',{x:p-5,y:yy+4,'text-anchor':'end',fill:'var(--muted)','font-size':12});t.textContent=Number(v.toPrecision(3));graph.append(t);}
    const ids=[...new Set(points.map(x=>x.node))];const colors=['var(--accent)','var(--db-healthy)','var(--db-timeout)'];
    ids.forEach((id,i)=>{const series=points.filter(x=>x.node===id),color=colors[i%colors.length];
      if(chart.type==='line'&&series.length>1)graph.append(svg('polyline',{points:series.map(s=>`${x(s.at)},${y(s.value)}`).join(' '),fill:'none',stroke:color,'stroke-width':2}));
      for(const point of series){const bw=Math.min(18,(w-2*p)/points.length*.65);const mark=chart.type==='bar'?svg('rect',{x:x(point.at)-bw/2+(i-(ids.length-1)/2)*bw,y:y(point.value),width:bw,height:Math.max(1,h-p-y(point.value)),fill:color}):svg('circle',{cx:x(point.at),cy:y(point.value),r:3,fill:color});const title=svg('title',{});title.textContent=id+' · '+date(point.at)+' · '+point.value+' '+chartResult.unit;mark.append(title);graph.append(mark);}
    });
    for(const [at,xx,anchor] of [[start,p,'start'],...(start===end?[]:[[end,w-p,'end']])]){const t=svg('text',{x:xx,y:h-12,'text-anchor':anchor,fill:'var(--muted)','font-size':12});t.textContent=date(at);graph.append(t);}
    card.append(graph);const legend=el('div','db-legend');ids.forEach((id,i)=>{const item=el('span');const dot=el('i');dot.style.background=colors[i%colors.length];item.append(dot,document.createTextNode(id));legend.append(item);});card.append(legend);body.append(card);
  }
  function render(){
    if(disposed)return;
    const focused=root.contains(document.activeElement)?document.activeElement.dataset.dbFocus:null;
    const tabs=el('nav','db-tabs');for(const key of ['clusters','scheduling','state','backup','charts']){const b=button(key,()=>{controller?.abort();++epoch;busy=false;message='';active=key;chartResult=null;render();if(key==='charts')void chartQuery();else if(!overview)void refresh();});b.setAttribute('aria-pressed',String(active===key));tabs.append(b);}
    const top=el('div','db-heading');top.append(tabs);if(active==='clusters'){const r=button('refresh',refresh,'refresh');r.disabled=busy;top.append(r);}
    const status=el('div','db-status',message?tr(message):busy?tr('loading'):'');status.setAttribute('role','status');status.hidden=!status.textContent;
    const body=el('div','db-scroll');body.tabIndex=0;body.setAttribute('aria-label',tr(active));
    if(active==='clusters'){
      for(const cluster of overview?.clusters||[]){
        const card=el('div','db-card'),head=el('div','db-cardhead');head.append(ring(cluster.nodes,nodeColor),el('strong','',cluster.id),el('span','muted',tr(cluster.role)));card.append(head);
        for(const node of cluster.nodes){const row=el('div','db-node');const id=el('div','db-node-id');id.append(el('strong','',node.id),el('small','',node.binding));
          const state=el('div','db-node-state');const dot=el('i','db-led');dot.style.background='var(--db-'+nodeColor(node)+')';state.append(dot,el('span','',tr(nodeStatus(node))));
          const seen=observations.get(node.id);if(seen?.observedAt){
            state.append(el('small','',date(seen.observedAt)));
            state.append(el('small','',tr(seen.schemaStatus==='verified'?'schemaVerified':seen.schemaStatus==='mismatch'?'schemaMismatch':seen.schemaStatus==='unavailable'?'schemaUnavailable':'schema')));
          }
          const b=button('probe',()=>run('probe',{node:node.id},value=>observations.set(node.id,value)),'probe');b.dataset.dbFocus=node.id;b.disabled=busy||node.configuration!=='configured';
          row.append(id,state,b);card.append(row);
        }body.append(card);
      }
    }else if(active==='scheduling'){
      const card=el('div','db-card');const row=el('div','db-node');row.append(el('span','',tr('budget')),el('strong','',overview?.probeBudgetMs==null?'—':overview.probeBudgetMs+' ms'));card.append(row);
      for(const [id,obs] of observations){const detail=el('div','db-node');detail.append(el('strong','',id),el('span','',obs.timeoutMs==null?'—':obs.timeoutMs+' ms'),el('small','',obs.observedAt?date(obs.observedAt):'—'));card.append(detail);}body.append(card);
      const registry=el('div','db-card'),head=el('div','db-cardhead');
      head.append(el('strong','',tr('registry')),el('span','muted',tr('registryVersion')+' · '+(registryResult?.registryVersion??'—')));
      const read=button('refresh',()=>{registryResult=null;void run('registry',{},value=>registryResult=value);},'refresh');read.disabled=busy;read.style.marginInlineStart='auto';head.append(read);registry.append(head);
      for(const node of registryResult?.nodes||[]){const detail=el('div','db-node');detail.append(el('strong','',node.node),el('span','',tr(node.configurationMatches?'registryMatch':'registryMismatch')),el('small','',node.version));registry.append(detail);}
      body.append(registry);
    }else if(active==='charts')renderChart(body);
    else body.append(el('div','db-card db-empty',tr('notReady')));
    const scroll=root.querySelector('.db-scroll')?.scrollTop||0;
    root.replaceChildren(top,status,body);body.scrollTop=scroll;
    if(focused)Array.from(root.querySelectorAll('[data-db-focus]')).find(e=>e.dataset.dbFocus===focused&&!e.disabled)?.focus({preventScroll:true});
  }
  render();void refresh();
  return {render,dispose(){disposed=true;++epoch;controller?.abort();observations.clear();chartResult=null;registryResult=null;root.replaceChildren();}};
}
