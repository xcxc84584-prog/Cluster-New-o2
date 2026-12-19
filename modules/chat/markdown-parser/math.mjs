// Safe, bounded TeX subset compiled to MathML; unsupported syntax stays visible.
// Never evaluate TeX or interpret embedded HTML.
const ns='http://www.w3.org/1998/Math/MathML';
const symbols={alpha:'α',beta:'β',gamma:'γ',delta:'δ',theta:'θ',lambda:'λ',mu:'μ',pi:'π',sigma:'σ',phi:'φ',omega:'ω',Gamma:'Γ',Delta:'Δ',Sigma:'Σ',Omega:'Ω',times:'×',cdot:'·',pm:'±',le:'≤',ge:'≥',neq:'≠',infty:'∞',sum:'∑',int:'∫',prod:'∏',rightarrow:'→'};
const greek={...Object.fromEntries(Object.entries(symbols).filter(([,value])=>/^[Α-ω]$/.test(value))),epsilon:'ε',varepsilon:'ϵ',zeta:'ζ',eta:'η',iota:'ι',kappa:'κ',nu:'ν',xi:'ξ',rho:'ρ',tau:'τ',upsilon:'υ',chi:'χ',psi:'ψ',vartheta:'ϑ',varphi:'ϕ',varrho:'ϱ',varsigma:'ς',Theta:'Θ',Lambda:'Λ',Xi:'Ξ',Pi:'Π',Phi:'Φ',Psi:'Ψ'};
const operators={...symbols,leq:'≤',geq:'≥',ne:'≠',approx:'≈',equiv:'≡',sim:'∼',propto:'∝',div:'÷',mp:'∓',partial:'∂',nabla:'∇',in:'∈',notin:'∉',subset:'⊂',subseteq:'⊆',cup:'∪',cap:'∩',forall:'∀',exists:'∃',ldots:'…',cdots:'⋯',to:'→',leftarrow:'←',Rightarrow:'⇒',leftrightarrow:'↔'};
const variants={mathbb:'double-struck',mathsf:'sans-serif',mathrm:'normal',mathbf:'bold',mathit:'italic',mathtt:'monospace',mathcal:'script'};
const mathSpaces={qquad:'2em',quad:'1em',enspace:'0.5em',',':'0.167em',':':'0.222em',';':'0.278em','!':'-0.167em',' ':'0.333em'};
const fences={langle:'⟨',rangle:'⟩',lfloor:'⌊',rfloor:'⌋',lceil:'⌈',rceil:'⌉',lvert:'|',rvert:'|',lVert:'‖',rVert:'‖',vert:'|',Vert:'‖','{':'{','}':'}','|':'‖'};
const functions=new Set('sin cos tan cot sec csc sinh cosh tanh arcsin arccos arctan exp log ln lim min max inf sup det ker gcd Pr'.split(' '));
const styleLetter=(c,style)=>{
 const u=c.codePointAt(0);
 const start={mathbb:[0x1d538,0x1d552,0x1d7d8],mathsf:[0x1d5a0,0x1d5ba,0x1d7e2],mathbf:[0x1d400,0x1d41a,0x1d7ce],mathtt:[0x1d670,0x1d68a,0x1d7f6],mathcal:[0x1d49c,0x1d4b6],mathit:[0x1d434,0x1d44e]}[style];
 const exceptions={mathbb:{C:'ℂ',H:'ℍ',N:'ℕ',P:'ℙ',Q:'ℚ',R:'ℝ',Z:'ℤ'},mathcal:{B:'ℬ',E:'ℰ',F:'ℱ',H:'ℋ',I:'ℐ',L:'ℒ',M:'ℳ',R:'ℛ',e:'ℯ',g:'ℊ',o:'ℴ'},mathit:{h:'ℎ'}};
 if(exceptions[style]?.[c])return exceptions[style][c];
 const index=u>=65&&u<=90?0:u>=97&&u<=122?1:u>=48&&u<=57?2:-1;
 return start?.[index]?String.fromCodePoint(start[index]+u-[65,97,48][index]):c;
};
const node=(tag,text)=>{const e=document.createElementNS(ns,tag);if(text!==undefined)e.textContent=text;return e};
export function mathNode(source,display=false,literalSource=null){
 const math=node('math');if(display)math.setAttribute('display','block');let i=0,count=0;
 const space=()=>{while(/\s/.test(source[i]||'')&&i<source.length)i++};
 function group(depth){if(depth>24||++count>2000)throw Error();space();if(source[i]==='{'){i++;const row=sequence(depth+1);if(source[i++]!=='}')throw Error();return row}return atom(depth+1)}
 function control(){const name=source.slice(i).match(/^[a-zA-Z]+/)?.[0]||source[i];if(!name)throw Error();i+=name.length;return name}
 function spacing(width){const n=node('mspace');n.setAttribute('width',width);return n}
 function fence(name){space();const f=source[i]==='\\'?(i++,control()):source[i++];if(f==='.')return node('mrow');
  const text=Object.hasOwn(fences,f)?fences[f]:f;if(!text||!['(',')','[',']','{','}','|','‖','⟨','⟩','⌊','⌋','⌈','⌉','/'].includes(text))throw Error();
  const n=node('mo',text);n.setAttribute('stretchy','true');n.setAttribute('fence','true');
  n.setAttribute('form',name==='left'?'prefix':name==='right'?'postfix':'infix');return n;
 }
 function variant(name,depth){
  const base=group(depth);const apply=n=>{
   if(n.localName==='mi'||n.localName==='mn'){
    n.textContent=Array.from(n.textContent,c=>styleLetter(c,name)).join('');
    n.setAttribute('mathvariant',name==='mathrm'?'normal':variants[name]);
   }
   for(const c of n.children)apply(c);
  };
  apply(base);return base;
 }
 function atom(depth){
  if(depth>24||++count>2000||i>=source.length)throw Error();let c=source[i++];
  if(c==='{'){const row=sequence(depth+1);if(source[i++]!=='}')throw Error();return row}
  if(c==='\\'){const name=control();
   if(['frac','dfrac','tfrac'].includes(name)){const n=node('mfrac');n.append(group(depth),group(depth));return n}
   if(name==='sqrt'){const n=node('msqrt');n.append(group(depth));return n}

   if(Object.hasOwn(variants,name))return variant(name,depth);
   if(Object.hasOwn(mathSpaces,name))return spacing(mathSpaces[name]);
   if(['left','right','middle'].includes(name))return fence(name);
   if(Object.hasOwn(fences,name))return node('mo',fences[name]);
   if(Object.hasOwn(greek,name))return node('mi',greek[name]);
   if(Object.hasOwn(operators,name))return node('mo',operators[name]);
   if(functions.has(name)){const n=node('mi',name);n.setAttribute('mathvariant','normal');return n}
   if(['%','$','&','#','_'].includes(name))return node('mo',name);
   throw Error();
  }
  if(/[0-9]/.test(c)){while(/[0-9.]/.test(source[i]||'')&&i<source.length)c+=source[i++];return node('mn',c)}
  return node(/[a-zA-Z]/.test(c)?'mi':'mo',c)
 }
 function sequence(depth){const row=node('mrow');while(i<source.length&&source[i]!=='}'){space();if(i>=source.length||source[i]==='}')break;let base=atom(depth);space();let sub=null,sup=null;while(['_','^'].includes(source[i])){const kind=source[i++];if(kind==='_'){if(sub)throw Error();sub=group(depth)}else{if(sup)throw Error();sup=group(depth)}space()}if(sub||sup){const script=node(sub&&sup?'msubsup':sub?'msub':'msup');script.append(base,...(sub?[sub]:[]),...(sup?[sup]:[]));base=script}row.append(base)}return row}
 try{if(source.length>4000)throw Error();math.append(sequence(0));if(i!==source.length)throw Error();math.setAttribute('aria-label',source);return math}catch{const literal=document.createElement('code');literal.textContent=literalSource??(display?'$$'+source+'$$':'$'+source+'$');return literal}
}
