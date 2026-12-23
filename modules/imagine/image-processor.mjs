// S2 (PRD-08): Local non-model Image Processor (inspect / convert / resize / crop).
// Preserves immutable originals, enforces pixel/memory limits, supports abort,
// and delegates actual pixel resampling to a pluggable codec (e.g. OffscreenCanvas
// in browser or deterministic transform in tests) without coupling to generative AI.
import {IMAGINE_WEB_POLICY} from '../core/ai-main-core.mjs';
import {createLocatedError} from '../artifact/text-security.mjs';
import {sha256} from '../stream/vendor/sha256.mjs';
import {validateImageBytes} from './image-validator.mjs';

const FORMAT_TO_MIME=Object.freeze({
 png:'image/png',
 jpeg:'image/jpeg',
 jpg:'image/jpeg',
 webp:'image/webp',
});

export function createImageProcessor({resample=null}={}){
 return Object.freeze({
  inspect(bytes,options={}){
   return validateImageBytes(bytes,options);
  },
  async transform({bytes,op,params={},signal=null,maxPixels=IMAGINE_WEB_POLICY.maxLocalResizePixels}){
   if(signal?.aborted){
    throw createLocatedError('PLUGIN_CANCELLED','modules/imagine/image-processor.mjs:transform','Image processing cancelled');
   }
   const meta=validateImageBytes(bytes,{maxPixels});
   if(op==='inspect')return {bytes:bytes.slice(),meta};

   const targetFormat=params.format?String(params.format).toLowerCase():meta.format;
   const targetMime=FORMAT_TO_MIME[targetFormat];
   if(!targetMime){
    throw createLocatedError('IMAGINE_UNSUPPORTED_FORMAT','modules/imagine/image-processor.mjs:transform',`Unsupported output format: ${params.format}`);
   }

   let targetWidth=meta.width,targetHeight=meta.height;
   if(op==='resize'){
    targetWidth=Number(params.width);
    targetHeight=Number(params.height);
    if(!Number.isSafeInteger(targetWidth)||!Number.isSafeInteger(targetHeight)||targetWidth<=0||targetHeight<=0||targetWidth*targetHeight>maxPixels){
     throw createLocatedError('IMAGINE_INVALID_DIMENSIONS','modules/imagine/image-processor.mjs:transform','Invalid resize dimensions');
    }
   }else if(op==='crop'){
    const x=Number(params.x),y=Number(params.y);
    targetWidth=Number(params.width);targetHeight=Number(params.height);
    if(!Number.isSafeInteger(x)||!Number.isSafeInteger(y)||x<0||y<0||!Number.isSafeInteger(targetWidth)||!Number.isSafeInteger(targetHeight)||targetWidth<=0||targetHeight<=0||x+targetWidth>meta.width||y+targetHeight>meta.height){
     throw createLocatedError('IMAGINE_INVALID_CROP','modules/imagine/image-processor.mjs:transform','Crop region is outside source image bounds');
    }
   }

   if(typeof resample!=='function'){
    throw createLocatedError('IMAGINE_CODEC_UNAVAILABLE','modules/imagine/image-processor.mjs:transform',`Local image codec is required for ${op}`);
   }
   const outBytes=await resample({bytes:bytes.slice(),meta,op,params:{...params,width:targetWidth,height:targetHeight,format:targetFormat,mime:targetMime},signal});
   if(signal?.aborted){
    throw createLocatedError('PLUGIN_CANCELLED','modules/imagine/image-processor.mjs:transform','Image processing cancelled');
   }
   const outMeta=validateImageBytes(outBytes,{declaredMime:targetMime,maxPixels});
   return Object.freeze({
    bytes:outBytes,
    meta:Object.freeze({...outMeta,source_sha256:meta.sha256,sha256:sha256(outBytes)}),
   });
  },
 });
}
