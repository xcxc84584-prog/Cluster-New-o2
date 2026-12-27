const words = {
 zh:['附件','{n} 個檔案','展開附件','關閉','檢視','移除草稿附件'],
 en:['Attachments','{n} files','Open attachments','Close','View','Remove draft attachment'],
 fr:['Pièces jointes','{n} fichiers','Ouvrir les pièces jointes','Fermer','Afficher','Retirer la pièce jointe du brouillon'],
 ja:['添付ファイル','{n} ファイル','添付ファイルを開く','閉じる','表示','下書きの添付を外す'],
 es:['Adjuntos','{n} archivos','Abrir adjuntos','Cerrar','Ver','Quitar adjunto del borrador'],
 hi:['अटैचमेंट','{n} फ़ाइलें','अटैचमेंट खोलें','बंद करें','देखें','मसौदे से अटैचमेंट हटाएँ'],
};
const appendWords = {
 zh:['追加附件','未能追加檔案。','單檔上限 {file} MiB，附件合計上限 {total} MiB。'],
 en:['Add attachments','Could not add files.','Limit: {file} MiB per file, {total} MiB total.'],
 fr:['Ajouter des pièces jointes','Impossible d’ajouter les fichiers.','Limite : {file} Mio par fichier, {total} Mio au total.'],
 ja:['添付ファイルを追加','ファイルを追加できませんでした。','上限：1 ファイル {file} MiB、合計 {total} MiB。'],
 es:['Añadir adjuntos','No se pudieron añadir los archivos.','Límite: {file} MiB por archivo y {total} MiB en total.'],
 hi:['अटैचमेंट जोड़ें','फ़ाइलें नहीं जोड़ी जा सकीं।','सीमा: प्रति फ़ाइल {file} MiB, कुल {total} MiB।'],
};
const downloadWords = {
 zh:['下載全部 ZIP','無法下載全部附件。'],
 en:['Download all as ZIP','Could not download all attachments.'],
 fr:['Tout télécharger en ZIP','Impossible de télécharger toutes les pièces jointes.'],
 ja:['すべて ZIP でダウンロード','すべての添付ファイルをダウンロードできませんでした。'],
 es:['Descargar todo en ZIP','No se pudieron descargar todos los adjuntos.'],
 hi:['सब कुछ ZIP में डाउनलोड करें','सभी अटैचमेंट डाउनलोड नहीं हो सके।'],
};
const languageTag = l => l === 'zh' ? 'zh-TW' : l;
const ext = file => /\.([a-z0-9]{1,8})$/i.exec(file.name || '')?.[1].toUpperCase() || '';
export function attachmentBadge(file) {
 const kind = ext(file);
 const tone = ({PDF:'red',DOC:'blue',DOCX:'blue',XLS:'green',XLSX:'green',CSV:'green',
  PPT:'orange',PPTX:'orange',HTML:'orange',HTM:'orange',MD:'purple',ZIP:'gold',RAR:'gold','7Z':'gold'})[kind] || 'slate';
 const node = document.createElement('span');
 node.className = 'attachment-badge';node.dataset.tone = tone;
 node.textContent = kind.length <= 4 && kind ? kind : 'FILE';
 node.setAttribute('aria-hidden','true');
 return node;
}
const make = (tag, cls) => Object.assign(document.createElement(tag),{className:cls});
const bytes = f => Number.isFinite(f.size) && f.size >= 0 ? f.size : 0;
export function attachmentSize(n,language){
 const unit=n>=1024**2?'MB':n>=1024?'KB':'B',div=unit==='MB'?1024**2:unit==='KB'?1024:1;
 return new Intl.NumberFormat(languageTag(language),{maximumFractionDigits:2}).format(n/div)+' '+unit
}
export function attachmentMetadata(file,language){
 const info=make('span','attachment-meta'),name=document.createElement('strong'),length=document.createElement('small');
 name.textContent=file.name;name.dataset.overflowTip='hover';length.textContent=attachmentSize(bytes(file),language);info.append(name,length);return info
}

