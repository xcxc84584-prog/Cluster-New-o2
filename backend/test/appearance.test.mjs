import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const paletteSource=readFileSync(new URL('../../ui/theme.js',import.meta.url),'utf8');
const styleSource=readFileSync(new URL('../../ui/style.js',import.meta.url),'utf8');

function setup(initial={}){
 const vars=new Map(),values=new Map(Object.entries(initial)),links=[],events=[],listeners=new Map();
 const document={
  currentScript:{src:'https://site.example/sub/assets/style.js'},
  documentElement:{dataset:{},style:{setProperty:(key,value)=>vars.set(key,value)}},
  createElement:()=>({dataset:{},addEventListener(){}}),
  head:{append:link=>links.push(link)},
  dispatchEvent:event=>events.push(event.detail)
 };
 const context=vm.createContext({document,URL,CustomEvent:class{constructor(type,options){this.type=type;this.detail=options.detail}},
  addEventListener:(type,handler)=>listeners.set(type,handler),
  localStorage:{getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)}
 });
 vm.runInContext(paletteSource,context);vm.runInContext(styleSource,context);
 return {style:context.ClusterStyle,palette:context.ClusterPalette,document,vars,values,links,events,listeners};
}

test('style defaults to none and invalid stored values fall back safely',()=>{
 const {style,document,links}=setup({'cluster-o2-style':'unknown'});
 assert.equal(style.restore(),'none');assert.equal(document.documentElement.dataset.clusterStyle,'none');
 assert.equal(links.length,0);
});

test('all nine palettes and custom RGB remain independent of style and style assets load once',()=>{
 const {style,palette,vars,links,values,document}=setup();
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
