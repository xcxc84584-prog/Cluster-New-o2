import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const paletteSource=readFileSync(new URL('../../ui/theme.js',import.meta.url),'utf8');
const styleSource=readFileSync(new URL('../../ui/style.js',import.meta.url),'utf8');

function setup(initial={}){
 const vars=new Map(),values=new Map(Object.entries(initial)),links=[],scripts=[],events=[],listeners=new Map();
 const document={
  currentScript:{src:'https://site.example/sub/assets/style.js'},
  documentElement:{dataset:{},style:{setProperty:(key,value)=>vars.set(key,value)}},
  createElement:tag=>({tag,dataset:{},handlers:{},addEventListener(type,fn){this.handlers[type]=fn},remove(){}}),
  head:{append:el=>(el.tag==='script'?scripts:links).push(el)},
  dispatchEvent:event=>events.push(event.detail)
 };
 const context=vm.createContext({document,URL,CustomEvent:class{constructor(type,options){this.type=type;this.detail=options.detail}},
  addEventListener:(type,handler)=>listeners.set(type,handler),
  localStorage:{getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)}
 });
 vm.runInContext(paletteSource,context);vm.runInContext(styleSource,context);
 return {style:context.ClusterStyle,palette:context.ClusterPalette,tone:context.ClusterTone,document,vars,values,links,scripts,events,listeners,context};
}

test('style defaults to none and invalid stored values fall back safely',()=>{
 const {style,document,links}=setup({'cluster-o2-style':'unknown'});
 assert.equal(style.restore(),'none');assert.equal(document.documentElement.dataset.clusterStyle,'none');
 assert.equal(links.length,0);
});

test('all nine palettes and custom RGB remain independent of style and style assets load once',()=>{
 const {style,palette,vars,links,scripts,values,document}=setup();
 style.restore();
 for(const color of ['#141414','#f5f5f5','#d6dadd','#d9e7ee','#dfe7d4','#e7e0ef','#f7f4e6','#efdadd','#100719','#224466']){
  palette.apply(color);
  const before=[...vars];
  style.apply('starlight');assert.deepEqual([...vars],before);
  assert.equal(document.documentElement.dataset.clusterStyle,'starlight');
  style.apply('none');assert.deepEqual([...vars],before);
 }
 assert.equal(links.length,1);
 assert.equal(links[0].href,'https://site.example/sub/assets/starlight.css');
 assert.equal(scripts.length,1);assert.equal(scripts[0].src,'https://site.example/sub/assets/starlight.js');
 assert.equal(values.get('cluster-o2-style'),'none');
 style.apply('starlight');palette.apply('#ff0000');
 assert.equal(style.getCurrent(),'starlight');
});

test('same-origin storage changes synchronize; iframe paint does not save preferences',()=>{
 const {style,values,events,listeners,links}=setup({'cluster-o2-style':'starlight'});
 style.restore();assert.equal(style.getCurrent(),'starlight');
 style.apply('none',{persist:false});assert.equal(values.get('cluster-o2-style'),'starlight');
 listeners.get('storage')({key:'cluster-o2-style',newValue:'starlight'});
 assert.equal(style.getCurrent(),'starlight');assert.equal(links.length,1);
 assert.deepEqual(events,['starlight','none','starlight']);
});

test('lazy script completion respects later style selection and visibility',()=>{
 const {style,scripts,context}=setup();
 style.apply('none');assert.equal(scripts.length,0);
 style.apply('starlight');style.setVisible(false);style.apply('none');
 const calls=[];context.ClusterStarlight={start:v=>calls.push(['start',v]),stop:()=>calls.push(['stop']),setVisible:v=>calls.push(['visible',v])};
 scripts[0].handlers.load();
 assert.deepEqual(calls,[['stop']]);
 style.apply('starlight');style.setVisible(true);style.apply('none');
 assert.deepEqual(calls,[['stop'],['start',false],['visible',true],['stop']]);
 assert.equal(scripts.length,1);
});

