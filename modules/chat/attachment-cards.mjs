const words = {
 zh:['附件','{n} 個檔案','展開附件','關閉','檢視','移除草稿附件'],
 en:['Attachments','{n} files','Open attachments','Close','View','Remove draft attachment'],
 fr:['Pièces jointes','{n} fichiers','Ouvrir les pièces jointes','Fermer','Afficher','Retirer la pièce jointe du brouillon'],
 ja:['添付ファイル','{n} ファイル','添付ファイルを開く','閉じる','表示','下書きの添付を外す'],
 es:['Adjuntos','{n} archivos','Abrir adjuntos','Cerrar','Ver','Quitar adjunto del borrador'],
 hi:['अटैचमेंट','{n} फ़ाइलें','अटैचमेंट खोलें','बंद करें','देखें','मसौदे से अटैचमेंट हटाएँ'],
};
const languageTag = l => l === 'zh' ? 'zh-TW' : l;
const ext = file => /\.([a-z0-9]{1,8})$/i.exec(file.name || '')?.[1].toUpperCase() || '';
function badge(file) {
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
export function createAttachmentCards({language, icon, canPreview, preview, remove, guard, unsupported, manage}) {
 const label = (i,n) => (words[language()] || words.en)[i].replace('{n}',String(n ?? ''));
 const size = n => {
  const unit = n >= 1024 ** 2 ? 'MB' : n >= 1024 ? 'KB' : 'B';
  const div = unit === 'MB' ? 1024 ** 2 : unit === 'KB' ? 1024 : 1;
  return new Intl.NumberFormat(languageTag(language()), {maximumFractionDigits:2}).format(n/div)+' '+unit;
 };
 const dialog = make('dialog','attachment-dialog');
 dialog.setAttribute('aria-labelledby','attachment-title');
 const header = document.createElement('header'), title = make('span','attachment-title');
 title.id = 'attachment-title';
 const close = action('close',3,() => dialog.close());close.autofocus = true;
 const summary = make('p','attachment-summary');
 const list = make('div','attachment-list');
 header.append(title, close);dialog.append(header,summary,list);document.body.append(dialog);
 let active, owner;
 function action(key, i, callback) {
  const btn = make('button','attachment-button');
  btn.type = 'button'; btn.innerHTML = icon(key);
  btn.dataset.label = String(i);
  const text = label(i);btn.setAttribute('aria-label',text);btn.title = text;
  btn.onclick = callback;return btn;
 }
 function metadata(file) {
  const info = make('span','attachment-meta'), name = document.createElement('strong'), length = document.createElement('small');
  name.textContent = file.name;name.title = file.name;length.textContent = size(bytes(file));info.append(name,length);return info;
 }
 const summarize = files => label(1,files.length)+' · '+size(files.reduce((n,f)=>n+bytes(f),0));
 function row(file, options, index, inCollection=false) {
  const el = make('div','attachment-row');
  const hit=make(options.readonly?'div':'button','attachment-hit');
  if(!options.readonly){
   hit.type='button';hit.onclick=()=>canPreview(file)?preview(options.files,index):unsupported();
   guard.bind(hit,{canHold:()=>!!(options.onHold||options.message),hold:()=>options.onHold?options.onHold(file):manage(options.message,inCollection?file:null)});
  }
  hit.append(badge(file),metadata(file));el.append(hit);
  if(!options.readonly&&options.pending)el.append(action('trash',5,()=>{
   if(!remove(file))return;
   options.files=options.files.filter(item=>item!==file);
   if(dialog.open){if(options.files.length)renderDialog();else dialog.close()}
  }));
  return el;
 }
 function renderDialog() {
  title.textContent = label(0);summary.textContent = summarize(active.files);
  close.setAttribute('aria-label',label(3));close.title = label(3);
  const scroll=list.scrollTop;
  list.replaceChildren(...active.files.map((f,i)=>row(f,active,i,true)));list.scrollTop=scroll;
 }
 dialog.addEventListener('close',()=>{if(owner?.isConnected)owner.focus();active=null;owner=null;});
 function render(files,{pending=false, readonly=false,message=null,onHold=null}={}) {
  const card = make('div','attachment-card');
  const options = {files,pending,readonly,message,onHold};
  if (files.length === 1) { card.append(row(files[0],options,0));return card; }
  const group = make(readonly?'div':'button','attachment-group');
  const stack = make('span','attachment-stack');stack.innerHTML = icon('stack');
  const info = make('span','attachment-meta'), title = document.createElement('strong'), desc = document.createElement('small');
  title.textContent = label(0);desc.textContent = summarize(files);info.append(title,desc);group.append(stack,info);
  if (!readonly) {
   const chevron = make('span','attachment-arrow');chevron.innerHTML = icon('expandFile');group.append(chevron);
   group.type = 'button';group.setAttribute('aria-haspopup','dialog');group.setAttribute('aria-label',label(2)+' · '+desc.textContent);
   guard.bind(group,{canHold:()=>!!(onHold||message),hold:()=>onHold?onHold():manage(message,null)});
   group.onclick = () => {active=options;owner=group;renderDialog();guard.open(dialog);};
  }
  card.append(group);return card;
 }
 return {render,update(message,files){if(!dialog.open||active?.message!==message)return;active.files=files;if(files.length)renderDialog();else dialog.close()},localize(){if(dialog.open&&active)renderDialog()},close(){if(dialog.open)dialog.close()},dispose(){dialog.remove()}};
}
