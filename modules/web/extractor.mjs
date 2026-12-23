// S4 (PRD-19, PRD-20): Safe HTML Content Extractor & Citation Export Adapter.
// Treats all fetched web content as untrusted data: strips scripts/styles/event
// handlers, extracts clean title/text/links, and bounds output length.
import {IMAGINE_WEB_POLICY} from '../core/ai-main-core.mjs';
import {sha256} from '../stream/vendor/sha256.mjs';

const dec=new TextDecoder('utf-8',{fatal:false,ignoreBOM:true});
const enc=new TextEncoder();

function decodeEntities(str){
 return str
  .replace(/&nbsp;/gi,' ')
  .replace(/&amp;/gi,'&')
  .replace(/&lt;/gi,'<')
  .replace(/&gt;/gi,'>')
  .replace(/&quot;/gi,'"')
  .replace(/&#39;/gi,"'")
  .replace(/&#(\d+);/g,(_,n)=>{const cp=Number(n);return cp>0&&cp<=0x10ffff?String.fromCodePoint(cp):'';});
}

/**
 * Extract safe, bounded structured text + links from untrusted HTML bytes/string.
 */
export function extractWebContent(input,{
 url,
 contentType='text/html',
 maxChars=IMAGINE_WEB_POLICY.maxWebExtractChars,
 now=Date.now,
}={}){
 const rawBytes=input instanceof Uint8Array?input:enc.encode(String(input||''));
 const rawText=dec.decode(rawBytes);
 const isHtml=/html|xhtml/i.test(contentType)||/<(?:!doctype|html|body|head|p|div|article)\b/i.test(rawText.slice(0,512));

 let title='';
 let links=[];
 let cleanText='';

 if(isHtml){
  const titleMatch=rawText.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if(titleMatch)title=decodeEntities(titleMatch[1].replace(/<[^>]+>/g,'')).replace(/\s+/g,' ').trim().slice(0,256);

  // Remove script, style, noscript, svg, template blocks completely.
  const stripped=rawText
   .replace(/<script\b[\s\S]*?<\/script>/gi,' ')
   .replace(/<style\b[\s\S]*?<\/style>/gi,' ')
   .replace(/<noscript\b[\s\S]*?<\/noscript>/gi,' ')
   .replace(/<template\b[\s\S]*?<\/template>/gi,' ')
   .replace(/<!--[\s\S]*?-->/g,' ');

  // Collect safe http(s) links before stripping tags.
  const seenUrls=new Set();
  const linkRe=/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while((m=linkRe.exec(stripped))!==null&&links.length<50){
   try{
    const resolved=new URL(m[1],url).toString();
    if((resolved.startsWith('https://')||resolved.startsWith('http://'))&&!seenUrls.has(resolved)){
     seenUrls.add(resolved);
     const label=decodeEntities(m[2].replace(/<[^>]+>/g,'')).replace(/\s+/g,' ').trim().slice(0,160);
     links.push(Object.freeze({url:resolved,label:label||resolved}));
    }
   }catch{}
  }

  cleanText=decodeEntities(
   stripped
    .replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote|section|article|br)\s*>/gi,'\n')
    .replace(/<[^>]+>/g,' ')
  )
   .replace(/[ \t]+\n/g,'\n')
   .replace(/\n{3,}/g,'\n\n')
   .trim();
 }else{
  cleanText=rawText.trim();
 }

 const truncated=cleanText.length>maxChars;
 const text=truncated?cleanText.slice(0,maxChars):cleanText;

 return Object.freeze({
  untrusted:true,
  url:url||null,
  title:title||url||'',
  content_type:contentType,
  fetched_at:new Date(now()).toISOString(),
  size_bytes:rawBytes.byteLength,
  sha256:sha256(rawBytes),
  truncated,
  text,
  links:Object.freeze(links),
 });
}

/**
 * PRD-20: Render extracted web result into a Markdown/Text citation document
 * suitable for exporting via `artifact md` or `artifact text`.
 */
export function formatWebCitationDocument(extracted,{format='md'}={}){
 const header=format==='md'
  ?`# ${extracted.title||extracted.url}\n\n- Source: ${extracted.url}\n- Fetched: ${extracted.fetched_at}\n- SHA-256: \`${extracted.sha256}\`\n\n---\n\n`
  :`Title: ${extracted.title||extracted.url}\nSource: ${extracted.url}\nFetched: ${extracted.fetched_at}\nSHA-256: ${extracted.sha256}\n\n`;
 const linkSection=extracted.links?.length
  ?(format==='md'?'\n\n## Links\n'+extracted.links.map(l=>`- [${l.label}](${l.url})`).join('\n'):'\n\nLinks:\n'+extracted.links.map(l=>`- ${l.label}: ${l.url}`).join('\n'))
  :'';
 return header+extracted.text+linkSection;
}
