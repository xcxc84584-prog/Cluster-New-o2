import {observeCompact,fitCompact} from './core/compact-number.mjs';
const locales=['zh-TW','en','fr','ja','es','hi'];
const words={
 provider:['供應商','Providers','Fournisseurs','プロバイダー','Proveedores','प्रदाता'],
 parameter:['參數','Parameters','Paramètres','パラメーター','Parámetros','पैरामीटर'],
 search:['搜尋','Search','Rechercher','検索','Buscar','खोजें'],
 empty:['沒有符合的項目','No matching entries','Aucun résultat','一致する項目はありません','Sin resultados','कोई मिलान नहीं'],
 all:['全部狀態','All statuses','Tous les états','すべての状態','Todos los estados','सभी स्थितियाँ'],
 status:['運行狀態','Status','État','状態','Estado','स्थिति'],
 HEALTHY:['正常','Healthy','Normal','正常','Normal','सामान्य'],
 DEGRADED:['效能下降','Degraded','Dégradé','性能低下','Degradado','प्रदर्शन घटा'],
 UNAVAILABLE:['不可用','Unavailable','Indisponible','利用不可','No disponible','अनुपलब्ध'],
 DISABLED:['已停用','Disabled','Désactivé','無効','Deshabilitado','बंद'],
 UNCONFIGURED:['未配置','Unconfigured','Non configuré','未設定','Sin configurar','कॉन्फ़िगर नहीं'],
 UNKNOWN:['未知','Unknown','Inconnu','不明','Desconocido','अज्ञात'],
 description:['功能說明','Description','Description','説明','Descripción','विवरण'],
 responsibility:['責任範圍','Responsibilities','Responsabilités','責務','Responsabilidades','ज़िम्मेदारियाँ'],
 module:['模塊','Module','Module','モジュール','Módulo','मॉड्यूल'],
 category:['分類','Category','Catégorie','分類','Categoría','श्रेणी'],
 general:['未分類','Uncategorized','Sans catégorie','未分類','Sin categoría','अवर्गीकृत'],
 region:['部署區域','Region','Région','リージョン','Región','क्षेत्र'],
 role:['角色','Role','Rôle','役割','Rol','भूमिका'],
 problem:['異常資訊','Issue','Anomalie','異常情報','Incidencia','समस्या'],
 updated:['更新時間','Updated','Mis à jour','更新日時','Actualizado','अपडेट समय'],
 interval:['統計區間','Sample period','Période','集計期間','Intervalo','नमूना अवधि'],
 details:['詳細資料','Details','Détails','詳細','Detalles','विवरण'],
 annotations:['長按或按 Shift+F10 開啟說明','Hold or press Shift+F10 for notes','Appui long ou Maj+F10 pour les notes','長押しまたは Shift+F10 で説明','Mantén pulsado o usa Mayús+F10','टिप्पणी के लिए दबाए रखें या Shift+F10 दबाएँ'],
 editHint:['長按或按 Shift+F10 開啟設定','Hold or press Shift+F10 for settings','Appui long ou Maj+F10 pour les réglages','長押しまたは Shift+F10 で設定','Mantén pulsado o usa Mayús+F10','सेटिंग के लिए दबाए रखें या Shift+F10 दबाएँ'],
 name:['參數名','Name','Nom','名前','Nombre','नाम'],
 remark:['備註','Note','Note','備考','Nota','टिप्पणी'],
 current:['當前數值','Current value','Valeur actuelle','現在値','Valor actual','वर्तमान मान'],
 default:['默認值','Default','Valeur par défaut','既定値','Predeterminado','डिफ़ॉल्ट'],
 type:['資料類型','Type','Type','データ型','Tipo','प्रकार'],
 range:['允許範圍','Allowed range','Plage autorisée','許容範囲','Rango permitido','मान्य सीमा'],
 choices:['可選數值','Options','Options','選択肢','Opciones','विकल्प'],
 mode:['生效方式','Apply mode','Mode d’application','適用方法','Modo de aplicación','लागू करने का तरीका'],
 unit:['單位','Unit','Unité','単位','Unidad','इकाई'],
 editable:['可修改','Editable','Modifiable','編集可能','Editable','संपादन योग्य'],
 readonly:['唯讀','Read-only','Lecture seule','読み取り専用','Solo lectura','केवल पढ़ने के लिए'],
 hidden:['受保護','Protected','Protégé','保護済み','Protegido','संरक्षित'],
 reset:['還原默認值','Restore default','Rétablir la valeur','既定値に戻す','Restaurar valor','डिफ़ॉल्ट बहाल करें'],
 resetAll:['還原全部默認值','Restore all defaults','Rétablir tous les défauts','すべて既定値に戻す','Restaurar todos los valores','सभी डिफ़ॉल्ट बहाल करें'],
 download:['下載參數表','Download parameters','Télécharger les paramètres','パラメーターをダウンロード','Descargar parámetros','पैरामीटर डाउनलोड करें'],
 upload:['導入參數表','Import parameters','Importer les paramètres','パラメーターをインポート','Importar parámetros','पैरामीटर आयात करें'],
 close:['關閉','Close','Fermer','閉じる','Cerrar','बंद करें'],
 cancel:['取消','Cancel','Annuler','キャンセル','Cancelar','रद्द करें'],
 apply:['套用','Apply','Appliquer','適用','Aplicar','लागू करें'],
 count:['項目數','Entries','Éléments','項目数','Elementos','प्रविष्टियाँ'],
 skipped:['唯讀或沒有默認值','Read-only or without defaults','En lecture seule ou sans défaut','読み取り専用または既定値なし','Solo lectura o sin valor predeterminado','केवल पढ़ने योग्य या बिना डिफ़ॉल्ट'],
 loading:['載入中…','Loading…','Chargement…','読み込み中…','Cargando…','लोड हो रहा है…'],
 unavailable:['無法完成操作','Operation unavailable','Opération indisponible','操作を実行できません','Operación no disponible','कार्रवाई उपलब्ध नहीं'],
 refresh:['重新載入','Reload','Recharger','再読み込み','Recargar','फिर लोड करें'],
 done:['已套用','Applied','Appliqué','適用済み','Aplicado','लागू हो गया'],
 PARAMETER_FORMAT:['檔案格式或版本無效','Invalid file format or version','Fichier ou version non valide','ファイルまたは形式が無効','Archivo o versión no válido','फ़ाइल या संस्करण अमान्य'],
 PARAMETER_UNKNOWN:['參數未註冊','Unregistered parameter','Paramètre non enregistré','未登録のパラメーター','Parámetro sin registrar','अपंजीकृत पैरामीटर'],
 PARAMETER_READ_ONLY:['項目不可修改','Entry cannot be changed','Élément non modifiable','項目を変更できません','Elemento no modificable','प्रविष्टि बदली नहीं जा सकती'],
 PARAMETER_TYPE:['資料類型不符','Type mismatch','Type incompatible','データ型が一致しません','Tipo incompatible','प्रकार मेल नहीं खाता'],
 PARAMETER_RANGE:['超出允許範圍','Outside allowed range','Hors de la plage autorisée','許容範囲外です','Fuera del rango permitido','मान अनुमत सीमा से बाहर है'],
 PARAMETER_DUPLICATE:['參數重複','Duplicate parameter','Paramètre en double','パラメーターが重複しています','Parámetro duplicado','डुप्लिकेट पैरामीटर'],
 PARAMETER_INCOMPATIBLE:['參數組合不相容','Incompatible parameters','Paramètres incompatibles','パラメーターの組み合わせが無効','Parámetros incompatibles','पैरामीटर असंगत हैं'],
 PARAMETER_CONFLICT:['資料已變更，請重新載入','Data changed. Reload and try again.','Les données ont changé. Rechargez la page.','データが変わりました。再読み込みしてください。','Los datos cambiaron. Vuelve a cargar.','डेटा बदला है। फिर से लोड करें।'],
 PARAMETER_VALIDATION:['參數驗證失敗','Parameter validation failed','Échec de la validation','パラメーターを検証できません','Error al validar parámetros','पैरामीटर सत्यापन विफल']
};
const glyphs={provider:'M3 8l9-5 9 5-9 5-9-5zm0 4 9 5 9-5m-18 4 9 5 9-5',service:'M4 5h16v14H4zm4 5h8m-8 4h5',
 parameter:'M4 7h16M4 12h16M4 17h16M8 4v6m8-1v6m-5-1v6',category:'M4 5h6l2 2h8v12H4z',
 database:'M4 5c0-4 16-4 16 0v14c0 4-16 4-16 0zm0 0c0 4 16 4 16 0M4 12c0 4 16 4 16 0',
 backup:'M4 8h16v12H4zm0 0 4-5h8l4 5m-9 4h2',ai:'M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z',
 auth:'M5 5l7-2 7 2v8c0 4-7 8-7 8s-7-4-7-8zm4 7 2 2 4-4',
 resetAll:'M3 5v6h6M4 11a8 8 0 1 1 1 6',download:'M12 3v13m-5-5 5 5 5-5M4 17v4h16v-4',
 upload:'M12 16V3m-5 5 5-5 5 5M4 17v4h16v-4',close:'M6 6l12 12M18 6 6 18'};
