import test from 'node:test';
import assert from 'node:assert/strict';
import {buildHistoryZip,nativeFileNames} from '../../modules/chat/history-zip.mjs';

const time = '2026-12-19T13:00:00.000Z';
const utf8 = new TextDecoder();
const attachment = (name, data) => ({
 name, type: 'application/octet-stream', size: data.length, data: 'data:application/octet-stream;base64,' + Buffer.from(data).toString('base64')
});
const makeRoom = extra => ({id: 'internal', time, messages: [], draft: '', pending: [], ...extra});
async function entries(blob) {
 const buffer = await blob.arrayBuffer(), bytes = new Uint8Array(buffer), view = new DataView(buffer);
 const short = index => view.getUint16(index, true), long = index => view.getUint32(index, true);
 const end = bytes.length - 22;
 assert.equal(long(end), 0x06054b50);
 const directory = long(end + 16), files = new Map();
 let cursor = directory;
 for (let i = 0; i < short(end + 10); i++) {
  assert.equal(long(cursor), 0x02014b50);
  assert.equal(short(cursor + 8), 0x800);
  const nameLength = short(cursor + 28), offset = long(cursor + 42), length = long(cursor + 24);
  assert.equal(long(offset), 0x04034b50);
  assert.equal(short(offset + 6), 0x800);
  assert.equal(long(offset + 22), length);
  assert.equal(long(offset + 14), long(cursor + 16));
  const name = utf8.decode(bytes.slice(cursor + 46, cursor + 46 + nameLength));
  assert.equal(utf8.decode(bytes.slice(offset + 30, offset + 30 + nameLength)), name);
  assert(!files.has(name), 'archive must have no duplicate paths');
  files.set(name, bytes.slice(offset + 30 + nameLength, offset + 30 + nameLength + length));
  cursor += 46 + nameLength;
 }
 assert.equal(cursor, end);
 assert.equal(cursor - directory, long(end + 12));
 return files;
}

test('batch ZIP exports Markdown and binary attachments with safe paths and explicit metadata', async () => {
 const file = attachment('../x\\..\\報告(1).txt', [0, 0x80, 0xff, 42]);
 const zero = attachment('NUL', []);
 const room = makeRoom({
  customName: '中文 # Room', draft: 'Retained draft text', pending: [file],
  messages: [{role: 'user', time, text: '**Markdown**', favorite: true, files: [file, file, zero], key: 'never-emit'}],
  bound: {key: 'never-emit'}, usage: [{key: 'never-emit'}], run: {key: 'never-emit'},
 });
 async function* selection() {
  yield room;
  yield makeRoom({customName: room.customName, messages: [{role: 'assistant', time, text: 'Second chat', files: []}]});
 }
 const blob = await buildHistoryZip(selection());
 assert.equal(blob.type, 'application/zip');
 const files = await entries(blob);
 assert.equal(files.size, 8);
 for (const [path, data] of files) {
  assert(!path.includes('\\') && !path.startsWith('/'));
  assert(!path.split('/').some(part => part === '..' || part === '.'));
  if (path.endsWith('.md') || path.endsWith('.json')) assert(!utf8.decode(data).includes('never-emit'));
 }
 const markdown = utf8.decode(files.get('chat-1/chat.md'));
 assert.match(markdown, /\*\*Markdown\*\*/);
 assert.match(markdown, /Retained draft text/);
 assert.match(markdown, /%281%29/);
 assert.match(utf8.decode(files.get('chat-2/chat.md')), /Second chat/);
 const info = JSON.parse(utf8.decode(files.get('chat-1/metadata.json')));
 assert.equal(info.messages[0].favorite, true);
 const output = info.messages[0].attachments;
 assert.equal(output[0].name, file.name);
 assert.notEqual(output[0].path, output[1].path);
 for (const entry of [output[0], output[1], info.draft.attachments[0]]) {
  assert.deepEqual(Array.from(files.get('chat-1/' + entry.path)), [0, 0x80, 0xff, 42]);
 }
 assert.equal(files.get('chat-1/' + output[2].path).length, 0);
});

test('batch ZIP rejects a corrupt or missing room/attachment instead of publishing partial output', async () => {
 for (const data of ['data:;base64,AB==', 'data:;base64,A!==', 'data:;base64,AA=', 'data:;base64,AAAA', 'https://invalid/']) {
  const pending = [{...attachment('file', [0]), data}];
  await assert.rejects(buildHistoryZip([makeRoom({pending})]), {code: 'CHAT_HISTORY_ZIP_INVALID_DATA'});
 }
 await assert.rejects(buildHistoryZip([makeRoom(), null]), {code: 'CHAT_HISTORY_ZIP_INVALID_DATA'});
 await assert.rejects(buildHistoryZip([]), {code: 'CHAT_HISTORY_ZIP_INVALID_DATA'});
});

test('batch ZIP bounds archive size before decoding/output and handles chunk boundaries', async () => {
 const sample = Buffer.alloc(300_001, 0xfe);
 const output = await entries(await buildHistoryZip([makeRoom({pending: [attachment('large', sample)]})]));
 assert.deepEqual(Buffer.from(output.get('chat-1/attachments/1-large')), sample);
 const room = makeRoom({draft: 'x'.repeat(100 * 1024 * 1024 + 1)});
 await assert.rejects(buildHistoryZip([room]), {code: 'CHAT_HISTORY_ZIP_TOO_LARGE'});
});

 test('native filenames preserve extensions and resolve case-insensitive collisions',()=>{
  assert.deepEqual(nativeFileNames(['Report.pdf','report.pdf','notes.md','../a.jpg','NUL.pdf']),['Report.pdf','report (2).pdf','notes.md','_a.jpg','_NUL.pdf']);
 });
