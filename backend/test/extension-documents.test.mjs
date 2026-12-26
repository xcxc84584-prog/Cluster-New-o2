import test from 'node:test';
import assert from 'node:assert/strict';
import {createExtensionAiService} from '../../modules/chat/extension-ai-service.mjs';
import {STORAGE_POLICY, TRANSFER_POLICY} from '../../modules/core/ai-main-core.mjs';

const ctx = {actorId:'fixture', moduleId:'document-module', version:'1.0.0', permissionRevision:1, moduleInstallation:'first-install'};
const submission = {roomId:'fixture',idempotencyKey:'fixture',messages:[{role:'user',content:'Analyze the selected material'}]};

test('20 MiB UTF-8 document is scanned in bounded chunks and cloud receives only approved excerpts', async () => {
  const needle = '跨界比對';
  const before = ' '.repeat(TRANSFER_POLICY.chunkBytes - 2);
  const after = '\n'.padEnd(STORAGE_POLICY.attachmentUploadBytes - Buffer.byteLength(before + needle), 'x');
  const large = new File([before, needle, after], 'large.md');
  const csv = new File(['name,amount\nGreen,7\n'], 'fixture.csv');
  const reads = [];
  const slice = large.slice.bind(large);
  large.slice = (start, end) => {reads.push(end-start);return slice(start,end);};
  const requests = [];
  const approvals = [];
  let allow = false;
  const service = createExtensionAiService({
    actorId:ctx.actorId,
    pickDocuments:async () => [large,csv],
    approveDocumentCloud:async detail => {approvals.push(detail.preview);return allow;},
    request:async body => {
      requests.push(body);
      return Response.json({output:{taskId:body.taskId,status:'QUEUED'}});
    },
  });
  const {items:[md, table]} = await service.selectDocuments({},ctx);
  assert.equal(md.size, 20 * 1024 * 1024);
  assert.equal((await service.searchDocument({documentId:md.documentId,query:needle},ctx)).matches,1);
  assert.equal((await service.searchDocument({documentId:table.documentId,query:'Green'},ctx)).matches,1);
  assert.equal(reads.length,20);
  assert(reads.every(n => n <= TRANSFER_POLICY.chunkBytes));
  assert.equal(requests.length,0);
  await assert.rejects(service.searchDocument({documentId:md.documentId,query:needle},{...ctx,moduleId:'other'}), {code:'AI_DOCUMENT_NOT_FOUND'});
  await assert.rejects(service.searchDocument({documentId:md.documentId,query:needle},{...ctx,permissionRevision:2}), {code:'AI_DOCUMENT_NOT_FOUND'});
  await assert.rejects(service.searchDocument({documentId:md.documentId,query:needle},{...ctx,moduleInstallation:'reinstalled'}), {code:'AI_DOCUMENT_NOT_FOUND'});
  const documents = [{documentId:md.documentId,query:needle},{documentId:table.documentId,offset:0,length:19}];
  await assert.rejects(service.submitTask({...submission,documents,documentMode:'local'},ctx), {code:'AI_DOCUMENT_LOCAL_MODEL_UNAVAILABLE'});
  await assert.rejects(service.submitTask({...submission,documents},ctx), {code:'AI_DOCUMENT_CLOUD_REQUIRED'});
  await assert.rejects(service.submitTask({...submission,documents,documentMode:'cloud'},ctx), {code:'AI_DOCUMENT_CLOUD_DENIED'});
  assert.equal(requests.length,0);
  allow = true;
  await assert.rejects(service.submitTask({...submission,documents,documentMode:'cloud'}, {
    ...ctx,
    revalidateAccess:async () => {throw Object.assign(Error('revoked'),{code:'PERMISSION_DENIED'});},
  }), {code:'PERMISSION_DENIED'});
  assert.equal(requests.length,0);
  await service.submitTask({...submission,documents,documentMode:'cloud'},ctx);
  assert.equal(requests.length,1);
  const body = requests[0];
  assert.match(body.messages.at(-1).content, new RegExp(needle));
  assert.match(body.messages.at(-1).content, /Green,7/);
  assert(body.messages.at(-1).content.endsWith(approvals.at(-1)));
  assert(Buffer.byteLength(JSON.stringify(body)) < 16 * 1024);
  assert.equal('documents' in body,false);
  assert(!JSON.stringify(body).includes(md.documentId));
  service.releaseDocument({documentId:md.documentId},ctx);
  await assert.rejects(service.searchDocument({documentId:md.documentId,query:needle},ctx), {code:'AI_DOCUMENT_NOT_FOUND'});
  service.dispose();
  await assert.rejects(service.searchDocument({documentId:table.documentId,query:'Green'},ctx), {code:'AI_DOCUMENT_UNAVAILABLE'});
});

test('revocation during external transfer approval and invalid document batches never send a request', async () => {
  let files = [new File(['hello'], 'fixture.json'),new File(['bad'], 'fixture.exe')];
  const controller = new AbortController();
  const service = createExtensionAiService({
    actorId:ctx.actorId,
    pickDocuments:async () => files,
    approveDocumentCloud:async () => {controller.abort();return true;},
    request:async () => assert.fail('unexpected network request'),
  });
  await assert.rejects(service.selectDocuments({},ctx), {code:'AI_DOCUMENT_UNSUPPORTED'});
  files = [new File([new Uint8Array(STORAGE_POLICY.attachmentUploadBytes + 1)], 'oversized.csv')];
  await assert.rejects(service.selectDocuments({},ctx), {code:'AI_DOCUMENT_LIMIT'});
  files = [new File(['hello'], 'fixture.json')];
  const {items:[file]} = await service.selectDocuments({},ctx);
  await assert.rejects(service.submitTask({
    ...submission, documentMode:'cloud', documents:[{documentId:file.documentId}],
  }, {...ctx,signal:controller.signal}), {name:'AbortError'});
});
