// Code Editor Core Logic (PRD-05, 07, 08, 09, 10, 14, 15, 17).
// Pure ESM module: zero DOM dependencies, shared by browser Code Editor UI,
// Session/IO adapters, benchmarks, and Node unit/contract tests.
import {CODE_EDITOR_POLICY,CODE_EDITOR_SOURCE_CAPABILITIES,STORAGE_POLICY} from '../core/ai-main-core.mjs';
import {defaultTextFormats,encodeValidUtf8,extensionOf,isValidTextAttachment,sha256Hex} from '../artifact/text-engine.mjs';
import {createLocatedError} from '../artifact/text-security.mjs';

const enc=new TextEncoder();
const decStrict=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const isMarkdownExt=ext=>ext==='.md'||ext==='.markdown';

const BINARY_MIME_REJECT=/^(?:image\/(?!svg\+xml)|audio\/|video\/|font\/|application\/(?:pdf|zip|x-zip-compressed|gzip|x-tar|x-7z-compressed|x-rar-compressed|wasm|octet-stream-binary|vnd\.|msword))/i;
const ALLOWED_TEXT_MIME=/^(?:text\/[a-z0-9.+-]+|application\/(?:json|x-ndjson|xml|javascript|x-javascript|typescript|sql|yaml|x-yaml|toml|x-sh|x-python|octet-stream)|image\/svg\+xml)(?:[; ]|$)/i;

const LANGUAGE_MAP=Object.freeze({
 '.js':Object.freeze({id:'javascript',label:'JavaScript',bundle:'javascript',options:Object.freeze({typescript:false,jsx:false})}),
 '.mjs':Object.freeze({id:'javascript',label:'JavaScript',bundle:'javascript',options:Object.freeze({typescript:false,jsx:false})}),
 '.cjs':Object.freeze({id:'javascript',label:'JavaScript',bundle:'javascript',options:Object.freeze({typescript:false,jsx:false})}),
 '.jsx':Object.freeze({id:'javascript',label:'JSX',bundle:'javascript',options:Object.freeze({typescript:false,jsx:true})}),
 '.ts':Object.freeze({id:'typescript',label:'TypeScript',bundle:'javascript',options:Object.freeze({typescript:true,jsx:false})}),
 '.tsx':Object.freeze({id:'typescript',label:'TSX',bundle:'javascript',options:Object.freeze({typescript:true,jsx:true})}),
 '.json':Object.freeze({id:'json',label:'JSON',bundle:'json',options:Object.freeze({})}),
 '.jsonl':Object.freeze({id:'json',label:'JSONL',bundle:'json',options:Object.freeze({})}),
 '.html':Object.freeze({id:'html',label:'HTML',bundle:'html',options:Object.freeze({})}),
 '.htm':Object.freeze({id:'html',label:'HTML',bundle:'html',options:Object.freeze({})}),
 '.svg':Object.freeze({id:'html',label:'SVG',bundle:'html',options:Object.freeze({})}),
 '.xml':Object.freeze({id:'html',label:'XML',bundle:'html',options:Object.freeze({})}),
 '.css':Object.freeze({id:'css',label:'CSS',bundle:'css',options:Object.freeze({})}),
 '.py':Object.freeze({id:'python',label:'Python',bundle:'python',options:Object.freeze({})}),
 '.c':Object.freeze({id:'cpp',label:'C',bundle:'cpp',options:Object.freeze({})}),
 '.cpp':Object.freeze({id:'cpp',label:'C++',bundle:'cpp',options:Object.freeze({})}),
 '.h':Object.freeze({id:'cpp',label:'C Header',bundle:'cpp',options:Object.freeze({})}),
 '.hpp':Object.freeze({id:'cpp',label:'C++ Header',bundle:'cpp',options:Object.freeze({})}),
 '.sh':Object.freeze({id:'shell',label:'Shell',bundle:'shell',options:Object.freeze({mode:'shell'})}),
 '.yaml':Object.freeze({id:'yaml',label:'YAML',bundle:'config',options:Object.freeze({mode:'yaml'})}),
 '.yml':Object.freeze({id:'yaml',label:'YAML',bundle:'config',options:Object.freeze({mode:'yaml'})}),
 '.toml':Object.freeze({id:'toml',label:'TOML',bundle:'config',options:Object.freeze({mode:'toml'})}),
 '.sql':Object.freeze({id:'sql',label:'SQL',bundle:'sql',options:Object.freeze({mode:'sql'})}),
 '.rs':Object.freeze({id:'rust',label:'Rust',bundle:'clike',options:Object.freeze({mode:'rust'})}),
 '.go':Object.freeze({id:'go',label:'Go',bundle:'clike',options:Object.freeze({mode:'go'})}),
 '.java':Object.freeze({id:'java',label:'Java',bundle:'clike',options:Object.freeze({mode:'java'})}),
 '.kt':Object.freeze({id:'kotlin',label:'Kotlin',bundle:'clike',options:Object.freeze({mode:'kotlin'})}),
 '.swift':Object.freeze({id:'swift',label:'Swift',bundle:'clike',options:Object.freeze({mode:'swift'})}),
 '.cs':Object.freeze({id:'csharp',label:'C#',bundle:'clike',options:Object.freeze({mode:'csharp'})}),
 '.rb':Object.freeze({id:'ruby',label:'Ruby',bundle:'clike',options:Object.freeze({mode:'ruby'})}),
 '.md':Object.freeze({id:'markdown',label:'Markdown',bundle:'markdown',options:Object.freeze({})}),
 '.markdown':Object.freeze({id:'markdown',label:'Markdown',bundle:'markdown',options:Object.freeze({})}),
 '.txt':Object.freeze({id:'plain',label:'Plain Text',bundle:null,options:Object.freeze({})}),
 '.log':Object.freeze({id:'plain',label:'Log',bundle:null,options:Object.freeze({})}),
 '.csv':Object.freeze({id:'plain',label:'CSV',bundle:null,options:Object.freeze({})}),
 '.ini':Object.freeze({id:'plain',label:'INI',bundle:null,options:Object.freeze({})}),
 '.conf':Object.freeze({id:'plain',label:'Config',bundle:null,options:Object.freeze({})}),
 '.cfg':Object.freeze({id:'plain',label:'Config',bundle:null,options:Object.freeze({})}),
 '.bat':Object.freeze({id:'plain',label:'Batch',bundle:null,options:Object.freeze({})}),
 '.php':Object.freeze({id:'plain',label:'PHP',bundle:null,options:Object.freeze({})}),
 '.typ':Object.freeze({id:'plain',label:'Typst',bundle:null,options:Object.freeze({})}),
 '.tex':Object.freeze({id:'plain',label:'TeX',bundle:null,options:Object.freeze({})}),
});

