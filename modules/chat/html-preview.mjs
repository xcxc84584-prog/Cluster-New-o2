// Lazy HTML preview. Never mount author markup into the Cluster document.
export const HTML_PREVIEW_MAX_BYTES=2*1024*1024;
export const isHtmlPreviewFile=name=>/\.html?$/i.test(String(name||''));
const POLICY="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none';";
const meta=policy=>'<meta http-equiv="Content-Security-Policy" content="'+policy+'">';
const prefix='<!doctype html><meta charset="utf-8">';
function base64(bytes){
 let s='';
 for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));
 return btoa(s);
}
const consoleBridge=`(()=>{let count=0;const send=(level,args)=>{if(count++>=200)return;try{parent.postMessage({kind:'cluster-preview-log',level,text:Array.from(args,x=>{try{return typeof x==='string'?x.slice(0,2000):typeof x==='object'&&x!==null?'[object]':String(x).slice(0,2000)}catch{return '[unprintable]'}}).slice(0,10).join(' ').slice(0,2000)},'*')}catch{}};for(const level of ['log','info','warn','error','debug']){const fn=console[level];console[level]=(...a)=>{send(level,a);try{fn.apply(console,a)}catch{}}}addEventListener('error',e=>send('error',[e.message||'Resource blocked']));addEventListener('unhandledrejection',e=>send('error',[e.reason]));})();`;
const script=s=>'<script>'+s+'</script>';
export function buildHtmlPreview(source){
 const bytes=new TextEncoder().encode(String(source));
 if(bytes.length>HTML_PREVIEW_MAX_BYTES)throw Object.assign(new Error('HTML_PREVIEW_LIMIT'),{code:'HTML_PREVIEW_LIMIT'});
 const child=prefix+meta(POLICY+" frame-src 'none';")+script(consoleBridge)+String(source);
 return 'data:text/html;charset=utf-8;base64,'+base64(new TextEncoder().encode(child));
}
export function mountHtmlPreview(host,source,{title='HTML',onLog=()=>{}}={}){
 const url=buildHtmlPreview(source);
 const frame=host.ownerDocument.createElement('iframe');
 frame.setAttribute('sandbox','allow-scripts');
 frame.setAttribute('referrerpolicy','no-referrer');
 frame.setAttribute('allow',"camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; payment 'none'; usb 'none'");
 frame.title=title;
 const win=host.ownerDocument.defaultView;
 let count=0;
 const listener=e=>{
  const d=e.data;
  if(e.source!==frame.contentWindow||e.origin!=='null'||!d||d.kind!=='cluster-preview-log'||!['log','info','warn','error','debug'].includes(d.level)||typeof d.text!=='string'||count++>=200)return;
  onLog(d.level,d.text.slice(0,2000));
 };
 win.addEventListener('message',listener);
 const initialize=()=>frame.contentWindow?.postMessage({kind:'cluster-preview-init',url},'*');
 frame.addEventListener('load',initialize,{once:true});
 // A real same-origin resource has its own narrow response CSP. A srcdoc
 // shell would inherit Cluster's frame-src/default-src and block data frames.
 frame.src=new URL('./html-preview-frame.html',import.meta.url).href;
 host.replaceChildren(frame);
 return ()=>{frame.removeEventListener('load',initialize);win.removeEventListener('message',listener);frame.remove()};
}
