// Translate the Markdown subset to trusted Typst expressions. All user text is
// serialized as string literals, not injected as runnable Typst markup.
const fail=code=>Object.assign(Error(code),{artifactCode:code});
export const PDF_STYLES=Object.freeze({
 academic:{accent:'#514582',columns:1,paper:'a4',size:11,margin:'21mm',heading:24},
 technical:{accent:'#18616a',columns:1,paper:'a4',size:10.5,margin:'19mm',heading:23},
 business:{accent:'#244e73',columns:1,paper:'a4',size:11,margin:'23mm',heading:23},
 'ref-ieee':{accent:'#26364c',columns:2,paper:'a4',size:9.5,margin:'17mm',heading:17},
 'ref-ams':{accent:'#34384b',columns:1,paper:'a4',size:11,margin:'24mm',heading:21},
 'ref-letter':{accent:'#244e73',columns:1,paper:'a4',size:11,margin:'25mm',heading:21},
 'ref-book':{accent:'#504237',columns:1,paper:'a5',size:11,margin:'18mm',heading:23},
 'ref-news':{accent:'#096b71',columns:2,paper:'a4',size:10,margin:'17mm',heading:20},
});
const q=s=>JSON.stringify(s).replace(/\u2028|\u2029/g,' ');
const quoted=s=>'#text('+q(s)+')';
const inline=s=>{
 const out=[];let at=0;
 for(const m of s.matchAll(/\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]\([^\n)]*\)/g)){
  out.push(quoted(s.slice(at,m.index)));out.push(m[1]?'#strong['+quoted(m[1])+']':m[2]?'#raw('+q(m[2])+')':quoted(m[3]));at=m.index+m[0].length;
 }
 out.push(quoted(s.slice(at)));return out.join('');
};
export function buildTypstSource({text,name,style='academic',format='markdown'}){
 if(typeof text!=='string'||!text.trim())throw fail('PDF_EMPTY_SOURCE');
 const p=PDF_STYLES[style];if(!Object.hasOwn(PDF_STYLES,style))throw fail('PDF_STYLE_INVALID');
 const header=`#set document(title: ${q(name.replace(/\\.pdf$/i,''))})
#set page(paper: "${p.paper}", margin: ${p.margin}, columns: ${p.columns}, numbering: "1", number-align: right, header: [#line(length: 100%, stroke: 0.7pt + rgb("${p.accent}"))])
#set text(font: ("Noto Sans CJK TC", "DejaVu Math TeX Gyre"), size: ${p.size}pt, fill: rgb("#252932"), lang: "zh")
#set par(justify: true, leading: .65em, spacing: .85em)
#set heading(numbering: none)
#show heading.where(level: 1): it => block(above: 1.1em, below: .8em, sticky: true)[#text(size: ${p.heading}pt, weight: "bold", fill: rgb("${p.accent}"))[#it.body]]
#show heading.where(level: 2): it => block(above: 1em, below: .5em, sticky: true)[#text(size: 15pt, weight: "bold", fill: rgb("${p.accent}"))[#it.body]]
#set raw(theme: none)
#set math.equation(numbering: none)
#show math.equation: set text(font: "DejaVu Math TeX Gyre")
`;
 // Native Typst runs only inside an isolated compiler with no filesystem/network
 // resolver; no user-supplied modules are loaded, and the worker has a deadline.
 if(format==='typst')return header+'\n'+text;
 if(format!=='markdown')throw fail('PDF_SOURCE_FORMAT_INVALID');
 const lines=text.replace(/\r\n?/g,'\n').split('\n'),out=[];let para=[],code=null;
 const flush=()=>{if(para.length){out.push(inline(para.join(' '))+'\n\n');para=[]}};
 for(let i=0;i<lines.length;i++){
  const line=lines[i];
  if(/^\s*```/.test(line)){flush();if(code!==null){out.push('#block(fill: rgb("#f1f3f6"), inset: 9pt, radius: 3pt, width: 100%)[#raw('+q(code.join('\n'))+', block: true)]\n\n');code=null}else code=[];continue}
  if(code!==null){code.push(line);continue}
  if(!line.trim()){flush();continue}
  const h=/^(#{1,6})\s+(.+)$/.exec(line);if(h){flush();out.push('#heading(level: '+h[1].length+')['+inline(h[2])+']\n');continue}
  if(/^\s*\|.*\|\s*$/.test(line)&&/^\s*\|?[ :|\-]+\|?\s*$/.test(lines[i+1]||'')&&(lines[i+1]||'').includes('---')){
   flush();const cells=s=>s.trim().replace(/^\||\|$/g,'').split('|').map(x=>'['+inline(x.trim())+']');
   const first=cells(line),rows=[];i++;
   while(i+1<lines.length&&/^\s*\|.*\|\s*$/.test(lines[i+1])){const r=cells(lines[++i]);if(r.length!==first.length)throw fail('PDF_TABLE_SCHEMA');rows.push(...r)}
   if(first.length>12)throw fail('PDF_TABLE_SCHEMA');
   out.push('#table(columns: '+first.length+', inset: 6pt, stroke: .4pt + rgb("#d5d9e2"), fill: (_, y) => if y == 0 { rgb("#e9edf3") } else if calc.odd(y) { rgb("#f8f9fb") }, table.header('+first.join(',')+'), '+rows.join(',')+')\n\n');continue;
  }
  const list=/^\s*([-*+] |\d+\. )(.+)$/.exec(line);if(list){flush();out.push((/\d/.test(list[1])?'+ ':'- ')+inline(list[2])+'\n');continue}
  if(/^>\s?/.test(line)){flush();out.push('#block(inset: (left: 9pt), stroke: (left: 1.5pt + rgb("'+p.accent+'")))['+inline(line.replace(/^>\s?/,''))+']\n\n');continue}
  if(/^\s*---+\s*$/.test(line)){flush();out.push('#line(length: 100%, stroke: .5pt + rgb("#a0a7b3"))\n\n');continue}
  para.push(line.trim());
 }
 flush();if(code!==null)throw fail('PDF_UNCLOSED_CODE');return header+'\n'+out.join('');
}
export async function composePdf({init,TypstCompilerBuilder}, {wasm,fonts,initialized=null,onInitialized,text,name,style,format,maxBytes,progress=()=>{}}){
 if((!wasm&&!initialized)||!fonts?.length)throw fail('PDF_FONT_UNAVAILABLE');
 const source=buildTypstSource({text,name,style,format});
 if(!initialized){initialized=await init({module_or_path:wasm});onInitialized?.(initialized);}
 progress('TYPST_INIT',1,3);
 const builder=new TypstCompilerBuilder();
 // No packages, network, filesystem or callbacks. Only memory source and fonts.
 builder.set_dummy_access_model();
 for(const font of fonts)await builder.add_raw_font(font);
 const compiler=await builder.build();
 try{
  compiler.add_source('/main.typ',source);progress('TYPST_COMPILE',2,3);
  let compiled;
  try{compiled=compiler.compile('/main.typ',[],'pdf',1)}
  catch(error){
   const e=fail('PDF_TYPST_COMPILE_FAILED');
   // Only compilation messages, not raw exception traces. The caller sees
   // bounded diagnostics to repair source; the audit sink receives only code.
   const messages=Array.from(String(error).matchAll(/message: "((?:\\.|[^"\\])*)"/g),m=>m[1]).slice(0,4).join('; ');
   if(messages)e.diagnostic=messages.slice(0,512);
   throw e;
  }
  if(!(compiled?.result instanceof Uint8Array))throw fail('PDF_TYPST_COMPILE_FAILED');
  const bytes=compiled.result;
  if(bytes.length>maxBytes)throw fail('ARTIFACT_TOO_LARGE');
  progress('TYPST_COMPILE',3,3);
  return {bytes};
 }finally{compiler.free()}
}