const skySource=readFileSync(new URL('../../ui/starlight.js',import.meta.url),'utf8');
test('reference particle geometry, independent twinkle, palette and resource lifecycle',()=>{
 const arcs=[],rays=[],fills=[],gradients=[],pending=new Map(),listeners=new Map(),vars=new Map([['--fg','rgb(255, 255, 255)'],['--bg','#141414'],['--tone-highlight','#82aeff'],['--tone-star','#d2e2ff'],
  ...Array.from({length:9},(_,i)=>['--tone-nebula-'+i,i===0?'#152038':'#141414'])]);
 let removed=0,transform,observer,seq=0;
 const ctx={globalAlpha:1,clearRect(){},setTransform(...v){transform=v},beginPath(){},arc(...v){arcs.push({v,a:this.globalAlpha,c:this.fillStyle})},fill(){},
  fillRect(...v){(v[2]===6||v[3]===6?rays:fills).push({v,a:this.globalAlpha})},
  createRadialGradient(...v){const g={v,stops:[],addColorStop(...s){this.stops.push(s)}};gradients.push(g);return g}};
 const canvas={dataset:{},style:{},getContext:()=>ctx,setAttribute(){},remove(){removed++}};
 const media={matches:false,addEventListener:(k,f)=>listeners.set('media',f),removeEventListener:()=>listeners.delete('media')};
 const document={hidden:false,documentElement:{hasAttribute:()=>false},body:{dataset:{},prepend(){}},createElement:()=>canvas,
  addEventListener:(k,f)=>listeners.set(k,f),removeEventListener:k=>listeners.delete(k)};
 // Two distinct particle phases and radii (including a cross star), deterministic.
 const random=[.1,.2,.95,.1,.3,.6,.7,.3,.8,.9];let i=0;
 const context=vm.createContext({document,innerWidth:400,innerHeight:340,devicePixelRatio:3,performance:{now:()=>0},
  Math:Object.create(Math,{random:{value:()=>random[i++%random.length]}}),
  getComputedStyle:()=>({getPropertyValue:k=>vars.get(k)||'',colorScheme:'normal'}),
  matchMedia:()=>media,MutationObserver:class{constructor(fn){observer=fn}observe(){}disconnect(){observer=null}},
  addEventListener:(k,f)=>listeners.set(k,f),removeEventListener:k=>listeners.delete(k),
  requestAnimationFrame:fn=>{pending.set(++seq,fn);return seq},cancelAnimationFrame:id=>pending.delete(id)});
 vm.runInContext(skySource,context);const sky=context.ClusterStarlight;
 sky.start();assert.equal(arcs.length,40);assert.deepEqual(transform,[2,0,0,2,0,0]);assert.equal(canvas.width,800);
 assert.deepEqual(gradients[0].v,[320,74.8,0,320,74.8,260]);assert.equal(gradients[0].stops.length,9);assert.deepEqual(gradients[0].stops[0],[0,'#152038']);assert.deepEqual(gradients[0].stops.at(-1),[1,'#141414']);
 assert.equal(fills[0].a,1);assert.equal(arcs[0].v[0],40);assert.equal(arcs[0].v[1],68);assert.equal(arcs[0].c,'#82aeff');assert.equal(arcs[1].c,'#d2e2ff');
 assert.equal(rays.length,40);assert.deepEqual(rays[0].v,[37,67.65,6,.7]);assert.equal(rays[0].a,arcs[0].a*.35);
 const first=arcs[0].a,second=arcs[1].a;
 const [id,callback]=pending.entries().next().value;pending.delete(id);callback(1200);
 assert.notEqual(arcs[40].a,first);assert.notEqual(arcs[41].a,second);assert.notEqual(arcs[40].a-first,arcs[41].a-second);
 media.matches=true;listeners.get('media')();assert.equal(pending.size,0);
 vars.set('--fg','rgb(0, 0, 0)');vars.set('--bg','#ffffff');
 vars.set('--tone-highlight','#285bad');vars.set('--tone-star','#285bad');vars.set('--tone-nebula-0','#dce8ff');vars.set('--tone-nebula-8','#ffffff');
 observer();assert.equal(gradients.at(-1).stops[0][1],'#dce8ff');assert.equal(gradients.at(-1).stops.at(-1)[1],'#ffffff');assert.equal(arcs.at(-1).c,'#285bad');assert.equal(arcs.at(-40).v[0],40);assert.equal(fills.at(-1).a,1);
 sky.setVisible(false);assert.equal(canvas.hidden,true);sky.setVisible(true);assert.equal(canvas.hidden,false);
 document.body.dataset.workspaceView='chat';observer();assert.equal(canvas.hidden,true);
 document.body.dataset.workspaceView='logs';observer();media.matches=false;listeners.get('media')();assert.equal(pending.size,1);
 sky.stop();assert.equal(removed,1);assert.equal(pending.size,0);assert.equal(listeners.size,0);assert.equal(observer,null);
});

