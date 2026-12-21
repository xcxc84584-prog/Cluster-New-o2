import test from 'node:test';
import assert from 'node:assert/strict';
import {createStagingService} from '../src/collab-staging-service.mjs';
import {createScopedCommandGateway} from '../src/collab-command-gateway.mjs';
import {createWorkspace} from '../src/collab-workspace.mjs';
const text=async stream=>{const parts=[];for await(const chunk of stream)parts.push(chunk);return new Blob(parts).text()};
function fixture(){
 const scope={actorId:'owner',treeId:'tree',agentId:'child',taskId:'task',fence:1,generation:1};
 let state={id:'tree',actorId:'owner',deadline:10000,revision:0,agents:[{id:'child',state:'READY',capabilities:['read','write'],generation:1}],tasks:[{id:'task',agentId:'child',state:'RUNNING',fence:1,expiresAt:10000}]};
 const store={read:async()=>structuredClone(state),commit:async(expected,next)=>{if(state.revision!==expected)return 'STATE_CONFLICT';state=structuredClone(next);return 'COMMITTED'}};
 const chunks=new Map(),pins=new Map(),workspace=createWorkspace({blobs:{putIfAbsent:async(k,v)=>chunks.set(k,v),get:async k=>chunks.get(k)}});
 const manifests={get:async id=>pins.get(id),pin:async(id,m)=>{if(pins.has(id)&&JSON.stringify(pins.get(id))!==JSON.stringify(m))throw Object.assign(Error('IDEMPOTENCY_CONFLICT'),{code:'IDEMPOTENCY_CONFLICT'});pins.set(id,m)}};
 let access=true;const key=resource=>typeof resource==='string'?resource:resource.resource;
 const staging=createStagingService({store,workspace,manifests,clock:()=>1,authorize:async(_scope,resource)=>access&&['file','missing'].includes(key(resource))?key(resource):null,observe:async(_scope,resource)=>key(resource)==='missing'?null:new Blob(['original'])});
 return {scope,store,staging,deny:()=>{access=false},fence:()=>{state.tasks[0].fence++}};
}
test('staged update, read and delete leave native baseline unmodified, replay cannot change snapshot',async()=>{
 const {scope,staging}=fixture();
 const baseline=await staging.attach(scope,'file');
 assert.equal(await text(staging.read(scope,'file')),'original');
 const operationId=crypto.randomUUID(),args={resource:'file',operationId,kind:'UPDATE',before:baseline.current.hash,blob:new Blob(['updated']),expected:1};
 const receipt=await staging.stage(scope,args);
 assert.equal(await text(staging.read(scope,'file')),'updated');
 assert.deepEqual(await staging.stage(scope,args),receipt);
 await assert.rejects(staging.stage(scope,{...args,blob:new Blob(['spoof'])}),{code:'IDEMPOTENCY_CONFLICT'});
 await staging.stage(scope,{resource:'file',operationId:crypto.randomUUID(),kind:'DELETE',before:receipt.hash,blob:null,expected:2});
 await assert.rejects(text(staging.read(scope,'file')),{code:'COLLAB_WORKSPACE_NOT_FOUND'});
 assert.equal((await staging.inspect(scope,'file')).entry.base.hash,baseline.base.hash);
});
test('create uses observed absence; stale scopes and revoked mounts fail closed',async()=>{
 const {scope,staging,deny,fence}=fixture();
 await assert.rejects(staging.attach({...scope,actorId:'other'},'missing'),{code:'COLLAB_WORKSPACE_DENIED'});
 await staging.attach(scope,'missing');
 await staging.stage(scope,{resource:'missing',operationId:crypto.randomUUID(),kind:'CREATE',before:null,blob:new Blob(['new']),expected:1});
 assert.equal(await text(staging.read(scope,'missing')),'new');
 deny();await assert.rejects(staging.inspect(scope,'missing'),{code:'COLLAB_RESOURCE_UNVERIFIED'});
 fence();await assert.rejects(staging.inspect(scope,'missing'),{code:'STALE_FENCING_TOKEN'});
});

test('scoped CLI dispatch handles staged CRUD and denies unsupported native commands or revoked policy',async()=>{
 const {scope,staging}=fixture();let permitted=true;
 const gateway=createScopedCommandGateway({staging,authorizeCommand:async()=>permitted?()=>permitted:null}).bind(scope);
 assert.ok(gateway.catalog.some(line=>line.startsWith('wps direct file write')));
 const info=await gateway.invoke('wps direct file inspect --resource file');
 assert.equal(info.size,8);
 const write=await gateway.invoke('wps direct file write --resource file --data updated --if-version '+info.version,{operationId:crypto.randomUUID()});
 assert.equal(write.staged,true);
 const read=await gateway.invoke('wps direct file read --resource file');
 assert.equal(read.data,'updated');
 const range=await gateway.invoke('wps stream read --resource file --offset 1 --length 3');
 assert.equal(range.data,btoa('pda'));
 await assert.rejects(gateway.invoke('wps direct file execute --resource file --executor sha256'),{code:'COLLAB_COMMAND_NOT_IMPLEMENTED'});
 await assert.rejects(gateway.invoke('wps direct file write --resource file --data bypass'),{code:'VERSION_REQUIRED'});
 permitted=false;await assert.rejects(gateway.invoke('wps direct file inspect --resource file'),{code:'COMMAND_DENIED'});
});
