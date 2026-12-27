import {OPERATIONS,encodeHex,encodePolicy} from './index.mjs';
const words={
 mountTitle:['掛載本地路徑','Mount local path','Monter un chemin local','ローカルパスをマウント','Montar ruta local','स्थानीय पथ माउंट'],
 mount:['掛載','Mount','Monter','マウント','Montar','माउंट'],
 pick:['點擊掛載或拖放文件／資料夾','Mount or drop a file or folder','Monter ou déposer un fichier ou dossier','ファイル・フォルダーをドロップ','Montar o soltar archivo o carpeta','फ़ाइल या फ़ोल्डर छोड़ें'],
 file:['文件','File','Fichier','ファイル','Archivo','फ़ाइल'],folder:['資料夾','Folder','Dossier','フォルダー','Carpeta','फ़ोल्डर'],
 choose:['選擇本機資源','Choose local resource','Choisir une ressource','リソースを選択','Elegir recurso','स्थानीय संसाधन चुनें'],
 list:['權限清單','Permission list','Autorisations','権限一覧','Permisos','अनुमतियाँ'],
 refresh:['重新整理','Refresh','Actualiser','更新','Actualizar','रीफ़्रेश'],
 search:['搜尋','Search','Rechercher','検索','Buscar','खोज'],
 all:['恢復全部授權','Restore all access','Rétablir les accès','一括アクセス復元','Restaurar accesos','सभी पहुँच बहाल करें'],
 unify:['統一權限設定','Set all permissions','Droits uniformes','一括権限設定','Unificar permisos','सभी अनुमतियाँ सेट करें'],
 allMounted:['當前掛載的全部','All current mounts','Tous les montages actuels','現在の全マウント','Todos los montajes actuales','सभी वर्तमान माउंट'],
 remembered:['已記憶','Remembered','Mémorisés','記憶済み','Recordados','याद किए गए'],
 pending:['待恢復','Pending','En attente','保留中','Pendientes','लंबित'],
 recover:['恢復','Recover','Rétablir','復元','Recuperar','बहाल करें'],lost:['失效','Lost','Perdu','失効','Perdido','खो गया'],
 running:['正在恢復授權','Restoring access','Restauration','アクセス復元中','Restaurando','पहुँच बहाल हो रही है'],
 done:['完成','Done','Terminé','完了','Listo','पूर्ण'],
 success:['成功','Restored','Rétabli','成功','Restaurado','सफल'],failed:['失敗','Failed','Échec','失敗','Fallido','विफल'],
 remount:['無法恢復此路徑的存取授權，請重新掛載文件或資料夾。','Access could not be restored. Please mount the file or folder again.','Impossible de rétablir l’accès. Remontez le fichier ou le dossier.','アクセスを復元できません。再マウントしてください。','No se pudo restaurar el acceso. Vuelva a montar el archivo o carpeta.','पहुँच बहाल नहीं हो सकी। फिर से माउंट करें।'],
 edit:['編輯權限','Edit permissions','Modifier les droits','権限編集','Editar permisos','अनुमति संपादित करें'],
 cascade:['存儲並沿用到子文件','Save and apply to descendants','Enregistrer et appliquer aux descendants','保存して子項目に適用','Guardar y aplicar a descendientes','सहेजें और उपफ़ाइलों पर लागू करें'],
 expand:['展開資料夾','Expand folder','Ouvrir le dossier','フォルダーを展開','Expandir carpeta','फ़ोल्डर खोलें'],
 collapse:['收合資料夾','Collapse folder','Replier le dossier','フォルダーを閉じる','Contraer carpeta','फ़ोल्डर बंद करें'],
 save:['存儲','Save','Enregistrer','保存','Guardar','सहेजें'],
 read:['讀取','Read','Lire','読取','Leer','पढ़ें'],write:['寫入','Write','Écrire','書込','Escribir','लिखें'],execute:['執行','Execute','Exécuter','実行','Ejecutar','चलाएँ'],delete:['刪除','Delete','Supprimer','削除','Eliminar','हटाएँ'],
 deny:['拒絕','Deny','Refuser','拒否','Denegar','अस्वीकार'],ask:['詢問','Ask','Demander','確認','Preguntar','पूछें'],auto:['自動','Auto','Auto','自動','Auto','स्वतः'],
 remove:['解除掛載','Unmount','Démonter','マウント解除','Desmontar','माउंट हटाएँ'],
 close:['關閉','Close','Fermer','閉じる','Cerrar','बंद करें'],
 empty:['尚未掛載','No mounts','Aucun montage','未マウント','Sin montajes','कोई माउंट नहीं'],
 unsupported:['此瀏覽器無法使用本機掛載。','Local mounting is unavailable in this browser.','Montage local indisponible.','ローカルマウント非対応。','Montaje local no disponible.','स्थानीय माउंट उपलब्ध नहीं है।'],
 error:['操作失敗，請重試。','Operation failed. Try again.','Échec. Réessayez.','失敗しました。再試行してください。','Error. Inténtalo de nuevo.','कार्रवाई विफल। पुनः प्रयास करें।']
};
function resourceIcon(kind){
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
 for(const [k,v] of Object.entries({viewBox:'0 0 24 24',class:'pp-resource-icon','aria-hidden':'true',fill:'none',stroke:'currentColor','stroke-width':'1.5','stroke-linecap':'round','stroke-linejoin':'round'}))svg.setAttribute(k,v);
 const paths=kind==='folder'?['M3 7V5a1.5 1.5 0 0 1 1.5-1.5H9l2.5 3H20a1 1 0 0 1 1 1V19H3Z','M3 9h18']:kind==='open'?['M3 18V5a1.5 1.5 0 0 1 1.5-1.5H9l2.5 3H19v3','M3 19l3-9h16l-3 9Z']:['M6 2.5h8l5 5V21H6a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1Z','M14 2.5V8h5','M8.5 12h7M8.5 16h5'];
 paths.forEach((d,i)=>{const p=document.createElementNS('http://www.w3.org/2000/svg','path');p.setAttribute('d',d);if(i===0||kind==='open'&&i===1){p.setAttribute('fill','currentColor');p.setAttribute('fill-opacity','.09');}svg.append(p);});return svg;
}
const modes=['-','Q','A'];
const modeIcons=[
 ['M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Z','M8 10V7a4 4 0 0 1 8 0v3','M12 14v3'],
 ['M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z','M9 8a3 3 0 1 1 4.6 2.6c-1 .6-1.6 1.2-1.6 2.4M12 17h.01'],
 ['M13 2 4.5 13H11l-1 9 9.5-12H13l1-8Z'],
];
// Shared RWXD editor renderer used by mounted files and note resources.
function policyIcon(paths){
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.setAttribute('width','20');svg.setAttribute('height','20');svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.7');
 for(const d of paths){const p=document.createElementNS(svg.namespaceURI,'path');p.setAttribute('d',d);svg.append(p)}return svg
}
function policyCards(cards,draft,t,draw){
 cards.replaceChildren();
 OPERATIONS.forEach((op,i)=>{
  const m=modes.indexOf(draft[op]),key=['read','write','execute','delete'][i],desc=t(key)+' · '+t(['deny','ask','auto'][m]);
  const b=document.createElement('button'),code=document.createElement('strong'),caption=document.createElement('span');
  b.type='button';b.dataset.mode=m;b.setAttribute('aria-label',desc);code.textContent=op+draft[op];caption.className='pp-mode-caption';caption.textContent=desc;
  b.onclick=()=>{draft[op]=modes[(m+1)%3];draw();cards.children[i]?.focus()};b.append(policyIcon(modeIcons[m]),code,caption);cards.append(b)
 });
}
export function permissionSlidersIcon(){return policyIcon(['M4 6h16M4 12h16M4 18h16','M8 3v6M16 9v6M10 15v6'])}
export async function showPermissionEditor({title,policy,language=0,save,guard,confirmCount=null}){
 const t=k=>words[k]?.[language]||words[k]?.[1]||k,draft={...policy};
 const d=document.createElement('dialog');d.className='permission-panel pp-note-editor';d.style.width='min(92vw,460px)';
 const header=document.createElement('div');header.className='pp-note-header';
 const h=document.createElement('b');h.className='pp-note-heading';h.textContent=t('edit');h.title=t('edit');
 const resource=document.createElement('div');resource.className='pp-note-resource';
 const name=document.createElement('span');name.className='pp-note-name';name.textContent=title;name.title=title;resource.append(name);
 if(confirmCount!==null){const count=document.createElement('span');count.className='pp-note-count';count.textContent='('+confirmCount+')';resource.append(count)}
 const hex=document.createElement('div');hex.className='pp-hex';
 const close=document.createElement('button');close.type='button';close.className='pp-note-close';close.setAttribute('aria-label',t('close'));close.title=t('close');close.append(policyIcon(['M6 6l12 12M18 6L6 18']));header.append(h,resource,hex,close);
 const cards=document.createElement('div');cards.className='pp-cards';const status=document.createElement('p');status.className='pp-note-status';status.setAttribute('role','status');
 d.setAttribute('aria-label',t('edit')+' · '+title+(confirmCount===null?'':' ('+confirmCount+')'));
 const button=document.createElement('button');button.textContent=t('save');const bar=document.createElement('div');bar.className='pp-save';bar.append(button);d.append(header,cards,status,bar);document.body.append(d);
 const css=document.createElement('link');css.rel='stylesheet';css.href='/assets/permission-registry/panel.css';d.prepend(css);
 let busy=false;function draw(){hex.textContent=encodeHex(draft);policyCards(cards,draft,t,draw)}draw();
 return new Promise(resolve=>{
  let finished=false;const finish=value=>{if(finished)return;finished=true;if(d.open)d.close();d.remove();resolve(value)};
  d.addEventListener('close',()=>finish(false));d.addEventListener('cancel',e=>{if(busy)e.preventDefault()});close.onclick=()=>{if(!busy)finish(false)};
  button.onclick=async()=>{if(busy)return;busy=true;button.disabled=close.disabled=true;for(const c of cards.children)c.disabled=true;
   try{await save({...draft});finish(true)}catch{status.textContent=t('error');busy=false;button.disabled=close.disabled=false;draw()}};
  if(guard)guard.open(d);else d.showModal()
 });
}
export async function mountPermissionPanel(host,{registry,mounts,language=0,picker=globalThis,viewKey=null,audit=()=>{},openFile=null,canOpenFile=null}){
 let lang=language,active=true,busy=false,editing=null,draft=null,progress=null,rows=[],autoProgress=null;const autoAttempted=new Set();const expanded=new Set(),descendants=new Map(),nodes=new Map();
 let saved={};try{if(viewKey)saved=JSON.parse(localStorage.getItem(viewKey)||'{}')||{};}catch{}
 for(const id of (Array.isArray(saved.expanded)?saved.expanded:[]).slice(0,256))if(typeof id==='string')expanded.add(id);
 // Cached list contains metadata only, never handles, content or granted state.
 if(Array.isArray(saved.cache))for(const pair of saved.cache.slice(0,256)){
   if(!Array.isArray(pair)||typeof pair[0]!=='string'||!Array.isArray(pair[1]))continue;
   descendants.set(pair[0],pair[1].filter(r=>r&&typeof r.id==='string'&&typeof r.name==='string'&&['file','directory'].includes(r.kind)).slice(0,1000));
 }
 let resumePending=false,resumeTimer=null,wasHidden=false,foregroundEpoch=0;
 let ready=false,restoring=false,scrollY=Number(saved.scroll)||0,anchor=saved.anchor;

 const root=document.createElement('div');root.className='permission-panel';host.append(root);
 root.innerHTML='<section data-role="mountArea"><div class="pp-line pp-mount-head"><h2 data-word="mountTitle"></h2><button type="button" data-role="mount"><span data-word="mount"></span></button></div><div class="pp-line pp-toolbar"><small data-role="summary"></small><div class="pp-batch"><button data-role="unify"><span data-word="unify"></span></button><button data-role="all"><span data-word="all"></span></button></div></div><div data-role="autoProgress" hidden><progress data-role="autoBar" max="1" value="0"></progress><small data-role="autoResult" aria-live="polite"></small></div><p data-role="status" aria-live="polite"></p></section><section><div class="pp-line pp-searchline"><input data-role="search" type="search"><button data-role="refresh"><span data-word="refresh"></span></button></div><div data-role="rows"></div></section><dialog data-role="picker"><div class="pp-line"><b data-word="choose"></b><button class="pp-close" data-close="picker">×</button></div><div class="pp-choices"><button data-role="file"><span data-word="file"></span></button><button data-role="folder"><span data-word="folder"></span></button></div></dialog><dialog data-role="recover"><div class="pp-line"><b data-word="all"></b><button class="pp-close" data-close="recover">×</button></div><strong data-role="count"></strong><progress data-role="progress" max="1" value="0"></progress><p data-role="results" aria-live="polite"></p><button data-role="done" data-word="done"></button></dialog><dialog data-role="lost"><div class="pp-line"><b data-word="lost"></b><button class="pp-close" data-close="lost">×</button></div><p data-word="remount"></p></dialog><dialog data-role="editor"><div class="pp-line"><b data-word="edit"></b><button class="pp-close" data-close="editor">×</button></div><div class="pp-line"><span data-role="name"></span><button data-role="cycle"></button></div><div class="pp-hex" data-role="hex"></div><div class="pp-cards" data-role="cards"></div><div class="pp-save"><button data-role="cascade" data-word="cascade"></button><button data-role="save" data-word="save"></button></div></dialog>';
 const $=id=>root.querySelector('[data-role="'+id+'"]');
 const t=k=>words[k]?.[lang]||words[k]?.[1]||k;
 const btn=(label,click)=>{const b=document.createElement('button');b.textContent=label;b.onclick=click;return b;};
 function actionIcon(paths){
   const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
   svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
   for(const d of paths){const p=document.createElementNS(svg.namespaceURI,'path');p.setAttribute('d',d);svg.append(p);}return svg;
 }
 $('mount').prepend(actionIcon(['M12 5v14M5 12h14']));
 $('unify').prepend(actionIcon(['M4 6h16M4 12h16M4 18h16','M8 3v6M16 9v6M10 15v6']));
 $('refresh').prepend(actionIcon(['M3 11a9 9 0 1 1 3 8M3 4v7h7']));
 $('all').prepend(actionIcon(['M3 11a9 9 0 1 1 3 8M3 4v7h7']));
 $('file').prepend(resourceIcon('file'));$('folder').prepend(resourceIcon('folder'));
 $('search').value=typeof saved.query==='string'?saved.query:'';
 function visible(){return active&&root.isConnected&&root.getClientRects().length>0;}
 function foreground(){return visible()&&document.visibilityState!=='hidden';}
 function capture(){
   if(!ready||restoring||!visible())return;
   scrollY=window.scrollY;
   const top=[...$('rows').children].map(el=>nodes.get(el.dataset.resourceId)).find(n=>n&&n.row.getBoundingClientRect().bottom>0);
   anchor=top?{id:top.data.id,offset:top.row.getBoundingClientRect().top}:null;
 }
 function saveView(capturePosition=false){
   if(!viewKey||!ready)return;
   if(capturePosition)capture();
   const cache=[];let count=0;
   for(const [id,kids] of descendants){
     if(cache.length>=256||count>=1000)break;
     const clipped=kids.slice(0,1000-count).map(({id,name,kind,rootId})=>({id,name,kind,rootId}));
     cache.push([id,clipped]);count+=clipped.length;
   }
   try{localStorage.setItem(viewKey,JSON.stringify({expanded:[...expanded].slice(0,256),query:$('search').value,scroll:scrollY,anchor,cache}));}catch{}
 }
 function restorePosition(){
   if(!visible())return;restoring=true;
   requestAnimationFrame(()=>{if(!visible()){restoring=false;return;}const n=anchor&&nodes.get(anchor.id);const target=n?.row.isConnected?window.scrollY+n.row.getBoundingClientRect().top-anchor.offset:scrollY;window.scrollTo(0,Math.max(0,target||0));requestAnimationFrame(()=>{restoring=false;capture();saveView();});});
 }
 let scrollTimer;const scroll=()=>{if(!restoring&&visible()){capture();clearTimeout(scrollTimer);scrollTimer=setTimeout(()=>saveView(),150);}};
 window.addEventListener('scroll',scroll,{passive:true});
 const status=k=>{$('status').textContent=k?t(k):'';};
 function localize(){
   root.querySelectorAll('[data-word]').forEach(e=>e.textContent=t(e.dataset.word));
   root.querySelectorAll('[data-close]').forEach(e=>e.setAttribute('aria-label',t('close')));
   $('mount').title=t('pick');$('search').placeholder=t('search');$('search').setAttribute('aria-label',t('search'));$('autoBar').setAttribute('aria-label',t('running'));$('progress').setAttribute('aria-label',t('running'));
   draw();if(editing)drawEdit();if(progress)drawProgress();if(autoProgress)drawAutoProgress();
 }
 function draw(){
   $('summary').textContent=t('remembered')+' '+rows.length+' · '+t('pending')+' '+rows.filter(r=>r.state!=='granted').length;
   $('all').disabled=!rows.some(r=>r.state!=='granted')||busy;$('unify').disabled=!rows.length||busy||typeof registry.setAll!=='function';$('mount').disabled=busy;
   const q=$('search').value.toLowerCase(),list=$('rows'),ordered=[];
   const matches=x=>x.name.toLowerCase().includes(q)||(descendants.get(x.id)||[]).some(matches);
   function renderRow(r,depth){
     if(q&&!matches(r))return;
     let n=nodes.get(r.id);
     if(!n){
       const row=document.createElement('div');row.className='pp-row';row.dataset.resourceId=r.id;
       const toggle=btn('',()=>run(async()=>{
         const item=n.data;
         if(expanded.has(item.id)){expanded.delete(item.id);draw();saveView(true);return;}
         expanded.add(item.id);
         if(item.state==='granted'){
           try{descendants.set(item.id,await loadChildren(item.id));}
           catch{await mounts.refresh({shouldContinue:foreground});await reload();return;}
         }
         draw();saveView(true);
       }));toggle.className='pp-toggle';
       const label=document.createElement('span');label.className='pp-resource-label';
       const glyph=resourceIcon('file'),name=document.createElement('span');name.className='pp-resource-name';label.append(glyph,name);
       const tab=btn('',()=>{const item=n.data;return item.state==='granted'?openEditor(item):recover([item.rootId||item.id],item.state==='lost');});tab.className='pp-permission-tab';
       const remove=btn('×',()=>run(async()=>{await mounts.remove(n.data.id);forgetBranch(n.data.id);await reload();},'MOUNT_REMOVED'));remove.className='pp-remove';
       row.append(toggle,label,tab,remove);n={row,toggle,label,name,glyph,tab,remove,iconKind:null,data:r};nodes.set(r.id,n);
     }
     n.data=r;n.row.style.paddingInlineStart=Math.min(depth,8)*12+'px';
     const open=expanded.has(r.id),folder=r.kind==='directory',kind=folder?(open?'open':'folder'):'file';
     if(n.iconKind!==kind){const icon=resourceIcon(kind);n.glyph.replaceWith(icon);n.glyph=icon;n.iconKind=kind;}
     n.toggle.style.visibility=folder&&typeof mounts.children==='function'?'visible':'hidden';
     n.toggle.textContent=open?'⌄':'›';n.toggle.disabled=busy;n.toggle.setAttribute('aria-expanded',String(open));n.toggle.setAttribute('aria-label',t(open?'collapse':'expand')+' '+r.name);
     n.name.textContent=r.name;n.name.title=r.name;
     const openable=typeof openFile==='function'&&r.kind==='file'&&r.state==='granted'&&(!canOpenFile||canOpenFile(r));
     if(openable){
      n.label.setAttribute('role','button');n.label.tabIndex=0;n.label.style.cursor='pointer';
      n.label.onclick=()=>{if(!busy)void run(()=>openFile(n.data));};
      n.label.onkeydown=e=>{if(!busy&&(e.key==='Enter'||e.key===' ')){e.preventDefault();void run(()=>openFile(n.data));}};
     }else if(n.label.hasAttribute('role')){
      n.label.removeAttribute('role');n.label.removeAttribute('tabindex');n.label.style.cursor='';
      n.label.onclick=null;n.label.onkeydown=null;
     }
     const code=r.state==='granted'&&r.policy?encodeHex(r.policy):t(r.state==='granted'?'recover':r.state);
     n.tab.title=r.state==='granted'&&r.policy?encodePolicy(r.policy):code;n.tab.setAttribute('aria-label',code);
     if(n.tab.textContent!==code)n.tab.textContent=code;n.tab.disabled=busy;n.tab.dataset.state=r.state;
     n.remove.style.visibility=depth?'hidden':'visible';n.remove.disabled=busy;n.remove.setAttribute('aria-label',t('remove')+' '+r.name);
     ordered.push(n.row);
     if(open)(descendants.get(r.id)||[]).forEach(x=>renderRow({...x,state:r.state==='granted'?(x.state||'recover'):r.state},depth+1));
   }
   rows.forEach(r=>renderRow(r,0));
   if(!ordered.length){const p=document.createElement('p');p.textContent=t('empty');ordered.push(p);}
   // Reconcile in place: status updates keep existing rows, focus and geometry.
   const keep=new Set(ordered);for(const el of [...list.children])if(!keep.has(el))el.remove();
   ordered.forEach((el,i)=>{if(list.children[i]!==el)list.insertBefore(el,list.children[i]||null);});
 }
 function forgetBranch(id){
   for(const c of descendants.get(id)||[])forgetBranch(c.id);
   descendants.delete(id);expanded.delete(id);nodes.get(id)?.row.remove();nodes.delete(id);
 }
 async function loadChildren(id){return Promise.all((await mounts.children(id)).map(async r=>({...r,policy:await registry.get(r.id)})));}
 async function reload(){
   const epoch=foregroundEpoch,current=()=>foreground()&&epoch===foregroundEpoch;
   const updated=await Promise.all((await mounts.list()).map(async r=>({...r,policy:await registry.get(r.id)})));
   if(!active)return;
   const rootIds=new Set(updated.map(r=>r.id));
   for(const id of new Set([...descendants.keys(),...expanded])){
     // Root ids are plain; descendant ids are derived from the owned mount.
     const root=id.startsWith('child:')?(()=>{try{return JSON.parse(id.slice(6))[0];}catch{return null;}})():id;
     if(!rootIds.has(root))forgetBranch(id);
   }
   let listingFailed=false;
   async function refreshBranch(r){
     if(!current()||!expanded.has(r.id)||r.state!=='granted')return;
     try{
       const kids=await loadChildren(r.id);
       if(!current())return;
       const ids=new Set(kids.map(c=>c.id));
       for(const old of descendants.get(r.id)||[])if(!ids.has(old.id))forgetBranch(old.id);
       descendants.set(r.id,kids);
       for(const child of kids)await refreshBranch(child);
     }catch{
       // A stale child, interrupted directory iterator or background transition
       // is not proof that the mounted root lost its native permission.
       listingFailed=true;
     }
   }
   for(const r of updated)await refreshBranch(r);
   if(listingFailed&&current()){
     const verified=await mounts.refresh({shouldContinue:current});
     const states=new Map((Array.isArray(verified)?verified:await mounts.list()).map(r=>[r.id,r.state]));
     for(const r of updated)if(states.has(r.id))r.state=states.get(r.id);
   }
   if(active&&epoch===foregroundEpoch){rows=updated;for(const id of autoAttempted)if(!rows.some(r=>r.id===id&&r.state==='recover'))autoAttempted.delete(id);draw();saveView();}
 }
 async function run(fn,event='PERMISSION_ACTION'){if(busy||!active)return;busy=true;status(null);draw();try{await fn();audit(event,'SUCCESS');}catch(e){audit(event,e.name==='AbortError'?'CANCELLED':'ERROR');if(e.name!=='AbortError'&&active)status('error');}finally{busy=false;if(active){draw();scheduleResume();}}}
 function drawProgress(){const p=progress;$('count').textContent=p.completed+' / '+p.total;$('progress').max=p.total||1;$('progress').value=p.completed;$('results').textContent=t(p.completed===p.total?'done':'running')+' · '+t('success')+' '+p.success+' · '+t('failed')+' '+p.failed;$('done').disabled=p.completed!==p.total;}
 async function recover(ids,retry){if(busy)return;await run(async()=>{
   progress={total:ids?.length??rows.length,completed:0,success:0,failed:0};drawProgress();if(!$('recover').open)$('recover').showModal();
   const result=await mounts.recover(ids,p=>{if(active){progress=p;drawProgress();}});
   await reload();
   if(active&&retry&&result.failed){$('recover').close();$('lost').showModal();}
 audit('MOUNT_RECOVERY',result.failed?'ERROR':'SUCCESS');
 },'MOUNT_RECOVERY_ATTEMPT');}
 function openEditor(r){editing=r;draft={...r.policy};$('cascade').hidden=r.kind!=='directory'||typeof registry.setCascade!=='function';drawEdit();$('editor').showModal();}
 async function openAll(){await run(async()=>{
   const ids=(await mounts.list()).map(r=>r.id);if(!active||!ids.length)return;
   const policy=await registry.minimum(ids);if(!active)return;
   editing={ids};draft={...policy};$('cascade').hidden=true;drawEdit();$('editor').showModal();
 });}
 $('unify').onclick=openAll;
 function drawEdit(){
   $('name').textContent=editing.ids?t('allMounted')+' ('+editing.ids.length+')':editing.name;
   $('hex').textContent=encodeHex(draft);
   const next=(Math.min(...OPERATIONS.map(op=>modes.indexOf(draft[op])))+1)%3;
   $('cycle').textContent=['DENY','QUERY','AUTO'][next];$('cycle').setAttribute('aria-label',t(['deny','ask','auto'][next]));
   $('cycle').onclick=()=>{OPERATIONS.forEach(op=>draft[op]=modes[next]);drawEdit();};
   policyCards($('cards'),draft,t,drawEdit);
 }
 async function save(cascade){await run(async()=>{if(editing.ids){
   const current=new Set((await mounts.list()).map(r=>r.id));
   if(editing.ids.length!==current.size||!editing.ids.every(id=>current.has(id)))throw new Error('MOUNTS_CHANGED');
   await registry.setAll(editing.ids,draft);
 }else if(cascade)await registry.setCascade(editing.id,draft);else await registry.set(editing.id,draft);$('editor').close();editing=null;await reload();},'PERMISSION_POLICY_UPDATED');}
 $('save').onclick=()=>save(false);$('cascade').onclick=()=>save(true);
 $('refresh').onclick=()=>{expanded.clear();$('search').value='';draw();saveView(true);};
 $('search').oninput=()=>{draw();saveView(true);};$('all').onclick=()=>recover(rows.filter(r=>r.state!=='granted').map(r=>r.id),false);
 $('done').onclick=()=>$('recover').close();
 $('editor').addEventListener('close',()=>{editing=null;draft=null;});
 root.querySelectorAll('[data-close]').forEach(e=>e.onclick=()=>$(e.dataset.close).close());
 $('mount').onclick=()=>{
   if(typeof picker.showOpenFilePicker!=='function'&&typeof picker.showDirectoryPicker!=='function'){status('unsupported');return;}
   $('file').disabled=typeof picker.showOpenFilePicker!=='function';$('folder').disabled=typeof picker.showDirectoryPicker!=='function';
   $('picker').showModal();
 };
 async function choose(kind){$('picker').close();await run(async()=>{const h=kind==='file'?(await picker.showOpenFilePicker({multiple:false}))[0]:await picker.showDirectoryPicker({mode:'readwrite'});if(h){await mounts.mount(h);await reload();}},'MOUNT_ADDED');}
 $('file').onclick=()=>choose('file');$('folder').onclick=()=>choose('folder');
 $('mountArea').ondragover=e=>e.preventDefault();
 $('mountArea').ondrop=e=>{e.preventDefault();if(busy)return;const pending=[...e.dataTransfer.items].filter(i=>i.kind==='file'&&typeof i.getAsFileSystemHandle==='function').map(i=>i.getAsFileSystemHandle());if(!pending.length){status('unsupported');return;}run(async()=>{for(const h of await Promise.all(pending))if(h)await mounts.mount(h);await reload();},'MOUNT_ADDED');};
 function drawAutoProgress(){
   const p=autoProgress;$('autoBar').max=p.total||1;$('autoBar').value=p.completed;
   $('autoResult').textContent=t('running')+' · '+p.completed+' / '+p.total;
 }
 async function refreshAndRecover(){
   if(!foreground())return;
   const epoch=foregroundEpoch,current=()=>foreground()&&epoch===foregroundEpoch;
   const refreshed=await mounts.refresh({shouldContinue:current});if(!current())return;
   const records=Array.isArray(refreshed)?refreshed:await mounts.list();
   for(const id of autoAttempted)if(!records.some(r=>r.id===id&&r.state==='recover'))autoAttempted.delete(id);
   const ids=records.filter(r=>r.state==='recover'&&!autoAttempted.has(r.id)).map(r=>r.id);
   if(ids.length&&current()&&!root.querySelector('dialog[open]')){
     autoProgress={total:ids.length,completed:0};$('autoProgress').hidden=false;drawAutoProgress();
     ids.forEach(id=>autoAttempted.add(id));
     try{
       await mounts.recover(ids,p=>{if(active){autoProgress=p;drawAutoProgress();}},{automatic:true,shouldContinue:current});
     }finally{autoProgress=null;$('autoProgress').hidden=true;}
   }
   if(current())await reload();
 }
 function scheduleResume(){
   if(!resumePending||busy||resumeTimer!==null||!foreground()||root.querySelector('dialog[open]'))return;
   resumeTimer=setTimeout(()=>{resumeTimer=null;if(!foreground()||busy||root.querySelector('dialog[open]'))return;resumePending=false;run(refreshAndRecover);},0);
 }
 function resume(newVisit=false){if(!foreground())return;if(newVisit===true)autoAttempted.clear();resumePending=true;scheduleResume();}
 const onFocus=()=>resume();
 const onVisibility=()=>{
   if(document.visibilityState==='hidden'){foregroundEpoch++;wasHidden=true;saveView(true);return;}
   // An actual background/foreground transition permits a new recovery attempt,
   // but focus events caused by a native prompt do not restart the same batch.
   const returned=wasHidden;wasHidden=false;resume(returned&&!busy);
 };
 window.addEventListener('focus',onFocus);document.addEventListener('visibilitychange',onVisibility);
 root.querySelectorAll('dialog').forEach(d=>d.addEventListener('close',scheduleResume));
 localize();await run(refreshAndRecover);
 ready=true;restorePosition();saveView();
 return Object.freeze({setLanguage(i){lang=i;localize();},savePosition(){foregroundEpoch++;saveView(true);},restorePosition(){restorePosition();resume(true);},dispose(){saveView(true);clearTimeout(scrollTimer);clearTimeout(resumeTimer);active=false;window.removeEventListener('scroll',scroll);window.removeEventListener('focus',onFocus);document.removeEventListener('visibilitychange',onVisibility);root.remove();}});
}

