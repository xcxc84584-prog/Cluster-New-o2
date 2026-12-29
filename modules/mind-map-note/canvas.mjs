import {prepareOwnedAttachment,createGraphStore,GRAPH_POLICY as P} from './graph.mjs';
import {attachmentBadge,attachmentMetadata,attachmentGroupContent} from '../chat/attachment-cards.mjs';
import {STORAGE_POLICY,INTERACTION_POLICY} from '../core/ai-main-core.mjs';
import {backupText} from './backup-ui.mjs';
const labels={
 child:['建立子節點','Create child node','Créer un nœud enfant','子ノード作成','Crear nodo hijo','चाइल्ड नोड बनाएँ'],
 childChat:['聊天節點','Chat node','Nœud de discussion','チャットノード','Nodo de chat','चैट नोड'],
 childAttachment:['附件節點','Attachment node','Nœud de pièce jointe','添付ノード','Nodo de adjunto','अटैचमेंट नोड'],
 back:['返回','Back','Retour','戻る','Volver','वापस'],
 grid:['背景格點','Background grid','Grille de fond','背景グリッド','Cuadrícula de fondo','पृष्ठभूमि ग्रिड'],
 chat:['聊天室','Chat','Discussion','チャット','Chat','चैट'],
 attachment:['附件','Attachment','Pièce jointe','添付','Adjunto','अटैचमेंट'],
 manage:['節點管理','Node management','Gestion des nœuds','ノード管理','Gestionar nodos','नोड प्रबंधन'],
 resetZoom:['縮放還原','Reset zoom','Réinitialiser le zoom','ズームをリセット','Restablecer zoom','ज़ूम रीसेट करें'],
 cancel:['取消','Cancel','Annuler','キャンセル','Cancelar','रद्द करें'],
 save:['儲存','Save','Enregistrer','保存','Guardar','सहेजें'],
 multi:['多選','Multi-select','Sélection multiple','複数選択','Selección múltiple','बहु चयन'],
 clear:['取消選取','Clear selection','Désélectionner','選択解除','Deseleccionar','चयन हटाएँ'],
 upload:['上傳文件','Upload file','Importer un fichier','ファイルをアップロード','Subir archivo','फ़ाइल अपलोड करें'],
 download:['下載','Download','Télécharger','ダウンロード','Descargar','डाउनलोड'],
 add:['建立節點','Create node','Créer un nœud','ノード作成','Crear nodo','नोड बनाएँ'],
 open:['開啟','Open','Ouvrir','開く','Abrir','खोलें'],
 rename:['重新命名','Rename','Renommer','名前変更','Renombrar','नाम बदलें'],
 delete:['刪除','Delete','Supprimer','削除','Eliminar','हटाएँ'],
 confirm:['確認刪除選取節點？','Delete selected nodes?','Supprimer les nœuds sélectionnés ?','選択ノードを削除しますか？','¿Eliminar los nodos seleccionados?','चुने नोड हटाएँ?'],
 connect:['連線','Connect','Connecter','接続','Conectar','जोड़ें'],
 disconnect:['解除連線','Disconnect','Déconnecter','接続解除','Desconectar','अलग करें'],
 move:['移動','Move','Déplacer','移動','Mover','स्थान बदलें'],
 name:['節點名稱','Node name','Nom du nœud','ノード名','Nombre del nodo','नोड नाम'],
 close:['關閉','Close','Fermer','閉じる','Cerrar','बंद करें'],
 dense:['節點密集，請放大或移動畫布','Zoom or pan to see more nodes','Zoomez ou déplacez la vue','拡大または移動','Amplía o desplaza la vista','और नोड देखने के लिए ज़ूम करें'],
 conflict:['資料已變更，請重試','Data changed; retry','Données modifiées ; réessayez','データ変更、再試行','Datos modificados; reintenta','डेटा बदला है; पुनः प्रयास करें'],
 limit:['檔案大小超過上限','File exceeds upload limit','Fichier trop volumineux','ファイルサイズ上限を超えました','El archivo excede el límite','फ़ाइल अपलोड सीमा से अधिक है'],
 unavailable:['無法開啟資源','Resource unavailable','Ressource indisponible','リソース利用不可','Recurso no disponible','संसाधन उपलब्ध नहीं'],
};
const glyph={chat:'M4 4h16v12H9l-5 4z',attachment:'M7 3h8l5 5v13H7z M15 3v5h5'};
// Match Explorer's currentColor, rounded 24px outline icon vocabulary.
const actionGlyph=Object.freeze({
 submit:'M4 4h16v16H4z M12 7v9m-4-5 4 5 4-5',
 full:'M7 3h7l4 4v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M8 10h7m-7 4h5',
 differential:'M7 3h7l4 4v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M9 11h6m-3-3v6m-3 3h6',
 incremental:'M5 19V8l5-5h7a2 2 0 0 1 2 2v6M5 9h4a2 2 0 0 0 2-2V3M5 19h7m4-2h6m-3-3v6',
 restore:'M4 5v5h5M4.5 9A9 9 0 1 1 4 15m8-8v5l3 2',
 zip:'M7 3h7l4 4v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M14 3v5h4 M10 4v2m0 2v2m0 2v2m0 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4z',

 create:'M4 5h16v14H4z M12 8v8m-4-4h8',
 chat:'M4 4h16v12H9l-5 4z M8 8h8M8 12h5',
 attachment:'M7 3h8l5 5v13H7z M15 3v5h5M10 13h7m-7 4h5',
 child:'M4 3h7v6H4z M7.5 9v7H13 M13 13h7v6h-7z M16.5 14.5v3m-1.5-1.5h3',
 multi:'M3 3h6v6H3z M15 3h6v6h-6z M3 15h6v6H3z M15 15h6v6h-6z M4.5 17.8l1.1 1.1 2-2.3',
 resetZoom:'M4 9V4h5m6 0h5v5M20 15v5h-5M9 20H4v-5 M9 12h6m-3-3v6',
 grid:'M4 4h16v16H4z M4 9.3h16M4 14.7h16M9.3 4v16M14.7 4v16',
 back:'M19 12H5l6-6m-6 6 6 6',
 upload:'M12 16V4m-5 5 5-5 5 5M4 17v4h16v-4',
 add:'M12 5v14M5 12h14',
 open:'M13 4h7v7m0-7-9 9M10 5H4v15h15v-6',
 rename:'M3 5h18v14H3z M10 8h4m-2 0v8m-2 0h4 M6 9v6m12-6v6',
 download:'M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4',
 connect:'M10 7H8a5 5 0 0 0 0 10h2m4-10h2a5 5 0 0 1 0 10h-2m-6-5h8',
 disconnect:'M8 7H6a4 4 0 0 0 0 8h2m8-6h2a4 4 0 0 1 0 8h-2M5 3l14 18',
 delete:'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7M14 10v7',
 confirm:'M12 3 2 21h20L12 3z M12 10v4m0 3v.1',
 clear:'M4 4h16v16H4z M8 8l8 8m0-8-8 8',
});
const make=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
export function attachMapCanvas(host,{db,actor,note,language=0,openChat,openAttachment,getChats,downloadAttachment,renameChat,resolveTitles,ensureChat,onGraphChange,onPanelChange,interaction,startLoading,audit,onError,backupUI}){
 let opening=false,creationBusy=false,holdTimer=0;let lang=language,active=true,rev=0,epoch=0,raf=0,refreshInFlight=null,refreshAgain=false,loaded=new Map(),selected=new Map(),multi=false,drag=null,points=new Map(),pinch=null,pending=false,confirm=false,linkStart=null;
 const key='cluster-o2:map-view:'+JSON.stringify([actor,note]);
 let saved={};try{saved=JSON.parse(sessionStorage.getItem(key)||'{}')}catch{}
 let gridVisible=saved.gridVisible!==false;const v={x:Number.isFinite(saved.x)?saved.x:30,y:Number.isFinite(saved.y)?saved.y:30,k:Math.max(P.minZoom,Math.min(P.maxZoom,Number(saved.k)||1))};
 const root=make('div','mm-root'),view=make('div','mm-view'),layer=make('div','mm-layer'),side=make('aside','mm-side'),status=make('span','mm-status');
 const edges=document.createElementNS('http://www.w3.org/2000/svg','svg');edges.classList.add('mm-edge');edges.setAttribute('aria-hidden','true');layer.append(edges);view.append(layer);view.tabIndex=0;
 side.id='mindMapActions';root.append(view,side);root.setAttribute('aria-busy','false');host.append(root);side.hidden=!saved.sideOpen;side.inert=side.hidden;root.style.visibility='hidden';view.toggleAttribute('data-no-grid',!gridVisible);multi=Boolean(saved.multi);status.setAttribute('role','status');
 const loading=startLoading?.(),stylesReady=Promise.all(['/assets/mind-map-note/canvas.css','/assets/chat/attachment-cards.css'].map(href=>new Promise(resolve=>{const link=document.createElement('link');link.rel='stylesheet';link.href=href;link.onload=link.onerror=()=>resolve();root.prepend(link)})));
 let finishedLoading=false,styleReady=false;function finishLoading(){if(finishedLoading)return;finishedLoading=true;root.style.visibility='';loading?.finish()}
 const channelName='cluster-o2:mindmap:'+JSON.stringify([actor,note]);let channel;try{channel=new BroadcastChannel(channelName)}catch{}
 const graph=createGraphStore(db,actor,note,{onCommit:r=>{try{channel?.postMessage({revision:r});audit?.(r)}catch{}}});
 const t=k=>labels[k]?.[lang]||labels[k]?.[1]||backupText(k,lang);

 function button(parent,label,fn,aria){const b=make('button','',label);b.type='button';b.onclick=fn;if(aria)b.setAttribute('aria-label',aria);parent.append(b);return b}
 function action(icon,label,fn,parent=side){const b=button(parent,'',fn);b.dataset.action=icon;const svg=document.createElementNS(edges.namespaceURI,'svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');const path=document.createElementNS(edges.namespaceURI,'path');path.setAttribute('d',actionGlyph[icon]);svg.append(path);b.append(svg,make('span','mm-action-label',t(label)));return b}
 function save(){try{sessionStorage.setItem(key,JSON.stringify({...v,sideOpen:!side.hidden,gridVisible,multi,selected:[...selected.keys()].slice(0,P.batch)}))}catch{}}
 const report=code=>{status.textContent=t(code==='VERSION_CONFLICT'?'conflict':code==='ATTACHMENT_LIMIT'?'limit':'unavailable');setPanel(true);onError?.(code)};
 function transform(){layer.style.transform=`translate(${v.x}px,${v.y}px) scale(${v.k})`;view.style.backgroundSize=20*v.k+'px '+20*v.k+'px';view.style.backgroundPosition=`${v.x}px ${v.y}px`}
 function rect(){return view.getBoundingClientRect()}
 function world(x,y){const r=rect();return {x:(x-r.left-v.x)/v.k,y:(y-r.top-v.y)/v.k}}
 function zoom(k,cx,cy,anchor=world(cx,cy)){const r=rect();v.k=Math.max(P.minZoom,Math.min(P.maxZoom,k));v.x=cx-r.left-anchor.x*v.k;v.y=cy-r.top-anchor.y*v.k;transform();schedule()}
 function schedule(){if(!active||!styleReady||raf||drag?.kind==='nodes')return;raf=requestAnimationFrame(()=>{raf=0;void refresh()})}
 const cards=new Map(),titleCache=new Map();let lastEdges=[],titleEpoch=0,titleRequest=null;
 const edgePath=document.createElementNS(edges.namespaceURI,'path');edgePath.setAttribute('fill','none');edgePath.setAttribute('stroke','currentColor');edgePath.setAttribute('stroke-width','2');edges.append(edgePath);
 function paintEdges(moved=null){const lines=[];const position=id=>moved?.get(id)||loaded.get(id);for(const e of lastEdges){const a=position(e.from),b=position(e.to);if(a&&b)lines.push(`M${a.x+P.width/2} ${a.y+P.height/2} L${b.x+P.width/2} ${b.y+P.height/2}`)}edgePath.setAttribute('d',lines.join(' '))}
 function paintDrag(rows,dx,dy){const moved=new Map();for(const n of rows){const p={x:n.x+dx,y:n.y+dy};moved.set(n.id,p);const el=cards.get(n.id);if(el){el.style.left=p.x+'px';el.style.top=p.y+'px'}}paintEdges(moved)}
 function paint(rows,links){
  loaded=new Map(rows.map(n=>[n.id,n]));lastEdges=links;
  for(const [id,b] of cards)if(!loaded.has(id)){b.remove();cards.delete(id)}
  for(const n of rows){
   let b=cards.get(n.id);if(!b){b=make('button','mm-node');b.type='button';b.dataset.node=n.id;cards.set(n.id,b);layer.append(b)}
   b.style.left=n.x+'px';b.style.top=n.y+'px';b.setAttribute('aria-pressed',String(selected.has(n.id)));b.title=n.name;
   // A missing/legacy descriptor must not abort painting the whole graph.
   // Keep its node selectable for recovery or removal, never invent bytes.
   const files=Array.isArray(n.files)?n.files.filter(f=>f&&typeof f.name==='string'):[],file=n.file&&typeof n.file.name==='string'?n.file:files.length===1?files[0]:null;
   const signature=JSON.stringify([n.type,n.name,file,files,lang]);
   if(b.dataset.name!==signature||!b.firstChild){
    const children=[];const group=n.type==='attachment'&&files.length>1;
    if(n.type==='attachment'&&(group||file)){
     const locale=['zh','en','fr','ja','es','hi'][lang]||'en';
     if(group)children.push(...attachmentGroupContent(files,locale,{name:n.name}));
     else children.push(attachmentBadge(file),attachmentMetadata({...file,name:n.name},locale));
    }else{
     const svg=document.createElementNS(edges.namespaceURI,'svg');svg.setAttribute('viewBox','0 0 24 24');const path=document.createElementNS(edges.namespaceURI,'path');path.setAttribute('d',n.type==='attachment'?glyph.attachment:glyph.chat);svg.append(path);children.push(svg,make('span','MM-name',n.name));
     if(n.type==='attachment')b.title=n.name+' · '+t('unavailable');
    }
    b.classList.toggle('mm-attachment-group',group);b.replaceChildren(...children);b.dataset.name=signature;
   }
   if(selected.has(n.id))selected.set(n.id,n);
  }paintEdges()
 }
 // Graph metadata, not asynchronous Chat-title decryption, is the
 // authoritative rendering and CAS boundary. Enrichment happens afterwards.
 function invalidateTitleCache(){titleEpoch++;titleCache.clear();titleRequest=null}
 function enrichTitles(rows){
  const missing=rows.filter(n=>n.type==='chat'&&!titleCache.has(n.chatId));
  if(!resolveTitles||!missing.length||titleRequest)return;
  const token={epoch:titleEpoch};titleRequest=token;
  void Promise.resolve().then(()=>resolveTitles(missing)).then(titles=>{
   if(!active||titleRequest!==token||token.epoch!==titleEpoch)return;
   for(const n of titles){titleCache.set(n.chatId,n.name);if(titleCache.size>P.cache)titleCache.delete(titleCache.keys().next().value)}
   schedule();
  }).catch(()=>{}).finally(()=>{if(titleRequest===token)titleRequest=null});
 }
 async function refresh(settling=false){
  if(!active||pending&&!settling||drag?.kind==='nodes')return;
  if(refreshInFlight){refreshAgain=true;return refreshInFlight}
  const serial=++epoch,r=rect();if(!r.width||!r.height)return;
  const task=(async()=>{
   try{const result=await graph.viewport({left:(-v.x-P.overscan)/v.k,top:(-v.y-P.overscan)/v.k,right:(r.width-v.x+P.overscan)/v.k,bottom:(r.height-v.y+P.overscan)/v.k});
    if(!active||serial!==epoch||drag?.kind==='nodes')return;
    if(rev!==result.revision&&selected.size){for(const id of [...selected.keys()]){try{const row=await graph.read(id);if(row.revision!==result.revision){refreshAgain=true;return}selected.set(id,row.node)}catch(e){if(e.code==='NODE_NOT_FOUND')selected.delete(id);else throw e}}}
    if(!active||serial!==epoch||drag?.kind==='nodes')return;
    if(rev!==result.revision)invalidateTitleCache();
    const rows=result.nodes.map(n=>titleCache.has(n.chatId)?{...n,name:titleCache.get(n.chatId)}:n);
    paint(rows,result.edges);rev=result.revision;
    root.dataset.revision=String(rev);root.dataset.visibleNodes=String(result.nodes.length);root.dataset.totalNodes=String(result.count);
    status.textContent=result.more?t('dense'):result.nodes.length+' / '+result.count;
    enrichTitles(result.nodes);
   }catch(e){if(active&&serial===epoch)report(e.code)}
  })();
  refreshInFlight=task;
  try{await task}finally{if(refreshInFlight===task)refreshInFlight=null;if(refreshAgain){refreshAgain=false;schedule()}}
 }
 async function execute(ops,expected=rev,uploads=new Map()){
  if(!active||pending)return false;pending=true;root.setAttribute('aria-busy','true');epoch++;
  let failure;try{
   const result=await navigator.locks.request('cluster-o2:mindmap-policy:'+actor,()=>graph.mutate(expected,ops,()=>{if(!active)throw Error('SESSION_CLOSED')},uploads));
   if(active){invalidateTitleCache();rev=result.revision}return true;
  }catch(e){failure=e;return false}
  finally{if(active){backupState={...backupState,dirty:true};try{
   // An earlier invalidated read cannot satisfy this post-mutation refresh.
   if(refreshInFlight)await refreshInFlight;await refresh(true);drawSide();void refreshBackup(false);if(failure)report(failure.code)
  }finally{pending=false;root.setAttribute('aria-busy','false')}}else pending=false}
 }
 let backupState={enabled:false,dirty:true},backupSerial=0;
 function paintBackup(){
  const b=side.querySelector('[data-action="submit"]');if(!b)return;
  const label=b.querySelector('.mm-action-label');label.querySelector('.mm-sync-status')?.remove();
  if(backupState.enabled&&backupState.dirty){const badge=make('small','mm-sync-status'),circle=make('span','mm-sync-circle','!');circle.setAttribute('aria-hidden','true');badge.append(circle,document.createTextNode(t('unsynced')));label.append(badge)}
 }
 async function refreshBackup(probe=true){if(!backupUI||!active||side.hidden)return;const serial=++backupSerial;
  const next=await (probe?backupUI.check(note):backupUI.status(note));if(active&&serial===backupSerial){backupState=next;paintBackup()}
 }
 function setPanel(open){side.inert=!open;side.hidden=!open;onPanelChange?.(open);save();if(open)void refreshBackup()}

 function select(n,append,open=true){if(!append)selected.clear();if(append&&selected.has(n.id))selected.delete(n.id);else if(selected.size<P.batch)selected.set(n.id,n);confirm=false;setPanel(open);for(const [id,b] of cards)b.setAttribute('aria-pressed',String(selected.has(id)));drawSide();save()}
 function clearSelection(){selected.clear();multi=false;confirm=false;linkStart=null;for(const b of cards.values())b.setAttribute('aria-pressed','false');drawSide();save()}
 // Use the shared modal guard rather than an inline rename field.
 const renameDialog=make('dialog','mm-rename-dialog'),renameForm=make('form'),renameHeading=make('h3'),renameInput=make('input'),renameError=make('p','mm-rename-error'),renameActions=make('div','mm-rename-actions');
 renameHeading.id='map-rename-heading';renameDialog.setAttribute('aria-labelledby',renameHeading.id);renameInput.type='text';renameInput.maxLength=120;renameInput.required=true;renameError.setAttribute('role','alert');renameError.hidden=true;
 const renameCancel=button(renameActions,'',()=>{if(!renameBusy)renameDialog.close()}),renameSave=button(renameActions,'',()=>{});renameSave.type='submit';
 renameForm.append(renameHeading,renameInput,renameError,renameActions);renameDialog.append(renameForm);root.append(renameDialog);
 let renameTarget=null,renameBusy=false;
 function localizeRename(){renameHeading.textContent=t('rename');renameInput.setAttribute('aria-label',t('name'));renameCancel.textContent=t('cancel');renameSave.textContent=t('save')}
 function showRename(node){if(pending||renameBusy||renameDialog.open)return;renameTarget={node,revision:rev};renameInput.value=node.name;renameError.hidden=true;localizeRename();if(interaction)interaction.open(renameDialog);else renameDialog.showModal();renameInput.focus()}
 renameDialog.addEventListener('cancel',e=>{if(renameBusy)e.preventDefault()});
 renameForm.addEventListener('submit',async e=>{
  e.preventDefault();if(renameBusy||!renameTarget||!renameInput.value.trim())return;
  const {node,revision}=renameTarget,next=renameInput.value.trim();
  renameBusy=true;renameSave.disabled=renameCancel.disabled=true;renameInput.readOnly=true;renameError.hidden=true;
  try{const current=await graph.read(node.id);if(current.revision!==revision)throw Object.assign(Error('VERSION_CONFLICT'),{code:'VERSION_CONFLICT'});
   if(node.type==='chat'&&renameChat)await renameChat(node,next);
   if(!await execute([{op:'rename',id:node.id,name:next}],revision))throw Error('VERSION_CONFLICT');
   const row=await graph.read(node.id);if(active){renameDialog.close();select(row.node,false)}
  }catch(err){renameError.textContent=t(err.code==='VERSION_CONFLICT'||err.message==='VERSION_CONFLICT'?'conflict':'unavailable');renameError.hidden=false}
  finally{renameBusy=false;renameSave.disabled=renameCancel.disabled=false;renameInput.readOnly=false}
 });
 // Prefer a free slot below the parent, then nearby slots to either side.
 // Only query the small spatial neighborhood; never load the entire graph.
 async function childPosition(parent,expected){
  const x=parent.x,y=parent.y,w=P.width+32,h=P.height+32;
  const clamp=n=>Math.max(-P.maxCoordinate,Math.min(P.maxCoordinate,n));
  const near=await graph.viewport({left:clamp(x-2*w),right:clamp(x+3*w),top:clamp(y-h),bottom:clamp(y+5*h)});
  if(near.revision!==expected)throw Object.assign(Error('VERSION_CONFLICT'),{code:'VERSION_CONFLICT'});
  for(const [dx,dy] of [[0,1],[1,0],[-1,0],[1,1],[-1,1],[0,-1],[0,2],[1,2],[-1,2],[0,3],[2,0],[-2,0],[2,1],[-2,1],[0,4]]){
   const p={x:clamp(x+dx*w),y:clamp(y+dy*h)};
   if(!near.nodes.some(n=>p.x<n.x+P.width+12&&p.x+P.width+12>n.x&&p.y<n.y+P.height+12&&p.y+P.height+12>n.y))return p;
  }
  // Dense maps still retain a valid explicit parent edge.
  return {x:clamp(x),y:clamp(y+5*h)}
 }
 function revealChild(node){
  const r=rect(),available=Math.max(1,r.width-(side.hidden?0:side.offsetWidth));
  const x=node.x*v.k+v.x,y=node.y*v.k+v.y;
  if(x<0||x+P.width*v.k>available||y<0||y+P.height*v.k>r.height){
   v.x=available/2-(node.x+P.width/2)*v.k;v.y=r.height/2-(node.y+P.height/2)*v.k;transform();save();schedule()
  }
 }
 function drawSide(mode,parent=null,parentRevision=rev){
  side.replaceChildren();side.toggleAttribute('data-backup-menu',mode==='backup');if(mode!=='backup'){const h=make('h3','',t(mode==='child'?'child':mode==='create'?'add':'manage')+' · '+selected.size);side.append(h,status);}
  if(!mode&&!selected.size){
   action('create','add',()=>drawSide('create'));
   const m=action('multi','multi',()=>{multi=!multi;drawSide();save()});m.setAttribute('aria-pressed',String(multi));
   action('resetZoom','resetZoom',()=>{const r=rect();zoom(1,r.left+r.width/2,r.top+r.height/2);save()});
   if(backupUI){action('submit','submit',()=>drawSide('backup'));paintBackup();}
   const grid=action('grid','grid',()=>{gridVisible=!gridVisible;view.toggleAttribute('data-no-grid',!gridVisible);grid.setAttribute('aria-pressed',String(gridVisible));save()});grid.setAttribute('aria-pressed',String(gridVisible));
   return;
  }
  if(mode==='backup'){
   const list=make('div','mm-backup-list');side.append(list);
   action('back','back',()=>drawSide(),list);
   for(const kind of ['full','differential','incremental'])action(kind,kind,()=>backupUI?.submitDialog(note,kind),list);
   action('restore','restore',()=>backupUI?.restoreDialog(note),list);action('zip','zip',()=>backupUI?.zipDialog(note),list);
   return;
  }
  if(mode==='child'||mode==='create'){
   action('back','back',()=>drawSide());
   action('chat',parent?'childChat':'chat',()=>drawSide('chat',parent,parentRevision));
   action('attachment',parent?'childAttachment':'attachment',()=>drawSide('attachment',parent,parentRevision));
   return;
  }
  if(mode){
   action('back','back',()=>drawSide(parent?'child':'create',parent,parentRevision));const name=make('input');name.placeholder=t('name');name.maxLength=120;name.setAttribute('aria-label',t('name'));side.append(name);
   const input=mode==='attachment'?make('input'):null;
   if(input){input.type='file';input.multiple=true;input.className='mm-file-input';input.setAttribute('aria-label',t('upload'));side.append(input)}
   const add=action(input?'upload':'add',input?'upload':'add',async()=>{
    if(pending||creationBusy||add.disabled||!add.isConnected||side.hidden)return;
    const files=input?Array.from(input.files||[]):null;if(input&&!files.length){input.click();return}
    let expected=parent?parentRevision:rev;const uploads=new Map();
    const r=rect(),center=world(r.left+r.width/2,r.top+r.height/2);
    const n={op:'create',id:crypto.randomUUID(),type:mode,name:name.value.trim()||t(mode),x:center.x-P.width/2,y:center.y-P.height/2};
    creationBusy=true;add.disabled=true;name.disabled=true;if(input)input.disabled=true;
    try{
     if(parent)Object.assign(n,await childPosition(parent,expected));
     if(input){
      if(files.length>STORAGE_POLICY.attachmentGroupFiles||files.reduce((sum,f)=>sum+f.size,0)>STORAGE_POLICY.attachmentPendingBytes||files.some(f=>f.size>STORAGE_POLICY.attachmentUploadBytes))throw Object.assign(Error('ATTACHMENT_LIMIT'),{code:'ATTACHMENT_LIMIT'});
      const store=await getChats();if(files.length===1){uploads.set(n.id,await prepareOwnedAttachment(files[0],store.mindMapFileCodec(note,n.id)));n.name=name.value.trim()||files[0].name.slice(0,120)}
      else{const parts=[];for(const file of files){const id=crypto.randomUUID();parts.push({id,...await prepareOwnedAttachment(file,store.mindMapFileCodec(note,n.id,1,id))})}uploads.set(n.id,parts);n.name=name.value.trim()||t('attachment')}
     }
     if(!active||!add.isConnected||side.hidden)return;
     // Node, encrypted file chunks and directed parent edge commit together.
     // CAS, parent existence and edge-degree validation all stay in GraphStore.
     const ops=parent?[n,{op:'connect',id:parent.id,to:n.id}]:[n];
     if(!parent)expected=(await graph.info()).revision;
     if(await execute(ops,expected,uploads)){const row=await graph.read(n.id);if(active){select(row.node,false);if(parent)revealChild(row.node)}if(n.type==='chat')void Promise.resolve().then(()=>ensureChat?.(row.node)).catch(e=>{if(active)report(e.code)})}
    }catch(e){if(active){if(e.code==='VERSION_CONFLICT'){await refresh();drawSide()}report(e.code)}}
    finally{creationBusy=false;add.disabled=false;name.disabled=false;if(input)input.disabled=false}
   });if(input){input.hidden=true;input.onchange=()=>{if(input.files?.length)add.click()}}return;
  }
  const rows=[...selected.values()],one=rows.length===1?rows[0]:null;
  if(one){
   action('child','child',()=>drawSide('child',one,rev));
   if(one.type==='attachment'&&downloadAttachment)action('download','download',()=>void downloadAttachment(one).catch(()=>report()));
   action('open','open',()=>void openNode(one));
   action('rename','rename',()=>showRename(one));
   action('connect','connect',()=>{linkStart=one.id;multi=true;status.textContent=t('connect');save()});
  }
  if(rows.length===2){for(const op of ['connect','disconnect'])action(op,op,()=>execute([{op,id:linkStart||rows[0].id,to:rows.find(n=>n.id!==(linkStart||rows[0].id)).id}]))}
  if(rows.length){
   action(confirm?'confirm':'delete',confirm?'confirm':'delete',async()=>{if(!confirm){confirm=true;drawSide();return}if(await execute(rows.map(n=>({op:'delete',id:n.id}))))clearSelection()});
   action('clear','clear',clearSelection)
  }
 }
 const cancelHold=()=>{clearTimeout(holdTimer);holdTimer=0};
 async function openNode(n){if(!active||pending||opening||renameDialog.open)return;opening=true;try{const current=(await graph.read(n.id)).node;if(!active)return;if(current.type==='chat')await openChat?.(current);else await openAttachment?.(current)}catch{if(active)report()}finally{opening=false}}
 view.addEventListener('pointerdown',e=>{
  if(opening||e.button!==0||(pending&&e.pointerType==='mouse'))return;view.setPointerCapture(e.pointerId);points.set(e.pointerId,{x:e.clientX,y:e.clientY});
  cancelHold();
  if(points.size===2){if(drag?.kind==='nodes')paint([...loaded.values()],lastEdges);drag=null;const [a,b]=[...points.values()];pinch={distance:Math.hypot(a.x-b.x,a.y-b.y),k:v.k,anchor:world((a.x+b.x)/2,(a.y+b.y)/2)};return}
  if(points.size>2||pinch)return;
  const n=pending?null:loaded.get(e.target.closest('[data-node]')?.dataset.node);
  const d=drag={kind:n?'nodes':'pan',node:n,x:e.clientX,y:e.clientY,vx:v.x,vy:v.y,moved:false,held:false,rev,append:multi||e.ctrlKey||e.shiftKey,rows:n?(selected.has(n.id)?[...selected.values()]:[n]):[]};
  if(n)holdTimer=setTimeout(()=>{
   if(!active||pending||opening||drag!==d||d.moved||points.size!==1)return;
   d.held=true;select(n,d.append,true);d.rows=selected.has(n.id)?[...selected.values()]:[n];
  },INTERACTION_POLICY.holdMs)
 });
 view.addEventListener('pointermove',e=>{
  if(!points.has(e.pointerId))return;points.set(e.pointerId,{x:e.clientX,y:e.clientY});
  if(pinch&&points.size>=2){const [a,b]=[...points.values()];zoom(pinch.k*Math.hypot(a.x-b.x,a.y-b.y)/Math.max(1,pinch.distance),(a.x+b.x)/2,(a.y+b.y)/2,pinch.anchor);return}
  if(!drag)return;const dx=e.clientX-drag.x,dy=e.clientY-drag.y;if(!drag.moved&&Math.hypot(dx,dy)<INTERACTION_POLICY.movePx)return;cancelHold();drag.moved=true;
  if(drag.kind==='pan'){v.x=drag.vx+dx;v.y=drag.vy+dy;transform();schedule()}
  else paintDrag(drag.rows,dx/v.k,dy/v.k)
 });
 async function end(e,cancel=false){
  if(!points.has(e.pointerId))return;points.delete(e.pointerId);cancelHold();
  if(pinch){if(!points.size){pinch=null;save();schedule()}return}
  const d=drag;drag=null;if(!d)return;
  if(cancel){transform();paint([...loaded.values()],lastEdges);schedule();return}
  if(d.kind==='nodes'){
   if(d.moved){const dx=(e.clientX-d.x)/v.k,dy=(e.clientY-d.y)/v.k;paintDrag(d.rows,dx,dy);await execute(d.rows.map(n=>({op:'move',id:n.id,x:n.x+dx,y:n.y+dy})),d.rev)}
   else if(!d.held){if(d.append)select(d.node,true,true);else void openNode(d.node)}
  }else if(!d.moved&&!multi){clearSelection();setPanel(false)}save();schedule()
 }
 view.addEventListener('pointerup',e=>void end(e));view.addEventListener('pointercancel',e=>void end(e,true));view.addEventListener('lostpointercapture',e=>void end(e,true));
 // Pointer capture handles both touch and mouse releases. Suppress native
 // context menus on cards; mouse right-click selects without opening.
 view.addEventListener('contextmenu',e=>{const n=loaded.get(e.target.closest('[data-node]')?.dataset.node);if(!n)return;e.preventDefault();if(pending||opening||points.size||e.button!==2)return;if(multi&&selected.has(n.id)){setPanel(true);drawSide()}else select(n,multi,true)});
 // Keyboard activation has no pointer sequence; keep Enter/Space accessible.
 view.addEventListener('click',e=>{if(e.detail!==0)return;const n=loaded.get(e.target.closest('[data-node]')?.dataset.node);if(n){if(multi)select(n,true,true);else void openNode(n)}});
 const cancelGesture=()=>{cancelHold();if(drag?.kind==='nodes')paint([...loaded.values()],lastEdges);drag=null;points.clear();pinch=null;save();schedule()};
 window.addEventListener('blur',cancelGesture);const onVisibility=()=>{if(document.hidden)cancelGesture()};document.addEventListener('visibilitychange',onVisibility);
 view.addEventListener('wheel',e=>{e.preventDefault();zoom(v.k*Math.exp(-e.deltaY*.0015),e.clientX,e.clientY);save()},{passive:false});
 const outside=e=>{if(e.isTrusted&&!multi&&!side.hidden&&!root.contains(e.target)&&!e.target.closest('#workspaceMapToggle')&&!renameDialog.open)setPanel(false)};document.addEventListener('click',outside,true);
 const resize=new ResizeObserver(schedule);resize.observe(view);
 const invalidateTitles=event=>{invalidateTitleCache();if(event?.data?.restored){selected.clear();linkStart=null;confirm=false;drawSide(side.hasAttribute('data-backup-menu')?'backup':undefined);save()}onGraphChange?.();if(!drag&&!pending)schedule();void refreshBackup(false)};if(channel)channel.onmessage=invalidateTitles;const onFocus=()=>{invalidateTitles();void refreshBackup(true)};window.addEventListener('focus',onFocus);
 drawSide();localizeRename();void refreshBackup();onPanelChange?.(!side.hidden);transform();void stylesReady.then(async()=>{if(!active)return;styleReady=true;loading?.step();await refresh();loading?.step();finishLoading()}).catch(()=>finishLoading());
 for(const id of (Array.isArray(saved.selected)?saved.selected:[]).slice(0,P.batch))void graph.read(id).then(r=>{if(active){selected.set(id,r.node);drawSide();schedule()}}).catch(()=>{});
 return {root,refreshBackup:()=>refreshBackup(false),togglePanel(){if(active&&!renameDialog.open){setPanel(side.hidden);if(!side.hidden)drawSide()}},setLanguage(i){if(lang===i)return;lang=i;drawSide(side.hasAttribute('data-backup-menu')?'backup':undefined);localizeRename()},dispose(){if(!active)return;save();active=false;cancelHold();window.removeEventListener('blur',cancelGesture);document.removeEventListener('visibilitychange',onVisibility);finishLoading();document.removeEventListener('click',outside,true);if(renameDialog.open)renameDialog.close();epoch++;cancelAnimationFrame(raf);resize.disconnect();channel?.close();window.removeEventListener('focus',onFocus);root.remove()}};
}
