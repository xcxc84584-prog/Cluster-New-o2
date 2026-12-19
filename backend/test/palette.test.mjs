import {test} from 'node:test';
import assert from 'node:assert/strict';
import '../../ui/theme.js';
const rgb=s=>s.match(/\d+/g).map(Number);
const lum=a=>a.reduce((s,v,i)=>s+[.2126,.7152,.0722][i]*((v/=255)<=.04045?v/12.92:((v+.055)/1.055)**2.4),0);
const ratio=(a,b)=>{a=lum(rgb(a));b=lum(rgb(b));return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);};
test('adaptive palette: WCAG text contrast and control boundaries across RGB cube',()=>{
  for(let r=0;r<256;r+=17)for(let g=0;g<256;g+=17)for(let b=0;b<256;b+=17){
    const hex='#'+[r,g,b].map(x=>x.toString(16).padStart(2,'0')).join('');
    const v=ClusterPalette.derive(hex).vars;
    for(const state of ['button','hover','pressed','selected','selected-hover','selected-pressed'])
      assert.ok(ratio(v[state+'-fg'],v[state])>=4.5,`${hex} ${state}`);
    for(const role of ['fg','muted','accent','error','warning','success','control-border'])
      for(const surface of ['bg','panel'])
        assert.ok(ratio(v[role],v[surface])>=(role==='control-border'?3:4.5),`${hex} ${role} on ${surface}`);
  }
});
