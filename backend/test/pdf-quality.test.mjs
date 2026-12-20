import test from 'node:test';
import assert from 'node:assert/strict';
import {samplePages,qualityPlan,textLayout,rasterLayout,qualityReport} from '../../modules/artifact/pdf-quality.mjs';
test('layout report samples throughout long documents and detects actual raster whitespace',()=>{
 const pages=samplePages(2000);assert.equal(pages.length,12);assert.equal(pages[0],1);assert.equal(pages.at(-1),2000);
 const white=new Uint8ClampedArray(16*16*4).fill(255);
 const raster=rasterLayout({data:white,width:16,height:16});assert.equal(raster.inkPercent,0);
 const report=qualityReport([{page:1,width:100,height:100,textRuns:0,raster}],2,[1]);assert.equal(report.issues[0].code,'BLANK_PAGE');assert.equal(report.sampled,true);
});
test('layout geometry detects overflow using measured viewport bounds',()=>{
 const layout=textLayout([{str:'overflow',transform:[10,0,0,-10,95,50],width:20,fontName:'f'}],{width:100,height:100,scale:1,transform:[]},(_,b)=>b);
 assert.equal(layout.outsideTextRuns,1);assert.equal(layout.marginsPt.right,-15);
 assert.equal(qualityReport([{page:1,width:100,height:100,...layout}],1,[]).issues[0].code,'TEXT_OUTSIDE_PAGE');
});

test('profile coverage never equates structural or sampled checks with full PDF analysis',()=>{
 const total=2000;
 assert.equal(qualityPlan('L0',total).structural,true);
 assert.deepEqual(qualityPlan('L3',total).raster,[]);
 assert.equal(qualityPlan('L4',total).raster.length,4);
 assert.equal(qualityPlan('L5',total).raster.length,12);
 assert.equal(qualityPlan('L6',total).raster.length,total);
 const report=qualityReport([{page:1,truncated:true}],1,[],'L2');
 assert.equal(report.coverage.text,'PARTIAL');
 assert.equal(report.coverage.semantic,'NOT_RUN');
 assert.ok(report.limitations.includes('TEXT_RUN_LIMIT'));
 assert.equal(qualityReport([],total,[],'L0').status,'STRUCTURE_ONLY');
});
