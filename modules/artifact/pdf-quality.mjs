// Deterministic, bounded layout analysis. No document text, pixels or external
// requests leave the browser; only compact layout metrics reach the model.
import {PDF_QUALITY_POLICY as QUALITY_POLICY,PROFILE_LEVELS} from '../core/ai-main-core.mjs';
export {QUALITY_POLICY};
export const PDF_QUALITY_SCHEMA=5;
export function qualityPlan(level,total){
 const i=PROFILE_LEVELS.indexOf(level);
 const cap=i<0?QUALITY_POLICY.samplePages:QUALITY_POLICY.rasterCaps[i];
 return {level:i<0?'REFERENCE':level,text:i!==0,geometry:i<0||i>=2,overlap:i<0||i>=3,raster:cap?samplePages(total,cap):[],structural:i===0};
}
const round=n=>Math.round(n*10)/10;
const median=a=>{if(!a.length)return null;const b=[...a].sort((x,y)=>x-y);return round(b[Math.floor(b.length/2)])};
const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
export function samplePages(n,cap=QUALITY_POLICY.samplePages){return Array.from(new Set(Array.from({length:Math.min(n,cap)},(_,i)=>n<=cap?i+1:cap===1?1:1+Math.round(i*(n-1)/(cap-1)))))}
export function textLayout(items,viewport,transform,{geometry=true,overlap:overlapEnabled=true}={}){
 if(!geometry)return {textRuns:items.slice(0,QUALITY_POLICY.maxItems).filter(item=>item.str?.trim()).length,bodyPt:null,largestPt:null,truncated:items.length>QUALITY_POLICY.maxItems};
 const {width:w,height:h}=viewport,boxes=[],sizes=[],fonts=new Map(),issueBounds={};let outside=0,small=0;
 for(const item of items.slice(0,QUALITY_POLICY.maxItems)){
  if(!item.str?.trim()||!item.transform)continue;
  const t=transform(viewport.transform,item.transform),size=Math.hypot(t[2],t[3]),length=Math.abs(item.width*viewport.scale);
  if(!Number.isFinite(size)||!size||!Number.isFinite(length))continue;
  // Rotation-aware bounds from baseline and ascent approximations.
  const mag=Math.hypot(t[0],t[1])||1,dx=t[0]/mag*length,dy=t[1]/mag*length,ax=t[2],ay=t[3];
  const xs=[t[4],t[4]+dx,t[4]+ax,t[4]+dx+ax],ys=[t[5],t[5]+dy,t[5]+ay,t[5]+dy+ay];
  const box={x:Math.min(...xs),y:Math.min(...ys),r:Math.max(...xs),b:Math.max(...ys)};
  if(box.x < -2||box.y < -2||box.r>w+2||box.b>h+2){outside++;issueBounds.TEXT_OUTSIDE_PAGE??=box;}
  if(size<7){small++;issueBounds.TINY_TEXT??=box;}sizes.push(size);boxes.push(box);
  if(item.fontName)fonts.set(item.fontName,(fonts.get(item.fontName)||0)+1);
 }
 const bounds=boxes.length?{left:round(Math.min(...boxes.map(b=>b.x))),right:round(w-Math.max(...boxes.map(b=>b.r))),top:round(Math.min(...boxes.map(b=>b.y))),bottom:round(h-Math.max(...boxes.map(b=>b.b)))}:null;
 // Compare spatial neighbors with substantial overlap; skip touching boxes.
 let overlap=0;const sorted=overlapEnabled?[...boxes].sort((a,b)=>a.y-b.y||a.x-b.x):[];
 for(let i=0;i<sorted.length;i++){const a=sorted[i];for(let j=i+1;j<Math.min(sorted.length,i+24);j++){const b=sorted[j];if(b.y>=a.b)break;const area=Math.max(0,Math.min(a.r,b.r)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.b,b.b)-Math.max(a.y,b.y));const smaller=Math.min((a.r-a.x)*(a.b-a.y),(b.r-b.x)*(b.b-b.y));if(smaller>0&&area/smaller>.65){overlap++;issueBounds.TEXT_OVERLAP??=a;break}}}
 const bands=Array(32).fill(0);for(const b of boxes){const lo=clamp(Math.floor(b.x/w*32),0,31),hi=clamp(Math.floor(b.r/w*32),0,31);for(let i=lo;i<=hi;i++)bands[i]++}
 const mid=bands.slice(13,19),left=Math.max(...bands.slice(2,13)),right=Math.max(...bands.slice(19,30));
 const columns=left>4&&right>4&&Math.min(...mid)<Math.min(left,right)*.16?2:1;
 return {textRuns:boxes.length,bodyPt:median(sizes),largestPt:sizes.length?round(Math.max(...sizes)):null,smallTextRuns:small,outsideTextRuns:outside,overlappingTextRuns:overlap,marginsPt:bounds,columns,issueBounds,fonts:fonts.size,truncated:items.length>QUALITY_POLICY.maxItems};
}
export function rasterLayout({data,width,height}){
 let ink=0,edge=0;const colors=new Map(),n=width*height;
 const rows=Array(height).fill(0);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){const i=(y*width+x)*4;if(data[i+3]<128)continue;const r=data[i],g=data[i+1],b=data[i+2];if(Math.min(r,g,b)>242)continue;ink++;rows[y]++;if(x<2||y<2||x>=width-2||y>=height-2)edge++;if(Math.max(r,g,b)-Math.min(r,g,b)>30){const key=[r,g,b].map(v=>Math.min(255,Math.round(v/32)*32).toString(16).padStart(2,'0')).join('');colors.set(key,(colors.get(key)||0)+1)}}
 return {inkPercent:round(100*ink/n),edgeInkPercent:round(100*edge/Math.max(1,ink)),accentColors:[...colors].sort((a,b)=>b[1]-a[1]).slice(0,4).map(([k])=>'#'+k),occupiedRowsPercent:round(100*rows.filter(v=>v>2).length/height)};
}
const weights={TEXT_OUTSIDE_PAGE:5,BLANK_PAGE:4,TINY_TEXT:2,EDGE_INK:1,TEXT_OVERLAP:2};
const remedies={TEXT_OUTSIDE_PAGE:'Increase margins or constrain overflowing content.',BLANK_PAGE:'Check page breaks and unintended empty blocks.',TINY_TEXT:'Increase the body font or reflow dense material.',EDGE_INK:'Review content near the trim boundary.',TEXT_OVERLAP:'Separate overlapping text and check line height.'};
export function qualityReport(pages,total,rasterPlanned,level='REFERENCE',{textPlanned=total,timedOut=false}={}){
 const issues=[],issueTotals=Object.fromEntries(Object.keys(weights).map(code=>[code,0])),plan=qualityPlan(level,total);let score=0;
 // Report actual completed raster pages, not the planned sample size.
 const rasterPages=pages.filter(page=>page.raster).map(page=>page.page);
 const textCoverage=pages.length===total&&!pages.some(p=>p.truncated)?'COMPLETE':pages.length?'PARTIAL':'NOT_RUN';
 const rasterCoverage=rasterPages.length===total?'COMPLETE':rasterPages.length?'PARTIAL':'NOT_RUN';
 const scope={plannedTextPages:plan.structural?0:textPlanned,inspectedTextPages:pages.length,completedTextPages:pages.filter(p=>!p.truncated).length,
  plannedRasterPages:rasterPlanned.length,completedRasterPages:rasterPages.length};
 const incomplete=timedOut||pages.some(p=>p.truncated)||pages.length<scope.plannedTextPages||rasterPages.length<scope.plannedRasterPages;
 const sampled=!plan.structural&&(scope.plannedTextPages<total||scope.plannedRasterPages>0&&scope.plannedRasterPages<total);
 for(const p of pages){
  const add=(code,count=1)=>{score+=weights[code];issueTotals[code]+=count;if(issues.length<QUALITY_POLICY.maxIssues)issues.push({page:p.page,code,count,severity:weights[code]>=4?'ERROR':'WARNING',suggestion:remedies[code],coordinates:p.issueBounds?.[code]??null})};
  if(plan.overlap&&p.overlappingTextRuns)add('TEXT_OVERLAP',p.overlappingTextRuns);
  if(plan.geometry&&p.outsideTextRuns)add('TEXT_OUTSIDE_PAGE',p.outsideTextRuns);
  if(plan.geometry&&p.textRuns>=4&&p.smallTextRuns/p.textRuns>.35)add('TINY_TEXT',p.smallTextRuns);
  if(p.raster){if(p.raster.inkPercent<.1&&!p.textRuns)add('BLANK_PAGE');if(p.raster.edgeInkPercent>8)add('EDGE_INK')}
 }
 const status=incomplete?'INCOMPLETE':score>0?'REVIEW_REQUIRED':plan.structural?'STRUCTURE_ONLY':sampled?'NO_ISSUES_IN_SAMPLE':plan.geometry?'NO_HEURISTIC_ISSUES':'TEXT_INVENTORY_ONLY';
 return {schema:PDF_QUALITY_SCHEMA,analyzerVersion:String(PDF_QUALITY_SCHEMA),completion:timedOut?'TIMED_OUT':incomplete?'INCOMPLETE':'FINISHED',scope,level,totalPages:total,textPages:pages.length,rasterPages,coverage:{structure:'COMPLETE',text:textCoverage,raster:rasterCoverage,semantic:'NOT_RUN',geometry:plan.geometry?'BOUNDED_HEURISTIC':'NOT_RUN',overlap:plan.overlap?'BOUNDED_HEURISTIC':'NOT_RUN',truncatedTextPages:pages.filter(p=>p.truncated).length},status,score,issues,issueTotals,features:{pageSizes:[...new Set(pages.map(p=>p.width+'×'+p.height))].slice(0,8),bodyPt:median(pages.map(p=>p.bodyPt).filter(v=>v!==null)),largestPt:Math.max(0,...pages.map(p=>p.largestPt??0)),columns:median(pages.map(p=>p.columns)),fontCount:median(pages.map(p=>p.fonts).filter(Number.isFinite)),marginsPt: Object.fromEntries(['left','right','top','bottom'].map(k=>[k,median(pages.map(p=>p.marginsPt?.[k]).filter(v=>v!=null))])),accentColors:[...new Set(pages.flatMap(p=>p.raster?.accentColors??[]))].slice(0,8)},samples:pages.filter(p=>p.raster).slice(0,QUALITY_POLICY.samplePages).map(p=>({page:p.page,...p.raster})),sampled,limitations:[...(timedOut?['ANALYSIS_TIMEOUT']:[]),...(rasterPages.length<total?[rasterPages.length?(rasterPages.length<scope.plannedRasterPages?'RASTER_ANALYSIS_INCOMPLETE':'RASTER_SAMPLING'):'RASTER_NOT_RUN']:[]),...(!plan.structural&&pages.length<total?[pages.length<scope.plannedTextPages?'TEXT_ANALYSIS_INCOMPLETE':'TEXT_SAMPLING']:[]),...(pages.some(p=>p.truncated)?['TEXT_RUN_LIMIT']:[]),'HEURISTIC_NOT_SEMANTIC','TEXT_BOUNDS_APPROXIMATE']};
}