const MIME_TO_LANG=Object.freeze({
 'text/javascript':'javascript',
 'application/javascript':'javascript',
 'text/typescript':'typescript',
 'application/json':'json',
 'application/x-ndjson':'json',
 'text/html':'html',
 'image/svg+xml':'html',
 'application/xml':'html',
 'text/xml':'html',
 'text/css':'css',
 'text/x-python':'python',
 'text/x-c':'cpp',
 'text/x-c++src':'cpp',
 'text/x-c++hdr':'cpp',
 'text/x-shellscript':'shell',
 'application/yaml':'yaml',
 'text/yaml':'yaml',
 'application/toml':'toml',
 'application/sql':'sql',
 'text/x-rustsrc':'rust',
 'text/x-go':'go',
 'text/x-java-source':'java',
 'text/x-kotlin':'kotlin',
 'text/x-swift':'swift',
 'text/x-csharp':'csharp',
 'text/x-ruby':'ruby',
 'text/markdown':'markdown',
});

export function resolveEditorLanguage(filename,mimeType=''){
 const ext=extensionOf(filename);
 if(ext&&Object.hasOwn(LANGUAGE_MAP,ext))return LANGUAGE_MAP[ext];
 const cleanMime=String(mimeType||'').split(';')[0].trim().toLowerCase();
 if(cleanMime&&Object.hasOwn(MIME_TO_LANG,cleanMime)){
  const targetId=MIME_TO_LANG[cleanMime];
  const found=Object.values(LANGUAGE_MAP).find(v=>v.id===targetId);
  if(found)return found;
 }
 return LANGUAGE_MAP['.txt'];
}

