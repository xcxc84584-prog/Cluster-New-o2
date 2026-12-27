// Shared minimal viewer shell helpers (PRD-04).
// Uses relative imports / zero build-only paths so both repo-root fixtures and
// Worker dist assets load identically. Never mutates viewer-specific markup or APIs.
export const VIEWER_LANGUAGES=Object.freeze(['zh','en','fr','ja','es','hi']);

export function normalizeViewerLang(language,supported=VIEWER_LANGUAGES){
 const code=typeof language==='number'
  ?supported[language]
  :typeof language==='string'&&/^[0-5]$/.test(language)
   ?supported[Number(language)]
   :String(language??'en').toLowerCase().split('-')[0];
 return supported.includes(code)?code:'en';
}

export function formatByteSize(bytes,lang='en'){
 const size=Number.isSafeInteger(bytes)&&bytes>=0?bytes:0;
 const locale=lang==='zh'?'zh-TW':lang;
 if(size<1024)return size+' B';
 if(size<1024*1024)return new Intl.NumberFormat(locale,{maximumFractionDigits:1}).format(size/1024)+' KiB';
 return new Intl.NumberFormat(locale,{maximumFractionDigits:2}).format(size/(1024*1024))+' MiB';
}

export function formatDecimalSize(bytes,lang='en'){
 const size=Number.isSafeInteger(bytes)&&bytes>=0?bytes:0;
 const locale=lang==='zh'?'zh-TW':lang;
 if(size<1000)return size+' B';
 if(size<1000000)return new Intl.NumberFormat(locale,{maximumFractionDigits:1}).format(size/1000)+' kB';
 return new Intl.NumberFormat(locale,{minimumFractionDigits:1,maximumFractionDigits:1}).format(size/1000000)+' MB';
}

export function positionDialogViewport(dialog,viewportHost=window,prefix='mdv'){
 if(!dialog?.open)return;
 const v=viewportHost?.visualViewport;
 const frame=viewportHost===window?{left:0,top:0}:(window.frameElement?.getBoundingClientRect()||{left:0,top:0});
 const x=(v?.offsetLeft??0)-frame.left,y=(v?.offsetTop??0)-frame.top;
 const left=Math.min(innerWidth,Math.max(0,x)),top=Math.min(innerHeight,Math.max(0,y));
 const right=Math.min(innerWidth,x+(v?.width??viewportHost?.innerWidth??innerWidth));
 const bottom=Math.min(innerHeight,y+(v?.height??viewportHost?.innerHeight??innerHeight));
 dialog.style.setProperty(`--${prefix}-visible-left`,left+'px');
 dialog.style.setProperty(`--${prefix}-visible-top`,top+'px');
 dialog.style.setProperty(`--${prefix}-visible-width`,Math.max(0,right-left)+'px');
 dialog.style.setProperty(`--${prefix}-visible-height`,Math.max(0,bottom-top)+'px');
}

export function watchDialogViewport(dialog,getHost,prefix){
 let host=null;
 const position=()=>positionDialogViewport(dialog,host||getHost(),prefix);
 const attach=()=>{
  detach();
  host=getHost();
  host?.visualViewport?.addEventListener('resize',position);
  host?.visualViewport?.addEventListener('scroll',position);
  window.addEventListener('resize',position);
  position();
 };
 const detach=()=>{
  host?.visualViewport?.removeEventListener('resize',position);
  host?.visualViewport?.removeEventListener('scroll',position);
  window.removeEventListener('resize',position);
  host=null;
 };
 return Object.freeze({position,attach,detach});
}

export function createSvgIcon(paths,{size=20,strokeWidth=1.8,className=''}={}){
 const ns='http://www.w3.org/2000/svg';
 const svg=document.createElementNS(ns,'svg');
 svg.setAttribute('viewBox','0 0 24 24');
 svg.setAttribute('aria-hidden','true');
 svg.setAttribute('focusable','false');
 if(size){svg.setAttribute('width',String(size));svg.setAttribute('height',String(size));}
 if(className)svg.setAttribute('class',className);
 svg.setAttribute('fill','none');
 svg.setAttribute('stroke','currentColor');
 svg.setAttribute('stroke-width',String(strokeWidth));
 svg.setAttribute('stroke-linecap','round');
 svg.setAttribute('stroke-linejoin','round');
 for(const d of Array.isArray(paths)?paths:[paths]){
  const p=document.createElementNS(ns,'path');
  p.setAttribute('d',d);
  svg.append(p);
 }
 return svg;
}

export function detectBgLuminance(el=document.documentElement){
 const probe=getComputedStyle(el).getPropertyValue('--bg').trim();
 if(!probe)return 1;
 const c=document.createElement('canvas').getContext('2d');
 if(!c)return 1;
 c.fillStyle='#ffffff';
 c.fillStyle=probe;
 const m=String(c.fillStyle).match(/^#([0-9a-f]{6})$/i);
 if(!m)return 1;
 const [r,g,b]=[0,2,4].map(i=>parseInt(m[1].slice(i,i+2),16)/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4);
 return 0.2126*r+0.7152*g+0.0722*b;
}

// A renderer borrows a byte-range reader for one open view. The source remains
// responsible for checking ownership, authorization and the version it captured.
export function createViewerReadSession(size,read,{alive=()=>true}={}){
 if(!Number.isSafeInteger(size)||size<0||typeof read!=='function')throw Error('VIEWER_SOURCE_INVALID');
 const controller=new AbortController(),{signal}=controller;
 function check(){
  signal.throwIfAborted();
  if(!alive())throw Error('VIEWER_SESSION_CLOSED');
 }
 return Object.freeze({
  async read(begin,end){
   check();
   if(!Number.isSafeInteger(begin)||!Number.isSafeInteger(end)||begin<0||end<begin||end>size)throw Error('VIEWER_RANGE_INVALID');
   if(begin===end)return new Uint8Array();
   const bytes=await read(begin,end,signal);
   check();
   if(!(bytes instanceof Uint8Array)||bytes.byteLength!==end-begin)throw Error('VIEWER_RANGE_INVALID');
   return bytes;
  },
  close(){controller.abort(Error('VIEWER_SESSION_CLOSED'))},
 });
}


// A bounded preview may stop inside a valid UTF-8 code point. Keep the
// decoder fatal for invalid bytes while dropping only the unfinished suffix.
export function decodeViewerText(bytes,{truncated=false}={}){
 return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes,{stream:truncated});
}
