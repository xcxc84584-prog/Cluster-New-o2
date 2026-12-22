// Mind Map Note V2: account-scoped local project list; editor remains intentionally blank.
const instances=new WeakMap();
const labels={
 title:['我的筆記','My notes','Mes notes','マイノート','Mis notas','मेरे नोट्स'],
 create:['建立筆記','Create note','Créer une note','ノートを作成','Crear nota','नोट बनाएँ'],
 name:['筆記名稱','Note name','Nom de la note','ノート名','Nombre de la nota','नोट का नाम'],
 cancel:['取消','Cancel','Annuler','キャンセル','Cancelar','रद्द करें'],
 back:['返回筆記','Back to notes','Retour aux notes','ノートに戻る','Volver a notas','नोट्स पर वापस'],
 empty:['尚未建立筆記','No notes yet','Aucune note','ノートはまだありません','Aún no hay notas','अभी कोई नोट नहीं'],
 error:['無法儲存筆記，請檢查瀏覽器儲存空間。','Unable to save note. Check browser storage.','Enregistrement impossible.','保存できません。','No se pudo guardar.','नोट सहेजा नहीं जा सका।']
};
const tr=(key,lang)=>labels[key]?.[Math.max(0,Math.min(5,Number(lang)||0))]||key;
const icon=(path)=>'<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+path+'</svg>';
const plus=icon('<path d="M12 5v14M5 12h14"/>');
const arrow=icon('<path d="m15 18-6-6 6-6"/>');
const book=icon('<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 3v18M12 9h5M12 13h5"/>');
function installStyle(host){
 const style=document.createElement('style');style.textContent=`
 #notesWorkspace{width:auto!important;max-width:none!important;min-height:calc(100dvh - var(--workspace-header-end,66px));padding:clamp(14px,3vw,32px)!important;background:var(--bg);color:var(--fg)}
 #notesWorkspace .note-shell{max-width:1100px;margin:0 auto}
 #notesWorkspace .note-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 22px;flex-wrap:wrap}
 #notesWorkspace .note-head h2{margin:0;font-size:clamp(19px,2.4vw,25px);font-weight:650}
 #notesWorkspace .note-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:42px;padding:9px 15px;border:1px solid var(--border);border-radius:10px;background:var(--panel);color:var(--fg);cursor:pointer}
 #notesWorkspace .note-btn:hover,#notesWorkspace .note-card:hover{background:var(--hover)}
 #notesWorkspace .note-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,260px),1fr));gap:12px}
 #notesWorkspace .note-card{width:100%;min-height:90px;display:flex;align-items:center;gap:13px;text-align:left;border:1px solid var(--border);border-radius:12px;background:var(--panel);color:var(--fg);padding:16px;cursor:pointer;overflow-wrap:anywhere}
 #notesWorkspace .note-card span{min-width:0;overflow-wrap:anywhere}
 #notesWorkspace .note-empty{color:var(--muted);padding:36px 0;text-align:center}
 #notesWorkspace .note-editor{min-height:calc(100dvh - var(--workspace-header-end,66px) - 64px)}
 #notesWorkspace .note-editor-head{display:flex;align-items:center;gap:12px;margin-bottom:14px}
 #notesWorkspace .note-editor-head strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
 #notesWorkspace .note-editor-blank{min-height:60dvh}
 #notesWorkspace .note-dialog{border:1px solid var(--border);border-radius:16px;background:var(--panel);color:var(--fg);width:min(420px,calc(100vw - 28px));padding:20px}
 #notesWorkspace .note-dialog::backdrop{background:#0007}
 #notesWorkspace .note-dialog form{display:grid;gap:14px}
 #notesWorkspace .note-dialog input{width:100%;min-height:44px;border:1px solid var(--border);border-radius:9px;background:var(--bg);color:var(--fg);padding:10px}
 #notesWorkspace .note-dialog menu{display:flex;justify-content:flex-end;gap:8px;margin:0;padding:0}
 #notesWorkspace :is(button,input):focus-visible{outline:2px solid var(--fg);outline-offset:2px}
 @media(max-width:480px){#notesWorkspace .note-head{align-items:flex-start}#notesWorkspace .note-btn{min-height:44px}}
 `;host.append(style);return style;
}
export function attachMindMapNote(host,{accountId,language=0}={}){
 if(!host||host.localName!=='main')throw new TypeError('Invalid note workspace host');
 const existing=instances.get(host);if(existing)return existing;
 if(typeof accountId!=='string'||!accountId)throw new TypeError('Missing account scope');
 const key='cluster-o2:mind-map-notes:v1:'+accountId;
 let lang=Number(language)||0,active=null,disposed=false;
 let notes=[];try{const saved=JSON.parse(localStorage.getItem(key)||'[]');if(Array.isArray(saved))notes=saved.filter(x=>x&&typeof x.id==='string'&&typeof x.name==='string').slice(0,1000)}catch{}
 const style=installStyle(host);
 const shell=document.createElement('div');shell.className='note-shell';host.append(shell);host.dataset.noteMounted='true';
 const make=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
 const btn=(label,svg,fn)=>{const b=make('button','note-btn');b.type='button';b.innerHTML=svg;const s=make('span','',label);b.append(s);b.addEventListener('click',fn);return b};
 const dialog=make('dialog','note-dialog');dialog.setAttribute('aria-modal','true');const form=make('form');form.method='dialog';
 const heading=make('h2');const input=make('input');input.type='text';input.required=true;input.maxLength=120;
 const menu=make('menu');const cancel=make('button','note-btn');cancel.type='button';cancel.addEventListener('click',()=>dialog.close());
 const submit=make('button','note-btn');submit.type='submit';menu.append(cancel,submit);form.append(heading,input,menu);dialog.append(form);host.append(dialog);
 const error=make('p');error.setAttribute('role','alert');error.hidden=true;host.append(error);
 function localize(){heading.textContent=tr('create',lang);input.placeholder=tr('name',lang);input.setAttribute('aria-label',tr('name',lang));cancel.textContent=tr('cancel',lang);submit.textContent=tr('create',lang);render()}
 function render(){
  shell.replaceChildren();error.hidden=true;
  if(active){
   const editor=make('div','note-editor');const head=make('div','note-editor-head');
   head.append(btn(tr('back',lang),arrow,()=>{active=null;render()}),make('strong','',active.name));
   const blank=make('div','note-editor-blank');editor.append(head,blank);shell.append(editor);return;
  }
  const head=make('div','note-head');head.append(make('h2','',tr('title',lang)),btn(tr('create',lang),plus,()=>{input.value='';dialog.showModal();input.focus()}));
  shell.append(head);
  if(!notes.length){shell.append(make('p','note-empty',tr('empty',lang)));return}
  const grid=make('div','note-grid');for(const note of notes){
   const card=make('button','note-card');card.type='button';card.innerHTML=book;
   card.append(make('span','',note.name));card.addEventListener('click',()=>{active=note;render()});grid.append(card);
  }shell.append(grid);
 }
 form.addEventListener('submit',e=>{
  e.preventDefault();const name=input.value.trim();if(!name)return;
  const note={id:globalThis.crypto?.randomUUID?.()||String(Date.now())+'-'+Math.random().toString(36).slice(2),name};
  const next=[note,...notes];try{localStorage.setItem(key,JSON.stringify(next))}catch{error.textContent=tr('error',lang);error.hidden=false;dialog.close();return}
  notes=next;active=note;dialog.close();render();
 });
 const instance={setLanguage(value){lang=Number(value)||0;localize()},dispose(){if(disposed)return;disposed=true;if(dialog.open)dialog.close();shell.remove();dialog.remove();error.remove();style.remove();delete host.dataset.noteMounted;instances.delete(host)}};
 instances.set(host,instance);localize();return instance;
}
