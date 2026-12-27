import {bindOverflowTips} from './text-overflow.mjs';
// Text/source viewer: document content is always a text node, never markup.
// Retain one bounded byte window; range reads are authorized by the caller.
import {createViewerReadSession} from './viewer-shell.mjs';
import {TEXT_PLUGIN_POLICY} from '../core/ai-main-core.mjs';
const words={
 zh:['關閉','下載','上一頁','下一頁','純文字預覽','讀取失敗，仍可下載原始檔案。','載入中…'],
 en:['Close','Download','Previous page','Next page','Plain text preview','Could not decode this page. Download the original file.','Loading…'],
 fr:['Fermer','Télécharger','Page précédente','Page suivante','Aperçu texte brut','Impossible de lire cette page. Téléchargez le fichier original.','Chargement…'],
 ja:['閉じる','ダウンロード','前のページ','次のページ','プレーンテキスト表示','このページを読み込めません。元のファイルをダウンロードしてください。','読み込み中…'],
 es:['Cerrar','Descargar','Página anterior','Página siguiente','Vista de texto plano','No se pudo leer la página. Descarga el archivo original.','Cargando…'],
 hi:['बंद करें','डाउनलोड','पिछला पृष्ठ','अगला पृष्ठ','सादा पाठ पूर्वावलोकन','पृष्ठ पढ़ा नहीं जा सका। मूल फ़ाइल डाउनलोड करें।','लोड हो रहा है…'],
};
const pageBytes=TEXT_PLUGIN_POLICY.chunkBytes;
const continuation=b=>(b&0xc0)===0x80;
export async function textWindow(read,size,page){
 const begin=page*pageBytes,end=Math.min(size,begin+pageBytes),lo=Math.max(0,begin-3),hi=Math.min(size,end+3);
 if(begin===end)return {text:'',begin,end};
 const bytes=await read(lo,hi);
 if(!(bytes instanceof Uint8Array)||bytes.length!==hi-lo)throw Error('TEXT_RANGE_INVALID');
 let a=begin-lo,b=end-lo;
 // A split codepoint is assigned to its preceding page. Move each boundary
 // forward to the next lead byte, consistently, so no character is duplicated.
 while(a<bytes.length&&continuation(bytes[a]))a++;
 while(b<bytes.length&&continuation(bytes[b]))b++;
 return {text:new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(a,b)),begin:lo+a,end:lo+b};
}
export function createTextViewer({language='en',icon,openModal,dialogClass}={}){
 const create=(tag,cls)=>Object.assign(document.createElement(tag),{className:cls});
 const d=create('dialog','textv');if(dialogClass)d.classList.add(dialogClass);d.dataset.localViewer='';d.setAttribute('aria-labelledby','textv-title');
 const head=create('header','textv-header'),title=create('strong','textv-title');title.id='textv-title';
 const close=create('button','textv-button'),save=create('button','textv-button'),prev=create('button','textv-button'),next=create('button','textv-button');
 const pane=create('pre','textv-content');pane.tabIndex=0;
 const foot=create('footer','textv-footer'),position=create('span','textv-position');position.setAttribute('aria-live','polite');
 close.innerHTML=icon('close');save.innerHTML=icon('download');prev.innerHTML=icon('back');next.innerHTML=icon('back');next.classList.add('textv-forward');
 head.append(close,title,save);foot.append(prev,position,next);d.append(head,pane,foot);document.body.append(d);
 for(const el of d.querySelectorAll('.textv-title,.textv-position')){el.dataset.overflowTip='touch';el.tabIndex=0;}
 const stopOverflowTips=bindOverflowTips(d);
 let lang=language,current=null,index=0,epoch=0,busy=false,disposed=false;
 const tr=i=>(words[lang]||words.en)[i];
 function labels(){for(const [b,i] of [[close,0],[save,1],[prev,2],[next,3]]){b.title=tr(i);b.setAttribute('aria-label',tr(i))}pane.setAttribute('aria-label',tr(4))}
 function controls(){const count=Math.max(1,Math.ceil((current?.file.size??0)/pageBytes));prev.disabled=busy||index<=0;next.disabled=busy||index>=count-1;save.disabled=!current;position.textContent=current?(index+1)+' / '+count:''}
 async function render(page){
  if(!current||disposed)return;const token=++epoch,active=current;index=page;busy=true;controls();pane.textContent=tr(6);
  try{
   const result=await textWindow(active.read,active.file.size,page);
   if(token!==epoch||current!==active||!active.alive()||!d.open)return;
   pane.textContent=result.text;pane.scrollTop=0;pane.scrollLeft=0;
  }catch{if(token===epoch&&current===active)pane.textContent=tr(5)}
  finally{if(token===epoch){busy=false;controls()}}
 }
 close.onclick=()=>d.close();prev.onclick=()=>void render(index-1);next.onclick=()=>void render(index+1);
 save.onclick=async()=>{const active=current;if(!active||!active.alive())return;save.disabled=true;try{await active.download()}catch{if(current===active)pane.textContent=tr(5)}finally{if(current===active)save.disabled=false}};
 function clear(){current?.session.close();epoch++;current=null;busy=false;pane.textContent='';title.textContent='';controls()}
 d.addEventListener('close',()=>{if(!d.open)clear()});
 labels();
 return Object.freeze({
  open(file,{read,download,alive=()=>true}){if(disposed||!alive()||!Number.isSafeInteger(file.size)||file.size<0)return false;
   const session=createViewerReadSession(file.size,read,{alive:()=>d.open&&alive()});
   current?.session.close();current={file,read:session.read,download,alive,session};title.textContent=file.name;index=0;labels();if(!d.open){if(openModal)openModal(d);else d.showModal()}void render(0);return true},
  close(){clear();if(d.open)d.close()},
  setLanguage(nextLanguage){lang=nextLanguage;labels()},
  dispose(){disposed=true;stopOverflowTips();clear();if(d.open)d.close();d.remove()},
 });
}