const el=(tag,style,content)=>{const n=document.createElement(tag);if(style)n.className=style;if(content!==undefined)n.textContent=content;return n;};
const ns='http://www.w3.org/2000/svg';
const svg=(tag,attrs)=>{const n=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);return n;};
function icon(reference,fallback){
 if(reference?.kind==='asset'&&reference.path==='/assets/favicon.svg'){
  const img=el('img','catalog-icon');img.alt='';img.loading='lazy';img.onerror=()=>img.replaceWith(icon(null,fallback));img.src=reference.path;return img;
 }
 const image=svg('svg',{viewBox:'0 0 24 24',class:'catalog-icon','aria-hidden':'true'});
 if(reference?.kind==='svg'){
  for(const p of reference.paths)image.append(svg('path',{d:p.d,fill:p.fill}));
 }else image.append(svg('path',{d:glyphs[reference?.name]||glyphs[fallback],fill:'none',stroke:'currentColor','stroke-width':'1.7','stroke-linecap':'round','stroke-linejoin':'round'}));
 return image;
}
export function mountAdminCatalog(root,{page,request,language}){
 if(page==='adminSystem')return mountAdminSystem(root,{request,language});
 const isProvider=page==='provider';
 const t=key=>words[key]?.[language()]??words.unavailable[language()];
 const content=value=>typeof value==='string'?value:value?.[locales[language()]]??value?.en??Object.values(value||{})[0]??'';
 const printable=value=>value===undefined?'—':typeof value==='string'?value:JSON.stringify(value);
 const fmtDate=value=>value===undefined||value===null?'':new Intl.DateTimeFormat(locales[language()],{dateStyle:'short',timeStyle:'short'}).format(value);
 const dialog=el('dialog','catalog-dialog'),surface=el('div','catalog-surface'),status=el('p','catalog-status'),controller=new AbortController();
 const expanded=new Set(),details=new Map(),pending=new Map();
 let dataEpoch=0,modalEpoch=0;
 let data=null,busy=false,disposed=false,message='',query='',filter='',press=null,suppressed=null,opener=null;
 status.setAttribute('role','status');root.replaceChildren(surface,status,dialog);
 async function call(action,body={}){return request(action,body,controller.signal);}
 function error(err){
  const lines=(err.issues||[]).map(issue=>[issue.index===undefined?issue.module:'#'+(issue.index+1),t(issue.code)].filter(Boolean).join(' · '));
  return [t(err.message),...lines].join('\n');
 }
 function indicator(){status.textContent=busy?t('loading'):message;status.hidden=!status.textContent;}
 async function load(){
  if(busy||disposed)return;
  busy=true;message='';indicator();
  try{data=await call(isProvider?'provider-list':'parameter-list');dataEpoch++;details.clear();pending.clear();for(const key of expanded)showDetails(key);}catch(err){if(!disposed)message=error(err);}
  finally{busy=false;if(!disposed)render();}
  if(disposed||!isProvider||!data?.items.some(row=>row.services.some(s=>s.id==='google.cloud_run_health'&&s.status==='UNKNOWN')))return;
  const epoch=dataEpoch;
  try{
   const {item}=await call('provider-probe-intent');
   if(disposed||epoch!==dataEpoch||!item)return;
   const google=data.items.find(row=>row.id===item.providerId);
   if(!google)return;
   google.services=google.services.map(service=>service.id===item.id?item:service);
   const key='service:'+item.id;
   details.delete(key);
   if(expanded.has(key))showDetails(key);
   render();
  }catch{/* The existing provider snapshot stays available. */}
 }
 function button(key,handler,{iconOnly=false}={}){
  const b=el('button',iconOnly?'catalog-icon-button':'catalog-button',iconOnly?undefined:t(key));b.type='button';b.onclick=handler;
  if(iconOnly){b.append(icon(null,key));b.setAttribute('aria-label',t(key));b.title=t(key);}
  return b;
 }
 async function detail(key){
  if(details.has(key))return details.get(key);
  if(pending.has(key))return pending.get(key);
  const [kind,id]=key.split(':'),epoch=dataEpoch;
  const work=call(kind==='parameter'?'parameter-detail':'provider-detail',kind==='parameter'?{id}:{kind,id}).then(result=>{
   if(!result.item)throw Error('PARAMETER_UNKNOWN');
   if(!disposed&&epoch===dataEpoch)details.set(key,result.item);
   return result.item;
  }).finally(()=>{if(pending.get(key)===work)pending.delete(key);});
  pending.set(key,work);return work;
 }
 function showDetails(key){
  void detail(key).then(()=>{if(!disposed&&expanded.has(key))render();}).catch(err=>{if(!disposed){message=error(err);indicator();}});
 }
 function toggle(key){if(expanded.has(key))expanded.delete(key);else{expanded.add(key);showDetails(key);}render(key);}
 async function openDetail(key,row,origin){
  const epoch=++modalEpoch;
  const waiting=el('div','',t('loading'));
  modal('details',named(row,isProvider?(key.startsWith('service:')?'service':'provider'):'parameter'),waiting,origin);
  try{
   const item=await detail(key);
   if(disposed||!dialog.open||epoch!==modalEpoch)return;
   if(isProvider){const body=el('div');body.append(providerFields(item));modal('details',named(item,key.startsWith('service:')?'service':'provider'),body,origin);}
   else edit(item,origin);
  }catch(err){if(!disposed&&dialog.open&&epoch===modalEpoch)waiting.textContent=error(err);}
 }
 function cancelPress(){if(press){clearTimeout(press.timer);press=null;}}
 function interactive(row,key,open){
  row.dataset.catalogRow=key;row.title=t(isProvider?'annotations':'editHint');
  row.setAttribute('aria-expanded',String(expanded.has(key)));
  row.onclick=event=>{
   if(suppressed===key&&event.detail!==0){suppressed=null;return;}
   toggle(key);
  };
  row.onpointerdown=event=>{
   cancelPress();suppressed=null;if(event.button!==0)return;
   const start={x:event.clientX,y:event.clientY,id:event.pointerId};
   start.timer=setTimeout(()=>{press=null;suppressed=key;open(row);},550);press=start;
  };
  row.onpointermove=event=>{if(press&&press.id===event.pointerId&&Math.hypot(press.x-event.clientX,press.y-event.clientY)>9){suppressed=key;cancelPress();}};
  row.onpointerup=row.onpointerleave=cancelPress;
  row.onpointercancel=()=>{if(press)suppressed=key;cancelPress();};
  row.oncontextmenu=event=>{event.preventDefault();cancelPress();suppressed=key;if(!dialog.open)open(row);};
  row.onkeydown=event=>{if(event.key==='ContextMenu'||event.key==='F10'&&event.shiftKey){event.preventDefault();if(!dialog.open)open(row);}};
  return row;
 }
 function fields(rows){
  const list=el('dl','catalog-fields');
  for(const [key,value] of rows.filter(([,value])=>value!==undefined&&value!==null&&value!=='')){
   const item=el('div');item.append(el('dt','',key),el('dd','',value));list.append(item);
  }
  return list;
 }
 function named(value,fallback){
  const box=el('span','catalog-name');box.append(icon(value.icon,fallback),el('strong','',content(value.name)));return box;
 }
 function modal(key,header,body,origin){
  opener=origin?.dataset.catalogRow??origin?.dataset.catalogFocus??null;
  const head=el('div','catalog-dialog-head'),title=el('h2');title.id='catalog-dialog-title';
  title.append(header||t(key));head.append(title,button('close',()=>dialog.close(),{iconOnly:true}));
  body.classList.add('catalog-dialog-body');dialog.setAttribute('aria-labelledby',title.id);
  dialog.replaceChildren(head,body);if(!dialog.open)dialog.showModal();
 }
 dialog.onclose=()=>{modalEpoch++;if(!disposed&&opener)findFocus(opener)?.focus({preventScroll:true});opener=null;};
 function findFocus(key){return [...surface.querySelectorAll('[data-catalog-row],[data-catalog-focus]')].find(e=>(e.dataset.catalogRow??e.dataset.catalogFocus)===key);}
 function metricValue(metric){
  if(metric.value===null)return '—';
  const result=new Intl.NumberFormat(locales[language()],{maximumFractionDigits:metric.precision,style:metric.format==='percent'?'percent':'decimal'}).format(metric.value);
  return result+(metric.unit&&metric.format!=='percent'?' '+content(metric.unit):'');
 }
 function providerFields(row){
  const primary=[[t('description'),content(row.description)],[t('responsibility'),content(row.responsibility)],[t('module'),row.moduleId],
   [t('category'),content(row.category)],[t('region'),content(row.region)],[t('role'),content(row.role)],[t('problem'),content(row.problem)],
   ['ID',row.id],[t('updated'),fmtDate(row.updatedAt)]];
  return fields([...primary,...Object.entries(row.metadata||{}).map(([key,value])=>[key,printable(value)])]);
 }
 function providerCard(row,key,isService,children=[]){
  const card=el('article','catalog-card');
  const header=interactive(el('button','catalog-row catalog-provider-row'),key,target=>void openDetail(key,row,target));
  header.type='button';const health=el('span','catalog-health',t(row.status));health.dataset.status=row.status;
  const headline=el('span','catalog-provider-main');headline.append(named(row,isService?'service':'provider'),health);
  const values=el('span','catalog-metrics');
  for(const m of row.metrics.slice(0,3)){const summary=el('span');summary.append(el('small','',content(m.name)),el('strong','',metricValue(m)));values.append(summary);}
  header.append(headline,values);card.append(header);
  if(expanded.has(key)||!isService&&(query.trim()||filter)&&children.length){
   header.setAttribute('aria-expanded','true');
   const detail=el('div','catalog-detail');
   detail.append(providerFields(details.get(key)||row),fields(row.metrics.map(m=>[content(m.name),[metricValue(m),fmtDate(m.updatedAt),
    m.from!==undefined&&m.to!==undefined?fmtDate(m.from)+' – '+fmtDate(m.to):''].filter(Boolean).join(' · ')])));
   for(const service of children)detail.append(providerCard(service,'service:'+service.id,true));
   card.append(detail);
  }
  return card;
 }
 function matches(text){return !query.trim()||text.toLocaleLowerCase(locales[language()]).includes(query.trim().toLocaleLowerCase(locales[language()]));}
 function providerList(container){
  let shown=0;
  for(const p of data?.items||[]){
   const match=row=>matches([row.name,row.category,row.description,row.responsibility].map(content).concat(row.id,row.status,t(row.status)).join(' '));
   const parentMatches=match(p)&&(!filter||p.status===filter);
   const children=p.services.filter(s=>(match(p)||match(s))&&(!filter||s.status===filter));
   if(parentMatches||children.length){container.append(providerCard(p,'provider:'+p.id,false,children));shown++;}
  }
  return shown;
 }
 function parameterFields(row){
  return fields([[t('description'),content(row.description)],[t('module'),row.moduleId],['ID',row.id],[t('type'),row.type],
   [t('current'),row.sensitive?t('hidden'):printable(row.currentValue)],[t('default'),row.defaultValue===undefined?undefined:printable(row.defaultValue)],
   [t('range'),row.validation.min!==undefined||row.validation.max!==undefined?printable(row.validation.min)+' – '+printable(row.validation.max):undefined],
   [t('choices'),row.options?.length?printable(row.options):undefined],[t('unit'),content(row.unit)],[t('details'),t(row.mutable?'editable':'readonly')],
   [t('mode'),content(row.applyMode)],[t('updated'),fmtDate(row.modifiedAt)],...Object.entries(row.metadata||{}).map(([key,value])=>[key,printable(value)])]);
 }
 function parameterInput(row){
  if(row.type==='boolean'||row.type==='enum'){
   const values=row.type==='boolean'?[true,false]:row.options;
   const n=el('select');
   values.forEach((value,i)=>{const op=new Option(printable(value),String(i));n.add(op);if(JSON.stringify(value)===JSON.stringify(row.currentValue))n.value=String(i);});
   return [n,()=>values[Number(n.value)]];
  }
  const structured=['object','array'].includes(row.type),numeric=['integer','float','duration'].includes(row.type);
  const n=el(structured?'textarea':'input');
  if(!structured)n.type=numeric?'number':'text';
  if(numeric){n.step=row.type==='float'?'any':'1';if(row.validation.min!==undefined)n.min=row.validation.min;if(row.validation.max!==undefined)n.max=row.validation.max;}
  n.value=structured?JSON.stringify(row.currentValue,null,2):String(row.currentValue);
  return [n,()=>{
   if(numeric)return n.value===''?null:n.valueAsNumber;
   if(structured)try{return JSON.parse(n.value);}catch{throw Error('PARAMETER_FORMAT');}
   return n.value;
  }];
 }
 function dialogActions(body,actions){
  const stage=el('div','catalog-dialog-actions');
  const output=el('p','catalog-dialog-status');output.setAttribute('role','status');
  const buttons=actions.map(([key,handle])=>button(key,async()=>{
   for(const b of buttons)b.disabled=true;
   output.textContent=t('loading');
   try{await handle();}
   catch(err){if(!disposed){output.textContent=error(err);for(const b of buttons)b.disabled=false;}}
  }));
  stage.append(...buttons);body.append(output,stage);
 }
 async function commit(action,payload){
  await call(action,payload);if(disposed)return;
  dialog.close();await load();if(!disposed&&!message){message=t('done');indicator();}
 }
 function edit(row,origin){
  const body=el('div');
  body.append(fields([[t('description'),content(row.description)],[t('default'),row.defaultValue===undefined?undefined:printable(row.defaultValue)]]));
  if(row.mutable){
   const [input,read]=parameterInput(row);const label=el('label','catalog-editor',t('current'));label.append(input);body.append(label);
   const revision=data.revision;
   const actions=[];
   if(row.defaultValue!==undefined)actions.push(['reset',()=>commit('parameter-reset',{id:row.id,revision})]);
   actions.push(['apply',()=>commit('parameter-set',{revision,item:{id:row.id,type:row.type,value:read()}})]);
   dialogActions(body,actions);
  }else body.append(fields([[t('current'),row.sensitive?t('hidden'):printable(row.currentValue)],[t('details'),t('readonly')]]));
  modal('parameter',named(row,'parameter'),body,origin);
 }
 function parameterList(container){
  const categories=new Map((data?.categories||[]).map(row=>[row.id,row]));
  const groups=new Map();
  for(const row of data?.items||[]){
   const key=row.categoryId??'',group=categories.get(key);
   if(!matches([row.id,row.moduleId,content(row.name),content(row.remark),content(row.description),content(group?.name),row.sensitive?'':printable(row.currentValue)].join(' ')))continue;
   if(!groups.has(key))groups.set(key,[]);
   groups.get(key).push(row);
  }
  for(const [key,rows] of groups){
   const group=categories.get(key)||{name:t('general')};
   const section=el('section','catalog-card');const h=el('h2','catalog-category');h.append(named(group,'category'));section.append(h);
   const head=el('div','catalog-columns');for(const k of ['name','remark','current'])head.append(el('span','',t(k)));section.append(head);
   for(const row of rows){
    const key='parameter:'+row.id;
    const trigger=interactive(el('button','catalog-row catalog-columns'),key,origin=>void openDetail(key,row,origin));
    trigger.type='button';trigger.append(named(row,'parameter'),el('span','catalog-muted',content(row.remark)||'—'),
     el('span','catalog-value',row.sensitive?t('hidden'):printable(row.currentValue)+(row.unit?' '+content(row.unit):'')));
    section.append(trigger);
    if(expanded.has(key)){const pane=el('div','catalog-detail');const item=details.get(key);pane.append(item?parameterFields(item):el('p','',t('loading')));section.append(pane);}
   }
   container.append(section);
  }
  return groups.size;
 }
 async function toolbar(action,origin){
  if(busy)return;
  try{
   if(action==='download'){
    const result=await call('parameter-export');if(disposed)return;
    const url=URL.createObjectURL(new Blob([JSON.stringify(result)],{type:'application/json'}));
    const a=el('a');a.href=url;a.download='cluster-parameters.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),0);
   }else if(action==='resetAll'){
    busy=true;indicator();
    const preview=await call('parameter-reset-preview');if(disposed)return;
    const body=el('div');body.append(fields([[t('count'),String(preview.count)],[t('skipped'),String(preview.skipped)]]));
    if(preview.count)dialogActions(body,[['cancel',()=>dialog.close()],['apply',()=>commit('parameter-reset-all',{revision:preview.revision})]]);
    modal('resetAll',null,body,origin);
   }else{
    const input=el('input');input.type='file';input.accept='.json,application/json';
    input.onchange=async()=>{
     const file=input.files?.[0];if(!file||disposed)return;
     busy=true;indicator();
     try{
      if(file.size>250000)throw Error('PARAMETER_FORMAT');
      let document;try{document=JSON.parse(await file.text());}catch{throw Error('PARAMETER_FORMAT');}
      const preview=await call('parameter-import-preview',{document});if(disposed)return;
      const body=el('div');body.append(fields([[t('count'),String(preview.count)]]));
      for(const issue of preview.issues)body.append(el('p','catalog-dialog-status',[(issue.index===undefined?issue.module:'#'+(issue.index+1)),t(issue.code)].filter(Boolean).join(' · ')));
      if(!preview.issues.length&&preview.count)dialogActions(body,[['cancel',()=>dialog.close()],['apply',()=>commit('parameter-import',{document,revision:preview.revision})]]);
      modal('upload',null,body,origin);
     }catch(err){if(!disposed)message=error(err);}
     finally{busy=false;if(!disposed)indicator();}
    };
    input.click();
   }
  }catch(err){if(!disposed)message=error(err);}
  finally{busy=false;if(!disposed)indicator();}
 }
 function render(rowKey){
  if(disposed)return;
  const previous=surface.contains(document.activeElement)?document.activeElement:null;
  const focus=rowKey??previous?.dataset.catalogFocus??previous?.dataset.catalogRow;
  const caret=focus==='search'&&previous?[previous.selectionStart,previous.selectionEnd]:null;
  const scroll=surface.querySelector('.catalog-list')?.scrollTop||0;
  const header=el('div','catalog-heading'),actions=el('div','catalog-actions');header.append(el('h1','',t(page)));
  if(!isProvider)for(const action of ['resetAll','download','upload']){const b=button(action,()=>void toolbar(action,b),{iconOnly:true});b.dataset.catalogFocus=action;actions.append(b);}
  header.append(actions);
  const filters=el('div','catalog-filters'),search=el('input');search.type='search';search.placeholder=t('search');search.setAttribute('aria-label',t('search'));search.dataset.catalogFocus='search';
  search.value=query;search.oninput=()=>{query=search.value;render();};filters.append(search);
  if(isProvider){
   const select=el('select');select.dataset.catalogFocus='filter';select.setAttribute('aria-label',t('status'));select.add(new Option(t('all'),''));
   for(const value of ['HEALTHY','DEGRADED','UNAVAILABLE','DISABLED','UNCONFIGURED','UNKNOWN'])select.add(new Option(t(value),value));
   select.value=filter;select.onchange=()=>{filter=select.value;render();};filters.append(select);
  }
  const reload=button('refresh',()=>void load());reload.dataset.catalogFocus='refresh';reload.disabled=busy;filters.append(reload);
  const list=el('div','catalog-list');list.tabIndex=0;list.setAttribute('aria-label',t(page));
  const matchesCount=isProvider?providerList(list):parameterList(list);
  if(!matchesCount&&data)list.append(el('p','catalog-empty',t('empty')));
  surface.replaceChildren(header,filters,list);list.scrollTop=scroll;const next=focus&&findFocus(focus);if(next){next.focus({preventScroll:true});if(caret)next.setSelectionRange(...caret);}indicator();
 }
 render();void load();
 return {render:()=>render(),dispose(){disposed=true;cancelPress();controller.abort();if(dialog.open)dialog.close();root.replaceChildren();}};
}

