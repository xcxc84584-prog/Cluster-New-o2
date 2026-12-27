/* Appearance is orthogonal to ClusterPalette. Only the host persists the style. */
(function(root){
  'use strict';
  const storageKey='cluster-o2-style';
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
        if(event.key===storageKey||event.key===null)apply(event.key===null?null:event.newValue,{persist:false});
      });
    }
    return current;
  }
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
          item.addEventListener('click',()=>{apply(style.id);refresh()});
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
        item.querySelector('.swatch').classList.toggle('selected',selected);
        item.querySelector('.appearance-check').hidden=!selected;
      }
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
  root.ClusterStyle=Object.freeze({apply,restore,getCurrent:()=>current,list:()=>styles,bindDialog,setVisible});
})(globalThis);