const groupIcons={stack:'M7 3h12a2 2 0 0 1 2 2v12M5 6h12a2 2 0 0 1 2 2v12M5 9h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM6 13h7M6 17h4',expandFile:'m8 5 7 7-7 7'};
const groupIcon=k=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+groupIcons[k]+'"/></svg>';
export function attachmentGroupSummary(files,language){
 return (words[language]||words.en)[1].replace('{n}',String(files.length))+' · '+attachmentSize(files.reduce((n,f)=>n+bytes(f),0),language);
}
export function attachmentGroupContent(files,language,{name=(words[language]||words.en)[0],arrow=true,icon=groupIcon}={}){
 const stack=make('span','attachment-stack');stack.innerHTML=icon('stack');
 const info=make('span','attachment-meta'),title=document.createElement('strong'),desc=document.createElement('small');
 title.textContent=name;title.dataset.overflowTip='hover';desc.textContent=attachmentGroupSummary(files,language);info.append(title,desc);
 if(!arrow)return [stack,info];const chevron=make('span','attachment-arrow');chevron.innerHTML=icon('expandFile');return [stack,info,chevron];
}
export function createAttachmentCards({language, icon, canPreview, preview, remove, guard, unsupported, manage, appendFiles, limits, dialogClass, downloadCollection}) {
 const label = (i,n) => (words[language()] || words.en)[i].replace('{n}',String(n ?? ''));
 const size=n=>attachmentSize(n,language());
 const dialog = make('dialog','attachment-dialog');
 if(dialogClass)dialog.classList.add(dialogClass);
 dialog.setAttribute('aria-labelledby','attachment-title');
 const header = document.createElement('header'), title = make('span','attachment-title');
 title.id = 'attachment-title';title.dataset.overflowTip='touch';title.tabIndex=0;
 const addLabel=()=> (appendWords[language()]||appendWords.en)[0];
 const close = action('close',3,() => dialog.close());close.autofocus = true;
 const tools = make('div','attachment-header-actions');
 const input = document.createElement('input');
 input.type='file';input.multiple=true;input.hidden=true;input.className='attachment-append-input';
 const add = action('attach',3,() => {
  if(!active?.canAppend||!dialog.open)return;
  picking=active;input.value='';input.click();
 });
 add.classList.add('attachment-append');
 const download=typeof downloadCollection==='function'?action('download',3,()=>{
  const target=active;
  if(!dialog.open||!target||download.disabled)return;
  void guard.process(dialog,async()=>{
   download.disabled=true;downloadError=false;showAppendStatus();
   try{
    const current=()=>dialog.open&&active===target;
    await downloadCollection(target.files,current);
   }catch{if(dialog.open&&active===target){downloadError=true;showAppendStatus()}}
   finally{download.disabled=false;}
  });
 }):null;
 if(download)download.classList.add('attachment-download-all');
 const status=make('p','attachment-append-status');status.setAttribute('role','status');status.hidden=true;
 const summary = make('p','attachment-summary');
 const list = make('div','attachment-list');
 tools.append(add);if(download)tools.append(download);tools.append(close);header.append(title,tools);dialog.append(header,summary,status,list,input);document.body.append(dialog);
 let active, owner, picking, appendError='',downloadError=false;
 function showAppendStatus(){
  const [,failed,limit]=appendWords[language()]||appendWords.en;
  status.textContent=downloadError?(downloadWords[language()]||downloadWords.en)[1]:appendError==='ATTACHMENT_LIMIT'
   ?limit.replace('{file}',String(limits.file/1024**2)).replace('{total}',String(limits.total/1024**2))
   :appendError?failed:'';
  status.hidden=!appendError&&!downloadError;
 }
 input.addEventListener('cancel',()=>{picking=null;});
 input.onchange=()=>{
  const target=picking,files=Array.from(input.files||[]);
  picking=null;input.value='';
  if(!target||!files.length||target!==active||!dialog.open)return;
  void guard.process(dialog,async()=>{
   add.disabled=true;appendError='';showAppendStatus();
   try{
    const current=()=>dialog.open&&active===target;
    const next=await appendFiles(target,files,current);
    if(!current()||!next)return;
    target.files=next.files;owner=next.owner||owner;renderDialog();
   }catch(error){
    if(dialog.open&&active===target){appendError=error.code||'ATTACHMENT_APPEND_FAILED';showAppendStatus();}
   }finally{add.disabled=false;}
  });
 };
 function action(key, i, callback) {
  const btn = make('button','attachment-button');
  btn.type = 'button'; btn.innerHTML = icon(key);
  btn.dataset.label = String(i);
  const text = label(i);btn.setAttribute('aria-label',text);btn.title = text;
  btn.onclick = callback;return btn;
 }
 const metadata=file=>attachmentMetadata(file,language());
 const summarize=files=>attachmentGroupSummary(files,language());
 function row(file, options, index, inCollection=false) {
  const el = make('div','attachment-row');
  const hit=make(options.readonly?'div':'button','attachment-hit');
  if(!options.readonly){
   hit.type='button';hit.onclick=()=>options.previewFile?void options.previewFile(file,index,options.files):canPreview(file)?preview(options.files,index):unsupported();
   guard.bind(hit,{canHold:()=>!!(options.onHold||options.message),hold:()=>options.onHold?options.onHold(file):manage(options.message,inCollection?file:null)});
  }
  const info=metadata(file);
  if(!options.onHold&&!options.message)info.querySelector('strong').dataset.overflowTip='touch';
  hit.append(attachmentBadge(file),info);el.append(hit);
  if(!options.readonly&&options.pending)el.append(action('trash',5,()=>{
   if(!remove(file))return;
   options.files=options.files.filter(item=>item!==file);
   if(dialog.open){if(options.files.length)renderDialog();else dialog.close()}
  }));
  return el;
 }
 function renderDialog() {
  title.textContent = active.name||label(0);summary.textContent = summarize(active.files);
  close.setAttribute('aria-label',label(3));close.title = label(3);
  add.hidden=!active.canAppend;add.title=addLabel();add.setAttribute('aria-label',addLabel());
  if(download){download.title=(downloadWords[language()]||downloadWords.en)[0];download.setAttribute('aria-label',download.title)}
  showAppendStatus();
  const scroll=list.scrollTop;
  list.replaceChildren(...active.files.map((f,i)=>row(f,active,i,true)));list.scrollTop=scroll;
 }
 dialog.addEventListener('close',()=>{if(owner?.isConnected)owner.focus();active=null;owner=null;picking=null;});
 function render(files,{pending=false, readonly=false,message=null,onHold=null,canAppend=false}={}) {
  const card = make('div','attachment-card');
  const options = {files,pending,readonly,message,onHold,canAppend:!readonly&&canAppend};
  if (files.length === 1) { card.append(row(files[0],options,0));return card; }
  const group = make(readonly?'div':'button','attachment-group');
  group.append(...attachmentGroupContent(files,language(),{arrow:!readonly,icon}));const desc=group.querySelector('small');
  if(!onHold&&!message)group.querySelector('strong').dataset.overflowTip='touch';
  if (!readonly) {
   group.type = 'button';group.setAttribute('aria-haspopup','dialog');group.setAttribute('aria-label',label(2)+' · '+desc.textContent);
   guard.bind(group,{canHold:()=>!!(onHold||message),hold:()=>onHold?onHold():manage(message,null)});
   group.onclick = () => {active=options;owner=group;appendError='';downloadError=false;renderDialog();guard.open(dialog);};
  }
  card.append(group);return card;
 }
 return {render,openCollection(files,{name,previewFile,onHold,returnFocus=null}={}){if(!files.length||dialog.open)return false;active={files,name,previewFile,onHold,canAppend:false};owner=returnFocus;appendError='';downloadError=false;renderDialog();guard.open(dialog);return true},updateCollection(files){if(dialog.open&&active?.previewFile){active.files=files;renderDialog()}},update(message,files){if(!dialog.open||active?.message!==message)return;active.files=files;if(files.length)renderDialog();else dialog.close()},localize(){if(dialog.open&&active)renderDialog()},close(){if(dialog.open)dialog.close()},dispose(){dialog.remove()}};
}
