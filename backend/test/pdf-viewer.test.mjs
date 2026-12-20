import test from 'node:test';
import assert from 'node:assert/strict';
import {paletteMatrix,isPdfFile} from '../../modules/chat/pdf-viewer.mjs';
test('BVnote luminance matrix maps exact white and black to selected palette',()=>{
 const bg=[23,32,45],fg=[240,245,250],m=paletteMatrix(bg,fg);
 const apply=rgb=>[0,1,2].map(i=>Math.round(255*(m[i*5+4]+rgb.reduce((a,v,j)=>a+m[i*5+j]*v/255,0))));
 assert.equal(m.length,20);
 assert.deepEqual(apply([255,255,255]),bg);
 assert.deepEqual(apply([0,0,0]),fg);
 assert.notDeepEqual(apply([255,0,0]),apply([0,255,0]));
});
test('file eligibility is bounded and case insensitive',()=>{
 assert.equal(isPdfFile({name:'report.PDF',size:20}),true);
 assert.equal(isPdfFile({name:'report.pdf.exe',size:20}),false);
 assert.equal(isPdfFile({name:'report.pdf',size:0}),false);
 assert.equal(isPdfFile({name:'report.pdf',size:2**40}),false);
});
