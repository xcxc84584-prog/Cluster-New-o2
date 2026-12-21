import test from 'node:test';
import assert from 'node:assert/strict';
import {samplePages,qualityPlan,textLayout,rasterLayout,qualityReport,assessPdfRepair,PDF_QUALITY_SCHEMA} from '../../modules/artifact/pdf-quality.mjs';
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

test('L1 text inventory, L2 geometry and L3 overlap have distinct issue coverage',()=>{
 const page={page:1,width:100,height:100,textRuns:4,smallTextRuns:4,outsideTextRuns:1,overlappingTextRuns:1};
 const result=level=>qualityReport([page],1,[],level).issues.map(x=>x.code);
 assert.deepEqual(result('L1'),[]);
 assert.deepEqual(result('L2'),['TEXT_OUTSIDE_PAGE','TINY_TEXT']);
 assert.deepEqual(result('L3'),['TEXT_OVERLAP','TEXT_OUTSIDE_PAGE','TINY_TEXT']);
});

test('reports only completed raster pages and never marks timeout or sampled analysis as full',()=>{
 const page={page:1,width:300,height:400,textRuns:4,raster:{inkPercent:5,edgeInkPercent:0}};
 const timed=qualityReport([page],3,[1,2,3],'L6',{textPlanned:3,timedOut:true});
 assert.equal(timed.schema,PDF_QUALITY_SCHEMA);
 assert.equal(timed.status,'INCOMPLETE');
 assert.equal(timed.sampled,false);
 assert.ok(timed.limitations.includes('RASTER_ANALYSIS_INCOMPLETE'));
 assert.equal(timed.completion,'TIMED_OUT');
 assert.deepEqual(timed.rasterPages,[1]);
 assert.equal(timed.scope.plannedRasterPages,3);
 assert.equal(timed.coverage.raster,'PARTIAL');
 assert.equal(timed.coverage.semantic,'NOT_RUN');
 assert.ok(timed.limitations.includes('ANALYSIS_TIMEOUT'));
 const sampled=qualityReport([page],3,[1],'L4',{textPlanned:1});
 assert.equal(sampled.status,'NO_ISSUES_IN_SAMPLE');
 assert.equal(sampled.completion,'FINISHED');
 assert.equal(sampled.coverage.text,'PARTIAL');
});

test('a capped display never hides remaining findings or weakens repair comparisons',()=>{
 const rows=Array.from({length:80},(_,i)=>({page:i+1,width:100,height:100,textRuns:4,outsideTextRuns:1}));
 const before={...qualityReport(rows,80,[],'L3'),textFingerprint:'same'};
 assert.equal(before.status,'REVIEW_REQUIRED');
 assert.ok(before.issues.length<rows.length);
 assert.equal(before.issueTotals.TEXT_OUTSIDE_PAGE,80);
 const candidate={...qualityReport(rows.map(p=>({...p,outsideTextRuns:0})),80,[],'L3'),textFingerprint:'same'};
 assert.equal(assessPdfRepair(before,candidate),null);
 assert.equal(assessPdfRepair(before,{...candidate,textFingerprint:undefined}),'PDF_REPAIR_EVIDENCE_INSUFFICIENT');
 const a={page:1,width:100,height:100,textRuns:1,outsideTextRuns:1,raster:{inkPercent:1,edgeInkPercent:0}};
 const b={...a,page:2,outsideTextRuns:0};
 const partial={...qualityReport([a,{...b,raster:undefined}],2,[1],'L4'),textFingerprint:'same'};
 const different={...qualityReport([{...a,outsideTextRuns:0,raster:undefined},b],2,[2],'L4'),textFingerprint:'same'};
 assert.equal(different.score,0);
 assert.equal(assessPdfRepair(partial,different),'PDF_REPAIR_EVIDENCE_INSUFFICIENT');
});
