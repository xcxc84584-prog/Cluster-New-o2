import {EXTENSION_POLICY} from '../core/ai-main-core.mjs';
import {extError} from './api-registry.mjs';

const decoder=new TextDecoder('utf-8',{fatal:false});

function bytesToBase64(bytes){
 let binary='';
 const chunk=0x8000;
 for(let i=0;i<bytes.length;i+=chunk){
  binary+=String.fromCharCode(...bytes.subarray(i,i+chunk));
 }
 return btoa(binary);
}

function escapeScriptClose(text){
 return String(text).replace(/<\/script/gi,'<\\/script');
}

function safeJsonForScript(value){
 return escapeScriptClose(JSON.stringify(value)).replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
}

function isExternalUrl(url){
 const u=String(url||'').trim();
 return /^(https?:|\/\/|ftp:|javascript:|vbscript:)/i.test(u);
}

function resolveRelativePath(baseFile,rawRef){
 const ref=String(rawRef||'').trim().split('#')[0].split('?')[0];
 if(!ref||ref.startsWith('data:')||ref.startsWith('blob:')||isExternalUrl(ref))return null;
 const baseParts=baseFile.split('/');
 baseParts.pop();
 const clean=ref.replace(/\\/g,'/');
 if(clean.startsWith('/'))return null;
 const segments=[...baseParts,...clean.split('/')];
 const out=[];
 for(const seg of segments){
  if(!seg||seg==='.')continue;
  if(seg==='..'){
   if(!out.length)return null;
   out.pop();
  }else out.push(seg);
 }
 return out.join('/');
}

function inlineCssUrls(cssText,cssPath,filesMap){
 return cssText.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi,(full,quote,ref)=>{
  if(ref.startsWith('data:')||ref.startsWith('#'))return full;
  if(isExternalUrl(ref))return 'none';
  const resolved=resolveRelativePath(cssPath,ref);
  if(!resolved||!filesMap.has(resolved))return full;
  const f=filesMap.get(resolved);
  return `url("data:${f.mime};base64,${bytesToBase64(f.bytes)}")`;
 });
}

function textToBase64(text){
 return bytesToBase64(new TextEncoder().encode(text));
}

