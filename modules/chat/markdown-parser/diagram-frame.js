// This document is always embedded with sandbox=allow-scripts (no same-origin).
// Strict diagram policy, no network connections, no HTML labels or user config.
'use strict';
let busy=false;
addEventListener('message',async event=>{
 if(event.source!==parent||busy||event.data?.type!=='cluster-diagram-render')return;
 const {id,source,dark,palette}=event.data;
 if(typeof id!=='string'||typeof source!=='string'||source.length>20000||
    /%%\s*\{|^\s*---(?:\s|$)/m.test(source)){
  parent.postMessage({type:'cluster-diagram-result',id,error:'DIAGRAM_CONFIG_OR_SIZE'},'*');return;
 }
 busy=true;
 try{
  mermaid.initialize({startOnLoad:false,securityLevel:'strict',htmlLabels:false,
   flowchart:{htmlLabels:false,useMaxWidth:false},
   ...(/^#[0-9a-f]{6}$/.test(palette?.bg)&&/^#[0-9a-f]{6}$/.test(palette?.ink)
    ?{theme:'base',themeVariables:{darkMode:dark===true,background:palette.bg,primaryColor:palette.bg,
      primaryTextColor:palette.ink,primaryBorderColor:palette.ink,lineColor:palette.ink,textColor:palette.ink}}
    :{theme:dark===true?'dark':'neutral'}),
   maxTextSize:20000,maxEdges:400,logLevel:'fatal',suppressErrorRendering:true});
  const host=document.getElementById('render');
  const result=await mermaid.render('diagram',source,host);
  if(typeof result.svg!=='string'||result.svg.length>700000)throw Error('size');
  // Do not send bindFunctions or interactive diagram DOM to the parent.
  parent.postMessage({type:'cluster-diagram-result',id,svg:result.svg},'*');
 }catch{
  parent.postMessage({type:'cluster-diagram-result',id,error:'DIAGRAM_RENDER_FAILED'},'*');
 }finally{document.getElementById('render').replaceChildren();busy=false}
});
parent.postMessage({type:'cluster-diagram-ready'},'*');
