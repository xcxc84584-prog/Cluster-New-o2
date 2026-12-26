import test from 'node:test';
import assert from 'node:assert/strict';
import {createExtensionAiService} from '../../modules/chat/extension-ai-service.mjs';

const actor = {id:crypto.randomUUID(),kind:'member'};
const ctx = {actorId:actor.id,moduleId:'fixture.module',version:'1.0.0',permissionRevision:1,moduleInstallation:'fixture'};
const requestBody = {roomId:'fixture-room',idempotencyKey:'fixture-request',messages:[{role:'user',content:'hello'}]};

function fixture(modelId = 'configured-model') {
  const calls = [];
  const service = createExtensionAiService({
    actorId:actor.id,
    request:async body => {
      calls.push(body);
      if(body.op==='quota')return Response.json({output:{configured:true, modelId}});
      if(body.modelId!==undefined && body.modelId!==modelId)
        return Response.json({error:{code:'MODEL_MISMATCH'}},{status:409});
      if(body.op==='verify')return Response.json({output:{modelId}});
      return Response.json({output:{taskId:body.taskId,roomId:body.roomId,status:'QUEUED'}});
    },
  });
  return {calls,service};
}

test('Extension Web selection sends concrete model ID, rejects unknown or BYOK without silent fallback', async()=>{
  const {calls,service}=fixture();
  await assert.rejects(service.submitTask({...requestBody,modelProfileRef:'module-byok'},ctx),{code:'MODULE_MODEL_NOT_CONFIGURED'});
  await assert.rejects(service.submitTask({...requestBody,model:'custom',modelId:'configured-model'},ctx),{code:'MODULE_MODEL_NOT_CONFIGURED'});
  assert.equal(calls.length,0);
  await assert.rejects(service.submitTask({...requestBody,modelId:'unknown-model'},ctx),{code:'MODEL_MISMATCH'});
  assert.equal(calls.at(-1).modelId,'unknown-model');
  await service.submitTask({...requestBody,modelId:'configured-model',idempotencyKey:'selected'},ctx);
  assert.equal(calls.at(-1).modelId,'configured-model');
  await service.submitTask({...requestBody,modelId:'web',idempotencyKey:'alias'},ctx);
  assert.equal(calls.at(-1).model,'web');
  assert.equal(calls.at(-1).modelId,undefined);
  await service.submitTask({...requestBody,idempotencyKey:'legacy'},ctx);
  assert.equal(calls.at(-1).modelId,undefined);
  // One authoritative server check per submit, no repeated quota query.
  assert.equal(calls.filter(c=>c.op==='quota').length,0);
});

test('Extension verify, list and capabilities agree with Web model catalog', async()=>{
  const {calls,service}=fixture();
  assert.deepEqual((await service.listModels(ctx)).models,[{id:'web',modelId:'configured-model',provider:'openai'}]);
  assert.deepEqual(await service.modelCapabilities({modelId:'configured-model'},ctx),{modelId:'configured-model',tools:false,exactTokenCount:null,stream:null});
  await assert.rejects(service.modelCapabilities({modelId:'configured-model',providerId:'unregistered'},ctx),{code:'MODULE_MODEL_NOT_CONFIGURED'});
  await assert.rejects(service.verifyModel({modelId:'wrong'},ctx),{code:'MODEL_MISMATCH'});
  assert.equal(calls.at(-1).modelId,'wrong');
  assert.equal((await service.verifyModel({modelId:'configured-model'},ctx)).modelId,'configured-model');
  assert.equal(calls.at(-1).modelId,'configured-model');
  assert.equal((await service.verifyModel({modelId:'web'},ctx)).modelId,'configured-model');
  assert.equal(calls.at(-1).modelId,undefined);
  const before=calls.length;
  await assert.rejects(service.verifyModel({model:'custom',modelId:'configured-model'},ctx),{code:'MODULE_MODEL_NOT_CONFIGURED'});
  await assert.rejects(service.verifyModel({modelId:'configured-model'},{
    ...ctx,revalidateAccess:async()=>{throw Object.assign(Error('revoked'),{code:'PERMISSION_DENIED'});}
  }),{code:'PERMISSION_DENIED'});
  assert.equal(calls.length,before);
});

test('Worker rejects stale explicit Web model selection before DB task write or provider request',async()=>{
  const {chatRoute}=await import('../src/plugins/chat-api.mjs');
  const env={OPENAI_API_KEY:'sk-fixture',OPENAI_MODEL:'new-model',CHAT_DB02_ENABLED:'1'};
  const url='https://cluster.test/api/v1/chat';
  const session='__Host-cluster-o2='+'A'.repeat(43);
  const db={session:async()=>actor,recordSystemEvent:async()=>{}};
  let submissions=0,upstream=0;
  const repo={
    isDecoupled:true,
    submitTask:async()=>{submissions++;throw Error('unexpected task acceptance');},
    chatUsage:async()=>0,
  };
  const fetcher=async()=>{upstream++;throw Error('unexpected upstream');};
  const request=body=>chatRoute(new Request(url,{
    method:'POST',headers:{Origin:'https://cluster.test',Cookie:session,'Content-Type':'application/json'},
    body:JSON.stringify({actorId:actor.id,...body}),
  }),env,db,{chatRepository:repo,fetcher});
  const service=createExtensionAiService({actorId:actor.id,request});
  await assert.rejects(service.submitTask({...requestBody,modelId:'old-model'},ctx),{code:'MODEL_MISMATCH',status:409});
  await assert.rejects(service.verifyModel({modelId:'old-model'},ctx),{code:'MODEL_MISMATCH'});
  assert.equal(submissions,0);
  assert.equal(upstream,0);
});
