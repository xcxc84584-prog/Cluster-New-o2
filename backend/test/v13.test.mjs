import test from 'node:test';
import assert from 'node:assert/strict';
import {makeWorker} from '../src/index.mjs';

const origin='https://worker.test';
const settings={
  O2_ENABLED:'1', O2_REGISTER:'1', O2_ORIGIN:origin,
  O2_PEPPER:'a1'.repeat(32), O2_DATABASE_URL:'postgresql://fake:fixture@ep-example.neon.tech/test',
  ASSETS:{fetch:async request=>new Response(new URL(request.url).pathname)}
};
function fixture() {
  const users=new Map(),sessions=new Map();
  let allow=true,available=true,checks=0;
  const db={
    ready:async()=>{checks++;return available},
    limit:async(network,account)=>{
      assert.match(network,/^[0-9a-f]{64}$/);assert.match(account,/^[0-9a-f]{64}$/);
      assert.notEqual(network,account);return allow;
    },
    registerAndRotate:async(id,login,verifier,next,previous)=>{
      assert.match(verifier,/^[0-9a-f]{64}$/);
      if(users.has(login))return false;
      users.set(login,{id,login,verifier});
      await db.rotate(next,id,previous);return true;
    },
    verify:async(login,verifier)=>users.get(login)?.verifier===verifier?users.get(login).id:null,
    rotate:async(next,id,previous)=>{
      assert.match(next,/^[0-9a-f]{64}$/);
      sessions.delete(previous);sessions.set(next,[...users.values()].find(x=>x.id===id));
    },
    session:async key=>sessions.get(key),
    logout:async key=>sessions.delete(key),
  };
  return {worker:makeWorker(()=>db),sessions,checks:()=>checks,blocked:()=>allow=false,offline:()=>available=false};
}
const request = (action,data={},headers={})=>new Request(origin+'/api/v1/auth/'+action,{
  method:'POST',headers:{'Content-Type':'application/json','Origin':origin,'CF-Connecting-IP':'192.0.2.5',...headers},
  body:JSON.stringify(data)
});
const get=path=>new Request(origin+path);
const credentials={account:'Alice',password:'fixture-password-1234',confirmation:'fixture-password-1234'};
const sessionCookie = response => response.headers.get('Set-Cookie').split(';')[0];

test('cloud V13 register, resume, rotate and revoke exact server-side session',async()=>{
  const {worker,sessions}=fixture();
  const registered=await worker.fetch(request('register',credentials),settings);
  assert.equal(registered.status,200);
  const value=await registered.json();
  assert.deepEqual(Object.keys(value.output),['id','name','kind']);
  assert.equal(value.output.name,'alice');
  const first=sessionCookie(registered);
  const header=registered.headers.get('Set-Cookie');
  assert.match(header,/^__Host-cluster-o2=[0-9a-f]{64}; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000$/);
  assert(!sessions.has(first.split('=')[1]));
  assert.equal((await worker.fetch(request('session',{},{Cookie:first}),settings)).status,200);
  assert.equal((await worker.fetch(request('register',credentials),settings)).status,409);
  const login=await worker.fetch(request('login',credentials,{Cookie:first}),settings);
  assert.equal(login.status,200);
  const second=sessionCookie(login);
  assert.notEqual(first,second);
  assert.equal((await worker.fetch(request('session',{},{Cookie:first}),settings)).status,401);
  const logout=await worker.fetch(request('logout',{},{Cookie:second}),settings);
  assert.equal(logout.status,200);
  assert.match(logout.headers.get('Set-Cookie'),/Max-Age=0/);
  assert.equal((await worker.fetch(request('session',{},{Cookie:second}),settings)).status,401);
});

test('cross-origin, disabled registration and invalid request data fail closed',async()=>{
  const f=fixture();
  const cross=await f.worker.fetch(request('login',credentials,{Origin:'https://pages.test'}),settings);
  assert.equal(cross.status,403);
  assert.equal(cross.headers.get('Access-Control-Allow-Origin'),null);
  assert.equal(f.checks(),0);
  assert.equal((await f.worker.fetch(request('register',credentials),{...settings,O2_REGISTER:'0'})).status,403);
  assert.equal((await f.worker.fetch(request('register',{...credentials,confirmation:'mismatch'}),settings)).status,400);
  assert.equal((await f.worker.fetch(request('login',{account:'alice',password:'x'.repeat(4096)}),settings)).status,400);
  for (const account of ['unknown','alice']) {
    const r=await f.worker.fetch(request('login',{account,password:'different'}),settings);
    assert.equal(r.status,401);
    assert.deepEqual(await r.json(),{status:'ERROR',error:{code:'INVALID_CREDENTIALS'}});
  }
  f.blocked();
  assert.equal((await f.worker.fetch(request('login',credentials),settings)).status,429);
});

test('standalone Worker assets and truthful capabilities are gated',async()=>{
  const f=fixture();
  const json=await (await f.worker.fetch(get('/health'),settings)).json();
  assert.equal(json.cloud_auth,true);
  assert.equal(json.local_gateway_exposed,false);
  assert.equal((await f.worker.fetch(get('/signin'),settings)).status,200);
  assert.equal((await f.worker.fetch(get('/signin.html'),settings)).status,404);
  assert.equal((await f.worker.fetch(get('/owner'),settings)).status,404);
  assert.equal((await f.worker.fetch(get('/cloud/workspace'),settings)).headers.get('Location'),'/signin');
  assert.equal((await f.worker.fetch(get('/signin'),{...settings,O2_ENABLED:'0'})).status,404);
  f.offline();
  const down=await f.worker.fetch(request('login',credentials),settings);
  assert.equal(down.status,503);
  const info=await (await f.worker.fetch(get('/health'),settings)).json();
  assert.equal(info.cloud_auth,false);
  assert.equal(info.database_verified,false);
  assert(!JSON.stringify(info).includes(settings.O2_DATABASE_URL));
});
