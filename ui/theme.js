/* Palette roles inspired by Radix's tonal scale. All interactive colors are
   gamut-mapped to sRGB and checked against their actual adjacent surfaces. */
(function(root){
  const white=[255,255,255],black=[0,0,0];
  const rgb=hex=>hex.match(/[0-9a-f]{2}/gi).map(v=>parseInt(v,16));
  const css=c=>`rgb(${c.join(', ')})`;
  const linear=v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4};
  const lum=a=>a.map(linear).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
  const contrast=(a,b)=>(Math.max(lum(a),lum(b))+.05)/(Math.min(lum(a),lum(b))+.05);
  const mix=(a,b,t)=>a.map((v,i)=>Math.round(v*(1-t)+b[i]*t));
  function lch(c){
    const [r,g,b]=c.map(linear),l=Math.cbrt(.4122214708*r+.5363325363*g+.0514459929*b),
      m=Math.cbrt(.2119034982*r+.6806995451*g+.1073969566*b),s=Math.cbrt(.0883024619*r+.2817188376*g+.6299787005*b);
    const a=1.9779984951*l-2.428592205*m+.4505937099*s,z=.0259040371*l+.7827717662*m-.808675766*s;
    return [.2104542553*l+.793617785*m-.0040720468*s,Math.hypot(a,z),Math.atan2(z,a)];
  }
  function tone(L,C,H){
    L=Math.max(0,Math.min(1,L));
    function raw(chroma){const a=chroma*Math.cos(H),b=chroma*Math.sin(H),
      l=(L+.3963377774*a+.2158037573*b)**3,m=(L-.1055613458*a-.0638541728*b)**3,s=(L-.0894841775*a-1.291485548*b)**3;
      return [4.0767416621*l-3.3077115913*m+.2309699292*s,-1.2684380046*l+2.6097574011*m-.3413193965*s,-.0041960863*l-.7034186147*m+1.707614701*s];}
    let v=raw(C);if(v.some(x=>x<0||x>1)){let low=0,high=C;for(let i=0;i<16;i++){const mid=(low+high)/2;if(raw(mid).every(x=>x>=0&&x<=1))low=mid;else high=mid;}v=raw(low);}
    return v.map(x=>Math.round(255*Math.max(0,Math.min(1,x<=.0031308?12.92*x:1.055*x**(1/2.4)-.055))));
  }
  function derive(hex){
    if(!/^#[0-9a-f]{6}$/i.test(hex))hex='#000000';
    const bg=rgb(hex), [L,C,H]=lch(bg), light=contrast(bg,black)>=contrast(bg,white),ink=light?black:white,dir=light?-1:1;
    const panel=tone(L-dir*.025,C,H);
    const surfaces=[bg,panel];
    function accessible(target,against=surfaces,minimum=4.5){
      const [l,c,h]=lch(target);
      for(let i=0;i<=100;i++){const v=tone(l+dir*i/100,c,h);if(against.every(b=>contrast(v,b)>=minimum))return v;}
      return ink;
    }
    // Keep the original chosen background; choose a consistent tonal direction
    // only if every enabled surface supports a shared readable foreground.
    const offsets=[.045,.075,.11,.15,.19,.23];
    function make(d){return offsets.map(x=>tone(L+d*x,C,H));}
    let fills=make(dir);
    // Prefer stronger, not inverted, tonal fills. For mid-tone seeds, move away
    // from text instead to preserve contrast in all interaction states.
    if([...surfaces,...fills].some(v=>contrast(v,ink)<4.5))fills=make(-dir);
    // At an extreme tone the opposite direction may clip; use the original
    // direction with per-state foregrounds instead of identical black fills.
    if(new Set(fills.map(css)).size<3)fills=make(dir);
    const [button,hover,pressed,selected,selectedHover,selectedPressed]=fills;
    const all=[...surfaces,...fills];
    const fg=accessible(tone(light?.20:.94,C*.65,H),surfaces);
    function readable(target,bgs,min){
      let out=accessible(target,bgs,min);if(bgs.every(v=>contrast(v,out)>=min))return out;
      const opposite=light?white:black;
      if(bgs.every(v=>contrast(v,opposite)>=min))return opposite;
      return out;
    }
    // Each state has its own validated foreground and control boundary.
    const state=(v)=>{const side=contrast(v,black)>=contrast(v,white)?-1:1;
      const [l,c,h]=lch(v);for(let i=0;i<=100;i++){const x=tone(l+side*i/100,c,H);if(contrast(v,x)>=4.5)return x;}return side<0?black:white;};
    const border=tone(L+dir*.10,C*.7,H), controlBorder=readable(tone(L+dir*.35,C,H),surfaces,3);
    const accent=accessible(hex.toLowerCase()==='#000000'?rgb('#a970ff'):tone(L+dir*.38,C,H));
    const shade=mix(bg,black,.80);
    const vars={bg:css(bg),panel:css(panel),fg:css(fg),muted:css(accessible(tone(L+dir*.42,C,H))),
      border:css(border),'control-border':css(controlBorder),button:css(button),'button-fg':css(state(button)),
      hover:css(hover),'hover-fg':css(state(hover)),pressed:css(pressed),'pressed-fg':css(state(pressed)),
      selected:css(selected),'selected-fg':css(state(selected)),'selected-hover':css(selectedHover),'selected-hover-fg':css(state(selectedHover)),
      'selected-pressed':css(selectedPressed),'selected-pressed-fg':css(state(selectedPressed)),
      'selected-edge':css(controlBorder),accent:css(accent),error:css(accessible([235,70,85])),
      warning:css(accessible([195,139,25])),success:css(accessible([30,160,100])),
      shadow:`rgba(${shade.join(',')},.28)`,scrim:`rgba(${shade.join(',')},.48)`};
    return {vars,scheme:light?'light':'dark',safe:target=>css(accessible(target))};
  }
  function apply(hex){const palette=derive(hex);Object.entries(palette.vars).forEach(([key,value])=>document.documentElement.style.setProperty('--'+key,value));document.documentElement.style.colorScheme=palette.scheme;return palette;}
  root.ClusterPalette=Object.freeze({derive,apply});
})(globalThis);