// Compare the measured coverage of both artifacts before treating a lower
// score as an improvement. Totals cover every page checked, not just the
// bounded issue samples shown to the operator/model.
export function assessPdfRepair(baseline,candidate){
 if(!candidate||baseline.schema!==PDF_QUALITY_SCHEMA||candidate.schema!==PDF_QUALITY_SCHEMA||
  candidate.level!==baseline.level||[baseline,candidate].some(report=>report.completion!=='FINISHED'||report.coverage?.text!=='COMPLETE'||!report.textFingerprint))
  return 'PDF_REPAIR_EVIDENCE_INSUFFICIENT';
 if(candidate.textFingerprint!==baseline.textFingerprint)return 'PDF_REPAIR_CONTENT_CHANGED';
 if(candidate.coverage.raster!==baseline.coverage.raster||
  (baseline.coverage.raster==='PARTIAL'&&(
   baseline.totalPages!==candidate.totalPages||baseline.rasterPages.length!==candidate.rasterPages.length||
   baseline.rasterPages.some((page,index)=>page!==candidate.rasterPages[index]))))
  return 'PDF_REPAIR_EVIDENCE_INSUFFICIENT';
 for(const code of Object.keys(weights)){
  const before=baseline.issueTotals?.[code],after=candidate.issueTotals?.[code];
  if(!Number.isSafeInteger(before)||!Number.isSafeInteger(after)||before<0||after<0)return 'PDF_REPAIR_EVIDENCE_INSUFFICIENT';
  if((weights[code]>=4||before===0)&&after>before)return 'PDF_REPAIR_REGRESSION';
 }
 return candidate.score<baseline.score?null:'PDF_REPAIR_NO_IMPROVEMENT';
}