const parse=c=>c.match(/\d+/g).map(Number);
const luminance=c=>parse(c).map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((n,x,i)=>n+x*[.2126,.7152,.0722][i],0);
const contrast=(a,b)=>(Math.max(luminance(a),luminance(b))+.05)/(Math.min(luminance(a),luminance(b))+.05);
const roles=['base','environment','container','control','floating','selected','pressed'];
test('OKLab roundtrips sRGB, and OKLCH gamut mapping retains hue and lightness',()=>{
 const {tone}=setup();
 for(const source of [[0,0,0],[255,255,255],[255,0,0],[0,255,0],[0,0,255],[20,20,20],[32,64,128]]){
  const result=tone.fromOKLab(tone.toOKLab(source));
  assert.deepEqual([...result],source);
 }
 const target=[.55,-.50,-.70],mapped=tone.fromOKLab(target),lab=tone.toOKLab(mapped);
 assert.ok(mapped.every(x=>Number.isInteger(x)&&x>=0&&x<=255));
 assert.ok(Math.abs(lab[0]-target[0])<.004);
 assert.ok(Math.abs(Math.atan2(lab[2],lab[1])-Math.atan2(target[2],target[1]))<.025);
 const a=[20,20,20],b=[35,50,80],mid=tone.toOKLab(tone.mix(a,b,.5));
 assert.ok(Math.abs(mid[0]-(tone.toOKLab(a)[0]+tone.toOKLab(b)[0])/2)<.004);
});
test('absolute tone roles stay ordered and protect foreground/semantic contrast on all palettes',()=>{
 const {palette,vars,style,tone}=setup();
 const colors=['#000000','#141414','#f5f5f5','#d6dadd','#d9e7ee','#dfe7d4','#e7e0ef','#f7f4e6','#efdadd','#100719','#224466','#ff0000','#00ff00','#0000ff','#777777','#757575','#ffffff'];
 for(const color of colors){
  const {vars:v}=palette.apply(color);
  assert.equal(v.bg,'rgb('+color.slice(1).match(/../g).map(x=>parseInt(x,16)).join(', ')+')');
  assert.equal(v['tone-base'],v.bg);
  assert.equal(v['tone-nebula-8'],v.bg);
  assert.equal(v['tone-nebula-0'],v['tone-environment']);
  const lightness=roles.map(r=>tone.toOKLab(parse(v['tone-'+r]))[0]);
  const direction=lightness.at(-1)>=lightness[0]?1:-1;
  assert.ok(lightness.every((L,i)=>i===0||direction*(L-lightness[i-1])>=-.0021),color+' order');
  const foregrounds=['fg','muted','error','db-healthy','db-unknown','db-timeout','db-unavailable','db-invalid','db-conflict','db-missing','tone-muted','tone-highlight'];
  const surfaces=Object.keys(v).filter(k=>/^tone-(base|environment|container|inset|control|floating|selected|pressed|nebula-\d+)(?:-hi|-lo)?$/.test(k));
  for(const s of surfaces){
   assert.ok(parse(v[s]).every(n=>n>=0&&n<=255),color+' '+s+' gamut');
   for(const f of foregrounds)assert.ok(contrast(v[f],v[s])>=4.5,color+' '+s+' '+f);
   assert.ok(contrast(v['tone-border'],v[s])>=3,color+' '+s+' border');
  }
  for(const r of ['container','control','floating','selected','inset']){
   for(let i=0;i<=10;i++){
    const mid='rgb('+tone.mix(parse(v['tone-'+r+'-hi']),parse(v['tone-'+r+'-lo']),i/10).join(', ')+')';
    assert.ok(contrast(mid,v.fg)>=4.5,color+' '+r+' gradient');
   }
  }
  const before=[...vars];style.apply('starlight');assert.deepEqual([...vars],before);style.apply('none');assert.deepEqual([...vars],before);
 }
 const neutral=palette.derive('#141414').vars,sky=parse(neutral['tone-environment']);
 assert.ok(sky[2]-sky[0]>20);
 assert.notEqual(neutral['tone-highlight'],neutral.accent);
 assert.notEqual(neutral['tone-environment'],palette.derive('#224466').vars['tone-environment']);
 assert.ok(tone.toOKLab(parse(palette.derive('#000000').vars['tone-control']))[0]>.15);
});
test('tone resolver is deterministic and rejects unknown style profiles',()=>{
 const {palette,tone}=setup();
 const one=palette.derive('#141414').vars,two=palette.derive('#141414').vars;
 assert.deepEqual(one,two);assert.notEqual(one,two);
 assert.throws(()=>tone.resolve({background:[0,0,0],foreground:[255,255,255],style:'missing'}),/Unknown style/);
});

