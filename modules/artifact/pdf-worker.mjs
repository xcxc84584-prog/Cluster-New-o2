import init,{TypstCompilerBuilder} from '../typst/compiler.mjs';
import {composePdf} from './pdf-compose.mjs';
import {PDF_COMPILER_POLICY as policy} from '../core/ai-main-core.mjs';
let busy=false,assets,initialized;
const linearBytes=()=>{
 const memory=initialized?.memory;
 return memory instanceof WebAssembly.Memory&&Number.isSafeInteger(memory.buffer.byteLength)?memory.buffer.byteLength:null;
};
async function fetchBytes(path){const r=await fetch(new URL(path,import.meta.url));if(!r.ok)throw Object.assign(Error('PDF_ENGINE_ASSET_MISSING'),{artifactCode:'PDF_ENGINE_ASSET_MISSING'});return new Uint8Array(await r.arrayBuffer())}
self.onmessage=async({data})=>{
 if(busy)return;busy=true;let stage='PDF_ENGINE_ASSET_MISSING';
 try{
  if(!assets){
  const manifest=await fetch(new URL('../typst/manifest.json',import.meta.url)).then(r=>{if(!r.ok)throw Error('PDF_ENGINE_ASSET_MISSING');return r.json()});
  if(!Number.isSafeInteger(manifest.parts)||manifest.parts<1||manifest.parts>128||!Number.isSafeInteger(manifest.wireSize)||!Number.isSafeInteger(manifest.size)||manifest.wireSize<1||manifest.size<1||manifest.wireSize+manifest.size>policy.assetBytes)throw Error('PDF_ENGINE_ASSET_MISSING');
  const compressed=new Uint8Array(manifest.wireSize);let at=0;
  for(let i=0;i<manifest.parts;i++){const part=await fetchBytes('../typst/wasm-'+i+'.bin');compressed.set(part,at);at+=part.length;self.postMessage({phase:'TYPST_LOADING',done:i+1,total:manifest.parts})}
  if(at!==manifest.wireSize||manifest.compression!=='gzip')throw Error('PDF_ENGINE_ASSET_MISSING');
  const wasm=new Uint8Array(await new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  if(wasm.length!==manifest.size)throw Error('PDF_ENGINE_ASSET_MISSING');
  const fonts=await Promise.all(['NotoSansCJK-Regular.ttc','NotoSansCJK-Bold.ttc','math.ttf'].map(f=>fetchBytes('../typst/'+f)));
  if(manifest.wireSize+wasm.length+fonts.reduce((n,f)=>n+f.length,0)>policy.assetBytes)throw Error('PDF_ENGINE_ASSET_MISSING');
  assets={wasm,fonts};
  }
  stage='PDF_ENGINE_INIT_FAILED';
  const result=await composePdf({init,TypstCompilerBuilder},{...data,...assets,initialized,onInitialized:exports=>{initialized=exports;assets.wasm=null},progress:(phase,done,total)=>self.postMessage({phase,done,total})});
  self.postMessage({bytes:result.bytes,wasmLinearBytes:linearBytes()},[result.bytes.buffer]);
 }catch(e){self.postMessage({error:e?.artifactCode||stage,wasmLinearBytes:linearBytes(),diagnostic:e?.artifactCode==='PDF_TYPST_COMPILE_FAILED'?e.diagnostic:undefined})}
 finally{busy=false}
};
