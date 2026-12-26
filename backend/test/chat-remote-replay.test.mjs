import test from 'node:test';
import assert from 'node:assert/strict';
import {createChatTransportClient} from '../../modules/chat/ai-transport.mjs';

const taskId='fixture-task';
const event=(seq,type='delta',payload={text:'x'})=>({taskId,seq,type,payload});
const page=(events,lastEventSeq,hasMore,status='COMPLETED')=>({
  taskId,events,lastEventSeq:String(lastEventSeq),hasMore,status,terminal:status==='COMPLETED',
});
function fixture(pages){
  const calls=[];
  const client=createChatTransportClient({fetchImpl:async (_url,init)=>{
    const body=JSON.parse(init.body);calls.push(body);
    assert.equal(body.op,'task.events');
    return Response.json({output:pages.shift()});
  }});
  return {client,calls};
}

test('replay all persisted pages before terminal, using the applied event cursor (not total sequence)',async()=>{
  const events=Array.from({length:402},(_,i)=>event(i+1));
  events[400]=event(401,'usage',{total_tokens:23});
  events[401]=event(402,'terminal',{status:'COMPLETED'});
  const {client,calls}=fixture([
    page(events.slice(0,200),402,true),
    page(events.slice(199,400),402,true), // duplicate overlap
    page(events.slice(400),402,false),
    page([],402,false),
  ]);
  const persisted=[];let total=0;
  const apply=async batch=>{
    for(const ev of batch){
      persisted.push(ev.seq);
      if(ev.type==='usage')total+=ev.payload.total_tokens;
    }
  };
  const first=await client.reconnectEvents({taskId,maxPages:1,onEvents:apply});
  assert.equal(first.terminal,false);
  assert.equal(first.hasMore,true);
  assert.equal(first.nextSeq,200);
  const second=await client.reconnectEvents({taskId,afterSeq:first.nextSeq,onEvents:apply});
  assert.equal(second.terminal,true);
  assert.equal(second.nextSeq,402);
  assert.equal(second.status,'COMPLETED');
  // Simulate a reload from the persisted cursor; a repeated terminal status
  // does not append the assistant message or account for usage again.
  const reloaded=await client.reconnectEvents({taskId,afterSeq:second.nextSeq,onEvents:apply});
  assert.equal(reloaded.terminal,true);
  assert.deepEqual(calls.map(c=>c.afterSeq),[0,200,400,402]);
  assert.deepEqual(persisted,events.map(e=>e.seq));
  assert.equal(total,23);
});

test('missing or foreign event cannot advance cursor or falsely mark completion',async()=>{
  for(const broken of [
    page([event(2)],2,false),
    page([event(1),event(3)],3,false),
    page([event(1)],3,false),
    {...page([event(1)],1,false),requiresSnapshot:true},
  ]){
    const {client}=fixture([broken]);let applied=0,gaps=0;
    const result=await client.reconnectEvents({taskId,onEvents:()=>applied++,onSnapshotNeeded:()=>gaps++});
    assert.equal(result.terminal,false);
    assert.equal(result.nextSeq,0);
    assert.equal(applied,0);
    assert.equal(gaps,1);
  }
  const foreign=fixture([{...page([event(1)],1,false),taskId:'other-task'}]);
  await assert.rejects(foreign.client.reconnectEvents({taskId,onEvents:()=>assert.fail('foreign replay')}));
});

test('persistence callback failure is not retried and cannot advance remote replay cursor',async()=>{
  const {client,calls}=fixture([page([event(1)],1,false)]);
  await assert.rejects(client.reconnectEvents({taskId,onEvents:async()=>{throw Error('STORAGE_ERROR');}}),/STORAGE_ERROR/);
  assert.equal(calls.length,1);
});
