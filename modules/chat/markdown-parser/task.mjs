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
function inline(el,str,depth=0){
 if(depth>8){el.append(document.createTextNode(str));return}
 const rx=/(!?\[[^\]\n]+\]\((?:https?:\/\/|data:image\/(?:png|jpeg|gif|webp);base64,|data:image\/svg\+xml(?:;charset=utf-8)?(?:;base64)?,)[^\s)]+\)|`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\$[^$\n]+\$|\\\([^\n]+?\\\))/g;
 let last=0;for(const m of str.matchAll(rx)){el.append(document.createTextNode(str.slice(last,m.index)));const v=m[0];let n;
 if(v[0]==='`')n=element('code',v.slice(1,-1));
 else if(v.startsWith('**')){n=element('strong');inline(n,v.slice(2,-2),depth+1)}
 else if(v[0]==='*'){n=element('em');inline(n,v.slice(1,-1),depth+1)}
 else if(v[0]==='$'||v.startsWith('\\('))n=mathNode(v[0]==='$'?v.slice(1,-1):v.slice(2,-2),false,v);
 else {const a=v.match(/^(!?)\[([^\]]+)\]\((.+)\)$/),url=a[3];if(a[1]){
  if(/^data:image\/svg\+xml/i.test(url))n=svgDataImage(url,a[2])||element('span',v);
  else if(/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(url)){n=element('img');n.alt=a[2];n.src=url}
  else {n=element('button',(loadLabels[locale()]||loadLabels.en)+': '+a[2]);n.onclick=()=>{const img=element('img');img.alt=a[2];img.referrerPolicy='no-referrer';img.loading='lazy';img.src=url;n.replaceWith(img)}}
 }else if(/^https?:\/\//.test(url)){n=element('a',a[2]);n.href=url;n.target='_blank';n.rel='noopener noreferrer'}else n=element('span',v)}
 el.append(n);last=m.index+v.length}el.append(document.createTextNode(str.slice(last)));
}
export function renderMarkdown(root,source){
 const lines=String(source||'').replace(/\r\n/g,'\n').split('\n');
 for(let i=0;i<lines.length;i++){let l=lines[i],n;
  if(l.startsWith('```')){
   const type=l.slice(3).trim().toLowerCase(),buf=[];
   while(++i<lines.length&&!lines[i].startsWith('```'))buf.push(lines[i]);
   const raw=buf.join('\n'),diagram=type==='svg'&&i<lines.length?svgImage(raw):null;
   if(diagram)n=diagram;
   else {
    const pre=element('pre'),code=element('code'),copy=element('button',labels[locale()]||labels.en);
    copy.type='button';copy.className='md-copy';copy.onclick=()=>navigator.clipboard?.writeText(raw);
    highlight(code,raw);pre.append(code);n=element('div');n.className='md-code';n.append(copy,pre);
   }
  }
  else if(/^ {0,3}(?:\$\$|\\\[)/.test(l)){
   const open=l.trimStart(),close=open.startsWith('$$')?'$$':'\\]';
   const parts=[open.slice(2)];
   let end=i,length=parts[0].length;
   while(length<=4100&&!parts.at(-1).trimEnd().endsWith(close)&&end+1<lines.length){
    if(lines[end+1].startsWith('```'))break;
    parts.push(lines[++end]);length+=parts.at(-1).length+1;
   }
   if(length<=4100&&parts.at(-1).trimEnd().endsWith(close)){
    n=element('div');n.className='md-math-block';
    n.append(mathNode(parts.join('\n').trimEnd().slice(0,-2),true,lines.slice(i,end+1).join('\n')));
    i=end;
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
    if(j!==i&&(/^ {0,3}<svg(?=[\s/>])/i.test(row)||row.startsWith('```')))break;
    linesSvg.push(row);length+=row.length+1;j++;
   }
   if(!n)n=element('div',l);
  }
  else if(/^#{1,6} /.test(l)){const h=l.match(/^#+/)[0].length;n=element('h'+h);inline(n,l.slice(h+1))}
  else if(/^> /.test(l)){n=element('blockquote');inline(n,l.slice(2))}
  else if(/^([-*] |\d+\. )/.test(l)){const ordered=/^\d/.test(l);n=element(ordered?'ol':'ul');do{const li=element('li');inline(li,lines[i].replace(/^([-*] |\d+\. )/,''));n.append(li);i++}while(i<lines.length&&(ordered?/^\d+\. /:/^[-*] /).test(lines[i]));i--}
  else if(l.includes('|')&&i+1<lines.length&&/^\s*\|?\s*:?-{3,}/.test(lines[i+1])){n=element('div');n.className='mdtable';const table=element('table');const cells=x=>x.trim().replace(/^\||\|$/g,'').split('|');const add=(x,tag)=>{const tr=element('tr');cells(x).forEach(c=>{const td=element(tag);inline(td,c.trim());tr.append(td)});table.append(tr)};add(l,'th');i+=2;while(i<lines.length&&lines[i].includes('|')){add(lines[i],'td');i++}i--;n.append(table)}
  else{n=element('div');inline(n,l);if(!l)n.append(element('br'))}root.append(n)
 }
}
