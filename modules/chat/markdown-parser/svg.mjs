// Static Markdown diagrams only. General HTML is still plain text. Rebuild a
// small SVG vocabulary, then render it in the browser's isolated image mode.
import {DIAGRAM_POLICY as policy} from '../../core/ai-main-core.mjs';
const NS='http://www.w3.org/2000/svg';
export const SVG_LIMIT=policy.svgSourceChars;
const MAX_NODES=policy.svgNodes, MAX_DEPTH=policy.svgDepth;
const geometry=new Set(['g','path','rect','circle','ellipse','line','polyline','polygon','text','tspan']);
const tags=new Set([...geometry,'svg','defs','title','desc','linearGradient','radialGradient','stop','marker','clipPath']);
const numeric=new Set(['x','y','x1','y1','x2','y2','dx','dy','cx','cy','rx','ry','r','fx','fy','fr',
 'width','height','refX','refY','markerWidth','markerHeight','opacity','fill-opacity','stroke-opacity','stroke-width',
 'stroke-dashoffset','stroke-miterlimit','stop-opacity','font-size','offset','textLength']);
const attributes=new Set([...numeric,'viewBox','preserveAspectRatio','fill','stroke','color','stop-color','fill-rule','clip-rule',
 'stroke-linecap','stroke-linejoin','stroke-dasharray','font-family','font-weight','font-style','text-anchor','dominant-baseline',
 'alignment-baseline','transform','d','points','id','clip-path','clipPathUnits','gradientUnits','gradientTransform','spreadMethod',
 'marker-start','marker-mid','marker-end','markerUnits','orient','vector-effect','lengthAdjust']);
const presentation=new Set(['fill','stroke','color','stop-color','opacity','fill-opacity','stroke-opacity',
 'stroke-width','fill-rule','clip-rule','stroke-linecap','stroke-linejoin','stroke-dasharray','stroke-dashoffset',
 'font-family','font-weight','font-style','font-size','text-anchor','dominant-baseline','stop-opacity']);