// Same catalog controls, theme and dialog shell; no second styling system.
const adminWords={
 title:['管理員系統','Admin system','Administration','管理者システム','Administración','प्रशासन'],
 privileges:['管理員特權','Admin privileges','Privilèges','管理者権限','Privilegios','विशेषाधिकार'],
 users:['用戶名單','Users','Utilisateurs','ユーザー','Usuarios','उपयोगकर्ता'],
 user:['用戶','User','Utilisateur','ユーザー','Usuario','उपयोगकर्ता'],
 member:['會員用戶','Member','Membre','会員','Miembro','सदस्य'],
 ordinary:['普通用戶','Regular user','Utilisateur standard','一般ユーザー','Usuario normal','सामान्य उपयोगकर्ता'],
 blacklist:['黑名單','Blacklisted','Bloqué','ブラックリスト','Bloqueado','अवरुद्ध'],
 visitor:['訪客','Visitor','Visiteur','ゲスト','Visitante','अतिथि'],
 daily:['每日額度','Daily quota','Quota journalier','日次枠','Cuota diaria','दैनिक कोटा'],
 bonus:['優惠額度','Bonus quota','Quota bonus','ボーナス枠','Cuota extra','बोनस कोटा'],
 leftDaily:['剩餘每日額度','Remaining daily','Quota journalier restant','日次残量','Cuota diaria restante','शेष दैनिक'],
 leftBonus:['剩餘優惠額度','Remaining bonus','Bonus restant','ボーナス残量','Extra restante','शेष बोनस'],
 resetQuota:['重置每日額度','Reset daily quota','Réinitialiser le quota','日次枠をリセット','Restablecer cuota','दैनिक कोटा रीसेट'],
 grant:['發放優惠額度','Adjust bonus quota','Ajuster le bonus','ボーナス枠を調整','Ajustar cuota extra','बोनस समायोजित करें'],
 rates:['費率表','Rate table','Tarifs','料金表','Tarifas','दर सूची'],
 target:['操作對象','Target','Cible','対象','Destino','लक्ष्य'],
 allUsers:['全部用戶','All users','Tous les utilisateurs','全ユーザー','Todos','सभी उपयोगकर्ता'],
 delta:['調整額度（正／負數）','Adjustment (+/−)','Ajustement (+/−)','調整量 (+/−)','Ajuste (+/−)','समायोजन (+/−)'],
 resetNote:['恢復每日默認額度；保留優惠額度及未結算預留。','Restore daily quota; keep bonuses and pending reservations.','Rétablir le quota; conserver les bonus et réservations.','日次枠のみ復元し予約とボーナスを維持。','Restaurar cuota; conservar bonos y reservas.','दैनिक कोटा बहाल करें; बोनस और आरक्षण रखें।'],
 grantNote:['優惠額度優先消耗；調整後不可為負。','Bonus is used first; balance cannot be negative.','Bonus prioritaire; solde non négatif.','ボーナス優先、負残高不可。','Extra primero; saldo no negativo.','बोनस पहले; शेष ऋणात्मक नहीं।'],
 settings:['用戶設定','User settings','Paramètres utilisateur','ユーザー設定','Ajustes','उपयोगकर्ता सेटिंग'],
 addRate:['新增模型費率','Add model rate','Ajouter un tarif','料金を追加','Añadir tarifa','दर जोड़ें'],
 editRate:['編輯模型費率','Edit model rate','Modifier le tarif','料金を編集','Editar tarifa','दर संपादित करें'],
 input:['輸入','Input','Entrée','入力','Entrada','इनपुट'],
 output:['輸出','Output','Sortie','出力','Salida','आउटपुट'],
 cache:['快取輸入','Cached input','Entrée en cache','キャッシュ入力','Entrada en caché','कैश इनपुट'],
 remove:['刪除費率','Delete rate','Supprimer','削除','Eliminar','हटाएँ'],
 importConfirm:['導入將取代目前費率表，舊版本會保留。','Import replaces the current table; older versions are retained.','L’import remplace les tarifs actuels.','現行料金表を置換し旧版を保持。','Se reemplaza la tabla actual; se conservan versiones.','आयात वर्तमान तालिका बदलेगा।'],
 unset:['未設定','Not set','Non défini','未設定','Sin definir','सेट नहीं'],
};
Object.assign(glyphs,{grant:'M3 8h18v4H3zM5 12v9h14v-9M12 8v13M12 8H8a3 3 0 1 1 3-3zm0 0h4a3 3 0 1 0-3-3z',resetQuota:glyphs.resetAll,addRate:'M12 5v14M5 12h14',editRate:'M4 20h4l12-12-4-4L4 16z',remove:'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13'});
function mountAdminSystem(root,{request,language}){
 const t=key=>(adminWords[key]||words[key]||[key,key])[language()]??key;
 const roleLabels={member:'member',user:'ordinary',blacklist:'blacklist',visitor:'visitor'};
 const labelRole=v=>t(roleLabels[v]||'ordinary');
 const surface=el('div','catalog-surface'),dialog=el('dialog','catalog-dialog'),status=el('p','catalog-status'),controller=new AbortController();
 root.replaceChildren(surface,status,dialog);status.setAttribute('role','status');
 const compact=observeCompact(root);
 let page='privileges',users=[],prices={revision:'0',currency:'USD',unit_tokens:1000000,rates:[]},query='',expanded=false,disposed=false,busy=false;
 const call=(op,body={})=>request('system-'+op,body,controller.signal);
 const button=(key,fn,small=false)=>{const b=el('button',small?'catalog-icon-button':'catalog-button',small?undefined:t(key));b.type='button';b.onclick=fn;if(small){b.append(icon(null,key));b.title=t(key);b.setAttribute('aria-label',t(key));}return b;};
 const select=(choices,value)=>{const s=el('select','system-pill');for(const [key,label] of choices)s.add(new Option(label,key));s.value=value;return s;};
 const roles=()=>Object.entries(roleLabels).map(([value,key])=>[value,t(key)]);
 const field=(key,input)=>{const l=el('label','catalog-editor');l.append(el('span','',t(key)),input);return l;};
 const input=(type,value)=>{const node=el('input');node.type=type;node.value=value??'';if(type==='number')node.step='1';return node;};
 const update=(msg='')=>{status.textContent=msg;status.hidden=!msg;};
 async function load(){
  if(busy||disposed)return;busy=true;const loadingPage=page;update(t('loading'));
  try{if(loadingPage==='users'){const res=await call('users');users=res.users;}else prices=await call('rates');update();}
  catch(e){if(!disposed)update(t('unavailable')+' · '+e.message);}
  finally{busy=false;if(!disposed){render();if(page!==loadingPage)void load();}}
 }
 function modal(title,content,apply,extra,onSuccess){
  const head=el('div','catalog-dialog-head'),body=el('div','catalog-dialog-body'),actions=el('div','catalog-dialog-actions'),error=el('p','catalog-dialog-status');
  const cancel=button('cancel',()=>dialog.close()),close=button('close',()=>dialog.close(),true),confirm=button('apply',async()=>{
   if(confirm.disabled)return;confirm.disabled=cancel.disabled=close.disabled=true;error.textContent='';
   try{await apply();if(!disposed){dialog.close();await load();if(!disposed)onSuccess?.();}}catch(e){error.textContent=t('unavailable')+' · '+e.message;confirm.disabled=cancel.disabled=close.disabled=false;}
  });
  head.append(el('h2','',title),close);actions.append(cancel,confirm);body.append(...content,error,actions);if(extra)body.append(extra);
  dialog.replaceChildren(head,body);if(!dialog.open)dialog.showModal();compact.refresh();
 }
 function operation(op,user){
  const target=select([['all',t('allUsers')],...roles()], 'all'),amount=input('number','1000');
  const info=user?el('p','',user.name+' · '+user.id):field('target',target);
  const aid=crypto.randomUUID();
  const body=[info,op==='adjust'?field('delta',amount):el('p','catalog-muted',t('resetNote'))];
  if(op==='adjust')body.push(el('p','catalog-muted',t('grantNote')));
  modal(t(op==='adjust'?'grant':'resetQuota'),body,async()=>{
   if(op==='adjust'&&(!amount.value||!Number.isSafeInteger(Number(amount.value))||Number(amount.value)===0))throw Error('ADMIN_INVALID');
   await call(op,{actionId:aid,target:user?.id??target.value,...(op==='adjust'?{delta:Number(amount.value)}:{})});
  },null,user?()=>{const updated=users.find(u=>u.id===user.id);if(updated)userDialog(updated);}:undefined);
 }
 function quantity(value){const strong=el('strong','system-number',Number(value).toLocaleString());strong.dataset.compactNumber=String(value);strong.title=String(value);return strong;}
 function userDialog(user){
  const heading=el('div','system-user-heading');heading.append(el('strong','',user.name),button('resetQuota',()=>operation('reset',user),true),button('grant',()=>operation('adjust',user),true));
  const role=select(roles(),user.role),id=el('small','catalog-muted',user.id),identity=field('role',role);identity.classList.add('system-identity');
  const metric=(key,v)=>{const row=el('div','system-quota-line');row.append(el('span','catalog-muted',t(key)),quantity(v));return row;};
  const aid=crypto.randomUUID();modal(t('settings'),[heading,id,identity,metric('leftDaily',user.remaining),metric('leftBonus',user.bonus)],()=>call('role',{actionId:aid,target:user.id,role:role.value}));
 }
 async function saveRates(rates,aid=crypto.randomUUID()){await call('rates-write',{actionId:aid,revision:prices.revision,document:{currency:'USD',unit_tokens:1000000,rates}});}
 function editRate(index){
  const current=prices.rates[index]||{},model=input('text',current.model),a=input('number',current.input),b=input('number',current.output),c=input('number',current.cached_input),cw=input('number',current.cache_write);
  for(const x of [a,b,c,cw]){x.min='0';x.step='any';}
  c.placeholder=t('unset');cw.placeholder=t('unset');
  const pair=el('div','system-rate-pair');pair.append(field('input',a),field('output',b));
  const cpair=el('div','system-rate-pair');cpair.append(field('cache',c),field('Cache write',cw));
  const aid=crypto.randomUUID();
  const remove=index<0?null:button('remove',()=>modal(t('remove'),[el('p','',current.model)],()=>saveRates(prices.rates.filter((_,i)=>i!==index))));
  modal(t(index<0?'addRate':'editRate'),[field('Model ID',model),el('small','catalog-muted','USD / million tokens'),pair,cpair],async()=>{
   const rates=prices.rates.slice();
   const row={...current,model:model.value.trim(),input:a.value,output:b.value,cached_input:c.value||null,...(cw.value?{cache_write:cw.value}:current.cache_write!==undefined?{cache_write:null}:{})};
   if(index<0)rates.push(row);else rates[index]=row;await saveRates(rates,aid);
  },remove);
 }
 function exportRates(){
  const url=URL.createObjectURL(new Blob([JSON.stringify(prices,null,2)],{type:'application/json'})),a=el('a');a.href=url;a.download='cluster-model-rates.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
 function importRates(){
  const file=input('file','');file.accept='.json,application/json';file.onchange=async()=>{
   try{if(!file.files[0]||file.files[0].size>262144)throw Error('ADMIN_RATE_FORMAT');const doc=JSON.parse(await file.files[0].text()),aid=crypto.randomUUID();modal(t('upload'),[el('p','',t('importConfirm'))],()=>call('rates-write',{actionId:aid,revision:prices.revision,document:doc}));}catch(e){update(t('unavailable')+' · '+e.message);}
  };file.click();
 }
 function render(){
  const header=el('div','catalog-heading'),seg=el('div','system-tabs');header.append(el('h1','',t('title')),seg);
  for(const p of ['privileges','users']){const b=button(p,()=>{page=p;query='';render();void load();});b.setAttribute('aria-pressed',String(page===p));seg.append(b);}
  const filters=el('div','catalog-filters'),search=input('search',query);search.placeholder=t('search');search.oninput=()=>{query=search.value;renderList();};filters.append(search,button('refresh',()=>void load()));
  const list=el('div','catalog-list');surface.replaceChildren(header,filters,list);
  function renderList(){
   list.replaceChildren();const matches=x=>String(x).toLowerCase().includes(query.toLowerCase());
   if(page==='users'){
    const section=el('section','catalog-card'),head=el('div','system-user-row catalog-muted');for(const key of ['user','role','daily','bonus'])head.append(el('span','',t(key)));section.append(head);
    for(const u of users.filter(u=>matches([u.id,u.name,labelRole(u.role)].join(' ')))){
     const row=el('button','catalog-row system-user-row');row.type='button';row.onclick=()=>userDialog(u);
     const name=el('span','system-user-name');name.append(el('strong','',u.name),el('small','catalog-muted',u.id));name.title=u.name+' · '+u.id;
     row.append(name,el('span','',labelRole(u.role)),quantity(u.remaining),quantity(u.bonus));section.append(row);
    }list.append(section);
   }else{
    const section=el('section','catalog-card');
    for(const [key,op] of [['resetQuota','reset'],['grant','adjust']]){
     if(!matches(t(key)))continue;const row=el('button','catalog-row system-action');row.append(icon(null,key),el('span','',t(key)),el('span','','›'));row.onclick=()=>operation(op);section.append(row);
    }
    if(matches(t('rates'))||prices.rates.some(r=>matches([r.model,r.provider].join(' ')))){
     const row=el('button','catalog-row system-action');row.append(icon(null,'parameter'),el('span','',t('rates')),el('span','',expanded?'⌃':'⌄'));row.setAttribute('aria-expanded',String(expanded));row.onclick=()=>{expanded=!expanded;renderList();};section.append(row);
     if(expanded){
      const detail=el('div','catalog-detail'),tools=el('div','system-rate-tools'),unit=el('small','catalog-muted','USD / million tokens'+(prices.seedVersion?' · '+prices.seedVersion:''));
      tools.append(unit,button('addRate',()=>editRate(-1),true),button('download',exportRates,true),button('upload',importRates,true));detail.append(tools);
      for(const [i,r] of prices.rates.entries()){
       if(query&&!matches([r.model,r.provider].join(' '))&&!matches(t('rates')))continue;
       const record=el('button','catalog-row system-rate-record'),h=el('div','system-rate-tools'),name=el('strong','',r.model);name.title=r.model;
       h.append(name);
       if(r.provider)h.append(el('small','catalog-muted',r.provider));
       if(r.long_context)h.append(el('small','catalog-muted','>'+(r.long_context.threshold_tokens/1000)+'k'));
       if(r.source)h.append(el('small','catalog-muted',r.source.startsWith('http')?'official':r.source));
       h.append(icon(null,'editRate'));
       const values=el('div','catalog-metrics');for(const [key,val] of [['input',r.input],['output',r.output],['cache',r.cached_input]]){const item=el('span');item.append(el('small','catalog-muted',t(key)),el('strong','',val??'—'));values.append(item);}
       if(r.cache_write!=null){const item=el('span');item.append(el('small','catalog-muted','CW'),el('strong','',r.cache_write));values.append(item);}
       record.append(h,values);record.onclick=()=>editRate(i);detail.append(record);
      }if(!prices.rates.length)detail.append(el('p','catalog-muted',t('empty')));section.append(detail);
     }
    }list.append(section);
   }compact.refresh();
  }renderList();
 }
 render();void load();
 return {render,dispose(){disposed=true;controller.abort();compact.dispose();dialog.close();root.replaceChildren();}};
}