export function resolveSyntaxDegradation({sizeBytes=0,languageId='plain',maxLineLength=0,policy=CODE_EDITOR_POLICY}={}){
 if(!languageId||languageId==='plain')return Object.freeze({mode:'PLAIN',reason:'PLAIN_TEXT'});
 if(maxLineLength>policy.largeSyntaxMaxLineLen)return Object.freeze({mode:'PLAIN',reason:'LINE_TOO_LONG'});
 if(sizeBytes>policy.largeTier500MB)return Object.freeze({mode:'PLAIN',reason:'LARGE_FILE_WORKING_SET'});
 if(sizeBytes>policy.largeTier100MB){
  const complex=languageId==='html'||languageId==='cpp'||languageId==='javascript'||languageId==='typescript'||languageId==='markdown';
  return Object.freeze({mode:complex?'LINE_TOKEN':'WINDOW_PARTIAL',reason:complex?'COMPLEX_GRAMMAR_DEGRADED':'PARTIAL_WINDOW_PARSE'});
 }
 if(sizeBytes>policy.maxEditableBytes)return Object.freeze({mode:'WINDOW_PARTIAL',reason:'PARTIAL_WINDOW_PARSE'});
 return Object.freeze({mode:'FULL',reason:'SMALL_FULL_PARSE'});
}

