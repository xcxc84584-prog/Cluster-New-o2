/* Cluster Portal V2: geometry and state transitions from the supplied Logo reference. */
(() => {
'use strict';
const facets=["M100 12L176.2 56L150.2 71L100 42Z","M176.2 56V144L150.2 129V71Z","M176.2 144L100 188V158L150.2 129Z","M100 188L23.8 144L49.8 129L100 158Z","M23.8 144V56L49.8 71V129Z","M23.8 56L100 12V42L49.8 71Z"];
const perimeter="M100 12L176.2 56V144L100 188L23.8 144V56Z";
function portalContent(id){
 const gradient=(suffix,a,b)=>`<linearGradient id="${id}-${suffix}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" class="portal-stop-${a}"/><stop offset="1" class="portal-stop-${b}"/></linearGradient>`;
 return `<defs>${gradient("top","highlight","primary")}${gradient("bottom","primary","highlight")}</defs><rect class="portal-bg" width="200" height="200" rx="26"/><g class="portal-facets">${facets.map((d,i)=>`<g class="portal-facet" style="--portal-delay:${i*100}ms"><path d="${d}" ${i===0||i===3?`fill="url(#${id}-${i===0?"top":"bottom"})"`:'class="portal-primary"'}${i===2?' opacity=".83"':i===5?' opacity=".8"':""}/></g>`).join("")}</g><path class="portal-index" d="M100 49L144.2 74.5V125.5L100 151L55.8 125.5V74.5Z" opacity=".55" stroke-width="1"/><path class="portal-index portal-index-inner" d="M100 65L130.3 82.5V117.5L100 135L69.7 117.5V82.5Z" stroke-width="1.8"/><g class="portal-core"><path class="portal-highlight" d="M100 77L123 100L100 123L77 100Z"/><path class="portal-primary" d="M100 77L123 100H100Z" opacity=".6"/><path class="portal-primary" d="M77 100L100 123V100Z" opacity=".45"/></g><path class="portal-energy" d="${perimeter}" pathLength="528"/>`;
}
function setBrandProgress(svg,value,max=100){
 if(!svg)return;
 const ratio=Number.isFinite(value)&&Number.isFinite(max)&&max>0?Math.max(0,Math.min(1,value/max)):null;
 const mode=ratio===1?"idle":"loading";
 if(svg.dataset.portalMode!==mode)svg.dataset.portalMode=mode;
 const done=ratio===null?6:Math.floor(ratio*6);
 svg.querySelectorAll(".portal-facet").forEach((facet,i)=>facet.toggleAttribute("data-pending",i>=done));
}
const hosts=[...document.querySelectorAll('[data-portal-host]')];
if (!hosts.length) return;
const style=document.createElement('style');
style.textContent=".portal-mark{--portal-bg:var(--bg,#181818);--portal-primary:var(--border,#a1a1a1);--portal-highlight:var(--text,#ffffff);display:inline-block;vertical-align:middle;flex:none;stroke:none;fill:none}\n.portal-mark.portal-inline[width=\"32\"]{width:32px;height:32px;stroke:none}\n.portal-mark.portal-inline[width=\"80\"]{width:80px;height:80px;stroke:none}\n.portal-mark .portal-bg{fill:var(--portal-bg);stroke:none}\n.portal-mark .portal-facets{stroke:var(--portal-bg);stroke-width:1.2;stroke-linejoin:round}\n.portal-mark .portal-primary{fill:var(--portal-primary)}\n.portal-mark .portal-highlight{fill:var(--portal-highlight)}\n.portal-mark .portal-stop-primary{stop-color:var(--portal-primary)}\n.portal-mark .portal-stop-highlight{stop-color:var(--portal-highlight)}\n.portal-mark .portal-index{fill:none;stroke:var(--portal-primary);stroke-linejoin:round}\n.portal-mark .portal-core{animation:portal-breathe 5s ease-in-out infinite}\n.portal-mark .portal-energy{fill:none;stroke:var(--portal-highlight);stroke-width:2.4;stroke-linecap:round;stroke-dasharray:24 504;opacity:0}\n.portal-mark[data-portal-mode=\"boot\"] .portal-facet>path,.portal-mark[data-portal-mode=\"loading\"] .portal-facet>path{animation:portal-activate .6s ease-out backwards;animation-delay:var(--portal-delay)}\n.portal-mark[data-portal-mode=\"loading\"] .portal-energy{opacity:.95;animation:portal-flow 2.8s linear infinite}\n.portal-mark[data-portal-mode=\"loading\"] .portal-index-inner{stroke:var(--portal-highlight)}\n.portal-mark[data-portal-mode=\"loading\"] .portal-facet[data-pending]{opacity:.42}\n.portal-mark[data-portal-mode=\"loading\"] .portal-facet:not([data-pending]){opacity:1}\n@keyframes portal-breathe{0%,100%{opacity:1}50%{opacity:.72}}\n@keyframes portal-activate{from{opacity:.15}to{opacity:1}}\n@keyframes portal-flow{from{stroke-dashoffset:0}to{stroke-dashoffset:-528}}\n@media(prefers-reduced-motion:reduce){.portal-mark .portal-core,.portal-mark[data-portal-mode] .portal-facet>path,.portal-mark[data-portal-mode] .portal-energy{animation:none}.portal-mark .portal-core{opacity:1}}\n[data-portal-host] > svg{width:100%;height:auto} [data-portal-host]{width:min(112px,100%);margin-inline:auto} .portal-mark{--portal-primary:var(--accent,#a970ff);--portal-highlight:var(--fg,#fff)}";
document.head.append(style);
const svgs=hosts.map((host,i)=>{
 host.innerHTML=`<svg class="portal-mark portal-inline" data-portal-mode="boot" viewBox="0 0 200 200" width="200" height="200" role="img" aria-label="Cluster" focusable="false">${portalContent('cluster-portal-'+i)}</svg>`;
 return host.firstElementChild;
});
let epoch=0;
const boot=epoch;
setTimeout(()=>{if(epoch===boot)svgs.forEach(svg=>setBrandProgress(svg,1,1))},1100);
window.clusterProgress = (value,max) => {epoch++;svgs.forEach(svg=>setBrandProgress(svg,value,max))};
})();
