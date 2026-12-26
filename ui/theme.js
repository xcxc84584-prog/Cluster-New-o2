/* Shared Cluster palette. Derive UI surfaces from the user's chosen color. */
(function(root){
  const white=[255,255,255], black=[0,0,0];
  const rgb=hex=>hex.match(/[0-9a-f]{2}/gi).map(v=>parseInt(v,16));
  const css=c=>`rgb(${c.join(', ')})`;
  const mix=(a,b,t)=>a.map((v,i)=>Math.round(v*(1-t)+b[i]*t));
  const lum=a=>a.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
  const contrast=(a,b)=>(Math.max(lum(a),lum(b))+.05)/(Math.min(lum(a),lum(b))+.05);
  function derive(hex){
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
    return {vars,scheme:ink===white?'dark':'light',safe:target=>css(accessible(target))};
  }
  function apply(hex){
    const palette=derive(hex);
    Object.entries(palette.vars).forEach(([key,value])=>document.documentElement.style.setProperty('--'+key,value));
    document.documentElement.style.colorScheme=palette.scheme;
    return palette;
  }
  root.ClusterPalette=Object.freeze({derive,apply});
})(globalThis);
