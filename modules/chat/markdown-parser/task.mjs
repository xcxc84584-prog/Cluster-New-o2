import {mermaidBlock} from './diagram.mjs';
import {mathNode} from './math.mjs';
import {svgImage,svgDataImage,SVG_LIMIT} from './svg.mjs';
const element=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n};
const labels={zh:'複製',en:'Copy',fr:'Copier',ja:'コピー',es:'Copiar',hi:'कॉपी'};
const loadLabels={zh:'載入圖片',en:'Load image',fr:'Charger image',ja:'画像を読み込む',es:'Cargar imagen',hi:'चित्र लोड करें'};
const locale=()=>document.documentElement.lang.split('-')[0];
function highlight(code,text){
 const rx=/(\/\/[^\n]*|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:const|let|var|function|return|async|await|if|else|for|while|class|import|export|from|def|print|int|void|public|private|new|true|false|null|None|True|False|try|catch|throw)\b|\b[0-9]+(?:\.[0-9]+)?\b)/g;
 let i=0;for(const m of text.matchAll(rx)){code.append(document.createTextNode(text.slice(i,m.index)));const token=element('span',m[0]);token.className='md-token';if(/^["']/.test(m[0]))token.classList.add('md-string');else if(/^(\/\/|#)/.test(m[0]))token.classList.add('md-comment');else if(/^\d/.test(m[0]))token.classList.add('md-number');code.append(token);i=m.index+m[0].length}code.append(document.createTextNode(text.slice(i)));
}
// Only web and plain email destinations. Keep all surrounding raw markup as text.
const autoRx=/(?<angle><(?:https?:\/\/[^\s<>]+|[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+)>)|<\/?[a-z][^<>\n]*>|(?<![\w@:/=])(?<web>(?:https?:\/\/|www\.)[^\s<>]+)|(?<![\w@:/=])(?<email>[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+)(?![\w@])/giu;
function urlTail(raw){
 let text=raw.replace(/[.,!?:;*_~]+$/u,'');
 if(text.endsWith(')')){
  let count=0;for(const c of text){if(c==='(')count++;if(c===')')count--;}
  while(count<0&&text.endsWith(')')){text=text.slice(0,-1);count++;}
 }
 return text;
}
function appendPlain(el,text){
 let last=0;
 for(const m of text.matchAll(autoRx)){
  const {angle,web,email}=m.groups;
  if(!angle&&!web&&!email)continue;
  const raw=m[0], label=angle?raw.slice(1,-1):web?urlTail(raw):raw;
  let href;
  if(email||angle&&!/^https?:\/\//i.test(label))href='mailto:'+label;
  else{
   try{
    const url=new URL(/^www\./i.test(label)?'https://'+label:label);
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password)continue;
    href=url.href;
   }catch{continue;}
  }
  el.append(text.slice(last,m.index));
  const a=element('a',label);a.href=href;
  if(!href.startsWith('mailto:')){a.target='_blank';a.rel='noopener noreferrer';}
  el.append(a,angle?'':raw.slice(label.length));last=m.index+raw.length;
 }
 el.append(document.createTextNode(text.slice(last)));
}
const bulletRx=/^(?:[-*+] |\d+[.)] )/;
const orderedRx=/^\d+[.)] /;
function renderList(lines,start){
 const ordered=orderedRx.test(lines[start]), list=element(ordered?'ol':'ul');
 if(ordered){
  const first=parseInt(lines[start],10);
  if(Number.isSafeInteger(first)&&first>0&&first!==1)list.start=first;
 }
 let i=start;
 do{
  const li=element('li');
  const raw=lines[i].replace(bulletRx,'');
  const task=raw.match(/^\[([ xX])\](?:[ \t]+|$)/);
  if(task){
   li.className='md-task-item';
   const group=element('label'), check=element('input');
   check.type='checkbox';check.disabled=true;check.checked=task[1].toLowerCase()==='x';
   check.className='md-task-toggle';group.append(check);
   // Keep links/buttons outside the label rather than nesting interactive controls inside it.
   const body=element('span');inline(body,raw.slice(task[0].length));li.append(group,' ',body);
   check.setAttribute('aria-label',body.textContent);
  }else inline(li,raw);
  list.append(li);i++;
 }while(i<lines.length&&bulletRx.test(lines[i])&&orderedRx.test(lines[i])===ordered);
 return {list,end:i-1};
}
function inline(el,str,depth=0){
 if(depth>8){el.append(document.createTextNode(str));return}
 // Code spans, links and escaped delimiters are recognized before inline math.
 const rx=/(!?\[[^\]\n]+\]\((?:https?:\/\/|data:image\/(?:png|jpeg|gif|webp);base64,|data:image\/svg\+xml(?:;charset=utf-8)?(?:;base64)?,)[^\s)]+\)|(?<!`)(?<ticks>`+)(?!`)[^\n]*?(?<!`)\k<ticks>(?!`)|\\\\|\\\$|\\~|(?<![~\\])(?<strike>~~?)(?![~\s])[^\n]*?(?<![\\\s])\k<strike>(?!~)|\*\*[^*]+\*\*|\*[^*]+\*|(?<!\$)\$(?![\s$])(?:\\.|[^$\n\\])+?(?<!\s)\$(?![\d$])|\\\((?:\\(?!\)).|[^\n\\])+?\\\))/g;
 let last=0;for(const m of str.matchAll(rx)){appendPlain(el,str.slice(last,m.index));const v=m[0];let n;
 if(m.groups.ticks)n=element('code',v.slice(m.groups.ticks.length,-m.groups.ticks.length));
 else if(v==='\\\\'||v==='\\$')n=document.createTextNode(v);
 else if(v==='\\~')n=document.createTextNode('~');
 else if(m.groups.strike){n=element('del');inline(n,v.slice(m.groups.strike.length,-m.groups.strike.length),depth+1);}
 else if(v.startsWith('**')){n=element('strong');inline(n,v.slice(2,-2),depth+1)}
 else if(v[0]==='*'){n=element('em');inline(n,v.slice(1,-1),depth+1)}
 else if(v[0]==='$'||v.startsWith('\\('))n=mathNode(v[0]==='$'?v.slice(1,-1):v.slice(2,-2),false,v);
 else {const a=v.match(/^(!?)\[([^\]]+)\]\((.+)\)$/),url=a[3];if(a[1]){
  if(/^data:image\/svg\+xml/i.test(url))n=svgDataImage(url,a[2])||element('span',v);
  else if(/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(url)){n=element('img');n.alt=a[2];n.src=url}
  else {n=element('button',(loadLabels[locale()]||loadLabels.en)+': '+a[2]);n.onclick=()=>{const img=element('img');img.alt=a[2];img.referrerPolicy='no-referrer';img.loading='lazy';img.src=url;n.replaceWith(img)}}
 }else if(/^https?:\/\//.test(url)){n=element('a',a[2]);n.href=url;n.target='_blank';n.rel='noopener noreferrer'}else n=element('span',v)}
 el.append(n);last=m.index+v.length}appendPlain(el,str.slice(last));
}
const fenceOpen=/^ {0,3}(`{3,}|~{3,})(.*)$/;
const mathOpen=/^ {0,3}(\$\$(?!\$)|\\\[|\\\\\[[ \t]*$)/;
function displayMath(lines,start,opening){
 const marker=opening[1],doubled=marker.startsWith('\\\\'),close=marker==='$$'?'$$':doubled?'\\\\]':'\\]';
 const parts=[lines[start].slice(opening[0].length)];let length=parts[0].length;
 for(let i=start;i<lines.length&&length<=4100;i++){
  const last=parts.at(-1).trimEnd();
  // Generated notes often put sentence punctuation after a display delimiter.
  // Keep it as text outside TeX, but on the same display line.
  const punctuation=last.match(/([。．，、；：！？.,;:!?]+)$/u);
  const before=punctuation?last.slice(0,punctuation.index).trimEnd():last;
  if(before.endsWith(close)&&!(marker==='$$'&&before.endsWith('$$$'))){
   const line=lines.slice(start,i+1).join('\n').trimEnd();
   const raw=punctuation?line.slice(0,-punctuation[0].length).trimEnd():line;
   parts[parts.length-1]=before.slice(0,-close.length);
   return {end:i,tex:parts.join('\n').trim(),raw,punctuation:punctuation?.[1]||''};
  }
  const next=lines[i+1];
  if(next===undefined||fenceOpen.test(next)||/^ {0,3}#{1,6} /.test(next))break;
  // A double-escaped exported display marker is recognized only on its own line.
  if(doubled&&next.trimEnd().endsWith(close)&&next.trim()!==close)break;
  if((doubled||marker!=='$$')&&mathOpen.test(next))break;
  parts.push(next);length+=next.length+1;
 }
 return null;
}
export function renderMarkdown(root,source){
 const lines=String(source||'').replace(/\r\n/g,'\n').split('\n');
 for(let i=0;i<lines.length;i++){let l=lines[i],n;
  const fence=l.match(fenceOpen),opening=l.match(mathOpen);
  if(fence){
   const [_,marks,info]=fence,type=info.trim().toLowerCase(),buf=[];
   const closing=new RegExp('^ {0,3}'+marks[0]+'{'+marks.length+',}[ \\t]*$');
   while(++i<lines.length&&!closing.test(lines[i]))buf.push(lines[i]);
   const raw=buf.join('\n'),diagram=type==='svg'&&i<lines.length?svgImage(raw):null;
   if(diagram)n=diagram;
   else if(type==='mermaid'&&i<lines.length)n=mermaidBlock(raw,{inline:root.hasAttribute('data-mdv-document')});
   else {
    const pre=element('pre'),code=element('code'),copy=element('button',labels[locale()]||labels.en);
    copy.type='button';copy.className='md-copy';copy.onclick=()=>navigator.clipboard?.writeText(raw);
    highlight(code,raw);pre.append(code);n=element('div');n.className='md-code';n.append(copy,pre);
   }
  }
  else if(opening){
   const formula=displayMath(lines,i,opening);
   if(formula){
    n=element('div');n.className='md-math-block';
    const row=element('span');row.className='md-math-line';
    row.append(mathNode(formula.tex,true,formula.raw));
    if(formula.punctuation){const suffix=element('span',formula.punctuation);suffix.className='md-math-punctuation';row.append(suffix);}
    n.append(row);i=formula.end;
   }else n=element('p',l);
  }
  else if(/^ {0,3}<svg(?=[\s/>])/i.test(l)){
   let j=i, length=0, linesSvg=[];
   while(j<lines.length&&length<=SVG_LIMIT){
    const row=lines[j], close=/<\/svg\s*>/i.exec(row);
    if(close){
     linesSvg.push(row.slice(0,close.index+close[0].length));
     const diagram=svgImage(linesSvg.join('\n'));
     if(diagram){
      n=diagram;i=j;
      const trailing=row.slice(close.index+close[0].length).trim();
      if(trailing){const box=element('div');box.append(diagram);inline(box,trailing);n=box;}
     }
     break;
    }
    if(j===i&&/\/>(?:\s*)$/.test(row)){
     n=svgImage(row);break;
    }
    if(j!==i&&(/^ {0,3}<svg(?=[\s/>])/i.test(row)||fenceOpen.test(row)))break;
    linesSvg.push(row);length+=row.length+1;j++;
   }
   if(!n)n=element('div',l);
  }
  else if(/^#{1,6} /.test(l)){const h=l.match(/^#+/)[0].length;n=element('h'+h);inline(n,l.slice(h+1))}
  else if(/^> /.test(l)){n=element('blockquote');inline(n,l.slice(2))}
  else if(bulletRx.test(l)){const result=renderList(lines,i);n=result.list;i=result.end;}
  else if(l.includes('|')&&i+1<lines.length&&/^\s*\|?\s*:?-{3,}/.test(lines[i+1])){n=element('div');n.className='mdtable';const table=element('table');const cells=x=>x.trim().replace(/^\||\|$/g,'').split('|');const add=(x,tag)=>{const tr=element('tr');cells(x).forEach(c=>{const td=element(tag);inline(td,c.trim());tr.append(td)});table.append(tr)};add(l,'th');i+=2;while(i<lines.length&&lines[i].includes('|')){add(lines[i],'td');i++}i--;n.append(table)}
  else{n=element('div');inline(n,l);if(!l)n.append(element('br'))}root.append(n)
 }
}