const refs=new Set(['clip-path','marker-start','marker-mid','marker-end']);
const paints=new Set(['fill','stroke','stop-color','color']);
const identifier=/^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/;
const fragment=/^url\(\s*#[A-Za-z][A-Za-z0-9_.:-]{0,79}\s*\)$/;
const number='[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d{1,3})?';
const numericValue=new RegExp('^('+number+')(?:px|%|em|ex|pt)?$','i');
const sequence=new RegExp('^'+number+'(?:[ ,]+'+number+')*$');
const transforms=/^(?:(?:matrix|translate|scale|rotate|skewX|skewY)\s*\([0-9+.,\sEe-]+\)\s*,?\s*)+$/;
function valueFor(name,value){
 const s=value.trim();
 if(!s||s.length>(name==='d'?24_000:2400))return null;
 if(name==='id')return identifier.test(s)?s:null;
 if(refs.has(name))return fragment.test(s)||s==='none'?s:null;
 if(paints.has(name))return fragment.test(s)||/^(?:#(?:[a-fA-F0-9]{3,8})|[A-Za-z]+|(?:rgb|rgba|hsl|hsla)\([\s0-9.,%+/\-]+\))$/.test(s)?s:null;
 if(name==='viewBox'){
  const a=s.split(/[ ,]+/).map(Number);
  return a.length===4&&a.every(n=>Number.isFinite(n)&&Math.abs(n)<=100_000)&&a[2]>0&&a[3]>0?a.join(' '):null;
 }
 if(numeric.has(name)){
  const m=s.match(numericValue);
  return m&&Math.abs(Number(m[1]))<=100_000?s:null;
 }
 if(name==='d')return /^[MmLlHhVvCcSsQqTtAaZz0-9Ee+.,\s-]+$/.test(s)?s:null;
 if(name==='transform'||name==='gradientTransform')return transforms.test(s)?s:null;
 if(name==='points'||name==='stroke-dasharray')return (name==='stroke-dasharray'&&s==='none')||sequence.test(s.replace(/\s+/g,' '))?s:null;
 if(name==='font-family')return /^[\p{L}\p{N}\s'",-]{1,120}$/u.test(s)?s:null;
 return /^[A-Za-z0-9 .+-]{1,100}$/.test(s)?s:null;
}
function matchSvg(source){
 return /^<svg(?=[\s/>])/i.test(source);
}
export function svgImage(source,alt=''){
 if(typeof source!=='string'||source.length>SVG_LIMIT)return null;
 const raw=source.trim();
 if(!matchSvg(raw)||/<!\s*(?:DOCTYPE|ENTITY)/i.test(raw))return null;
 let original;
 try { original=new DOMParser().parseFromString(raw,'image/svg+xml').documentElement; } catch { return null; }
 if(original?.localName!=='svg'||(original.namespaceURI&&original.namespaceURI!==NS))return null;
 let visited=0;
 function rebuild(node,depth){
  if(++visited>MAX_NODES||depth>MAX_DEPTH)throw Error('SVG_LIMIT');
  if(node.nodeType===3||node.nodeType===4)return document.createTextNode(node.data);
  if(node.nodeType!==1||(node.namespaceURI&&node.namespaceURI!==NS)||!tags.has(node.localName)||(depth&&node.localName==='svg'))return null;
  const out=document.createElementNS(NS,node.localName);
  for(const a of node.attributes){
   if(a.namespaceURI||!attributes.has(a.name))continue;
   const clean=valueFor(a.name,a.value);
   if(clean!==null)out.setAttribute(a.name,clean);
  }
  // Convert common inline presentation styles to vetted attributes.
  // Never transfer a style attribute or stylesheet into the output.
  const style=node.getAttribute('style');
  if(style&&style.length<=1400)for(const declaration of style.split(';')){
   const i=declaration.indexOf(':');if(i<0)continue;
   const name=declaration.slice(0,i).trim();
   if(!presentation.has(name))continue;
   const value=valueFor(name,declaration.slice(i+1));
   if(value!==null)out.setAttribute(name,value);
  }
  for(const child of node.childNodes){
   const next=rebuild(child,depth+1);if(next)out.append(next);
  }
  return out;
 }
 try{
  const cleaned=rebuild(original,0);
  const previous=cleaned.getAttribute('viewBox')?.split(' ').map(Number);
  const w=previous?.[2]||Math.max(1,Math.min(4096,parseFloat(cleaned.getAttribute('width'))||360));
  const h=previous?.[3]||Math.max(1,Math.min(4096,parseFloat(cleaned.getAttribute('height'))||180));
  if(!previous)cleaned.setAttribute('viewBox','0 0 '+w+' '+h);
  const scale=Math.min(1,policy.svgIntrinsicSide/w,policy.svgIntrinsicSide/h);
  cleaned.setAttribute('width',String(Math.max(1,Math.round(w*scale))));
  cleaned.setAttribute('height',String(Math.max(1,Math.round(h*scale))));
  const img=document.createElement('img');
  img.className='md-svg';
  img.alt=alt||cleaned.querySelector('title')?.textContent?.trim().slice(0,160)||'SVG';
  img.loading='lazy';img.decoding='async';img.referrerPolicy='no-referrer';
  img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(cleaned));
  return img;
 }catch{return null}
}
export function svgDataImage(url,alt){
 if(typeof url!=='string'||url.length>SVG_LIMIT*3)return null;
 const match=url.match(/^data:image\/svg\+xml(?:;charset=utf-8)?(;base64)?,([\s\S]+)$/i);
 if(!match)return null;
 try{
  const raw=match[1]?new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(atob(match[2]),c=>c.charCodeAt(0))):decodeURIComponent(match[2]);
  return svgImage(raw,alt);
 }catch{return null}
}
