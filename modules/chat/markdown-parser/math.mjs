// Safe, bounded TeX subset compiled to MathML; unsupported syntax stays visible.
// Never evaluate TeX or interpret embedded HTML.
const ns='http://www.w3.org/1998/Math/MathML';
const symbols={alpha:'α',beta:'β',gamma:'γ',delta:'δ',theta:'θ',lambda:'λ',mu:'μ',pi:'π',sigma:'σ',phi:'φ',omega:'ω',Gamma:'Γ',Delta:'Δ',Sigma:'Σ',Omega:'Ω',times:'×',cdot:'·',pm:'±',le:'≤',ge:'≥',neq:'≠',infty:'∞',sum:'∑',int:'∫',prod:'∏',rightarrow:'→'};
const node=(tag,text)=>{const e=document.createElementNS(ns,tag);if(text!==undefined)e.textContent=text;return e};
export function mathNode(source,display=false){
 const math=node('math');if(display)math.setAttribute('display','block');let i=0,count=0;
 const space=()=>{while(/\s/.test(source[i]||'')&&i<source.length)i++};
 function group(depth){if(depth>24||++count>2000)throw Error();space();if(source[i]==='{'){i++;const row=sequence(depth+1);if(source[i++]!=='}')throw Error();return row}return atom(depth+1)}
 function atom(depth){
  if(depth>24||++count>2000||i>=source.length)throw Error();let c=source[i++];
  if(c==='{'){const row=sequence(depth+1);if(source[i++]!=='}')throw Error();return row}
  if(c==='\\'){const name=(source.slice(i).match(/^[a-zA-Z]+/)||[])[0];if(!name)throw Error();i+=name.length;
   if(name==='frac'){const n=node('mfrac');n.append(group(depth),group(depth));return n}
   if(name==='sqrt'){const n=node('msqrt');n.append(group(depth));return n}
   if(Object.hasOwn(symbols,name))return node('mo',symbols[name]);throw Error();
  }
  if(/[0-9]/.test(c)){while(/[0-9.]/.test(source[i]||'')&&i<source.length)c+=source[i++];return node('mn',c)}
  return node(/[a-zA-Z]/.test(c)?'mi':'mo',c)
 }
 function sequence(depth){const row=node('mrow');while(i<source.length&&source[i]!=='}'){space();if(i>=source.length||source[i]==='}')break;let base=atom(depth);space();let sub=null,sup=null;while(['_','^'].includes(source[i])){const kind=source[i++];if(kind==='_'){if(sub)throw Error();sub=group(depth)}else{if(sup)throw Error();sup=group(depth)}space()}if(sub||sup){const script=node(sub&&sup?'msubsup':sub?'msub':'msup');script.append(base,...(sub?[sub]:[]),...(sup?[sup]:[]));base=script}row.append(base)}return row}
 try{if(source.length>4000)throw Error();math.append(sequence(0));if(i!==source.length)throw Error();math.setAttribute('aria-label',source);return math}catch{const literal=document.createElement('code');literal.textContent=display?'$$'+source+'$$':'$'+source+'$';return literal}
}