export function classifyCodeEditorFile(file,{source='chat-artifact',allowMarkdown=false,formats=defaultTextFormats,policy=CODE_EDITOR_POLICY}={}){
 const cap=Object.hasOwn(CODE_EDITOR_SOURCE_CAPABILITIES,source)?CODE_EDITOR_SOURCE_CAPABILITIES[source]:CODE_EDITOR_SOURCE_CAPABILITIES['chat-artifact'];
 if(!file||typeof file.name!=='string'||!file.name.trim()||!Number.isSafeInteger(file.size)||file.size<0){
  return Object.freeze({route:'REJECT',mode:'NONE',source,tier:'INVALID',editable:false,canSaveAsLocal:false,fallbackAction:null,reason:'Invalid file descriptor',errorCode:'CODE_EDITOR_INVALID_FILE',extension:'',language:LANGUAGE_MAP['.txt']});
 }
 const ext=extensionOf(file.name);
 const mime=String(file.type||'').trim();
 if(isMarkdownExt(ext)){
  if(!allowMarkdown){
   return Object.freeze({route:'MARKDOWN_VIEWER',mode:'NONE',source,tier:'MARKDOWN',editable:false,canSaveAsLocal:false,fallbackAction:null,reason:'Markdown files remain owned by Markdown Viewer',errorCode:null,extension:ext,language:LANGUAGE_MAP['.md']});
  }
 }else if(!ext||!formats.has(ext)){
  return Object.freeze({route:'UNSUPPORTED',mode:'NONE',source,tier:'UNSUPPORTED',editable:false,canSaveAsLocal:false,fallbackAction:null,reason:`Unsupported extension: ${ext||'(none)'}`,errorCode:'ARTIFACT_UNSUPPORTED_EXTENSION',extension:ext,language:LANGUAGE_MAP['.txt']});
 }
 if(mime&&(BINARY_MIME_REJECT.test(mime)||!ALLOWED_TEXT_MIME.test(mime))){
  return Object.freeze({route:'REJECT',mode:'NONE',source,tier:'BINARY_MIME',editable:false,canSaveAsLocal:false,fallbackAction:null,reason:`Non-text MIME type: ${mime}`,errorCode:'TEXT_INVALID_MIME',extension:ext,language:resolveEditorLanguage(file.name,mime)});
 }
 const language=resolveEditorLanguage(file.name,mime);
 const isWindowedCapable=cap.maxWindowedEditBytes>0;
 if(!isWindowedCapable){
  if(file.size>cap.maxPreviewBytes||file.size>STORAGE_POLICY.attachmentUploadBytes){
   return Object.freeze({route:'REJECT',mode:'NONE',source,tier:'OVERSIZE',editable:false,canSaveAsLocal:true,fallbackAction:cap.fallbackAction,reason:`File exceeds ${source} limit (${cap.maxPreviewBytes} bytes)`,errorCode:'ARTIFACT_TOO_LARGE',extension:ext,language});
  }
  if(!isMarkdownExt(ext)&&!isValidTextAttachment(file,formats)&&file.size<=policy.maxEditableBytes){
   return Object.freeze({route:'REJECT',mode:'NONE',source,tier:'OVERSIZE',editable:false,canSaveAsLocal:false,fallbackAction:null,reason:'Attachment rejected by text policy',errorCode:'ARTIFACT_TOO_LARGE',extension:ext,language});
  }
  if(file.size<=policy.directEditableMaxBytes){
   return Object.freeze({route:'CODE_EDITOR',mode:'SMALL',source,tier:'DIRECT',editable:cap.supportsInPlaceWrite,canSaveAsLocal:false,fallbackAction:null,sizeUnit:'KiB',reason:'Direct full load and edit',errorCode:null,extension:ext,language});
  }
  if(file.size<=policy.maxEditableBytes){
   return Object.freeze({route:'CODE_EDITOR',mode:'SMALL',source,tier:'CONTROLLED',editable:cap.supportsInPlaceWrite,canSaveAsLocal:false,fallbackAction:null,sizeUnit:'MiB',reason:'Controlled full edit with incremental patch support',errorCode:null,extension:ext,language});
  }
  if(file.size<=cap.maxPreviewBytes){
   return Object.freeze({route:'TEXT_VIEWER_PAGED',mode:'PAGED_READONLY',source,tier:'LARGE_PAGED_READONLY',editable:false,canSaveAsLocal:true,fallbackAction:cap.fallbackAction,sizeUnit:'MiB',reason:'File exceeds editable limit; routed to bounded paged read-only preview',errorCode:null,extension:ext,language});
  }
  return Object.freeze({route:'REJECT',mode:'NONE',source,tier:'OVERSIZE',editable:false,canSaveAsLocal:true,fallbackAction:cap.fallbackAction,reason:'File exceeds preview limit',errorCode:'ARTIFACT_TOO_LARGE',extension:ext,language});
 }

 // Windowed large-file capable sources: mount, opfs, local-import (MB = 1,000,000 bytes).
 if(file.size>cap.maxPreviewBytes){
  return Object.freeze({route:'REJECT',mode:'NONE',source,tier:'OVERSIZE',editable:false,canSaveAsLocal:false,fallbackAction:null,sizeUnit:'MB',reason:`File exceeds ${policy.largeFileMaxBytes} bytes (1,000 MB)`,errorCode:'CODE_EDITOR_FILE_TOO_LARGE',extension:ext,language});
 }
 if(file.size<=policy.directEditableMaxBytes){
  return Object.freeze({route:'CODE_EDITOR',mode:'SMALL',source,tier:'DIRECT',editable:cap.supportsInPlaceWrite,canSaveAsLocal:false,fallbackAction:cap.fallbackAction,sizeUnit:'KiB',persistentIndex:false,boundedWorkingSet:false,reason:'Direct full load and edit',errorCode:null,extension:ext,language});
 }
 if(file.size<=policy.maxEditableBytes){
  return Object.freeze({route:'CODE_EDITOR',mode:'SMALL',source,tier:'CONTROLLED',editable:cap.supportsInPlaceWrite,canSaveAsLocal:false,fallbackAction:cap.fallbackAction,sizeUnit:'MiB',persistentIndex:false,boundedWorkingSet:false,reason:'Controlled full edit',errorCode:null,extension:ext,language});
 }
 if(file.size<=policy.largeTier20MB){
  return Object.freeze({route:'CODE_EDITOR',mode:'WINDOWED',source,tier:'WINDOWED_2_20MB',editable:cap.supportsInPlaceWrite,canSaveAsLocal:!cap.supportsInPlaceWrite,fallbackAction:cap.fallbackAction,sizeUnit:'MB',persistentIndex:false,boundedWorkingSet:true,reason:'Bounded windowed edit (2 MiB–20 MB)',errorCode:null,extension:ext,language});
 }
 if(file.size<=policy.largeTier100MB){
  return Object.freeze({route:'CODE_EDITOR',mode:'WINDOWED',source,tier:'WINDOWED_20_100MB',editable:cap.supportsInPlaceWrite,canSaveAsLocal:!cap.supportsInPlaceWrite,fallbackAction:cap.fallbackAction,sizeUnit:'MB',persistentIndex:false,boundedWorkingSet:true,reason:'Bounded windowed edit (20–100 MB)',errorCode:null,extension:ext,language});
 }
 if(file.size<=policy.largeTier500MB){
  return Object.freeze({route:'CODE_EDITOR',mode:'WINDOWED',source,tier:'WINDOWED_100_500MB',editable:cap.supportsInPlaceWrite,canSaveAsLocal:!cap.supportsInPlaceWrite,fallbackAction:cap.fallbackAction,sizeUnit:'MB',persistentIndex:true,boundedWorkingSet:true,reason:'Windowed edit with persistent line index & journal (100–500 MB)',errorCode:null,extension:ext,language});
 }
 return Object.freeze({route:'CODE_EDITOR',mode:'WINDOWED',source,tier:'WINDOWED_500_1000MB',editable:cap.supportsInPlaceWrite,canSaveAsLocal:!cap.supportsInPlaceWrite,fallbackAction:cap.fallbackAction,sizeUnit:'MB',persistentIndex:true,boundedWorkingSet:true,reason:'Windowed edit with bounded working set & resumable commit (500–1,000 MB)',errorCode:null,extension:ext,language});
}

