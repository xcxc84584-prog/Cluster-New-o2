import {RENDER_POLICY, STORAGE_POLICY, TRANSFER_POLICY} from '../core/ai-main-core.mjs';
import {scan} from '../stream/core.mjs';

const TEXT_TYPES = ['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'xml', 'log'];
const MAX_EXCERPT_BYTES = 8192;
const MAX_PDF_PAGE_TEXT_CHARS = 1024 * 1024;
const TTL_MS = 30 * 60 * 1000;
const encoder = new TextEncoder();
const fail = code => {throw Object.assign(Error(code), {code});};
export const EXTENSION_DOCUMENT_ACCEPT = [...TEXT_TYPES, 'pdf'].map(ext => '.' + ext).join(',');

function format(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  if (ext === 'pdf' || TEXT_TYPES.includes(ext)) return ext;
  return fail('AI_DOCUMENT_UNSUPPORTED');
}

function excerpt(text, maxBytes) {
  const bytes = encoder.encode(text);
  if (bytes.length <= maxBytes) return text;
  // A slice may end inside a UTF-8 code point. Remove that trailing partial
  // character so the preview and the request count exactly the same bytes.
  let end = maxBytes;
  while ((bytes[end] & 0xc0) === 0x80) end--;
  return new TextDecoder().decode(bytes.subarray(0, end));
}

async function scanText(file, query, signal) {
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let carry = '', matches = 0, first = null;
  const match = (text, final = false) => {
    const source = carry + text;
    let cursor = 0;
    if (query) {
      for (let at; (at = source.indexOf(query, cursor)) >= 0; cursor = at + query.length) {
        matches++;
        if (first === null) first = excerpt(source.slice(Math.max(0, at - 256), at + 4096), MAX_EXCERPT_BYTES);
      }
      carry = final ? '' : source.slice(Math.max(cursor, source.length - query.length + 1));
    }
  };
  const decode = (block, final) => {
    try {
      const text = decoder.decode(block, {stream:!final});
      if (text.includes('\0')) fail('AI_DOCUMENT_TEXT_INVALID');
      match(text, final);
    } catch {
      fail('AI_DOCUMENT_TEXT_INVALID');
    }
  };
  await scan(file, {verify:() => signal?.throwIfAborted(), consume:block => decode(block, false), calculateDigest:false});
  decode(undefined, true);
  return {matches, first};
}

async function readPdf(file, signal, visit) {
  const pdfjs = await import('../pdfjs/pdf.min.mjs');
  signal?.throwIfAborted();
  const dir = new URL('../pdfjs/', import.meta.url).href;
  pdfjs.GlobalWorkerOptions.workerSrc = dir + 'pdf.worker.min.mjs';
  const worker = new pdfjs.PDFWorker();
  let rejectRead;
  let interrupted = false;
  const interruption = new Promise((_, reject) => {rejectRead = reject;});
  function interrupt(error) {
    interrupted = true;
    rejectRead(error);
  }
  const transport = new class extends pdfjs.PDFDataRangeTransport {
    requestDataRange(begin, end) {
      file.slice(begin, end).arrayBuffer().then(buffer => {
        signal?.throwIfAborted();
        if (buffer.byteLength !== end - begin) fail('AI_DOCUMENT_PDF_RANGE');
        this.onDataRange(begin, new Uint8Array(buffer));
      }).catch(interrupt);
    }
  }(file.size, new Uint8Array(), false);
  const loading = pdfjs.getDocument({
    worker, range:transport, rangeChunkSize:TRANSFER_POLICY.chunkBytes, disableStream:true, disableAutoFetch:true,
    isEvalSupported:false, enableXfa:false, cMapUrl:dir+'cmaps/', cMapPacked:true, standardFontDataUrl:dir+'standard_fonts/',
    wasmUrl:dir+'wasm/', iccUrl:dir+'iccs/',
  });
  const abort = () => interrupt(signal.reason);
  signal?.addEventListener('abort', abort, {once:true});
  const read = async () => {
    const pdf = await loading.promise;
    signal?.throwIfAborted();
    if (pdf.numPages < 1 || pdf.numPages > RENDER_POLICY.pdfMaxPages) fail('AI_DOCUMENT_PAGE_LIMIT');
    return await visit(pdf.numPages, async number => {
      signal?.throwIfAborted();
      if (!Number.isSafeInteger(number) || number < 1 || number > pdf.numPages) fail('AI_DOCUMENT_RANGE');
      const page = await pdf.getPage(number);
      try {
        const reader = page.streamTextContent().getReader();
        const parts = [];
        let chars = 0;
        try {
          for (;;) {
            signal?.throwIfAborted();
            const {value,done} = await reader.read();
            if (done) break;
            for (const item of value.items) {
              if (!item.str) continue;
              chars += item.str.length + 1;
              if (chars > MAX_PDF_PAGE_TEXT_CHARS) fail('AI_DOCUMENT_PAGE_TEXT_LIMIT');
              parts.push(item.str);
            }
          }
          return parts.join(' ');
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      } finally {page.cleanup();}
    });
  };
  try {
    return await Promise.race([read(),interruption]);
  } catch (error) {
    signal?.throwIfAborted();
    if (error?.code?.startsWith('AI_DOCUMENT_')) throw error;
    return fail('AI_DOCUMENT_PDF_INVALID');
  } finally {
    signal?.removeEventListener('abort', abort);
    // A failed range can leave the PDF worker waiting for bytes indefinitely.
    // Terminate its dedicated worker without waiting for that response.
    if (interrupted) worker.destroy();
    else {
      try {await loading.destroy();} finally {worker.destroy();}
    }
  }
}

// Files enter only through the trusted browser picker. Opaque references are
// tied to the same Extension module and grant revision as its task bindings.
export function createExtensionDocuments({pickFiles, scopeOf, requireModule}) {
  const documents = new Map();
  let closed = false;
  function check(ctx) {
    requireModule(ctx);
    if (closed) fail('AI_DOCUMENT_UNAVAILABLE');
  }
  function get(documentId, ctx) {
    check(ctx);
    const doc = documents.get(documentId);
    if (!doc || doc.scope !== scopeOf(ctx) || doc.expiresAt <= Date.now()) fail('AI_DOCUMENT_NOT_FOUND');
    return doc;
  }

  return {
    async select(ctx) {
      check(ctx);
      if (!pickFiles) fail('AI_DOCUMENT_UNAVAILABLE');
      const files = await pickFiles({...ctx, accept:EXTENSION_DOCUMENT_ACCEPT});
      check(ctx);
      const now = Date.now();
      for (const [id, doc] of documents) if (doc.expiresAt <= now) documents.delete(id);
      if (!files?.length) fail('AI_DOCUMENT_CANCELLED');
      if (documents.size + files.length > STORAGE_POLICY.attachmentGroupFiles) fail('AI_DOCUMENT_LIMIT');
      let bytes = [...documents.values()].reduce((sum, doc) => sum + doc.file.size, 0);
      const selected = files.map(file => {
        const type = format(file);
        if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > STORAGE_POLICY.attachmentUploadBytes) fail('AI_DOCUMENT_LIMIT');
        bytes += file.size;
        if (bytes > STORAGE_POLICY.attachmentPendingBytes) fail('AI_DOCUMENT_LIMIT');
        return {file, type, id:crypto.randomUUID()};
      });
      const scope = scopeOf(ctx);
      return {items:selected.map(({id, file, type}) => {
        documents.set(id, {file,type,scope,expiresAt:now + TTL_MS,pdfExcerpts:new Map()});
        return {documentId:id,name:file.name,format:type,size:file.size};
      })};
    },

    async search({documentId, query}, ctx) {
      const {file, type, pdfExcerpts} = get(documentId, ctx);
      if (typeof query !== 'string' || !query.trim() || query.length > 256) fail('AI_DOCUMENT_QUERY');
      if (type === 'pdf') {
        const result = await readPdf(file, ctx.signal, async (pages, read) => {
          const matchingPages = [];
          for (let page = 1; page <= pages; page++) {
            const text = await read(page);
            if (!text.includes(query)) continue;
            matchingPages.push(page);
            if (pdfExcerpts.size < 4) pdfExcerpts.set(page, excerpt(text, MAX_EXCERPT_BYTES));
          }
          return {documentId, size:file.size, pages, matchingPages};
        });
        get(documentId, ctx);
        return result;
      }
      const {matches} = await scanText(file, query, ctx.signal);
      get(documentId, ctx);
      return {documentId, size:file.size, matches};
    },

    async prepare({documentId, query, page, offset = 0, length = MAX_EXCERPT_BYTES}, ctx) {
      const {file,type,pdfExcerpts} = get(documentId, ctx);
      if (typeof query === 'string' && !query.trim()) fail('AI_DOCUMENT_QUERY');
      let text, selection;
      if (type === 'pdf') {
        if (query || !Number.isSafeInteger(page)) fail('AI_DOCUMENT_RANGE');
        text = pdfExcerpts.get(page) ?? excerpt(await readPdf(file, ctx.signal, (_pages, read) => read(page)), MAX_EXCERPT_BYTES);
        selection = {page};
      } else if (query) {
        if (query.length > 256 || page != null || offset !== 0) fail('AI_DOCUMENT_QUERY');
        text = (await scanText(file, query, ctx.signal)).first;
        selection = {query};
      } else {
        if (page != null || !Number.isSafeInteger(offset) || offset < 0 || offset >= file.size ||
            !Number.isSafeInteger(length) || length < 1 || length > MAX_EXCERPT_BYTES) fail('AI_DOCUMENT_RANGE');
        const end = Math.min(offset + length, file.size);
        text = new TextDecoder().decode(await file.slice(offset, end).arrayBuffer());
        if (text.includes('\0')) fail('AI_DOCUMENT_TEXT_INVALID');
        text = excerpt(text, MAX_EXCERPT_BYTES);
        selection = {offset,length:end-offset};
      }
      get(documentId, ctx);
      if (!text?.trim()) fail('AI_DOCUMENT_NO_TEXT');
      return {name:file.name, selection, text};
    },

    verify(documentId, ctx) {get(documentId, ctx);},

    release(documentId, ctx) {
      get(documentId, ctx);
      documents.delete(documentId);
      return {released:true};
    },

    close() {
      closed = true;
      documents.clear();
    },
  };
}
