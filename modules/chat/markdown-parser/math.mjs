import katex from './vendor/katex-0.19.1.mjs';

// Preserve unsupported source and keep untrusted, bounded TeX in native MathML.
// The engine is served by this app; no MathJax/KaTeX CDN or web fonts are needed.
const cache=new Map();
const MAX_CACHED=64;
export function mathNode(source,display=false,literalSource=null){
 const fallback=()=>Object.assign(document.createElement('code'),{
  textContent:literalSource??(display?'$$'+source+'$$':'$'+source+'$'),
 });
 if(typeof source!=='string'||!source.trim()||source.length>4000)return fallback();
 const key=(display?'D:':'I:')+source;
 if(cache.has(key)){
  const previous=cache.get(key);
  cache.delete(key);cache.set(key,previous);
  return previous.cloneNode(true);
 }
 const fragment=document.createElement('span');
 try {
  katex.render(source,fragment,{
   output:'mathml',
   displayMode:display,
   throwOnError:true,
   trust:false,
   strict:'ignore',
   maxExpand:250,
   maxSize:20,
   macros:{},
  });
  const math=fragment.querySelector('math');
  if(math?.namespaceURI!=='http://www.w3.org/1998/Math/MathML')return fallback();
  cache.set(key,math.cloneNode(true));
  if(cache.size>MAX_CACHED)cache.delete(cache.keys().next().value);
  return math;
 } catch {
  return fallback();
 }
}