// PRD-17: Strict UTF-8 decoding with BOM & EOL detection. Never replaces invalid bytes.
export function decodeEditorBytes(input,{maxBytes=CODE_EDITOR_POLICY.maxEditableBytes}={}){
 const bytes=encodeValidUtf8(input,maxBytes);
 let text=decStrict.decode(bytes);
 let hasBom=false;
 if(text.startsWith('\uFEFF')){
  hasBom=true;
  text=text.slice(1);
 }
 let crlf=0,lf=0;
 for(let i=0;i<text.length;i++){
  if(text.charCodeAt(i)===10){
   if(i>0&&text.charCodeAt(i-1)===13)crlf++;
   else lf++;
  }
 }
 const eol=crlf>0&&crlf>=lf?'\r\n':'\n';
 const normalized=text.replace(/\r\n/g,'\n');
 return Object.freeze({
  text:normalized,
  rawText:text,
  eol,
  hasBom,
  byteLength:bytes.byteLength,
  sha256:sha256Hex(bytes),
 });
}

export function encodeEditorText(docText,{eol='\n',hasBom=false,maxBytes=CODE_EDITOR_POLICY.maxEditableBytes}={}){
 if(typeof docText!=='string'){
  throw createLocatedError('ARTIFACT_CONTENT_REQUIRED','modules/code-editor/core.mjs:encodeEditorText','Editor document must be a string');
 }
 const normalized=docText.replace(/\r\n/g,'\n');
 const withEol=eol==='\r\n'?normalized.replace(/\n/g,'\r\n'):normalized;
 const serialized=hasBom?'\uFEFF'+withEol:withEol;
 const bytes=encodeValidUtf8(serialized,maxBytes);
 return Object.freeze({
  text:serialized,
  bytes,
  byteLength:bytes.byteLength,
  sha256:sha256Hex(bytes),
 });
}

// Explicit UTF-16 code-unit <-> UTF-8 byte offset conversions (handles CJK & emoji pairs).
export function utf16ToUtf8Offset(text,utf16Pos){
 const clamped=Math.max(0,Math.min(text.length,utf16Pos));
 if(clamped>0&&clamped<text.length){
  const prev=text.charCodeAt(clamped-1),curr=text.charCodeAt(clamped);
  if(prev>=0xD800&&prev<=0xDBFF&&curr>=0xDC00&&curr<=0xDFFF){
   throw createLocatedError('TEXT_INVALID_UTF8','modules/code-editor/core.mjs:utf16ToUtf8Offset','Offset splits a UTF-16 surrogate pair');
  }
 }
 return enc.encode(text.slice(0,clamped)).byteLength;
}

export function utf8ToUtf16Offset(text,utf8ByteOffset){
 const target=Math.max(0,utf8ByteOffset);
 if(target===0)return 0;
 let byteCount=0,i=0;
 while(i<text.length){
  const cp=text.codePointAt(i);
  const charBytes=cp<=0x7F?1:cp<=0x7FF?2:cp<=0xFFFF?3:4;
  if(byteCount+charBytes>target){
   if(byteCount===target)return i;
   throw createLocatedError('TEXT_INVALID_UTF8','modules/code-editor/core.mjs:utf8ToUtf16Offset','Byte offset falls inside a multi-byte UTF-8 sequence');
  }
  byteCount+=charBytes;
  i+=cp>0xFFFF?2:1;
  if(byteCount===target)return i;
 }
 return text.length;
}

