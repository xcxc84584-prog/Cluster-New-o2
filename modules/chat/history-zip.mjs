// Browser-side ZIP32 (stored entries, UTF-8). Never includes model configuration or credentials.
const encoder = new TextEncoder();
const MAX_BYTES = 100 * 1024 * 1024;
const MAX_ENTRIES = 10_000;
const CHUNK = 256 * 1024; // base64 characters; multiple of four
const crcTable = Uint32Array.from({length: 256}, (_, value) => {
 for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
 return value;
});
const pause = () => new Promise(resolve => setTimeout(resolve, 0));
const failure = code => Object.assign(new Error(code), {code});
const limited = () => failure('CHAT_HISTORY_ZIP_TOO_LARGE');
const corrupt = () => failure('CHAT_HISTORY_ZIP_INVALID_DATA');
const cleanFileName = value => Array.from(value.normalize('NFC')
 .replace(/[<>:"/\\|?*%\p{Cc}\p{Cf}]/gu, '_').replace(/^[. ]+|[. ]+$/g, '')).slice(0, 100).join('') || 'file';
const stamp = value => typeof value === 'string' && value.length <= 64 && Number.isFinite(Date.parse(value)) ? value : null;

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

async function* decodeAttachment(data, start) {
 for (let index = start, chunk = 0; index < data.length; index += CHUNK, chunk++) {
  const encoded = data.slice(index, index + CHUNK);
  // Reject invalid characters and padding before decoding; no forgiving whitespace or truncated quartets.
  if (!/^[A-Za-z0-9+/]*(?:={1,2})?$/.test(encoded) ||
      (index + CHUNK < data.length && encoded.endsWith('='))) throw corrupt();
  let binary;
  try { binary = atob(encoded); } catch { throw corrupt(); }
  // Check trailing unused bits without copying a whole attachment through btoa.
  if (encoded.endsWith('=') && btoa(atob(encoded.slice(-4))) !== encoded.slice(-4)) throw corrupt();
  yield Uint8Array.from(binary, char => char.charCodeAt(0));
  if (chunk % 4 === 3) await pause();
 }
}

async function addAttachment(zip, file, folder, number, binary) {
 if (!file || typeof file.name !== 'string' || (!binary && typeof file.data !== 'string') ||
     !Number.isSafeInteger(file.size) || file.size < 0) throw corrupt();
 if (file.name.length > 4096 || (typeof file.type === 'string' && file.type.length > 1024)) throw limited();
 const path = 'attachments/' + number + '-' + cleanFileName(file.name);
 if(binary){
  await zip.add(folder+path,file.size,binary);
  return {name:file.name,path,type:typeof file.type==='string'?file.type:'',size:file.size};
 }
 const comma = file.data.indexOf(',');
 if (comma < 5 || comma > 1024 || !/^data:[^,]*;base64$/i.test(file.data.slice(0, comma))) throw corrupt();
 const length = file.data.length - comma - 1;
 const padding = length && file.data.endsWith('==') ? 2 : length && file.data.endsWith('=') ? 1 : 0;
 if (length % 4 || length / 4 * 3 - padding !== file.size) throw corrupt();
 await zip.add(folder + path, file.size, decodeAttachment(file.data, comma + 1));
 return {name: file.name, path, type: typeof file.type === 'string' ? file.type : '', size: file.size};
}

async function textEntry(zip, name, text) {
 if (text.length > MAX_BYTES) throw limited();
 const bytes = encoder.encode(text);
 await zip.add(name, bytes.length, [bytes]);
}

const safeHeading = value => value.replace(/[\r\n]/g, ' ').replace(/[\\`*_{}\[\]<>]/g, '\\$&');
const links = files => files.map((file, i) =>
 '- [Attachment ' + (i + 1) + '](' + file.path.split('/').map(part => encodeURIComponent(part).replace(/\(/g, '%28').replace(/\)/g, '%29')).join('/') + ')');

/**
 * Read one selected room at a time. Callers must apply the actor/confirmation boundary before iterating.
 * A single unreadable record rejects the entire download, rather than silently omitting content.
 */
export async function buildHistoryZip(rooms,{attachmentChunks}={}) {
 const zip = writer();
 let count = 0;
 for await (const room of rooms) {
  if (!room || !Array.isArray(room.messages) || (room.pending != null && !Array.isArray(room.pending))) throw corrupt();
  if (room.messages.length > 100_000) throw limited();
  const folder = 'chat-' + (++count) + '/';
  const title = typeof room.customName === 'string' ? room.customName : '';
  const markdown = ['# ' + (safeHeading(title) || 'Cluster Chat'), ''];
  const metadata = {format: 'cluster-chat-history-v15', title, updatedAt: stamp(room.time), messages: [], draft: null};
  const binary=file=>file._chunked&&attachmentChunks?attachmentChunks(room,file):null;
  let nextFile = 0, characters = title.length;
  for (const message of room.messages) {
   if (!message || typeof message.text !== 'string' || !Array.isArray(message.files)) throw corrupt();
   characters += message.text.length;
   if (characters > MAX_BYTES) throw limited();
   const role = message.role === 'assistant' ? 'assistant' : 'user', time = stamp(message.time);
   const meta = {role, time, favorite: message.favorite === true, attachments: []};
   markdown.push('## ' + role + (time ? ' · ' + safeHeading(time) : ''), '', message.text, '');
   for (const file of message.files) meta.attachments.push(await addAttachment(zip, file, folder, ++nextFile, binary(file)));
   markdown.push(...links(meta.attachments), '');
   metadata.messages.push(meta);
  }
  const draft = typeof room.draft === 'string' ? room.draft : '', pending = room.pending || [];
  if (characters + draft.length > MAX_BYTES) throw limited();
  if (draft || pending.length) {
   metadata.draft = {attachments: []};
   for (const file of pending) metadata.draft.attachments.push(await addAttachment(zip, file, folder, ++nextFile, binary(file)));
   markdown.push('## Draft', '', draft, '', ...links(metadata.draft.attachments), '');
  }
  await textEntry(zip, folder + 'chat.md', markdown.join('\n'));
  await textEntry(zip, folder + 'metadata.json', JSON.stringify(metadata, null, 2) + '\n');
  await pause();
 }
 if (!count) throw corrupt();
 return zip.finish();
}

// File downloads are flat, native bytes, and never a restorable chat archive.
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

// A plain native-files ZIP for independent MindMap groups, not a Chat import archive.
export async function buildNativeFilesZip(files,readChunks,{maxBytes=MAX_BYTES}={}){
 if(!Array.isArray(files)||!files.length)throw corrupt();
 const zip=writer(Math.min(maxBytes,0xfffffffe)),names=nativeFileNames(files.map(f=>f.name));
 for(const [i,file] of files.entries())await zip.add(names[i],file.size,await readChunks(file));
 return zip.finish();
}
