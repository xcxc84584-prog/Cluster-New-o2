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
 return {style:context.ClusterStyle,palette:context.ClusterPalette,document,vars,values,links,scripts,events,listeners,context};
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
 const arcs=[],rays=[],fills=[],gradients=[],pending=new Map(),listeners=new Map(),vars=new Map([['--fg','rgb(255, 255, 255)'],['--accent','#b7a3fa']]);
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
 assert.deepEqual(gradients[0].v,[320,74.8,0,320,74.8,260]);assert.deepEqual(gradients[0].stops,[[0,'#b7a3fa'],[1,'transparent']]);
 assert.equal(fills[0].a,22/255);assert.equal(arcs[0].v[0],40);assert.equal(arcs[0].v[1],68);assert.equal(arcs[0].c,'#b7a3fa');assert.equal(arcs[1].c,'#e9edff');
 assert.equal(rays.length,40);assert.deepEqual(rays[0].v,[37,67.65,6,.7]);assert.equal(rays[0].a,arcs[0].a*.35);
 const first=arcs[0].a,second=arcs[1].a;
 const [id,callback]=pending.entries().next().value;pending.delete(id);callback(1200);
 assert.notEqual(arcs[40].a,first);assert.notEqual(arcs[41].a,second);assert.notEqual(arcs[40].a-first,arcs[41].a-second);
 media.matches=true;listeners.get('media')();assert.equal(pending.size,0);
 vars.set('--accent','#224466');vars.set('--fg','rgb(0, 0, 0)');observer();assert.equal(gradients.at(-1).stops[0][1],'#224466');assert.equal(arcs.at(-1).c,'rgb(0, 0, 0)');assert.equal(arcs.at(-40).v[0],40);
 sky.setVisible(false);assert.equal(canvas.hidden,true);sky.setVisible(true);assert.equal(canvas.hidden,false);
 document.body.dataset.workspaceView='chat';observer();assert.equal(canvas.hidden,true);
 document.body.dataset.workspaceView='logs';observer();media.matches=false;listeners.get('media')();assert.equal(pending.size,1);
 sky.stop();assert.equal(removed,1);assert.equal(pending.size,0);assert.equal(listeners.size,0);assert.equal(observer,null);
});