// Compute a single contiguous codepoint-aligned UTF-8 splice patch between oldText and newText.
export function computeMinimalUtf8Patch(oldText,newText){
 if(oldText===newText)return null;
 const oldLen=oldText.length,newLen=newText.length;
 let prefix=0;
 const minLen=Math.min(oldLen,newLen);
 while(prefix<minLen&&oldText.charCodeAt(prefix)===newText.charCodeAt(prefix))prefix++;
 // Never split a surrogate pair on prefix boundary.
 if(prefix>0&&prefix<oldLen){
  const prev=oldText.charCodeAt(prefix-1);
  if(prev>=0xD800&&prev<=0xDBFF)prefix--;
 }
 let oldEnd=oldLen,newEnd=newLen;
 while(oldEnd>prefix&&newEnd>prefix&&oldText.charCodeAt(oldEnd-1)===newText.charCodeAt(newEnd-1)){
  oldEnd--;newEnd--;
 }
 // Never split a surrogate pair on suffix boundary.
 if(oldEnd<oldLen&&oldEnd>prefix){
  const curr=oldText.charCodeAt(oldEnd);
  if(curr>=0xDC00&&curr<=0xDFFF){oldEnd++;newEnd++;}
 }
 const insertText=newText.slice(prefix,newEnd);
 const deletedText=oldText.slice(prefix,oldEnd);
 const offset=utf16ToUtf8Offset(oldText,prefix);
 const deleteLength=enc.encode(deletedText).byteLength;
 const insertBytes=enc.encode(insertText);
 return Object.freeze({offset,deleteLength,insertText,insertBytes,byteDelta:insertBytes.byteLength-deleteLength});
}

// PRD-14: Bounded literal search (zero regex injection, CJK & metacharacter safe).
export function searchDocumentText(text,query,{maxMatches=CODE_EDITOR_POLICY.maxSearchMatches,caseSensitive=false}={}){
 if(!text||!query)return Object.freeze({matches:Object.freeze([]),count:0,truncated:false});
 const needle=caseSensitive?String(query):String(query).toLowerCase();
 if(!needle.length)return Object.freeze({matches:Object.freeze([]),count:0,truncated:false});
 const haystack=caseSensitive?text:text.toLowerCase();
 const step=Math.max(1,needle.length);
 const matches=[];
 let truncated=false;
 let pos=0,line=1,lastLinePos=0;
 while((pos=haystack.indexOf(needle,pos))!==-1){
  if(matches.length>=maxMatches){truncated=true;break;}
  for(let i=lastLinePos;i<pos;i++){
   if(text.charCodeAt(i)===10)line++;
  }
  lastLinePos=pos;
  matches.push(Object.freeze({from:pos,to:pos+needle.length,line}));
  pos+=step;
 }
 return Object.freeze({matches:Object.freeze(matches),count:matches.length,truncated});
}

function lineNumberAt(text,pos){
 let line=1;
 for(let i=0;i<pos&&i<text.length;i++){
  if(text.charCodeAt(i)===10)line++;
 }
 return line;
}

function cleanLabel(raw,fallback){
 const s=String(raw||'').replace(/\s+/g,' ').trim();
 return (s||fallback).slice(0,80);
}

// PRD-15: Outline extraction from existing Lezer syntaxTree (no custom full parser).
const CONTAINER_NODE_KINDS=new Map([
 ['ClassDeclaration','class'],
 ['ClassDefinition','class'],
 ['StructSpecifier','struct'],
 ['InterfaceDeclaration','interface'],
 ['FunctionDeclaration','function'],
 ['FunctionDefinition','function'],
 ['MethodDeclaration','method'],
 ['ArrowFunction','function'],
 ['VariableDeclaration','variable'],
 ['VariableDeclarator','variable'],
 ['ATXHeading1','h1'],['ATXHeading2','h2'],['ATXHeading3','h3'],
 ['ATXHeading4','h4'],['ATXHeading5','h5'],['ATXHeading6','h6'],
 ['RuleSet','rule'],
 ['MediaStatement','media'],
 ['Element','element'],
 ['Property','property'],
]);

