// Standalone browser-side ZIP32 writer, adapted from Chat history-zip.mjs.
// Only selected native files; no runtime dependencies.
const encoder = new TextEncoder();
const MAX_BYTES = 100 * 1024 * 1024;
const MAX_ENTRIES = 10_000;
const crcTable = Uint32Array.from({length: 256}, (_, value) => {
 for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
 return value;
});
const failure = code => Object.assign(new Error(code), {code});
const limited = () => failure('CHAT_HISTORY_ZIP_TOO_LARGE');
const corrupt = () => failure('CHAT_HISTORY_ZIP_INVALID_DATA');
function header(type, name, crc, size, offset) {
 const local = type === 'local', start = local ? 30 : 46;
 const result = new Uint8Array(start + name.length);
 const v = new DataView(result.buffer);
 v.setUint32(0, local ? 0x04034b50 : 0x02014b50, true);
 v.setUint16(4, 20, true);
 if (!local) v.setUint16(6, 20, true);
 const shift = local ? 0 : 2;
 v.setUint16(6 + shift, 0x800, true); // UTF-8
 v.setUint16(12 + shift, 0x21, true); // 1980-01-01; real timestamps live in metadata
 v.setUint32(14 + shift, crc, true);
 v.setUint32(18 + shift, size, true);
 v.setUint32(22 + shift, size, true);
 v.setUint16(26 + shift, name.length, true);
 if (!local) v.setUint32(42, offset, true);
 result.set(name, start);
 return result;
}

function writer(maxBytes=MAX_BYTES) {
 const local = [], central = [];
 let offset = 0, directoryBytes = 0;
 return {
  async add(name, size, chunks) {
   const path = encoder.encode(name);
   if (central.length >= MAX_ENTRIES || path.length > 65535 ||
     offset + directoryBytes + 76 + path.length * 2 + size + 22 > maxBytes) throw limited();
   let crc = 0xffffffff, received = 0;
   const parts = [];
   for await (const bytes of chunks) {
    received += bytes.length;
    if (received > size) throw corrupt();
    for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    parts.push(new Blob([bytes]));
   }
   if (received !== size) throw corrupt();
   const entry = header('local', path, (~crc) >>> 0, size, offset);
   const record = header('central', path, (~crc) >>> 0, size, offset);
   local.push(new Blob([entry, ...parts]));
   central.push(record);
   offset += entry.length + size;
   directoryBytes += record.length;
  },
  finish() {
   const end = new Uint8Array(22), d = new DataView(end.buffer);
   d.setUint32(0, 0x06054b50, true);
   d.setUint16(8, central.length, true);
   d.setUint16(10, central.length, true);
   d.setUint32(12, directoryBytes, true);
   d.setUint32(16, offset, true);
   return new Blob([...local, ...central, end], {type: 'application/zip'});
  },
 };
}

export function nativeFileNames(names) {
 const used=new Set();
 return names.map(value=>{
  const clean=String(value).normalize('NFC').replace(/[<>:"/\\|?*%\p{Cc}\p{Cf}]/gu,'_')
   .replace(/^[. ]+|[. ]+$/g,'')||'file';
  const dot=clean.lastIndexOf('.');
  const ext=dot>0&&clean.length-dot<=32?clean.slice(dot):'';
  const stem=ext?clean.slice(0,dot):clean;
  const base=/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem)?'_'+stem:stem;
  let i=1;
  while(true){
   const suffix=i===1?'':' ('+i+')';
   const name=Array.from(base).slice(0,100-ext.length-suffix.length).join('')+suffix+ext;
   const key=name.toLowerCase();
   if(!used.has(key)){used.add(key);return name;}
   i++;
  }
 });
}

// A plain native-files ZIP for selected files, not a Chat import archive.
export async function buildNativeFilesZip(files,readChunks,{maxBytes=MAX_BYTES}={}){
 if(!Array.isArray(files)||!files.length)throw corrupt();
 const zip=writer(Math.min(maxBytes,0xfffffffe)),names=nativeFileNames(files.map(f=>f.name));
 for(const [i,file] of files.entries())await zip.add(names[i],file.size,await readChunks(file));
 return zip.finish();
}
