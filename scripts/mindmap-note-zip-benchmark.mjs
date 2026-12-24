// Local, synthetic format/transport benchmark; no provider, browser IDB or
// network request. Run each size in a new process for comparable RSS readings.
import {buildNoteZip,readNoteZip} from '../modules/mind-map-note/backup-zip.mjs';
import {hash} from '../modules/mind-map-note/backup-format.mjs';
import assert from 'node:assert/strict';
const mib=Number(process.argv[2]||1);
assert([1,8,16].includes(mib),'Choose 1, 8 or 16 MiB');
const bytes=mib*1024*1024;
const records={meta:{id:'bench',name:'Benchmark',createdAt:0},'node:file':{id:'file',type:'attachment',name:'test.bin',x:0,y:0,files:[{name:'test.bin',type:'application/octet-stream',size:bytes,id:null,version:1}]},'file:file:single':Buffer.alloc(bytes,42).toString('base64')};
const expected=await hash(records);
const start=performance.now(),blob=await buildNoteZip('bench',{records});
const buildMs=performance.now()-start;
const verifyStart=performance.now(),read=await readNoteZip(blob);
const verifyMs=performance.now()-verifyStart;
assert.equal(read.id,'bench');assert.equal(read.head.hash,expected);assert.deepEqual({...read.head.records},records);
console.log(JSON.stringify({sourceMiB:mib,zipBytes:blob.size,buildMs:+buildMs.toFixed(1),verifyMs:+verifyMs.toFixed(1),hashMatches:true,peakRssMiB:+(process.resourceUsage().maxRSS/1024).toFixed(1)}));