function readSymbolName(node,docText,langId){
 const raw=docText.slice(node.from,Math.min(node.to,node.from+120));
 if(node.name.startsWith('ATXHeading'))return cleanLabel(raw.replace(/^#{1,6}\s+/,''),node.name);
 if(node.name==='RuleSet')return cleanLabel(raw.split('{')[0],'rule');
 if(node.name==='MediaStatement')return cleanLabel(raw.split('{')[0],'@media');
 if(node.name==='Property'){
  const m=raw.match(/^"([^"]+)"\s*:/);
  return m?cleanLabel(m[1],'property'):null;
 }
 if(node.name==='Element'){
  if(!/^<h[1-6]\b/i.test(raw)&&!/^<(?:section|article|main|nav|header|footer)\b/i.test(raw))return null;
  const tag=raw.match(/^<([a-z0-9]+)/i)?.[1]?.toLowerCase()||'element';
  const id=raw.match(/\bid\s*=\s*["']([^"']+)["']/i)?.[1];
  const inner=raw.replace(/<[^>]+>/g,' ').trim();
  return cleanLabel(id?`${tag}#${id}`:inner?`${tag}: ${inner}`:tag,tag);
 }
 if(node.name==='VariableDeclaration'||node.name==='VariableDeclarator'){
  if(!/=>|\bfunction\b/.test(docText.slice(node.from,Math.min(node.to,node.from+180))))return null;
  const child=node.getChild?.('VariableDefinition');
  if(child)return cleanLabel(docText.slice(child.from,child.to),'fn');
  return cleanLabel(raw.split('=')[0].trim().replace(/^(?:export\s+)?(?:const|let|var)\s+/,''),'fn');
 }
 if(langId==='python'){
  const m=raw.match(/^(?:async\s+)?(?:def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/);
  if(m)return m[1];
 }
 if(node.name==='StructSpecifier'||node.name==='ClassDeclaration'||node.name==='ClassDefinition'||node.name==='InterfaceDeclaration'||node.name==='FunctionDeclaration'||node.name==='FunctionDefinition'||node.name==='MethodDeclaration'){
  const child=node.getChild?.('VariableDefinition')||node.getChild?.('PropertyDefinition')||node.getChild?.('TypeDefinition')||node.getChild?.('VariableName')||node.getChild?.('PropertyName');
  if(child)return cleanLabel(docText.slice(child.from,child.to),node.name);
  const firstLine=raw.split('\n')[0];
  const m=firstLine.match(/(?:function|class|struct|interface|def)\s+([A-Za-z_$][\w$]*)/)||firstLine.match(/([A-Za-z_$][\w$]*)\s*\(/);
  return cleanLabel(m?.[1]||firstLine,node.name);
 }
 return null;
}

export function extractOutlineFromSyntaxTree(tree,docText,langId,{maxItems=CODE_EDITOR_POLICY.maxOutlineItems,maxBytes=CODE_EDITOR_POLICY.maxOutlineBytes}={}){
 if(!tree||typeof tree.cursor!=='function'||!docText||docText.length>maxBytes){
  return extractFallbackOutline(docText,langId,{maxItems,maxBytes});
 }
 const roots=[];
 const stack=[];
 let count=0;
 const cursor=tree.cursor();
 let done=false;
 let depth=0;
 while(!done&&count<maxItems){
  const node=cursor.node;
  const kind=CONTAINER_NODE_KINDS.get(cursor.name);
  let pushed=false;
  // Keep JSON outline to top-level properties to avoid noisy trees.
  const jsonSkip=cursor.name==='Property'&&depth>3;
  // Skip standalone ArrowFunction if parent VariableDeclaration/VariableDeclarator already records it.
  const dupArrow=cursor.name==='ArrowFunction'&&stack.length&&stack.at(-1).from<=node.from&&stack.at(-1).to>=node.to;
  if(kind&&!jsonSkip&&!dupArrow){
   const name=readSymbolName(node,docText,langId);
   if(name){
    const item={
     id:`sym-${count}-${node.from}`,
     name,
     kind:kind==='variable'?'function':kind,
     line:lineNumberAt(docText,node.from),
     from:node.from,
     to:node.to,
     children:[],
    };
    const parent=stack.at(-1);
    if(parent&&node.from>=parent.from&&node.to<=parent.to)parent.children.push(item);
    else roots.push(item);
    stack.push(item);
    count++;
    pushed=true;
   }
  }
  if(cursor.firstChild()){
   depth++;
   continue;
  }
  if(pushed)stack.pop();
  while(true){
   if(cursor.nextSibling())break;
   if(!cursor.parent()){done=true;break;}
   depth=Math.max(0,depth-1);
   while(stack.length&&cursor.from<=stack.at(-1).from&&cursor.to>=stack.at(-1).to){
    stack.pop();
   }
  }
 }
 if(!roots.length)return extractFallbackOutline(docText,langId,{maxItems,maxBytes});
 return roots;
}

const FALLBACK_PATTERNS=Object.freeze({
 shell:/^\s*(?:function\s+)?([A-Za-z_][\w-]*)\s*\(\s*\)\s*\{|^\s*function\s+([A-Za-z_][\w-]*)/,
 yaml:/^([A-Za-z0-9_.-]+):\s*(?:#.*)?$/,
 toml:/^\s*\[{1,2}([^\]]+)\]{1,2}\s*$/,
 sql:/^\s*create\s+(?:or\s+replace\s+)?(?:table|view|function|procedure|index)\s+(?:if\s+not\s+exists\s+)?([A-Za-z0-9_."]+)/i,
 rust:/^\s*(?:pub\s+)?(?:async\s+)?(?:fn|struct|enum|trait|impl)\s+([A-Za-z_][\w<>]*)/,
 go:/^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_][\w]*)|^\s*type\s+([A-Za-z_][\w]*)\s+(?:struct|interface)/,
 ruby:/^\s*(?:def|class|module)\s+([A-Za-z_][\w?!:]*)/,
 java:/^\s*(?:public|private|protected|static|\s)*(?:class|interface|enum|record)\s+([A-Za-z_][\w]*)/,
 kotlin:/^\s*(?:fun|class|interface|object)\s+([A-Za-z_][\w]*)/,
 swift:/^\s*(?:func|class|struct|enum|protocol)\s+([A-Za-z_][\w]*)/,
 csharp:/^\s*(?:public|private|internal|protected|static|sealed|\s)*(?:class|interface|struct|record)\s+([A-Za-z_][\w]*)/,
 javascript:/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|class)\s+([A-Za-z_$][\w$]*)|^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
 typescript:/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|class|interface|type)\s+([A-Za-z_$][\w$]*)|^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
 python:/^\s*(?:async\s+)?(?:def|class)\s+([A-Za-z_][\w]*)/,
 cpp:/^\s*(?:class|struct|namespace)\s+([A-Za-z_][\w]*)|^\s*(?:[A-Za-z_][\w:*&<>\s]+)\s+([A-Za-z_][\w]*)\s*\([^;]*\)\s*(?:const\s*)?\{/,
 markdown:/^(#{1,6})\s+(.+)$/,
});

export function extractFallbackOutline(docText,langId,{maxItems=CODE_EDITOR_POLICY.maxOutlineItems,maxBytes=CODE_EDITOR_POLICY.maxOutlineBytes}={}){
 if(!docText||docText.length>maxBytes)return [];
 const rx=FALLBACK_PATTERNS[langId];
 if(!rx)return [];
 const items=[];
 let offset=0,line=1;
 while(offset<docText.length&&items.length<maxItems){
  let nl=docText.indexOf('\n',offset);
  if(nl<0)nl=docText.length;
  const lineText=docText.slice(offset,nl);
  const m=lineText.match(rx);
  if(m){
   const label=langId==='markdown'?m[2]:(m[1]||m[2]||lineText);
   items.push({
    id:`fb-${items.length}-${offset}`,
    name:cleanLabel(label,lineText),
    kind:langId==='markdown'?`h${m[1].length}`:'symbol',
    line,
    from:offset,
    to:nl,
    children:[],
   });
  }
  offset=nl+1;
  line++;
 }
 return items;
}
