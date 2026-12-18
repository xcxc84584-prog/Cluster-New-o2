import {OPERATIONS} from './index.mjs';
const words={
 mountTitle:['掛載本地路徑','Mount local path','Monter un chemin local','ローカルパスをマウント','Montar ruta local','स्थानीय पथ माउंट'],
 mount:['掛載','Mount','Monter','マウント','Montar','माउंट'],
 pick:['點擊掛載或拖放文件／資料夾','Mount or drop a file or folder','Monter ou déposer un fichier ou dossier','ファイル・フォルダーをドロップ','Montar o soltar archivo o carpeta','फ़ाइल या फ़ोल्डर छोड़ें'],
 file:['文件','File','Fichier','ファイル','Archivo','फ़ाइल'],folder:['資料夾','Folder','Dossier','フォルダー','Carpeta','फ़ोल्डर'],
 choose:['選擇本機資源','Choose local resource','Choisir une ressource','リソースを選択','Elegir recurso','स्थानीय संसाधन चुनें'],
 list:['權限清單','Permission list','Autorisations','権限一覧','Permisos','अनुमतियाँ'],
 search:['搜尋','Search','Rechercher','検索','Buscar','खोज'],
 all:['恢復全部授權','Restore all access','Rétablir les accès','一括アクセス復元','Restaurar accesos','सभी पहुँच बहाल करें'],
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
const modes=['-','Q','A'];
export async function mountPermissionPanel(host,{registry,mounts,language=0,picker=globalThis}){
 let lang=language,active=true,busy=false,editing=null,draft=null,progress=null,rows=[];const expanded=new Set(),descendants=new Map();
 const root=document.createElement('div');root.className='permission-panel';host.append(root);
 root.innerHTML='<section><h2 data-word="mountTitle"></h2><div class="pp-line"><input data-role="path" readonly><button data-role="mount" data-word="mount"></button></div><div class="pp-line pp-toolbar"><small data-role="summary"></small><button data-role="all" data-word="all"></button></div><p data-role="status" aria-live="polite"></p></section><section><div class="pp-line"><h2 data-word="list"></h2><input data-role="search"></div><div data-role="rows"></div></section><dialog data-role="picker"><div class="pp-line"><b data-word="choose"></b><button class="pp-close" data-close="picker">×</button></div><div class="pp-line"><button data-role="file" data-word="file"></button><button data-role="folder" data-word="folder"></button></div></dialog><dialog data-role="recover"><div class="pp-line"><b data-word="all"></b><button class="pp-close" data-close="recover">×</button></div><strong data-role="count"></strong><progress data-role="progress" max="1" value="0"></progress><p data-role="results" aria-live="polite"></p><button data-role="done" data-word="done"></button></dialog><dialog data-role="lost"><div class="pp-line"><b data-word="lost"></b><button class="pp-close" data-close="lost">×</button></div><p data-word="remount"></p></dialog><dialog data-role="editor"><div class="pp-line"><b data-word="edit"></b><button class="pp-close" data-close="editor">×</button></div><div class="pp-line"><span data-role="name"></span><button data-role="cycle"></button></div><div class="pp-cards" data-role="cards"></div><div class="pp-descriptions" data-role="descriptions"></div><div class="pp-save"><button data-role="cascade" data-word="cascade"></button><button data-role="save" data-word="save"></button></div></dialog>';
 const $=id=>root.querySelector('[data-role="'+id+'"]');
 const t=k=>words[k]?.[lang]||words[k]?.[1]||k;
 const btn=(label,click)=>{const b=document.createElement('button');b.textContent=label;b.onclick=click;return b;};
 const status=k=>{$('status').textContent=k?t(k):'';};
 function localize(){
   root.querySelectorAll('[data-word]').forEach(e=>e.textContent=t(e.dataset.word));
   root.querySelectorAll('[data-close]').forEach(e=>e.setAttribute('aria-label',t('close')));
   $('path').placeholder=t('pick');$('search').placeholder=t('search');
   draw();if(editing)drawEdit();if(progress)drawProgress();
 }
 function draw(){
   $('summary').textContent=t('remembered')+' '+rows.length+' · '+t('pending')+' '+rows.filter(r=>r.state!=='granted').length;
   $('all').disabled=!rows.length;
   $('mount').disabled=busy;
   const q=$('search').value.toLowerCase(),list=$('rows');list.replaceChildren();
   function renderRow(r,depth){
     const nested=descendants.get(r.id)||[];
     const matches=x=>x.name.toLowerCase().includes(q)||(descendants.get(x.id)||[]).some(matches);
     if(q&&!matches(r))return;
     const row=document.createElement('div');row.className='pp-row';row.style.paddingInlineStart=Math.min(depth,8)*12+'px';
     if(r.kind==='directory'&&typeof mounts.children==='function'){
       const toggle=btn(expanded.has(r.id)?'⌄':'›',()=>run(async()=>{
         if(expanded.has(r.id)){expanded.delete(r.id);draw();return;}
         descendants.set(r.id,await loadChildren(r.id));expanded.add(r.id);draw();
       }));
       toggle.disabled=busy||r.state!=='granted';toggle.setAttribute('aria-expanded',String(expanded.has(r.id)));toggle.setAttribute('aria-label',t(expanded.has(r.id)?'collapse':'expand')+' '+r.name);row.append(toggle);
     }
     const name=document.createElement('span');name.textContent=(r.kind==='directory'?'▱ ':'▤ ')+r.name;name.title=r.name;
     const code=r.state==='granted'?OPERATIONS.filter(op=>r.policy[op]!=='-').map(op=>op+r.policy[op]).join(' ')||'—':t(r.state);
     const tab=btn(code,()=>r.state==='granted'?openEditor(r):recover([r.rootId||r.id],r.state==='lost'));
     tab.disabled=busy;tab.dataset.state=r.state;row.append(name,tab);
     if(!depth){
       const remove=btn('×',()=>run(async()=>{await mounts.remove(r.id);expanded.clear();descendants.clear();await reload();}));remove.disabled=busy;remove.setAttribute('aria-label',t('remove')+' '+r.name);row.append(remove);
     }
     list.append(row);if(expanded.has(r.id))nested.forEach(x=>renderRow(x,depth+1));
   }
   rows.forEach(r=>renderRow(r,0));
   if(!list.childElementCount){const p=document.createElement('p');p.textContent=t('empty');list.append(p);}
 }
 async function loadChildren(id){return Promise.all((await mounts.children(id)).map(async r=>({...r,policy:await registry.get(r.id)})));}
 async function reload(){
   const next=await mounts.list();const updated=await Promise.all(next.map(async r=>({...r,policy:await registry.get(r.id)})));
   if(!active)return;rows=updated;
   async function refreshBranch(r){if(!expanded.has(r.id))return;if(r.state!=='granted'){expanded.delete(r.id);descendants.delete(r.id);return;}try{const kids=await loadChildren(r.id);descendants.set(r.id,kids);for(const child of kids)await refreshBranch(child);}catch{expanded.delete(r.id);descendants.delete(r.id);}}
   for(const r of rows)await refreshBranch(r);if(active)draw();
 }
 async function run(fn){if(busy||!active)return;busy=true;status(null);draw();try{await fn();}catch(e){if(e.name!=='AbortError'&&active)status('error');}finally{busy=false;if(active)draw();}}
 function drawProgress(){const p=progress;$('count').textContent=p.completed+' / '+p.total;$('progress').max=p.total||1;$('progress').value=p.completed;$('results').textContent=t(p.completed===p.total?'done':'running')+' · '+t('success')+' '+p.success+' · '+t('failed')+' '+p.failed;$('done').disabled=p.completed!==p.total;}
 async function recover(ids,retry){if(busy){if(!$('recover').open)$('recover').showModal();return;}await run(async()=>{
   progress={total:ids?.length??rows.length,completed:0,success:0,failed:0};drawProgress();if(!$('recover').open)$('recover').showModal();
   const result=await mounts.recover(ids,p=>{if(active){progress=p;drawProgress();}});
   await reload();
   if(active&&retry&&result.failed){$('recover').close();$('lost').showModal();}
 });}
 function openEditor(r){editing=r;draft={...r.policy};$('cascade').hidden=r.kind!=='directory'||typeof registry.setCascade!=='function';$('name').textContent=r.name;drawEdit();$('editor').showModal();}
 function drawEdit(){
   const next=(Math.min(...OPERATIONS.map(op=>modes.indexOf(draft[op])))+1)%3;
   $('cycle').textContent=['DENY','ALL','AUTO'][next];$('cycle').setAttribute('aria-label',t(['deny','ask','auto'][next]));
   $('cycle').onclick=()=>{OPERATIONS.forEach(op=>draft[op]=modes[next]);drawEdit();};
   $('cards').replaceChildren();$('descriptions').replaceChildren();
   OPERATIONS.forEach((op,i)=>{
     const m=modes.indexOf(draft[op]),key=['read','write','execute','delete'][i],desc=t(key)+' · '+t(['deny','ask','auto'][m]);
     const b=btn(['▣','?','ϟ'][m]+'\n'+op+draft[op],()=>{draft[op]=modes[(m+1)%3];drawEdit();$('cards').children[i].focus();});
     b.dataset.mode=m;b.setAttribute('aria-label',desc);$('cards').append(b);
     const d=document.createElement('span');d.textContent=op+draft[op]+' · '+desc;$('descriptions').append(d);
   });
 }
 async function save(cascade){await run(async()=>{if(cascade)await registry.setCascade(editing.id,draft);else await registry.set(editing.id,draft);$('editor').close();editing=null;await reload();});}
 $('save').onclick=()=>save(false);$('cascade').onclick=()=>save(true);
 $('search').oninput=draw;$('all').onclick=()=>recover(null,false);
 $('done').onclick=()=>$('recover').close();
 root.querySelectorAll('[data-close]').forEach(e=>e.onclick=()=>$(e.dataset.close).close());
 $('mount').onclick=()=>{
   if(typeof picker.showOpenFilePicker!=='function'&&typeof picker.showDirectoryPicker!=='function'){status('unsupported');return;}
   $('file').disabled=typeof picker.showOpenFilePicker!=='function';$('folder').disabled=typeof picker.showDirectoryPicker!=='function';
   $('picker').showModal();
 };
 async function choose(kind){$('picker').close();await run(async()=>{const h=kind==='file'?(await picker.showOpenFilePicker({multiple:false}))[0]:await picker.showDirectoryPicker();if(h){await mounts.mount(h);await reload();}});}
 $('file').onclick=()=>choose('file');$('folder').onclick=()=>choose('folder');
 $('path').ondragover=e=>e.preventDefault();
 $('path').ondrop=e=>{e.preventDefault();if(busy)return;const pending=[...e.dataTransfer.items].filter(i=>i.kind==='file'&&typeof i.getAsFileSystemHandle==='function').map(i=>i.getAsFileSystemHandle());if(!pending.length){status('unsupported');return;}run(async()=>{for(const h of await Promise.all(pending))if(h)await mounts.mount(h);await reload();});};
 localize();await run(async()=>{await mounts.refresh();await reload();});
 return Object.freeze({setLanguage(i){lang=i;localize();},dispose(){active=false;root.remove();}});
}