function inlineJsModuleImports(jsText,modulePath,filesMap,visiting=new Set()){
 if(visiting.has(modulePath))return jsText;
 const nextVisiting=new Set(visiting);
 nextVisiting.add(modulePath);
 const rewriteSpec=(full,specifier)=>{
  const ref=String(specifier||'').trim();
  if(!ref||ref.startsWith('data:')||ref.startsWith('blob:'))return full;
  if(isExternalUrl(ref))throw extError('EXTERNAL_IMPORT_BLOCKED',`External module import blocked: ${ref}`);
  if(!ref.startsWith('./')&&!ref.startsWith('../'))return full;
  const resolved=resolveRelativePath(modulePath,ref);
  if(!resolved||!filesMap.has(resolved))return full;
  const depSource=decoder.decode(filesMap.get(resolved).bytes);
  const rewritten=inlineJsModuleImports(depSource,resolved,filesMap,nextVisiting);
  const dataUrl=`data:text/javascript;base64,${textToBase64(rewritten)}`;
  return full.replace(specifier,dataUrl);
 };
 // Match static import/export ... from '...' and side-effect import '...'
 let out=jsText.replace(/(\b(?:import|export)\s+(?:type\s+)?(?:[^;'"`]*?\s+from\s+))(['"])([^'"]+)\2/g,(full,prefix,quote,spec)=>rewriteSpec(full,spec));
 out=out.replace(/(\bimport\s*)(['"])([^'"]+)\2/g,(full,prefix,quote,spec)=>rewriteSpec(full,spec));
 return out;
}

function sanitizeSrcset(srcsetValue,entryPath,filesMap){
 const parts=String(srcsetValue||'').split(',').map(p=>p.trim()).filter(Boolean);
 const kept=[];
 for(const part of parts){
  const match=/^(\S+)([\s\S]*)$/.exec(part);
  if(!match)continue;
  const [,url,desc]=match;
  if(isExternalUrl(url))continue;
  if(url.startsWith('data:')||url.startsWith('blob:')){kept.push(part);continue;}
  const resolved=resolveRelativePath(entryPath,url);
  if(resolved&&filesMap.has(resolved)){
   const f=filesMap.get(resolved);
   kept.push(`data:${f.mime};base64,${bytesToBase64(f.bytes)}${desc}`);
  }else{
   kept.push(part);
  }
 }
 return kept.join(', ');
}

function buildBridgeSdkScript(config){
 const json=safeJsonForScript(config);
 return `<script>
(()=>{
 const cfg=${json};
 const pending=new Map();
 const themeListeners=new Set();
 const langListeners=new Set();
 let seq=0;
 let currentStyle='none';
 const applyAppearance=(palette,style)=>{
  if(palette&&typeof palette==='object'){
   for(const [k,v] of Object.entries(palette)){
    const name=k.startsWith('--')?k:'--'+k;
    if(/^--[a-zA-Z0-9_-]+$/.test(name)&&typeof v==='string'){
     document.documentElement.style.setProperty(name,v);
    }
   }
  }
  if(style!==undefined){
   currentStyle=style==='starlight'?'starlight':'none';
   document.documentElement.dataset.clusterStyle=currentStyle;
  }
 };
 applyAppearance(cfg.palette,cfg.style);
 window.addEventListener('message',e=>{
  if(e.source!==window.parent)return;
  const d=e.data;
  if(!d||d.session!==cfg.session)return;
  if(d.type==='cluster.extension.response'){
   const entry=pending.get(d.requestId);
   if(!entry)return;
   pending.delete(d.requestId);
   clearTimeout(entry.timer);
   if(d.ok)entry.resolve(d.data);
   else{
    const err=new Error(d.error?.message||d.error?.code||'API_ERROR');
    err.code=d.error?.code||'API_ERROR';
    if(d.error?.outcome!==undefined)err.outcome=d.error.outcome;
    if(d.error?.operationId!==undefined)err.operationId=d.error.operationId;
    entry.reject(err);
   }
  }else if(d.type==='cluster.extension.theme'){
   applyAppearance(d.palette,d.style);
   for(const fn of themeListeners)try{fn(d.palette,currentStyle)}catch{}
  }else if(d.type==='cluster.extension.language'){
   for(const fn of langListeners)try{fn(d.language)}catch{}
  }
 });
 function invoke(api,payload={},opts={}){
  return new Promise((resolve,reject)=>{
   const requestId='req-'+(++seq);
   const timer=setTimeout(()=>{
    pending.delete(requestId);
    const err=new Error('API_TIMEOUT');err.code='API_TIMEOUT';reject(err);
   },cfg.timeoutMs||15000);
   pending.set(requestId,{resolve,reject,timer});
   const msg={type:'cluster.extension.request',session:cfg.session,requestId,api,payload};
   if(opts&&typeof opts.operationId==='string'&&opts.operationId)msg.operationId=opts.operationId;
   window.parent.postMessage(msg,'*');
  });
 }
 const sdk=Object.freeze({
  session:cfg.session,
  moduleId:cfg.moduleId,
  version:cfg.version,
  language:cfg.language,
  palette:Object.freeze({...(cfg.palette||{})}),
  get style(){return currentStyle},
  invoke,
  selfInfo:()=>invoke('extension.self.info',{}),
  onThemeChange:cb=>{if(typeof cb==='function')themeListeners.add(cb);return()=>themeListeners.delete(cb);},
  onLanguageChange:cb=>{if(typeof cb==='function')langListeners.add(cb);return()=>langListeners.delete(cb);},
 });
 Object.defineProperty(window,'ClusterExtension',{value:sdk,writable:false,configurable:false});
})();
</script>`;
}

/**
 * Bundles an extension's HTML entry and local IndexedDB assets into a self-contained
 * document for mounting inside an opaque sandboxed iframe (PRD-33..35).
 * Never injects any Cluster module header, toolbar, or navigation chrome.
 */
export function bundleExtensionUiHtml({manifest,filesMap,session,paletteVars={},style='none',language=0,timeoutMs=EXTENSION_POLICY.bridgeTimeoutMs}){
 const entryPath=manifest?.capabilities?.sidebar?.entry;
 if(!entryPath||!filesMap?.has(entryPath))throw extError('MISSING_ENTRY_FILE',`Sidebar entry missing: ${entryPath}`);
 let html=decoder.decode(filesMap.get(entryPath).bytes);

 // Preserve HTML comments untouched while rewriting active elements.
 const comments=[];
 html=html.replace(/<!--[\s\S]*?-->/g,m=>`\u0000EXT_CMT_${comments.push(m)-1}\u0000`);

 // Strip meta CSP or <base> tags so extensions cannot weaken sandbox isolation.
 html=html.replace(/<meta\b[^>]*http-equiv\s*=\s*['"]?content-security-policy['"]?[^>]*>/gi,'');
 html=html.replace(/<base\b[^>]*>/gi,'');

 // Inline local stylesheets; block external stylesheet URLs.
 html=html.replace(/<link\b([^>]*?)>/gi,(full,attrs)=>{
  if(!/\brel\s*=\s*['"]?stylesheet['"]?/i.test(attrs))return full;
  const hrefMatch=/\bhref\s*=\s*(['"])([^'"]+)\1/i.exec(attrs)||/\bhref\s*=\s*([^\s>]+)/i.exec(attrs);
  const href=hrefMatch?hrefMatch[2]||hrefMatch[1]:'';
  if(!href||isExternalUrl(href))return '';
  const resolved=resolveRelativePath(entryPath,href);
  if(!resolved||!filesMap.has(resolved))return '';
  const css=inlineCssUrls(decoder.decode(filesMap.get(resolved).bytes),resolved,filesMap);
  return `<style>${css.replace(/<\/style/gi,'<\\/style')}</style>`;
 });

 // Rewrite url(...) inside inline <style> blocks too.
 html=html.replace(/<style\b([^>]*?)>([\s\S]*?)<\/style>/gi,(full,attrs,css)=>{
  const inlined=inlineCssUrls(css,entryPath,filesMap).replace(/<\/style/gi,'<\\/style');
  return `<style${attrs}>${inlined}</style>`;
 });

 // Inline local scripts and rewrite relative static ES module imports; block external URLs.
 html=html.replace(/<script\b([^>]*?)>([\s\S]*?)<\/script>/gi,(full,attrs,body)=>{
  const isModule=/\btype\s*=\s*['"]?module['"]?/i.test(attrs);
  const srcMatch=/\bsrc\s*=\s*(['"])([^'"]+)\1/i.exec(attrs)||/\bsrc\s*=\s*([^\s>]+)/i.exec(attrs);
  if(!srcMatch){
   if(!isModule)return full;
   const rewritten=escapeScriptClose(inlineJsModuleImports(body,entryPath,filesMap));
   return `<script${attrs}>${rewritten}</script>`;
  }
  const src=srcMatch[2]||srcMatch[1];
  if(!src||isExternalUrl(src))return '';
  const resolved=resolveRelativePath(entryPath,src);
  if(!resolved||!filesMap.has(resolved))return '';
  const cleanedAttrs=attrs.replace(/\bsrc\s*=\s*(?:(['"])[^'"]*\1|[^\s>]+)/i,'');
  const rawJs=decoder.decode(filesMap.get(resolved).bytes);
  const processed=isModule?inlineJsModuleImports(rawJs,resolved,filesMap):rawJs;
  const js=escapeScriptClose(processed);
  return `<script${cleanedAttrs}>${js}</script>`;
 });

 // Inline local <img> references (quoted or unquoted) as data URIs; neutralize external src/srcset.
 html=html.replace(/<img\b([^>]*?)>/gi,(full,attrs)=>{
  let next=attrs.replace(/(\bsrc\s*=\s*)(?:(['"])([^'"]*)\2|([^\s>]+))/i,(m,prefix,quote,qVal,uVal)=>{
   const src=quote!==undefined?qVal:uVal;
   if(!src||src.startsWith('data:')||src.startsWith('blob:'))return m;
   if(isExternalUrl(src))return `${prefix}${quote||'"'}${quote||'"'}`;
   const resolved=resolveRelativePath(entryPath,src);
   if(!resolved||!filesMap.has(resolved))return m;
   const f=filesMap.get(resolved);
   const q=quote||'"';
   return `${prefix}${q}data:${f.mime};base64,${bytesToBase64(f.bytes)}${q}`;
  });
  next=next.replace(/(\bsrcset\s*=\s*)(?:(['"])([^'"]*)\2|([^\s>]+))/i,(m,prefix,quote,qVal,uVal)=>{
   const raw=quote!==undefined?qVal:uVal;
   const q=quote||'"';
   return `${prefix}${q}${sanitizeSrcset(raw,entryPath,filesMap)}${q}`;
  });
  return `<img${next}>`;
 });

 const sdkScript=buildBridgeSdkScript({
  session,
  moduleId:manifest.id,
  version:manifest.version,
  language,
  palette:paletteVars,
  style,
  timeoutMs,
 });

 if(/<head\b[^>]*>/i.test(html)){
  html=html.replace(/<head\b[^>]*>/i,m=>`${m}\n${sdkScript}\n`);
 }else if(/<html\b[^>]*>/i.test(html)){
  html=html.replace(/<html\b[^>]*>/i,m=>`${m}\n<head><meta charset="utf-8">${sdkScript}</head>\n`);
 }else{
  html=`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${sdkScript}</head><body>${html}</body></html>`;
 }
 html=html.replace(/\u0000EXT_CMT_(\d+)\u0000/g,(_,idx)=>comments[+idx]??'');
 return html;
}

/**
 * Generates an opaque sandboxed runner document for headless CLI/Service handlers.
 * Supports ES module exports (`export default`, `export function run`, `export function handle`).
 */
export function bundleHeadlessRunnerHtml({manifest,filesMap,handlerPath,callKind,targetName,args={},payload={},session,timeoutMs=EXTENSION_POLICY.bridgeTimeoutMs}){
 if(!handlerPath||!filesMap?.has(handlerPath))throw extError('MISSING_ENTRY_FILE',`Handler missing: ${handlerPath}`);
 const rawSource=decoder.decode(filesMap.get(handlerPath).bytes);
 const source=inlineJsModuleImports(rawSource,handlerPath,filesMap);
 const sdkScript=buildBridgeSdkScript({
  session,
  moduleId:manifest.id,
  version:manifest.version,
  language:0,
  palette:{},
  timeoutMs,
 });
 const runnerCfg=safeJsonForScript({
  session,
  callKind,
  targetName,
  args,
  payload,
  source,
 });
 return `<!doctype html><html><head><meta charset="utf-8">${sdkScript}</head><body><script type="module">
const runCfg=${runnerCfg};
(async()=>{
 let url=null;
 try{
  const blob=new Blob([runCfg.source],{type:'text/javascript'});
  url=URL.createObjectURL(blob);
  const mod=await import(url);
  const fn=mod.default||mod.run||mod.handle||mod[runCfg.targetName];
  if(typeof fn!=='function'){
   throw Object.assign(new Error('HANDLER_NOT_FOUND'),{code:'HANDLER_NOT_FOUND'});
  }
  const input=runCfg.callKind==='cli'?{action:runCfg.targetName,args:runCfg.args,api:window.ClusterExtension}:{service:runCfg.targetName,payload:runCfg.payload,api:window.ClusterExtension};
  const data=await fn(input,window.ClusterExtension);
  window.parent.postMessage({type:'cluster.extension.headless.result',session:runCfg.session,ok:true,data:data??null},'*');
 }catch(err){
  window.parent.postMessage({type:'cluster.extension.headless.result',session:runCfg.session,ok:false,error:{code:err?.code||'HANDLER_ERROR',message:String(err?.message||err||'HANDLER_ERROR').slice(0,256)}},'*');
 }finally{
  if(url)URL.revokeObjectURL(url);
 }
})();
</script></body></html>`;
}
