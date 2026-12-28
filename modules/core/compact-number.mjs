// Display-only formatting: select the minimum absolute error that actually fits.
const units=['','thousand','million','billion','trillion','quadrillion'];
export function compactCandidates(value,locale='en'){
 if(!Number.isSafeInteger(value)||value<0)return [{number:'—',unit:'',error:0n,level:0}];
 const n=BigInt(value),items=[];
 const fmt=(v,d=0)=>v.toLocaleString(locale,{maximumFractionDigits:d});
 for(let level=0,scale=1n;level<units.length&& (level===0||scale<=n);level++,scale*=1000n){
  for(let digits=level===0?0:2;digits>=0;digits--){
   const mul=10n**BigInt(digits),rounded=(n*mul+scale/2n)/scale;
   const error=rounded*scale-n*mul;
   items.push({number:fmt(Number(rounded)/Number(mul),digits),unit:units[level],error:(error<0n?-error:error)*(100n/mul),level});
  }
 }
 return items.sort((a,b)=>a.error<b.error?-1:a.error>b.error?1:a.level-b.level);
}
export function bestCompact(value,locale,fits){
 const candidates=compactCandidates(value,locale);
 return candidates.find(fits)||null;
}
export function fitCompact(root){
 const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
 if(!ctx)return;
 for(const el of root.querySelectorAll('[data-compact-number]')){
  const value=Number(el.dataset.compactNumber),locale=document.documentElement.lang||'en';
  const style=getComputedStyle(el),font=parseFloat(style.fontSize);
  const measure=(item,size)=>{
   ctx.font=style.fontWeight+' '+size+'px '+style.fontFamily;
   const w=ctx.measureText(item.number).width;
   ctx.font='400 '+size*.68+'px '+style.fontFamily;
   return w+(item.unit?4+ctx.measureText(item.unit).width:0);
  };
  if(!el.clientWidth)continue;
  let size=font,choice=bestCompact(value,locale,item=>measure(item,size)<=el.clientWidth);
  // Only shrink after exhausting all candidate units and decimal precision.
  for(;!choice&&size>font*.75;){size-=1;choice=bestCompact(value,locale,item=>measure(item,size)<=el.clientWidth);}
  el.title=value.toLocaleString(locale);el.setAttribute('aria-label',el.title);
  el.replaceChildren();
  const span=document.createElement('span');span.textContent=choice?.number??'…';span.style.fontSize=size+'px';el.append(span);
  if(choice?.unit){const unit=document.createElement('small');unit.textContent=choice.unit;unit.style.fontSize=(size*.68)+'px';el.append(unit);}
 }
}
export function observeCompact(root){
 const observer=new ResizeObserver(()=>fitCompact(root));observer.observe(root);
 return {refresh:()=>fitCompact(root),dispose:()=>observer.disconnect()};
}
