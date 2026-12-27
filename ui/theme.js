/* Shared Cluster palette. Derive UI surfaces from the user's chosen color. */
(function(root){
  const white=[255,255,255], black=[0,0,0];
  const rgb=hex=>hex.match(/[0-9a-f]{2}/gi).map(v=>parseInt(v,16));
  const css=c=>`rgb(${c.join(', ')})`;
  const mix=(a,b,t)=>a.map((v,i)=>Math.round(v*(1-t)+b[i]*t));
  const lum=a=>a.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
  const contrast=(a,b)=>(Math.max(lum(a),lum(b))+.05)/(Math.min(lum(a),lum(b))+.05);
  // Style Tone Engine V1. One perceptual, in-gamut spectrum for the
  // environment and absolute UI roles; palette preferences remain untouched.
  const clamp=(v,min=0,max=1)=>Math.max(min,Math.min(max,v));
  const linear=v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4};
  const encode=v=>v<=.0031308?12.92*v:1.055*v**(1/2.4)-.055;
  function toOKLab(color){
    const [r,g,b]=color.map(linear);
    const l=Math.cbrt(.4122214708*r+.5363325363*g+.0514459929*b);
    const m=Math.cbrt(.2119034982*r+.6806995451*g+.1073969566*b);
    const z=Math.cbrt(.0883024619*r+.2817188376*g+.6299787005*b);
    return [.2104542553*l+.793617785*m-.0040720468*z,
      1.9779984951*l-2.428592205*m+.4505937099*z,
      .0259040371*l+.7827717662*m-.808675766*z];
  }
  function linearFromOKLab([L,a,b]){
    const l=(L+.3963377774*a+.2158037573*b)**3;
    const m=(L-.1055613458*a-.0638541728*b)**3;
    const z=(L-.0894841775*a-1.291485548*b)**3;
    return [4.0767416621*l-3.3077115913*m+.2309699292*z,
      -1.2684380046*l+2.6097574011*m-.3413193965*z,
      -.0041960863*l-.7034186147*m+1.707614701*z];
  }
  // Map into sRGB by reducing OKLCH chroma at constant hue/lightness,
  // rather than clipping individual RGB channels and shifting the hue.
  function fromOKLab([L,a,b]){
    L=clamp(L);
    const good=c=>c.every(v=>v>=-1e-7&&v<=1+1e-7);
    let channels=linearFromOKLab([L,a,b]);
    if(!good(channels)){
      let lo=0,hi=1;
      for(let i=0;i<20;i++){
        const mid=(lo+hi)/2;
        if(good(linearFromOKLab([L,a*mid,b*mid])))lo=mid;else hi=mid;
      }
      channels=linearFromOKLab([L,a*lo,b*lo]);
    }
    return channels.map(v=>Math.round(clamp(encode(clamp(v)))*255));
  }
  const blendLab=(a,b,t)=>a.map((v,i)=>v+(b[i]-v)*t);
  const perceptualMix=(a,b,t)=>fromOKLab(blendLab(toOKLab(a),toOKLab(b),t));
  const STYLES=Object.freeze({starlight:Object.freeze({
    hue:256,neutralHueWeight:.94,chromaticHueWeight:.32,
    skyPosition:[.8,.22],lightAngle:'225deg',
    roles:Object.freeze({environment:[.036,.047],inset:[.030,.020],
      container:[.052,.025],control:[.080,.030],floating:[.110,.035],
      selected:[.149,.044],pressed:[.165,.047]})
  })});
  const toneDefaults=Object.freeze({hue:256,lightness:15,saturation:18,spacing:5,glow:16});
  const toneRanges=Object.freeze({hue:[0,360],lightness:[5,35],saturation:[0,65],spacing:[1,8],glow:[0,100]});
  function normalizeTone(settings){
    return Object.fromEntries(Object.entries(toneDefaults).map(([key,fallback])=>{
      const value=settings?.[key],range=toneRanges[key];
      return [key,typeof value==='number'&&Number.isFinite(value)?Math.round(clamp(value,...range)):fallback];
    }));
  }
  function resolveTone({background,foreground,protectedColors=[],style='starlight',settings}){
    const config=normalizeTone(settings);
    const profile=STYLES[style];
    if(!profile)throw new RangeError('Unknown style: '+style);
    const base=toOKLab(background),dark=foreground[0]===255;
    const neutral=Math.hypot(base[1],base[2])<.022;
    const hue=config.hue*Math.PI/180;
    const textColors=[foreground,...protectedColors];
    const readable=color=>textColors.every(fg=>contrast(fg,color)>=4.5);
    const roles=Object.entries(profile.roles);
    const spacing=config.spacing/5;
    const baseShift=Math.max(-Math.min(...roles.map(([,v])=>v[0]))*spacing*.85,(config.lightness-15)*.003);
    // Evaluate absolute roles as a family, including every sampled gradient.
    // If the preferred elevation direction runs out of contrast/colour space,
    // compress all steps together or choose the opposite safe direction.
    function candidate(direction,strength){
      const tones={base:background};
      for(const [name,[delta,chroma]] of roles){
        const w=(neutral?profile.neutralHueWeight:profile.chromaticHueWeight)*strength;
        const lift=dark&&direction>0?Math.max(0,.14-base[0]):0;
        const step=delta*spacing+baseShift;
        const L=clamp(base[0]+(direction*step+lift)*strength);
        const tint=chroma*(config.saturation/18);
        tones[name]=fromOKLab([L,base[1]*(1-w)+Math.cos(hue)*tint*w,
          base[2]*(1-w)+Math.sin(hue)*tint*w]);
      }
      // A shared light source: highlight is always the brighter endpoint.
      for(const [name,other] of [['container','control'],['control','floating'],['floating','selected'],['selected','pressed'],['inset','container']]){
        const a=tones[name],b=tones[other];
        tones[name+'-hi']=toOKLab(b)[0]>toOKLab(a)[0]?perceptualMix(a,b,.30):a;
        tones[name+'-lo']=toOKLab(b)[0]<toOKLab(a)[0]?perceptualMix(a,b,.30):a;
      }
      const stops=Array.from({length:9},(_,i)=>{
        const t=i/8;return perceptualMix(tones.environment,background,t*t*(3-2*t));
      });
      const check=[...Object.values(tones),...stops];
      // Test actual sRGB interpolation as well as OKLab: legacy engines and
      // Canvas may interpolate between already mapped stops in sRGB.
      for(const name of ['container','control','floating','selected','inset']){
        for(let i=1;i<8;i++){
          check.push(perceptualMix(tones[name+'-hi'],tones[name+'-lo'],i/8),
            mix(tones[name+'-hi'],tones[name+'-lo'],i/8));
        }
      }
      for(let i=1;i<stops.length;i++)check.push(mix(stops[i-1],stops[i],.5));
      // At the gamut/lightness bounds quantization can collapse adjacent
      // levels, but they may never reverse their tonal order.
      const order=['base','environment','container','control','floating','selected','pressed'];
      const monotonic=order.every((name,i)=>i===0||
        direction*(toOKLab(tones[name])[0]-toOKLab(tones[order[i-1]])[0])>=-.002);
      return {tones,stops,check,valid:monotonic&&check.every(readable),strength,direction};
    }
    function fit(direction){
      for(let i=20;i>=0;i--){const r=candidate(direction,i/20);if(r.valid)return r}
      return candidate(direction,0);
    }
    const preferred=fit(dark?1:-1);
    const result=preferred.strength>=.55?preferred:(()=>{const opposite=fit(-preferred.direction);return opposite.strength>preferred.strength?opposite:preferred})();
    const {tones,stops,check}=result;
    const readableColor=(target,min)=>{
      for(let i=0;i<=100;i++){
        const c=perceptualMix(target,foreground,i/100);
        if(check.every(s=>contrast(c,s)>=min))return c;
      }
      return foreground;
    };
    const original=dark?[130,174,255]:[40,91,173];
    const [hl,ha,hb]=toOKLab(original),angle=(config.hue-profile.hue)*Math.PI/180;
    const magnitude=config.saturation/18;
    const target=config.hue===toneDefaults.hue&&config.saturation===toneDefaults.saturation?original:
      fromOKLab([hl,magnitude*(ha*Math.cos(angle)-hb*Math.sin(angle)),magnitude*(ha*Math.sin(angle)+hb*Math.cos(angle))]);
    const highlight=readableColor(target,4.5);
    const border=readableColor(perceptualMix(tones.container,highlight,.48),3);
    const star=dark?perceptualMix(highlight,[255,255,255],.58):highlight;
    const vars=Object.fromEntries(Object.entries(tones).map(([name,value])=>['tone-'+name,css(value)]));
    Object.assign(vars,{'tone-border':css(border),'tone-highlight':css(highlight),
      'tone-divider':css(perceptualMix(tones.container,border,.55)),
      'tone-foreground':css(foreground),'tone-muted':css(readableColor(perceptualMix(tones.container,foreground,.70),4.5)),
      'tone-star':css(star),'tone-light-angle':profile.lightAngle,
      'tone-light-x':String(profile.skyPosition[0]),'tone-light-y':String(profile.skyPosition[1]),
      'tone-glow':css(highlight),'tone-glow-strength':config.glow+'%','tone-shadow':css(perceptualMix(tones.base,[0,0,0],.8))});
    stops.forEach((value,i)=>vars['tone-nebula-'+i]=css(value));
    // Compatible aliases used by the existing style and preview consumers.
    Object.assign(vars,{'starlight-accent':vars['tone-highlight'],'starlight-star':vars['tone-star'],
      'starlight-nebula':vars['tone-environment'],'starlight-nebula-alpha':'1','starlight-fill-alpha':'0%'});
    return {vars, strength:result.strength,direction:result.direction};
  }
  root.ClusterTone=Object.freeze({resolve:resolveTone,defaults:toneDefaults,ranges:toneRanges,normalize:normalizeTone,toOKLab,fromOKLab,mix:perceptualMix});
  const toneCache=new Map();
  function derive(hex,settings=root.ClusterStyle?.getSettings?.('starlight')){
    const bg=rgb(hex), ink=contrast(bg,white)>contrast(bg,black)?white:black;
    const opposite=ink===white?black:white;
    const panel=mix(bg,opposite,.045);
    // Moderate tonal fills; if moving toward text compromises readability,
    // move away from text instead, keeping the same hue and foreground.
    const surface=amount=>{
      const candidate=mix(panel,ink,amount);
      return contrast(candidate,ink)>=4.5?candidate:mix(panel,opposite,amount);
    };
    const hover=surface(.10), selected=surface(.20), pressed=surface(.27);
    const surfaces=[bg,panel,hover,selected,pressed];
    const accessible=(target,against=surfaces,minimum=4.5)=>{
      for(let step=0;step<=100;step++){
        const candidate=mix(target,ink,step/100);
        if(against.every(v=>contrast(candidate,v)>=minimum))return candidate;
      }
      return ink;
    };
    const border=mix(panel,ink,.28), controlBorder=accessible(border,[bg,panel],3);
    const accent=accessible(hex.toLowerCase()==='#000000'?rgb('#a970ff'):mix(bg,ink,.72));
    const shade=mix(bg,black,.80);
    const vars={bg:css(bg),panel:css(panel),fg:css(ink),muted:css(accessible(mix(bg,ink,.65))),
      border:css(border),'control-border':css(controlBorder),hover:css(hover),selected:css(selected),
      pressed:css(pressed),'selected-fg':css(ink),'map-selected':css(surface(.13)),'map-selected-fg':css(ink),'selected-edge':css(accessible(mix(selected,ink,.35),[selected,panel],3)),
      accent:css(accent),error:css(accessible([235,70,85])),
      'db-healthy':css(accessible([30,170,130])), 'db-unknown':css(accessible([210,150,40])),
      'db-timeout':css(accessible([210,150,40])), 'db-unavailable':css(accessible([235,70,85])),
      'db-invalid':css(accessible([235,70,85])), 'db-conflict':css(accessible([235,70,85])),
      'db-missing':css(accessible(mix(bg,ink,.65))),
      shadow:`rgba(${shade.join(',')},.28)`,scrim:`rgba(${shade.join(',')},.48)`};
    // Preserve existing semantic foreground colors and their minimum contrast
    // against the new style surfaces, not just the old palette panels.
    const protectedColors=['muted','error','db-healthy','db-unknown','db-timeout','db-unavailable','db-invalid','db-conflict','db-missing']
      .map(name=>vars[name].match(/\d+/g).map(Number));
    const config=normalizeTone(settings),key=css(bg)+JSON.stringify(config);
    let tone=toneCache.get(key);
    if(!tone){
      tone=resolveTone({background:bg,foreground:ink,protectedColors,settings:config}).vars;
      if(toneCache.size>=32)toneCache.delete(toneCache.keys().next().value);
      toneCache.set(key,tone);
    }
    Object.assign(vars,tone);
    return {vars,scheme:ink===white?'dark':'light',safe:target=>css(accessible(target))};
  }
  let appliedHex;
  function apply(hex){
    appliedHex=hex;
    const palette=derive(hex);
    Object.entries(palette.vars).forEach(([key,value])=>document.documentElement.style.setProperty('--'+key,value));
    document.documentElement.style.colorScheme=palette.scheme;
    return palette;
  }
  root.ClusterPalette=Object.freeze({derive,apply,refreshStyle:()=>appliedHex?apply(appliedHex):null});
})(globalThis);