test('sampled RGB cube preserves role order and contrast through nebula and gradients',()=>{
 const {palette,tone}=setup();
 const css=c=>'rgb('+c.join(', ')+')';
 for(const r of [0,64,128,192,255])for(const g of [0,64,128,192,255])for(const b of [0,64,128,192,255]){
  const hex='#'+[r,g,b].map(v=>v.toString(16).padStart(2,'0')).join('');
  const v=palette.derive(hex).vars;
  const fg=['fg','muted','error','db-healthy','db-timeout','tone-highlight','tone-muted'];
  const L=roles.map(role=>tone.toOKLab(parse(v['tone-'+role]))[0]);
  const sign=L.at(-1)>=L[0]?1:-1;
  assert.ok(L.every((x,i)=>i===0||sign*(x-L[i-1])>=-.0021),hex+' role order');
  const verify=(color,label)=>{
   for(const name of fg)assert.ok(contrast(color,v[name])>=4.5,hex+' '+label+' '+name);
   assert.ok(contrast(color,v['tone-border'])>=3,hex+' '+label+' boundary');
  };
  for(const role of [...roles,'inset'])verify(v['tone-'+role],role);
  for(let i=0;i<9;i++)verify(v['tone-nebula-'+i],'nebula '+i);
  for(const role of ['container','control','floating','inset','selected']){
   const a=parse(v['tone-'+role+'-hi']),b=parse(v['tone-'+role+'-lo']);
   for(let i=0;i<=10;i++){
    verify(css(tone.mix(a,b,i/10)),role+' OKLab '+i);
    verify(css(a.map((n,j)=>Math.round(n+(b[j]-n)*i/10))),role+' sRGB '+i);
   }
  }
 }
});

test('per-style settings persist independently and repaint only derived tones',()=>{
 const key='cluster-o2-style-settings-v1', {style,palette,tone,vars,values,listeners}=setup();
 style.restore();palette.apply('#141414');
 const before=[...vars],custom={hue:90,lightness:20,saturation:30,spacing:3,glow:60};
 const draft=style.getSettings('starlight');draft.hue=90;
 assert.deepEqual([...vars],before);assert.equal(values.has(key),false);
 style.setSettings('starlight',custom);
 assert.deepEqual(JSON.parse(values.get(key)).starlight,custom);
 assert.equal(vars.get('--bg'),'rgb(20, 20, 20)');assert.equal(vars.get('--tone-glow-strength'),'60%');
 assert.notEqual(vars.get('--tone-highlight'),before.find(([key])=>key==='--tone-highlight')[1]);
 for(const [name,value] of before)if(!name.startsWith('--tone-')&&!name.startsWith('--starlight-'))assert.equal(vars.get(name),value,name);
 style.apply('none');style.apply('starlight');palette.apply('#ffffff');
 assert.equal(style.getSettings('starlight').hue,90);
 assert.equal(vars.get('--bg'),'rgb(255, 255, 255)');
 const fresh=setup({[key]:values.get(key)});assert.equal(fresh.style.getSettings('starlight').hue,90);
 listeners.get('storage')({key,newValue:JSON.stringify({starlight:{hue:40,glow:15}})});
 assert.equal(style.getSettings('starlight').hue,40);assert.equal(vars.get('--tone-glow-strength'),'15%');
 assert.equal(JSON.parse(values.get(key)).starlight.hue,90); // observer doesn't write
 listeners.get('storage')({key,newValue:'bad-json'});
 assert.equal(style.getSettings('starlight').hue,tone.defaults.hue);
 assert.equal(style.setSettings('none',custom),null);
});

test('custom profile ranges are clamped and retain contrast across palettes',()=>{
 const {palette,tone}=setup();
 const normalized=tone.normalize({hue:900,lightness:-11,saturation:NaN,spacing:'5',glow:-20});
 assert.equal(normalized.hue,360);assert.equal(normalized.lightness,5);
 assert.equal(normalized.saturation,18);assert.equal(normalized.spacing,5);assert.equal(normalized.glow,0);
 for(const hex of ['#141414','#000000','#ffffff','#777777','#224466','#ff0000','#00ff00','#0000ff']){
  for(const profile of [{hue:0,lightness:35,saturation:65,spacing:8,glow:100},{hue:123,lightness:5,saturation:0,spacing:1,glow:0},{hue:300,lightness:15,saturation:35,spacing:4,glow:20}]){
   const v=palette.derive(hex,profile).vars;
   for(const role of [...roles,'inset','container-hi','container-lo','control-hi','control-lo','floating-hi','floating-lo','selected-hi','selected-lo']){
    for(const f of ['fg','muted','error','db-healthy','tone-highlight','tone-muted'])assert.ok(contrast(v[f],v['tone-'+role])>=4.5,hex+' '+role+' '+f);
    assert.ok(contrast(v['tone-border'],v['tone-'+role])>=3,hex+' '+role);
   }
  }
 }
});
