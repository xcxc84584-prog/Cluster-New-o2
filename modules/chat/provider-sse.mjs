// Bound and decode provider SSE frames independently of transport chunk sizes.
// A complete frame requires its empty line: truncated terminal data is not a
// successful provider response. Only data fields are delivered; UTF-8 and
// multiline data are preserved, including CRLF split at a chunk boundary.
export function createProviderSseDecoder({maxEventBytes,maxStreamBytes,onEvent,onDone}){
 const decoder=new TextDecoder('utf-8',{fatal:true});
 let received=0,parts=[],length=0,data=[],eventBytes=0,skipLF=false,done=false;
 const fail=code=>{const e=Error(code);e.code=code;throw e};
 const countBytes=s=>{
  const nonAscii=s.search(/[^\x00-\x7f]/);if(nonAscii<0)return s.length;
  let n=s.length;for(let i=nonAscii;i<s.length;i++){const c=s.charCodeAt(i);if(c>=0xd800&&c<=0xdbff){n+=2;i++;}else if(c>=0x800)n+=2;else if(c>=0x80)n++;}
  return n;
 };
 const line=input=>{
  const bytes=countBytes(input);
  eventBytes+=bytes+1;
  if(eventBytes>maxEventBytes)fail('AI_STREAM_LIMIT');
  if(input===''){
   if(data.length){
    const raw=data.length===1?data[0]:data.join('\n');
    data=[];
    if(raw==='[DONE]'){if(done)fail('MODEL_STREAM_INVALID_EVENT');done=true;onDone?.();}
    else {
     if(done)fail('MODEL_STREAM_INVALID_EVENT');
     let event;try{event=JSON.parse(raw)}catch{fail('MODEL_STREAM_INVALID_JSON')}
     if(!event||typeof event!=='object'||Array.isArray(event)||typeof event.type!=='string')fail('MODEL_STREAM_INVALID_EVENT');
     onEvent(event);
    }
   }
   eventBytes=0;
  }else if(input.startsWith('data:')){
   const value=input.charCodeAt(5)===32?input.slice(6):input.slice(5);
   data.push(value);
  }else if(input==='data')data.push('');
 };
 const append=s=>{if(s){length+=s.length;if(length>maxEventBytes)fail('AI_STREAM_LIMIT');parts.push(s);}};
 const parse=s=>{
  let start=0;
  if(skipLF){if(!s.length)return;if(s[0]==='\n')start=1;skipLF=false;}
  const consume=i=>{
   if(parts.length){append(s.slice(start,i));line(parts.join(''));parts=[];length=0;}
   else line(s.slice(start,i));
  };
  // Provider SSE overwhelmingly uses LF. Avoid regexp match allocation per
  // line on that hot path while retaining CR/CRLF compatibility.
  if(s.indexOf('\r',start)<0){
   let i;while((i=s.indexOf('\n',start))>=0){consume(i);start=i+1;}
  }else{
   const newline=/[\r\n]/g;newline.lastIndex=start;let match;
   while((match=newline.exec(s))){
    let i=match.index;const ch=s.charCodeAt(i);consume(i);
    if(ch===13){if(s[i+1]==='\n')i++;else if(i===s.length-1)skipLF=true;}
    start=i+1;newline.lastIndex=start;
   }
  }
  append(s.slice(start));
 };
 return {
  push(chunk){received+=chunk.byteLength;if(received>maxStreamBytes)fail('AI_STREAM_LIMIT');try{parse(decoder.decode(chunk,{stream:true}))}catch(e){if(e.code)throw e;fail('MODEL_STREAM_INVALID_EVENT')}},
  finish(){try{parse(decoder.decode())}catch(e){if(e.code)throw e;fail('MODEL_STREAM_INVALID_EVENT')}if(parts.length||data.length)fail('STREAM_INTERRUPTED')},
  get received(){return received;},get done(){return done;}
 };
}
