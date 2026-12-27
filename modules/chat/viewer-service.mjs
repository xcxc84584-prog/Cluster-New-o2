import {isMarkdownFile,isTextFile} from './artifact-host.mjs';
import {isPdfFile} from './pdf-viewer.mjs';
import {localImageMime} from './image-viewer.mjs';

// Extension catalogue describes the mounted-file host. Edit support is a
// format capability. File rights and current native access are checked on open.
export const mountedViewerDescriptors=Object.freeze([
 Object.freeze({id:'pdf',editable:false}),
 Object.freeze({id:'markdown',editable:true}),
 Object.freeze({id:'image',editable:false}),
 Object.freeze({id:'text',editable:true,htmlPreview:true}),
]);

export function resolveBuiltinViewer(file, imageAvailable) {
 if (!file) return null;
 if (isPdfFile(file)) return 'pdf';
 if (isMarkdownFile(file)) return 'markdown';
 if (isTextFile(file)) return 'text';
 return imageAvailable(file) ? 'image' : null;
}

// Sources supply their own readers and authorization. Renderers only receive
// data after the view is still current, including after a delayed local read.
export async function openBuiltinViewer({
 files,index,alive,viewers,imageAvailable,readMarkdown,readImage,editable,onOpen
}) {
 if (!alive()) return false;
 let file=files[index];
 const kind=resolveBuiltinViewer(file,imageAvailable);
 if (!kind) return false;
 let text;
 if (kind==='markdown') text=await readMarkdown(file);
 if (kind==='image'&&readImage) {
  file=await readImage(file);
  if (!file) return false;
  files=files.slice();
  files[index]=file;
 }
 if (!alive()) return false;
 onOpen();
 return (await viewers[kind](file,{files,index,text,alive,editable:()=>editable(file)}))!==false;
}

export const resolveMountedViewer=file=>resolveBuiltinViewer(file,localImageMime);
