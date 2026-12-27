/* Canvas artwork follows the supplied cluster_style_preview reference.
   Palette tokens remain owned by ClusterPalette; no content or layout changes. */
(function(root){
  'use strict';
  let canvas,ctx,observer,media,frame=null,visible=true,stars=[],w=0,h=0,dpr=0,accent,ink,nebulaColor,nebulaAlpha,nebula;
  const document=root.document;
  function cancel(){if(frame!==null){root.cancelAnimationFrame(frame);frame=null}}
  function resize(){
    const width=root.innerWidth,height=root.innerHeight,ratio=Math.min(root.devicePixelRatio||1,2);
    if(w===width&&h===height&&dpr===ratio)return;
    w=width;h=height;dpr=ratio;
    canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);
    ctx.setTransform(dpr,0,0,dpr,0,0);
    stars=Array.from({length:Math.min(160,Math.floor(w*h/3400))},()=>({
      x:Math.random()*w,y:Math.random()*h,r:.35+Math.random()*1.15,p:Math.random()*6.28,v:.3+Math.random()*.7
    }));
    nebula=null;
  }
  function colors(){
    const css=root.getComputedStyle(document.documentElement);
    const fg=css.getPropertyValue('--fg').trim()||css.getPropertyValue('--ink').trim();
    const dark=css.colorScheme==='dark'||/^rgb\(255,\s*255,\s*255\)$|^#(?:fff|ffffff)$/i.test(fg);
    // Same decorative tokens drive the appearance thumbnail, UI and Canvas.
    // Fallback colors are for the brief pre-palette initialization only.
    accent=css.getPropertyValue('--starlight-accent').trim()||(dark?'#82aeff':'#285bad');
    ink=css.getPropertyValue('--starlight-star').trim()||(dark?'#d2e2ff':'#285bad');
    const nextNebula=css.getPropertyValue('--starlight-nebula').trim()||(dark?'#356fef':'#376ed0');
    const opacity=css.getPropertyValue('--starlight-nebula-alpha').trim();
    nebulaAlpha=opacity?Math.max(0,Math.min(.18,Number(opacity)||0)):(dark?.18:.10);
    if(nebulaColor!==nextNebula||!nebula){
      nebulaColor=nextNebula;
      nebula=ctx.createRadialGradient(w*.8,h*.22,0,w*.8,h*.22,Math.max(w,h)*.65);
      nebula.addColorStop(0,nebulaColor);nebula.addColorStop(1,'transparent');
    }
  }
  function draw(t){
    ctx.clearRect(0,0,w,h);
    ctx.globalAlpha=nebulaAlpha;ctx.fillStyle=nebula;ctx.fillRect(0,0,w,h);
    for(const s of stars){
      const a=.22+.5*(.5+.5*Math.sin(t*.001*s.v+s.p));
      ctx.globalAlpha=a;ctx.fillStyle=s.r>1?accent:ink;
      ctx.beginPath();ctx.arc(s.x,s.y,s.r,0,Math.PI*2);ctx.fill();
      if(s.r>1.4){
        ctx.globalAlpha=a*.35;
        ctx.fillRect(s.x-3,s.y-.35,6,.7);ctx.fillRect(s.x-.35,s.y-3,.7,6);
      }
    }
    ctx.globalAlpha=1;
  }
  function tick(t){frame=null;if(!canvas||canvas.hidden||media.matches)return;draw(t);frame=root.requestAnimationFrame(tick)}
  function sync(){
    if(!canvas)return;
    canvas.hidden=!visible||document.hidden||document.documentElement.hasAttribute('data-map-attachment')||document.body.dataset.workspaceView==='chat';
    if(canvas.hidden){cancel();return}
    resize();colors();
    if(media.matches){cancel();draw(0)}
    else if(frame===null){draw(root.performance.now());frame=root.requestAnimationFrame(tick)}
  }
  function start(value=true){
    visible=Boolean(value);
    if(canvas){sync();return}
    canvas=document.createElement('canvas');ctx=canvas.getContext('2d');
    if(!ctx){canvas=null;return}
    canvas.dataset.clusterStarlight='';canvas.setAttribute('aria-hidden','true');
    canvas.style.cssText='position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:-1';
    document.body.prepend(canvas);
    media=root.matchMedia('(prefers-reduced-motion: reduce)');
    media.addEventListener('change',sync);
    root.addEventListener('resize',sync);
    document.addEventListener('visibilitychange',sync);
    observer=new MutationObserver(sync);
    observer.observe(document.documentElement,{attributes:true,attributeFilter:['style','data-map-attachment']});
    observer.observe(document.body,{attributes:true,attributeFilter:['data-workspace-view']});
    sync();
  }
  function stop(){
    if(!canvas)return;
    cancel();observer.disconnect();media.removeEventListener('change',sync);
    root.removeEventListener('resize',sync);document.removeEventListener('visibilitychange',sync);
    canvas.remove();canvas=ctx=observer=media=nebula=null;stars=[];w=h=dpr=0;
  }
  function setVisible(value){visible=Boolean(value);sync()}
  root.ClusterStarlight=Object.freeze({start,stop,setVisible});
})(globalThis);
