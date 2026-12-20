// Deterministic, bounded layout analysis. No document text, pixels or external
// requests leave the browser; only compact layout metrics reach the model.
export const QUALITY_POLICY=Object.freeze({samplePages:12,rasterSide:480,maxIssues:32,maxItems:20000});
const round=n=>Math.round(n*10)/10;
const median=a=>{if(!a.length)return null;const b=[...a].sort((x,y)=>x-y);return round(b[Math.floor(b.length/2)])};
const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
export function samplePages(n,cap=QUALITY_POLICY.samplePages){return Array.from(new Set(Array.from({length:Math.min(n,cap)},(_,i)=>n<=cap?i+1:1+Math.round(i*(n-1)/(cap-1)))))}
export function textLayout(items,viewport,transform){
 const {width:w,height:h}=viewport,boxes=[],sizes=[],fonts=new Map();let outside=0,small=0;
 for(const item of items.slice(0,QUALITY_POLICY.maxItems)){
  if(!item.str?.trim()||!item.transform)continue;
  const t=transform(viewport.transform,item.transform),size=Math.hypot(t[2],t[3]),length=Math.abs(item.width*viewport.scale);
  if(!Number.isFinite(size)||!size||!Number.isFinite(length))continue;
  // Rotation-aware bounds from baseline and ascent approximations.
  const mag=Math.hypot(t[0],t[1])||1,dx=t[0]/mag*length,dy=t[1]/mag*length,ax=t[2],ay=t[3];
  const xs=[t[4],t[4]+dx,t[4]+ax,t[4]+dx+ax],ys=[t[5],t[5]+dy,t[5]+ay,t[5]+dy+ay];
  const box={x:Math.min(...xs),y:Math.min(...ys),r:Math.max(...xs),b:Math.max(...ys)};
  if(box.x < -2||box.y < -2||box.r>w+2||box.b>h+2)outside++;
  if(size<7)small++;sizes.push(size);boxes.push(box);
  if(item.fontName)fonts.set(item.fontName,(fonts.get(item.fontName)||0)+1);
 }
 const bounds=boxes.length?{left:round(Math.min(...boxes.map(b=>b.x))),right:round(w-Math.max(...boxes.map(b=>b.r))),top:round(Math.min(...boxes.map(b=>b.y))),bottom:round(h-Math.max(...boxes.map(b=>b.b)))}:null;
 // Compare spatial neighbors with substantial overlap; skip touching boxes.
 let overlap=0;const sorted=[...boxes].sort((a,b)=>a.y-b.y||a.x-b.x);
 for(let i=0;i<sorted.length;i++){const a=sorted[i];for(let j=i+1;j<Math.min(sorted.length,i+24);j++){const b=sorted[j];if(b.y>=a.b)break;const area=Math.max(0,Math.min(a.r,b.r)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.b,b.b)-Math.max(a.y,b.y));const smaller=Math.min((a.r-a.x)*(a.b-a.y),(b.r-b.x)*(b.b-b.y));if(smaller>0&&area/smaller>.65){overlap++;break}}}
 const bands=Array(32).fill(0);for(const b of boxes){const lo=clamp(Math.floor(b.x/w*32),0,31),hi=clamp(Math.floor(b.r/w*32),0,31);for(let i=lo;i<=hi;i++)bands[i]++}
 const mid=bands.slice(13,19),left=Math.max(...bands.slice(2,13)),right=Math.max(...bands.slice(19,30));
 const columns=left>4&&right>4&&Math.min(...mid)<Math.min(left,right)*.16?2:1;
 return {textRuns:boxes.length,bodyPt:median(sizes),largestPt:sizes.length?round(Math.max(...sizes)):null,smallTextRuns:small,outsideTextRuns:outside,overlappingTextRuns:overlap,marginsPt:bounds,columns,fonts:fonts.size,truncated:items.length>QUALITY_POLICY.maxItems};
}
export function rasterLayout({data,width,height}){
 let ink=0,edge=0;const colors=new Map(),n=width*height;
 const rows=Array(height).fill(0);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){const i=(y*width+x)*4;if(data[i+3]<128)continue;const r=data[i],g=data[i+1],b=data[i+2];if(Math.min(r,g,b)>242)continue;ink++;rows[y]++;if(x<2||y<2||x>=width-2||y>=height-2)edge++;if(Math.max(r,g,b)-Math.min(r,g,b)>30){const key=[r,g,b].map(v=>Math.min(255,Math.round(v/32)*32).toString(16).padStart(2,'0')).join('');colors.set(key,(colors.get(key)||0)+1)}}
 return {inkPercent:round(100*ink/n),edgeInkPercent:round(100*edge/Math.max(1,ink)),accentColors:[...colors].sort((a,b)=>b[1]-a[1]).slice(0,4).map(([k])=>'#'+k),occupiedRowsPercent:round(100*rows.filter(v=>v>2).length/height)};
}
const weights={TEXT_OUTSIDE_PAGE:5,BLANK_PAGE:4,TINY_TEXT:2,EDGE_INK:1,TEXT_OVERLAP:2};
export function qualityReport(pages,total,rasterPages){
 const issues=[];let score=0;
 for(const p of pages){
  const add=(code,count=1)=>{score+=weights[code];if(issues.length<QUALITY_POLICY.maxIssues)issues.push({page:p.page,code,count})};
  if(p.overlappingTextRuns)add('TEXT_OVERLAP',p.overlappingTextRuns);
  if(p.outsideTextRuns)add('TEXT_OUTSIDE_PAGE',p.outsideTextRuns);
  if(p.textRuns>=4&&p.smallTextRuns/p.textRuns>.35)add('TINY_TEXT',p.smallTextRuns);
  if(p.raster){if(p.raster.inkPercent<.1&&!p.textRuns)add('BLANK_PAGE');if(p.raster.edgeInkPercent>8)add('EDGE_INK')}
 }
 return {schema:1,totalPages:total,textPages:pages.length,rasterPages,status:issues.length?'REVIEW_REQUIRED':'NO_HEURISTIC_ISSUES',score,issues,features:{pageSizes:[...new Set(pages.map(p=>p.width+'×'+p.height))].slice(0,8),bodyPt:median(pages.map(p=>p.bodyPt).filter(v=>v!==null)),largestPt:Math.max(0,...pages.map(p=>p.largestPt??0)),columns:median(pages.map(p=>p.columns)),fontCount:median(pages.map(p=>p.fonts).filter(Number.isFinite)),marginsPt: Object.fromEntries(['left','right','top','bottom'].map(k=>[k,median(pages.map(p=>p.marginsPt?.[k]).filter(v=>v!=null))])),accentColors:[...new Set(pages.flatMap(p=>p.raster?.accentColors??[]))].slice(0,8)},samples:pages.filter(p=>p.raster).map(p=>({page:p.page,...p.raster})),sampled:rasterPages.length<total,limitations:['RASTER_SAMPLING','HEURISTIC_NOT_SEMANTIC','TEXT_BOUNDS_APPROXIMATE']};
}
