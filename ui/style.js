/* Appearance is orthogonal to ClusterPalette. Only the host persists the style. */
(function(root){
  'use strict';
  const storageKey='cluster-o2-style',settingsKey='cluster-o2-style-settings-v1';
  const readSettings=value=>{try{return root.ClusterTone?.normalize(JSON.parse(value||'{}')?.starlight)||null}catch{return root.ClusterTone?.normalize()||null}};
  let settings=readSettings(null);
  try{settings=readSettings(localStorage.getItem(settingsKey))}catch{}
  function getSettings(id){return id==='starlight'&&settings?{...settings}:null}
  function setSettings(id,value,{persist=true}={}){
    if(id!=='starlight'||!root.ClusterTone)return null;
    const next=root.ClusterTone.normalize(value),changed=JSON.stringify(next)!==JSON.stringify(settings);
    settings=next;
    if(persist)try{localStorage.setItem(settingsKey,JSON.stringify({starlight:next}))}catch{}
    if(changed){
      root.ClusterPalette?.refreshStyle();
      document.dispatchEvent(new CustomEvent('cluster-style-settings-change',{detail:id}));
    }
    return getSettings(id);
  }
  const styles=Object.freeze([
    Object.freeze({id:'none',labels:Object.freeze(['無風格','No style','Sans style','スタイルなし','Sin estilo','कोई शैली नहीं'])}),
    Object.freeze({id:'starlight',labels:Object.freeze(['星空風格','Starlight','Ciel étoilé','星空','Cielo estrellado','तारों भरी शैली']),file:'starlight.css'})
  ]);
  const labels={
    palette:['自訂配色','Colors','Couleurs','配色','Colores','रंग'],
    style:['自訂風格','Styles','Styles','スタイル','Estilos','शैली'],
    previous:['上一頁','Previous','Précédent','前へ','Anterior','पिछला'],
    next:['下一頁','Next','Suivant','次へ','Siguiente','अगला']
  };
  const source=document.currentScript?.src||document.baseURI;
  const normalize=id=>styles.some(s=>s.id===id)?id:'none';
  let current='none',listening=false,surfaceVisible=true,rendererLoading=false;
  function syncRenderer(){
    if(current!=='starlight'){root.ClusterStarlight?.stop();return}
    if(root.ClusterStarlight){root.ClusterStarlight.start(surfaceVisible);return}
    if(rendererLoading)return;
    rendererLoading=true;
    const script=document.createElement('script');
    script.src=new URL('starlight.js',source).href;script.async=true;script.dataset.clusterStyleRenderer='starlight';
    script.addEventListener('load',()=>{rendererLoading=false;if(root.ClusterStarlight)syncRenderer()},{once:true});
    script.addEventListener('error',()=>{rendererLoading=false;script.remove()},{once:true});
    document.head.append(script);
  }
  function syncVisibility(){
    if(!surfaceVisible||document.hidden)document.documentElement.dataset.clusterStylePaused='';
    else delete document.documentElement.dataset.clusterStylePaused;
    root.ClusterStarlight?.setVisible(surfaceVisible);
  }
  document.addEventListener?.('visibilitychange',syncVisibility);
  function setVisible(value){surfaceVisible=Boolean(value);syncVisibility()}
  const loaded=new Set();
  function apply(id,{persist=true}={}){
    id=normalize(id);
    const style=styles.find(s=>s.id===id);
    if(style.file&&!loaded.has(id)){
      const link=document.createElement('link');
      link.rel='stylesheet';link.href=new URL(style.file,source).href;
      link.dataset.clusterStyleSheet=id;
      link.addEventListener('error',()=>{loaded.delete(id);link.remove()},{once:true});
      loaded.add(id);document.head.append(link);
    }
    const changed=current!==id||document.documentElement.dataset.clusterStyle!==id;
    current=id;document.documentElement.dataset.clusterStyle=id;
    syncRenderer();
    if(persist)try{localStorage.setItem(storageKey,id)}catch{}
    if(changed)document.dispatchEvent(new CustomEvent('cluster-style-change',{detail:id}));
    return id;
  }
  function restore(){
    let value;try{value=localStorage.getItem(storageKey)}catch{}
    apply(value,{persist:false});
    if(!listening){
      listening=true;
      root.addEventListener('storage',event=>{
        if(event.key===settingsKey||event.key===null)setSettings('starlight',readSettings(event.key===null?null:event.newValue),{persist:false});
        if(event.key===storageKey||event.key===null)apply(event.key===null?null:event.newValue,{persist:false});
      });
    }
    return current;
  }
  const editorLabels={
    title:['風格設定','Style settings','Réglages du style','スタイル設定','Ajustes de estilo','शैली सेटिंग'],
    edit:['長按或按右鍵編輯','Long press or right-click to edit','Appui long ou clic droit pour modifier','長押しまたは右クリックで編集','Mantén pulsado o haz clic derecho para editar','बदलने के लिए देर तक दबाएँ या दायाँ क्लिक करें'],
    reset:['還原預設','Reset defaults','Rétablir','初期化','Restablecer','डिफ़ॉल्ट बहाल करें'],
    close:['關閉','Close','Fermer','閉じる','Cerrar','बंद करें'],
    cancel:['取消','Cancel','Annuler','キャンセル','Cancelar','रद्द करें'],
    save:['儲存','Save','Enregistrer','保存','Guardar','सहेजें'],
    hue:['基準色相','Base hue','Teinte de base','基準色相','Tono base','मूल रंग'],
    lightness:['基準明度','Base lightness','Luminosité','基準明度','Luminosidad','मूल प्रकाश'],
    saturation:['飽和度','Saturation','Saturation','彩度','Saturación','संतृप्ति'],
    spacing:['色階間距','Tone spacing','Écart tonal','階調間隔','Intervalo tonal','टोन अंतर'],
    glow:['光暈強度','Glow strength','Intensité du halo','光の強さ','Intensidad del brillo','चमक की तीव्रता'],
    notes:['我的筆記','My notes','Mes notes','マイノート','Mis notas','मेरे नोट्स'],
    create:['建立筆記','Create','Créer','作成','Crear','बनाएँ'],
    permissions:['權限統一','Permissions','Autorisations','権限','Permisos','अनुमतियाँ'],
    backup:['本地備份','Backup','Sauvegarde','バックアップ','Copia','बैकअप'],
    trash:['回收站','Trash','Corbeille','ごみ箱','Papelera','कूड़ेदान'],
    search:['搜尋筆記專案…','Search notes…','Rechercher…','ノートを検索…','Buscar notas…','नोट खोजें…'],
    local:['本機筆記','Local note','Note locale','ローカルノート','Nota local','स्थानीय नोट']
  };
  function bindDialog({language,showPalette}){
    const dialog=document.getElementById('paletteDialog');
    const head=dialog.querySelector('.palhead'),title=document.getElementById('palTitle');
    const presets=document.getElementById('presets'),custom=document.getElementById('customPanel');
    let tab='palette',page=0,renderedPage=-1;
    const make=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=text;return el};
    const button=(cls,id)=>{const el=make('button',cls);el.type='button';el.id=id;return el};
    const switcher=make('div','appearance-switch');switcher.setAttribute('role','group');
    const paletteTab=button('appearance-tab','appearancePaletteTab'),styleTab=button('appearance-tab','appearanceStyleTab');
    switcher.append(paletteTab,styleTab);title.classList.add('appearance-label');
    head.insertBefore(switcher,document.getElementById('palClose'));
    const panel=make('div','appearance-styles');panel.id='appearanceStylePanel';panel.hidden=true;
    const grid=make('div','palgrid appearance-style-grid');grid.id='appearanceStyleGrid';
    const pager=make('div','appearance-pager');
    const prev=button('appearance-page','appearancePrevious'),next=button('appearance-page','appearanceNext');
    const indicator=make('span','appearance-page-count');indicator.id='appearancePageCount';indicator.setAttribute('aria-live','polite');
    pager.append(prev,indicator,next);panel.append(grid,pager);presets.after(panel);
    // The editor is lazy, uses a local draft and never persists a preview.
    let editor,editingCard,draft,previewFrame=0;
    const langIndex=()=>Math.max(0,Math.min(5,Number(language())||0));
    const word=key=>editorLabels[key][langIndex()];
    function buildEditor(){
      const modal=make('dialog','appearance-tone-editor');modal.id='styleToneDialog';
      modal.setAttribute('aria-labelledby','styleToneTitle');
      const top=make('div','appearance-tone-head'),heading=make('h2');heading.id='styleToneTitle';
      const restore=button('appearance-tone-icon','styleToneReset'),close=button('appearance-tone-icon','styleToneClose');
      restore.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5"/></svg>';
      close.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>';
      top.append(heading,restore,close);
      const preview=make('div','appearance-tone-preview');preview.id='styleTonePreview';preview.setAttribute('aria-hidden','true');
      const previewTitle=make('strong','appearance-tone-preview-title');
      const actions=make('div','appearance-tone-preview-actions');
      const actionLabels=['create','permissions','backup','trash'].map(key=>{const el=make('span');actions.append(el);return [key,el]});
      const search=make('div','appearance-tone-preview-search'),note=make('div','appearance-tone-preview-note');
      const icon=make('span','appearance-tone-note-icon','▤'),copy=make('div'),sample=make('strong','','Cluster'),local=make('small');
      copy.append(sample,local);note.append(icon,copy);preview.append(previewTitle,actions,search,note);
      const swatches=make('div','appearance-tone-swatches');swatches.setAttribute('aria-hidden','true');
      const roles=['base','environment','container','control','floating','selected'];
      for(const role of roles){const tile=make("span");tile.style.backgroundColor="var(--tone-"+role+")";swatches.append(tile)}
      preview.append(swatches);
      const controls=make('div','appearance-tone-controls'),inputs={};
      for(const [key,range] of Object.entries(root.ClusterTone.ranges)){
        const field=make('label','appearance-tone-field'+(key==='hue'?' appearance-tone-hue':''));
        const line=make('span','appearance-tone-field-head'),name=make('span'),output=make('output');
        const input=make('input');input.type='range';input.id='styleTone-'+key;input.min=range[0];input.max=range[1];input.step=1;
        output.htmlFor=input.id;field.htmlFor=input.id;line.append(name,output);field.append(line,input);controls.append(field);
        inputs[key]={input,name,output};
        input.addEventListener('input',()=>{draft[key]=Number(input.value);displayValues();queuePreview()});
      }
      const footer=make('div','appearance-tone-footer'),cancel=button('','styleToneCancel'),save=button('','styleToneSave');
      footer.append(cancel,save);modal.append(top,preview,controls,footer);document.body.append(modal);
      function translate(){
        heading.textContent=styles.find(s=>s.id==='starlight').labels[langIndex()]+' · '+word('title');
        for(const [el,key] of [[restore,'reset'],[close,'close']]){el.title=word(key);el.setAttribute('aria-label',word(key))}
        cancel.textContent=word('cancel');save.textContent=word('save');
        previewTitle.textContent=word('notes');search.textContent=word('search');local.textContent=word('local');
        for(const [key,el] of actionLabels)el.textContent=word(key);
        for(const [key,{name}] of Object.entries(inputs))name.textContent=word(key);
      }
      function displayValues(){for(const [key,{input,output}] of Object.entries(inputs)){input.value=String(draft[key]);output.value=draft[key]+(key==='hue'?'°':'%')}}
      function paint(){
        if(!draft)return;
        const hex=document.getElementById('bg').value;
        const {vars}=root.ClusterPalette.derive(hex,draft);
        for(const [key,value] of Object.entries(vars))preview.style.setProperty('--'+key,value);
      }
      function queuePreview(){if(!previewFrame)previewFrame=requestAnimationFrame(()=>{previewFrame=0;paint()})}
      restore.addEventListener('click',()=>{draft={...root.ClusterTone.defaults};displayValues();queuePreview()});
      close.addEventListener('click',()=>modal.close());cancel.addEventListener('click',()=>modal.close());
      save.addEventListener('click',()=>{setSettings('starlight',draft);modal.close()});
      modal.addEventListener('close',()=>{if(previewFrame)cancelAnimationFrame(previewFrame);previewFrame=0;draft=null;editingCard?.focus();editingCard=null});
      return {modal,translate,displayValues,paint};
    }
    function openEditor(item){
      if(!dialog.open||item.dataset.styleOption!=='starlight')return;
      editor ||= buildEditor();
      if(editor.modal.open)return;
      editingCard=item;draft=getSettings('starlight');
      editor.translate();editor.displayValues();editor.paint();editor.modal.showModal();
    }
    function bindLongPress(item,style){
      if(style.id!=='starlight'){item.addEventListener('click',()=>{apply(style.id);refresh()});return}
      let pointer=null,timer=0,x=0,y=0,suppress=false;
      function stop(){if(timer)clearTimeout(timer);timer=0;pointer=null}
      function edit(){stop();suppress=true;openEditor(item)}
      item.addEventListener('pointerdown',e=>{
        if(e.button!==0||!e.isPrimary)return;
        stop();suppress=false;pointer=e.pointerId;x=e.clientX;y=e.clientY;
        timer=setTimeout(edit,500);
      });
      item.addEventListener('pointermove',e=>{if(pointer===e.pointerId&&Math.hypot(e.clientX-x,e.clientY-y)>10){stop();suppress=true}});
      item.addEventListener('pointerleave',e=>{if(pointer===e.pointerId){stop();suppress=true}});
      item.addEventListener('pointercancel',()=>{stop();suppress=true});
      item.addEventListener('pointerup',stop);
      item.addEventListener('contextmenu',e=>{e.preventDefault();edit()});
      item.addEventListener('keydown',e=>{if(e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10')){e.preventDefault();openEditor(item)}});
      item.addEventListener('click',e=>{if(suppress&&e.detail!==0){suppress=false;return}apply(style.id);refresh()});
    }
    const pageSize=9;
    function renderGrid(){
      if(renderedPage===page)return;
      renderedPage=page;grid.replaceChildren();
      const items=styles.slice(page*pageSize,(page+1)*pageSize);
      for(let i=0;i<pageSize;i++){
        const style=items[i];
        const item=style?button('palitem appearance-style-item','appearanceStyle-'+style.id):make('div','palitem appearance-placeholder');
        const swatch=make('div','swatch appearance-swatch');
        const mini=make('div','mini');
        mini.append(make('i','appearance-mini-first'),make('i','appearance-mini-second'),make('i','appearance-mini-button'));
        swatch.append(make('i','appearance-mini-title'),mini);
        const text=make('span','appearance-style-name');
        item.append(swatch,text);
        if(style){
          item.dataset.styleOption=style.id;swatch.dataset.previewStyle=style.id;
          const tick=make('span','appearance-check','✓');tick.setAttribute('aria-hidden','true');swatch.append(tick);
          bindLongPress(item,style);
        }else{item.setAttribute('aria-hidden','true');text.textContent='\u00a0'}
        grid.append(item);
      }
    }
    function refresh(){
      const lang=Math.max(0,Math.min(5,Number(language())||0));
      paletteTab.textContent=labels.palette[lang];styleTab.textContent=labels.style[lang];
      switcher.setAttribute('aria-label',labels.palette[lang]+' / '+labels.style[lang]);
      paletteTab.setAttribute('aria-pressed',String(tab==='palette'));
      styleTab.setAttribute('aria-pressed',String(tab==='style'));
      panel.hidden=tab!=='style';
      if(tab==='style'){
        presets.hidden=true;custom.hidden=true;dialog.classList.remove('customdialog');
        title.textContent=labels.style[lang];
      }
      renderGrid();
      for(const item of grid.querySelectorAll('[data-style-option]')){
        const style=styles.find(s=>s.id===item.dataset.styleOption),selected=style.id===current;
        item.querySelector('.appearance-style-name').textContent=style.labels[lang];
        item.setAttribute('aria-pressed',String(selected));
        if(style.id==='starlight'){item.title=word('edit');item.setAttribute('aria-description',word('edit'));item.setAttribute('aria-haspopup','dialog')}
        item.querySelector('.swatch').classList.toggle('selected',selected);
        item.querySelector('.appearance-check').hidden=!selected;
      }
      if(editor?.modal.open)editor.translate();
      const pages=Math.max(1,Math.ceil(styles.length/pageSize));
      prev.textContent='‹ '+labels.previous[lang];next.textContent=labels.next[lang]+' ›';
      prev.disabled=page===0;next.disabled=page>=pages-1;indicator.textContent=(page+1)+' / '+pages;
    }
    function selectTab(value){
      tab=value;showPalette();refresh();
    }
    paletteTab.addEventListener('click',()=>selectTab('palette'));
    styleTab.addEventListener('click',()=>selectTab('style'));
    prev.addEventListener('click',()=>{if(page>0){page--;refresh()}});
    next.addEventListener('click',()=>{if(page+1<Math.ceil(styles.length/pageSize)){page++;refresh()}});
    document.addEventListener('cluster-style-change',refresh);
    const reset=()=>{tab='palette';page=0;showPalette();refresh()};
    refresh();
    return Object.freeze({refresh,reset});
  }
  root.ClusterStyle=Object.freeze({apply,restore,getCurrent:()=>current,list:()=>styles,bindDialog,setVisible,getSettings,setSettings});
})(globalThis);
