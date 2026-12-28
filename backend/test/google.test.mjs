import {fixtureAuditSchema} from './audit-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPair,SignJWT} from 'jose';
import {readFile,readdir} from 'node:fs/promises';
import {Client} from 'pg';
import {makeStore} from '../src/google-store.mjs';
import {makeWorker} from '../src/index.mjs';
import {exchangeGoogle,verifyGoogleIdToken} from '../src/google-oauth.mjs';

const origin='https://worker.test';
const env={O2_ENABLED:'1',O2_ORIGIN:origin,O2_FLOW_KEY:'a1'.repeat(32),
  O2_GOOGLE_CLIENT_ID:'fixture.apps.googleusercontent.com',O2_GOOGLE_CLIENT_SECRET:'fixture-only',
  O2_DATABASE_URL:'postgresql://fake:fixture@ep-example.neon.tech/test',
  ASSETS:{fetch:async request=>new Response(new URL(request.url).pathname)}};
const get = (path, cookie='') => new Request(origin+path,{headers:{Cookie:cookie}});
const post = (path,cookie='',source=origin) => new Request(origin+path,{method:'POST',headers:{Cookie:cookie,Origin:source}});
async function begin(worker) {
  const response=await worker.fetch(get('/auth/google/start'),env);
  assert.equal(response.status,303);
  const dest=new URL(response.headers.get('Location'));
  assert.equal(dest.origin,'https://accounts.google.com');
  assert.equal(dest.searchParams.get('scope'),'openid profile');
  assert.equal(dest.searchParams.get('code_challenge_method'),'S256');
  assert.equal(dest.searchParams.get('redirect_uri'),origin+'/auth/google/callback');
  assert.match(response.headers.get('Set-Cookie'),/Path=\/; Max-Age=600; Secure; HttpOnly; SameSite=Lax/);
  return {path:'/auth/google/callback?code=fixture-code&state='+dest.searchParams.get('state'),
    nonce:dest.searchParams.get('nonce'), flowCookie:response.headers.get('Set-Cookie').split(';')[0]};
}
function session(response) {
  const value=response.headers.getSetCookie().find(x=>x.startsWith('__Host-cluster-o2='));
  assert.match(value,/Path=\/; Max-Age=2592000; Secure; HttpOnly; SameSite=Lax/);
  return value.split(';')[0];
}

// A successful build alone cannot prove that the Worker publishes its modules.
test('all packaged Chat and plugin browser modules are exposed by the actual Worker',async()=>{
  const worker=makeWorker(()=>{throw Error('Static assets must not open the database')});
  const walk=async(dir,prefix='')=>{
    const out=[];
    for(const entry of await readdir(dir,{withFileTypes:true})){
      const path=prefix+entry.name;
      if(entry.isDirectory())out.push(...await walk(new URL(entry.name+'/',dir),path+'/'));
      else if(entry.name.endsWith('.mjs'))out.push(path);
    }
    return out;
  };
  const paths=await walk(new URL('../../modules/chat/',import.meta.url));
  assert.ok(paths.includes('pdf-review-page.mjs'));
  for(const file of paths){
    const path='/assets/chat/'+file,response=await worker.fetch(get(path),env);
    assert.equal(response.status,200,path);
    assert.equal(await response.text(),path);
  }
  assert.equal((await worker.fetch(get('/assets/chat/not-a-public-module.mjs'),env)).status,404);
  // Artifact has a transitive browser dependency from WPS/Chat/notes.
  for(const file of await walk(new URL('../../modules/artifact/',import.meta.url))){
    const path='/assets/artifact/'+file,response=await worker.fetch(get(path),env);
    assert.equal(response.status,200,path);
    assert.equal(await response.text(),path);
  }
  assert.equal((await worker.fetch(get('/assets/artifact/not-a-public-module.mjs'),env)).status,404);
  // Plugin modules are a transitive dependency of Chat, WPS and LPS. A file
  // copied by build.py but omitted from the explicit Worker allowlist prevents
  // all of those module graphs from initializing in the browser.
  for(const group of ['imagine','plugin-core','web']){
    for(const file of await walk(new URL('../../modules/'+group+'/',import.meta.url))){
      const path='/assets/'+group+'/'+file,response=await worker.fetch(get(path),env);
      assert.equal(response.status,200,path);
      assert.equal(await response.text(),path);
    }
    assert.equal((await worker.fetch(get('/assets/'+group+'/not-a-public-module.mjs'),env)).status,404);
  }


});

test('signed Google ID token binds issuer, audience, expiry and nonce',async()=>{
  const keys=await generateKeyPair('RS256'), claims={sub:'fixture-google-user',nonce:'expected'};
  const token=(changes={},options={})=>new SignJWT({...claims,...changes}).setProtectedHeader({alg:'RS256'})
    .setIssuer(options.issuer||'https://accounts.google.com').setAudience(options.aud||env.O2_GOOGLE_CLIENT_ID)
    .setIssuedAt().setExpirationTime(options.expires||'5m').sign(keys.privateKey);
  const check = jwt=>verifyGoogleIdToken(jwt,{nonce:'expected'},env,keys.publicKey);
  assert.equal((await check(await token())).sub,claims.sub);
  await assert.rejects(check(await token({nonce:'different'})));
  await assert.rejects(check(await token({},{aud:'another-client'})));
  await assert.rejects(check(await token({},{issuer:'https://issuer.example'})));
  await assert.rejects(check(await token({},{expires:Math.floor(Date.now()/1000)-120})));
});

test('callback requires cookie-bound state before exchange; stores only a session digest',async()=>{
  let exchanges=0,recorded,route;
  const worker=makeWorker(()=>({ready:async()=>true,signIn:async data=>{recorded=data}}),async(code,flow)=>{
    exchanges++;assert.equal(code,'fixture-code');assert.equal(flow.nonce,route.nonce);
    assert.match(flow.verifier,/^[\w-]{43}$/);
    return {sub:'fixture-user',name:'Fixture',email:'not-stored@example.test'};
  });
  route=await begin(worker);
  for(const request of [get(route.path),get(route.path+'&state=duplicate',route.flowCookie),
    get(route.path,route.flowCookie.slice(0,-1))]) {
    assert.equal((await worker.fetch(request,env)).headers.get('Location'),'/signin?error=google');
  }
  assert.equal(exchanges,0);
  const r=await worker.fetch(get(route.path,route.flowCookie),env);
  assert.equal(r.headers.get('Location'),'/cloud/workspace');
  const raw=session(r).split('=')[1];
  assert.equal(recorded.subject,'fixture-user');
  assert.match(recorded.tokenHash,/^[0-9a-f]{64}$/);
  assert.notEqual(raw,recorded.tokenHash);
  assert.equal(recorded.email,undefined);
  const serialized=JSON.stringify(recorded.audit);
  for(const secret of ['fixture-code', 'not-stored@example', 'fixture-user', 'Fixture',
    route.flowCookie, raw, recorded.tokenHash]) assert(!serialized.includes(secret));
  assert.deepEqual(recorded.audit.events.map(e=>e.event_type),['CHAIN_START','BRANCH','TASK_START','TASK_END','REQUEST_END','CHAIN_END']);
  assert(recorded.audit.events.every(e=>e.schema_version===1&&e.chain_run_id===recorded.audit.run));
  assert.equal(exchanges,1);
});

test('real callback distinguishes code exchange and ID token failures without logging secrets',async()=>{
  const key=await generateKeyPair('RS256');
  const idToken=await new SignJWT({sub:'fixture-private-sub',nonce:'not-the-flow-nonce'})
    .setProtectedHeader({alg:'RS256'}).setIssuer('https://accounts.google.com')
    .setAudience(env.O2_GOOGLE_CLIENT_ID).setIssuedAt().setExpirationTime('5m').sign(key.privateKey);
  const cases=[
    ['token_exchange','invalid_client',()=>Response.json({
      error:'invalid_client',error_description:'provider-private-description',
    },{status:401})],
    ['token_exchange','http_rejected',()=>Response.json({
      error:'provider-private-unrecognized-code',error_description:'provider-private-description',
    },{status:400})],
    ['token_exchange','redirect_blocked',()=>new Response(null,{
      status:302,headers:{Location:'https://not-google.example/provider-private-redirect'},
    })],
    ['token_exchange','timeout',()=>{throw new DOMException('provider-private-transport','TimeoutError')}],
    ['token_exchange','invalid_response',()=>new Response('provider-private-non-json')],
    ['id_token_verification','missing_token',()=>Response.json({access_token:'provider-private-access-token'})],
    ['id_token_verification','nonce_mismatch',()=>Response.json({id_token:idToken})],
    ['id_token_verification','invalid_token',()=>Response.json({id_token:'not-a-valid-jwt'})],
  ];
  for(const [stage,reason,providerResponse] of cases) {
    let logged, fetches=0, signIns=0;
    const worker=makeWorker(()=>({
      ready:async()=>true, signIn:async()=>{signIns++}, recordRejectedSignIn:async data=>{logged=data},
    }), (code,flow,workerEnv)=>exchangeGoogle(code,flow,workerEnv,{
      fetcher:async (input,request)=>{
        fetches++;
        assert.equal(input,'https://oauth2.googleapis.com/token');
        assert.equal(request.method,'POST');
        assert.equal(request.redirect,'manual');
        assert.equal(request.headers['Content-Type'],'application/x-www-form-urlencoded');
        const params=new URLSearchParams(request.body);
        assert.equal(params.get('code'),'fixture-code');
        assert.equal(params.get('client_secret'),env.O2_GOOGLE_CLIENT_SECRET);
        assert.equal(params.get('redirect_uri'),origin+'/auth/google/callback');
        assert.equal(params.get('code_verifier'),flow.verifier);
        return providerResponse();
      },
      verify:(token,callbackFlow,callbackEnv)=>verifyGoogleIdToken(token,callbackFlow,callbackEnv,key.publicKey),
    }));
    const route=await begin(worker);
    const response=await worker.fetch(get(route.path,route.flowCookie),env);
    assert.equal(response.headers.get('Location'),'/signin?error=google');
    assert.equal(response.headers.getSetCookie().some(x=>x.startsWith('__Host-cluster-o2=')),false);
    assert.equal(fetches,1);
    assert.equal(signIns,0);
    assert(logged,reason);
    const terminal=logged.events.filter(e=>['TASK_END','REQUEST_END','CHAIN_END'].includes(e.event_type));
    assert.equal(terminal.length,3);
    for(const event of terminal){
      assert.equal(event.error_code,stage==='token_exchange'?'GOOGLE_TOKEN_EXCHANGE_FAILED':'GOOGLE_ID_TOKEN_VERIFICATION_FAILED');
      assert.equal(event.attributes.failure_stage,stage);
      assert.equal(event.attributes.failure_reason,reason);
      assert.equal(event.actor_id,null);
    }
    const serialized=JSON.stringify(logged);
    for(const privateValue of ['fixture-code','fixture-only','provider-private','not-a-valid-jwt',
      'fixture-private-sub',idToken,route.flowCookie,route.nonce]) {
      assert(!serialized.includes(privateValue));
    }
  }
});

test('password endpoints removed, cross-origin session requests rejected',async()=>{
  const worker=makeWorker(()=>({ready:async()=>true}));
  for (const path of ['/api/v1/auth/register','/api/v1/auth/login','/owner']) {
    assert.equal((await worker.fetch(post(path),env)).status,404);
  }
  assert.equal((await worker.fetch(post('/api/v1/auth/logout','','https://other.test'),env)).status,403);
  assert.equal((await worker.fetch(get('/auth/google/start'),{...env,O2_ENABLED:'0'})).status,404);
  assert.equal((await worker.fetch(get('/health'),env)).status,200);
});

test('real PostgreSQL: same Google identity reuses the account and rotates the local session',
  {skip:!process.env.O2_TEST_PG_URL},async()=>{
  const client=new Client({connectionString:process.env.O2_TEST_PG_URL});
  await client.connect();
  try {
    await fixtureAuditSchema(sql=>client.query(sql));
    const store=makeStore({query:(sql,args)=>client.query(sql,args).then(r=>r.rows)});
    assert.equal(await store.ready(),false);
    await client.query('SET ROLE cluster_o2_google_worker');assert.equal(await store.ready(),true);
    let subject='fixture-pg-sub';
    const worker=makeWorker(()=>store,async()=>({sub:subject,name:'測試'}));
    const first=await begin(worker);
    const a=session(await worker.fetch(get(first.path,first.flowCookie),env));
    const good=await worker.fetch(post('/api/v1/auth/session',a),env);
    assert.equal(good.status,200);
    const previous=(await good.json()).output;
    const second=await begin(worker);
    const b=session(await worker.fetch(get(second.path,second.flowCookie+'; '+a),env));
    assert.equal((await worker.fetch(post('/api/v1/auth/session',a),env)).status,401);
    assert.deepEqual((await (await worker.fetch(post('/api/v1/auth/session',b),env)).json()).output,previous);
    assert.equal((await client.query('SELECT count(*) FROM cluster_o2_google.accounts')).rows[0].count,'1');
    // Replayed callback stays idempotent and returns no new local session.
    const repeated=await worker.fetch(get(second.path,second.flowCookie),env);
    assert.equal(repeated.headers.get('Location'),'/signin?error=google');
    assert.equal(repeated.headers.getSetCookie().some(x=>x.startsWith('__Host-cluster-o2=')),false);
    // Cancellation from the same signed flow is persisted, even if repeated.
    const refused=await begin(worker);
    const cancel=refused.path.replace('code=fixture-code','error=access_denied');
    for(let i=0;i<2;i++) assert.equal((await worker.fetch(get(cancel,refused.flowCookie),env)).headers.get('Location'),'/signin?error=google');
    // Provider failures reach real PostgreSQL, remain anonymous, and do not add sessions.
    for(const providerResponse of [
      ()=>Response.json({error:'invalid_client'},{status:401}),
      ()=>Response.json({access_token:'fixture-not-persisted'}),
    ]){
      const rejecting=makeWorker(()=>store,(code,flow,workerEnv)=>exchangeGoogle(code,flow,workerEnv,{
        fetcher:async()=>providerResponse(),
      }));
      const flow=await begin(rejecting);
      const rejected=await rejecting.fetch(get(flow.path,flow.flowCookie),env);
      assert.equal(rejected.headers.get('Location'),'/signin?error=google');
      assert(!rejected.headers.getSetCookie().some(x=>x.startsWith('__Host-cluster-o2=')));
    }
    assert.equal((await client.query('SELECT count(*) FROM cluster_o2_google.sessions')).rows[0].count,'1');
    // The backend role can append only. Inspect phase as the local fixture owner.
    await assert.rejects(client.query('SELECT envelope FROM cluster_o2_log.events'),{code:'42501'});
    await assert.rejects(client.query('DELETE FROM cluster_o2_log.events'),{code:'42501'});
    await client.query('RESET ROLE');
    const result=await client.query(`SELECT envelope FROM cluster_o2_log.events
      WHERE envelope->>'event_type'='CHAIN_END' ORDER BY occurred_at`);
    assert.deepEqual(result.rows.map(r=>r.envelope.status),['SUCCESS','SUCCESS','CANCELLED','REJECTED','REJECTED']);
    assert.deepEqual(result.rows.map(r=>r.envelope.actor_id),[previous.id,previous.id,null,null,null]);
    assert.deepEqual(result.rows.slice(-2).map(r=>r.envelope.error_code),
      ['GOOGLE_TOKEN_EXCHANGE_FAILED','GOOGLE_ID_TOKEN_VERIFICATION_FAILED']);
    const all=(await client.query("SELECT envelope FROM cluster_o2_log.events WHERE envelope->>'plugin_id'='auth'")).rows;
    assert.equal(all.length,29);
    assert(!JSON.stringify(all).includes('fixture-not-persisted'));
    assert(!JSON.stringify(all).includes(subject));
    assert(!JSON.stringify(all).includes(b));
    // Simulate audit failure at the final insert, while DB privileges remain correct.
    await client.query("ALTER TABLE cluster_o2_log.events ADD CONSTRAINT fixture_no_event CHECK (envelope->>'plugin_id'<>'auth') NOT VALID");
    await client.query('SET ROLE cluster_o2_google_worker');
    subject='fixture-atomic-failure';
    const failed=await begin(worker);
    const failedResponse=await worker.fetch(get(failed.path,failed.flowCookie+'; '+b),env);
    assert.equal(failedResponse.headers.get('Location'),'/signin?error=google');
    assert.equal(failedResponse.headers.getSetCookie().some(x=>x.startsWith('__Host-cluster-o2=')),false);
    assert.equal((await client.query('SELECT count(*) FROM cluster_o2_google.accounts')).rows[0].count,'1');
    assert.equal((await worker.fetch(post('/api/v1/auth/session',b),env)).status,200);
    assert.equal((await worker.fetch(post('/api/v1/auth/logout',b),env)).status,200);
    assert.equal((await worker.fetch(post('/api/v1/auth/session',b),env)).status,401);
    await assert.rejects(client.query('DELETE FROM cluster_o2_google.accounts'),{code:'42501'});
    await client.query('RESET ROLE');
    const management=await readFile(new URL('../../db/003_management.sql',import.meta.url),'utf8');
    await client.query(management);await client.query(management);
    const deviceMigration=await readFile(new URL('../../db/004_visitor_device.sql',import.meta.url),'utf8');
    await client.query(deviceMigration);await client.query(deviceMigration);
    const agentMigration=await readFile(new URL('../../db/005_agent_session.sql',import.meta.url),'utf8');await client.query(agentMigration);await client.query(agentMigration);
    const oauthMigration=await readFile(new URL('../../db/006_mcp_oauth.sql',import.meta.url),'utf8');await client.query(oauthMigration);await client.query(oauthMigration);
    const v10Migration=await readFile(new URL('../../db/007_agent_devices.sql',import.meta.url),'utf8');await client.query(v10Migration);await client.query(v10Migration);
    await client.query('SET ROLE cluster_o2_google_worker');
    const guest=async(cookie='')=>{
      const r=await worker.fetch(post('/api/v1/auth/visitor',cookie),env);assert.equal(r.status,200);
      const issued=r.headers.getSetCookie();
      const session=issued.find(x=>x.startsWith('__Host-cluster-o2=' )).split(';')[0];
      const device=issued.find(x=>x.startsWith('__Host-cluster-o2-visitor-device=')).split(';')[0];
      assert(issued.every(x=>x.includes('HttpOnly')&&x.includes('Secure')));
      return {profile:(await r.json()).output,cookie:session+'; '+device,session,device};
    };
    assert.equal((await worker.fetch(post('/api/v1/auth/visitor','','https://other.test'),env)).status,403);
    const v1=await guest(),v2=await guest();
    assert.equal(v1.profile.visitor_id,'1');assert.equal(v2.profile.visitor_id,'2');
    assert.equal((await worker.fetch(post('/api/v1/auth/session',v1.cookie),env)).status,200);
    const channel=crypto.randomUUID();
    const agentReq=(op,extra={},cookie=v1.cookie)=>worker.fetch(new Request(env.O2_ORIGIN+'/api/v1/agent',{method:'POST',headers:{Origin:env.O2_ORIGIN,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({op,channel,...extra})}),env);
    assert.equal((await agentReq('issue')).status,400);
    assert.equal((await agentReq('settings.update',{settings:{session_minutes:75,task_seconds:400,json_mib:8}})).status,200);
    const redirect_uri='http://127.0.0.1:34567/callback',verifier='x'.repeat(64),challenge=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))).toString('base64url');
    const reg=await worker.fetch(new Request(env.O2_ORIGIN+'/oauth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({redirect_uris:[redirect_uri],client_name:'Fixture'})}),env);
    assert.equal(reg.status,201);const {client_id}=await reg.json();
    const params=new URLSearchParams({client_id,redirect_uri,response_type:'code',code_challenge:challenge,code_challenge_method:'S256',resource:env.O2_ORIGIN+'/mcp',state:'test'});
    const consent=await worker.fetch(new Request(env.O2_ORIGIN+'/oauth/authorize?'+params,{headers:{Cookie:v1.cookie}}),env);
    assert.equal(consent.status,200);
    const html=await consent.text(),decode=x=>x.replaceAll('&quot;','"').replaceAll('&#39;',"'").replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&');
    const payload=decode(html.match(/name="payload" value="([^"]+)"/)[1]),signature=html.match(/name="signature" value="([^"]+)"/)[1];
    const form=new URLSearchParams({payload,signature,channel,decision:'allow'});
    const consentPost=await worker.fetch(new Request(env.O2_ORIGIN+'/oauth/authorize',{method:'POST',headers:{Cookie:v1.cookie,Origin:env.O2_ORIGIN,'Content-Type':'application/x-www-form-urlencoded'},body:form}),env);
    assert.equal(consentPost.status,303);const code=new URL(consentPost.headers.get('Location')).searchParams.get('code');
    const tokenReq=params=>worker.fetch(new Request(env.O2_ORIGIN+'/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(params)}),env);
    const redeem={grant_type:'authorization_code',client_id,redirect_uri,code,code_verifier:verifier,resource:env.O2_ORIGIN+'/mcp'};
    assert.equal((await tokenReq({...redeem,code_verifier:'y'.repeat(64)})).status,400);
    const issued=await tokenReq(redeem);assert.equal(issued.status,200);let token=await issued.json();assert(token.expires_in>=4499);
    assert.equal((await tokenReq(redeem)).status,400);
    const rotated=await tokenReq({grant_type:'refresh_token',client_id,refresh_token:token.refresh_token});assert.equal(rotated.status,200);
    assert.equal((await tokenReq({grant_type:'refresh_token',client_id,refresh_token:token.refresh_token})).status,400);
    const old=token;token=await rotated.json();const agent={token:token.access_token};
    assert.equal((await worker.fetch(new Request(env.O2_ORIGIN+'/mcp',{method:'POST',headers:{Authorization:'Bearer '+old.access_token,'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})}),env)).status,401);
    const rpc=async(method,params={})=>worker.fetch(new Request(env.O2_ORIGIN+'/mcp',{method:'POST',headers:{Authorization:'Bearer '+agent.token,'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}),env);
    const call=async args=>JSON.parse((await (await rpc('tools/call',{name:'wps',arguments:args})).json()).result.content[0].text);
    assert.deepEqual((await (await rpc('tools/list')).json()).result.tools.map(t=>t.name),['wps']);
    assert.equal((await call({command:'wps collab file read --resource x'})).error,'MODE_NOT_IMPLEMENTED');
    const cancelled=await call({command:'wps direct system status'});
    assert.equal((await call({command:'wps direct task cancel --task-id '+cancelled.task_id+' --force'})).status,'CANCELLED');
    assert.equal((await call({task_id:cancelled.task_id})).status,'CANCELLED');
    assert.equal((await call({cancel_task_id:cancelled.task_id})).status,'CANCELLED');
    assert.equal((await call({cancel_task_id:crypto.randomUUID()})).error,'TASK_NOT_FOUND');
    assert.equal((await (await agentReq('claim')).json()).output,null);
    const staleTask=await call({command:'wps direct system status'});
    await client.query("UPDATE cluster_o2_agent.tasks SET expires_at=now()-interval '1 second' WHERE id=$1",[staleTask.task_id]);
    assert.equal((await call({task_id:staleTask.task_id})).status,'EXPIRED');
    const orphan=await call({command:'wps direct system status'});
    await client.query("UPDATE cluster_o2_agent.tasks SET expires_at=now()-interval '1 second' WHERE id=$1",[orphan.task_id]);
    await worker.scheduled({},env);
    assert.equal((await call({task_id:orphan.task_id})).status,'EXPIRED');
    const lost=await call({command:'wps direct system status'});
    assert.equal((await (await agentReq('claim')).json()).output.id,lost.task_id);
    await client.query("UPDATE cluster_o2_agent.tasks SET expires_at=now()-interval '1 second' WHERE id=$1",[lost.task_id]);
    assert.equal((await call({task_id:lost.task_id})).status,'UNKNOWN_OUTCOME');
    assert.equal((await agentReq('complete',{id:lost.task_id,result:{status:'SUCCESS'}})).status,409);
    const queued=await call({command:'wps system status'});assert.equal(queued.status,'QUEUED');assert.equal(queued.wait_reason,'WAITING_FOR_BROWSER_CLAIM');assert.ok(queued.created_at);
    const busy=await call({command:'wps system status'});assert.equal(busy.error,'COMMAND_BUSY');assert.equal(busy.task_id,queued.task_id);
    assert.equal((await agentReq('claim',{},v2.cookie)).status,401);
    const claimed=(await (await agentReq('claim')).json()).output;assert.equal(claimed.id,queued.task_id);assert.equal(claimed.command,'wps system status');assert.ok(claimed.claimed_at);
    assert.equal((await call({cancel_task_id:claimed.id})).error,'TASK_ALREADY_CLAIMED');
    assert.equal((await (await agentReq('claim')).json()).output,null);
    assert.equal((await agentReq('validate',{id:claimed.id})).status,200);
    assert.equal((await agentReq('complete',{id:claimed.id,result:{status:'SUCCESS',result:{engine:'WPS'}}})).status,200);
    assert.equal((await call({task_id:claimed.id})).result.engine,'WPS');
    const device=crypto.randomUUID(),others=crypto.randomUUID();
    const listed=await agentReq('device.list',{device,channels:[channel]});assert.equal(listed.status,200);assert.equal((await listed.json()).output.length,1);
    assert.equal((await (await agentReq('device.list',{device:others,channels:[]})).json()).output.length,0);
    const creation=await call({command:'wps direct file create --resource root --path new.txt --data hello'});
    assert.equal(creation.status,'QUEUED');
    const createClaim=(await (await agentReq('device.claim',{device,channels:[channel]})).json()).output;
    assert.equal(createClaim.command,'wps direct file create --resource root --path new.txt --data hello');
    assert.equal((await call({task_id:createClaim.id})).wait_reason,'WAITING_FOR_BROWSER_RESULT');
    assert.equal((await agentReq('phase',{id:createClaim.id,phase:'WAITING_FOR_PERMISSION'})).status,200);
    assert.equal((await call({task_id:createClaim.id})).status,'WAITING_FOR_PERMISSION');
    assert.equal((await call({cancel_task_id:createClaim.id})).error,'TASK_ALREADY_CLAIMED');
    assert.equal((await call({command:'wps system status'})).error,'COMMAND_BUSY');
    assert.equal((await (await agentReq('claim')).json()).output,null);
    assert.equal((await agentReq('phase',{id:createClaim.id,phase:'RUNNING'})).status,200);
    assert.equal((await call({task_id:createClaim.id})).status,'RUNNING');
    assert.equal((await agentReq('device.revoke',{device,channels:[channel]})).status,409);
    assert.equal((await agentReq('account.reset',{device,channels:[channel]})).status,409);
    assert.equal((await call({cancel_task_id:createClaim.id})).error,'TASK_ALREADY_CLAIMED');
    assert.equal((await agentReq('complete',{id:createClaim.id,result:{status:'SUCCESS',result:{created:true}}})).status,200);
    const completed=await call({task_id:createClaim.id});assert.equal(completed.result.created,true);
    assert.ok(Date.parse(completed.timing.finished_at)>=Date.parse(createClaim.claimed_at));
    assert.equal((await agentReq('phase',{id:createClaim.id,phase:'RUNNING'})).status,409);
    assert.equal((await agentReq('account.reset',{device,channels:[channel]})).status,200);
    assert.equal((await (await agentReq('settings')).json()).output.session_minutes,60);assert.equal((await rpc('tools/list')).status,401);assert.equal((await tokenReq({grant_type:'refresh_token',client_id,refresh_token:token.refresh_token})).status,400);
    // System logs are read-only: the authenticated endpoint cannot delete or patch.
    for(const method of ['DELETE','PATCH']){
      const denied=await worker.fetch(new Request(origin+'/api/v1/log/system',{method,headers:{Cookie:v1.cookie,Origin:origin}}),env);
      assert.equal(denied.status,405);
    }
    assert.equal((await worker.fetch(post('/api/v1/log/system/delete',v1.cookie),env)).status,404);
    const logs=await worker.fetch(post('/api/v1/log/system',v1.cookie),env);
    assert.equal(logs.status,200);assert.equal((await logs.json()).output[0].actor_id,v1.profile.id);
    await client.query('RESET ROLE');
    await client.query("UPDATE cluster_o2_visitor.slots SET expires_at=now()-interval '1 second' WHERE visitor_id=1");
    await client.query('SET ROLE cluster_o2_google_worker');
    const v3=await guest();
    assert.equal(v3.profile.visitor_id,'1');assert.notEqual(v1.profile.id,v3.profile.id);
    assert.equal((await worker.fetch(post('/api/v1/auth/session',v1.cookie),env)).status,401);
    assert.equal((await worker.fetch(post('/api/v1/log/system',v1.cookie),env)).status,401);
    const records=(await (await worker.fetch(post('/api/v1/log/system',v3.cookie),env)).json()).output;
    assert(records.every(e=>e.actor_id===v3.profile.id));
    await assert.rejects(client.query('SELECT * FROM cluster_o2_log.occurrences'),{code:'42501'});
    await client.query('RESET ROLE');
    const [compressed]= (await client.query("SELECT count(*)::int AS n,count(distinct body_id)::int AS bodies FROM cluster_o2_log.occurrences")).rows;
    assert.equal(compressed.n,4);assert.equal(compressed.bodies,2);
    await client.query('SET ROLE cluster_o2_google_worker');
    // Device-only cookie is not a Session and cannot read logs.
    assert.equal((await worker.fetch(post('/api/v1/auth/session',v2.device),env)).status,401);
    assert.equal((await worker.fetch(post('/api/v1/log/system',v2.device),env)).status,401);
    assert.equal((await worker.fetch(post('/api/v1/auth/logout',v2.cookie),env)).status,200);
    assert.equal((await worker.fetch(post('/api/v1/auth/session',v2.session),env)).status,401);
    const again=await guest(v2.device);
    assert.deepEqual(again.profile,v2.profile);
    assert.notEqual(again.session,v2.session);
    assert.equal((await worker.fetch(post('/api/v1/log/system',v2.session),env)).status,401);
    // Expired old generation's device cannot recover another visitor's ID/history.
    const stale=await guest(v1.device);
    assert.notEqual(stale.profile.id,v1.profile.id);
    assert.notEqual(stale.profile.id,v3.profile.id);
    assert.notEqual(stale.profile.visitor_id,v3.profile.visitor_id);
    await client.query('RESET ROLE');
    // New OAuth audit uses compact storage, not the deliberately failing legacy table.
    await client.query('SET ROLE cluster_o2_google_worker');
    subject='compact-google';const compactFlow=await begin(worker);
    const compactCookie=session(await worker.fetch(get(compactFlow.path,compactFlow.flowCookie),env));
    const compactLogs=(await (await worker.fetch(post('/api/v1/log/system',compactCookie),env)).json()).output;
    assert(compactLogs.some(e=>e.event_type==='CHAIN_END'));
    // V13 quota migration: idempotent DDL and least-privilege atomic reservation.
    await client.query('RESET ROLE');
    const quotaSql=await readFile(new URL('../../db/008_chat_quota.sql',import.meta.url),'utf8');
    await client.query(quotaSql);await client.query(quotaSql);
    await client.query('SET ROLE cluster_o2_google_worker');
    const quotaActor=crypto.randomUUID(),requestId=crypto.randomUUID();
    assert.equal(await store.reserveChat(quotaActor,requestId,7000,10000),'OK');
    assert.equal(await store.reserveChat(quotaActor,requestId,7000,10000),'DUPLICATE');
    assert.equal(await store.reserveChat(quotaActor,crypto.randomUUID(),3001,10000),'QUOTA');
    assert.equal(Number(await store.chatUsage(quotaActor)),7000);
    await store.settleChat(quotaActor,requestId,1000);
    await store.settleChat(quotaActor,requestId,5);
    assert.equal(Number(await store.chatUsage(quotaActor)),1000);
    await assert.rejects(client.query('SELECT * FROM cluster_o2_chat.requests'));
    // V27 profile admission is durable, actor-scoped and immutable.
    await client.query('RESET ROLE');
    const profileSql=await readFile(new URL('../../db/009_ai_profile.sql',import.meta.url),'utf8');
    await client.query(profileSql);await client.query(profileSql);
    await client.query('SET ROLE cluster_o2_google_worker');
    const {profileSnapshot}=await import('../../modules/core/ai-profile.mjs');
    const task=crypto.randomUUID(),room=crypto.randomUUID(),request=crypto.randomUUID();
    const snapshot=profileSnapshot({taskId:task,actorId:quotaActor,roomId:room,modelId:'fixture',modelMode:'web',profileLevel:'L1'});
    const admission={actor:quotaActor,task,room,request,round:1,snapshot,prior:'empty',usedTools:0,bytes:100,reserved:100,quota:10000};
    assert.equal((await store.beginChatRound(admission)).decision,'OK');
    assert.equal((await store.beginChatRound({...admission,request:crypto.randomUUID()})).decision,'UNKNOWN_OUTCOME');
    assert.equal(await store.finishChatRound({actor:quotaActor,task,request,round:1,outcome:'READY',calls:1,next:'next',usage:{input_tokens:7},actual:9}),true);
    const next={...admission,round:2,request:crypto.randomUUID(),prior:'next',usedTools:1};
    assert.equal((await store.beginChatRound({...next,snapshot:{...snapshot,profileLevel:'INF'}})).decision,'AI_SNAPSHOT_MISMATCH');
    assert.equal((await store.beginChatRound({...next,prior:'forged'})).decision,'UNKNOWN_OUTCOME');
    assert.equal((await store.beginChatRound(next)).decision,'OK');
    assert.equal(await store.cancelChatTask(quotaActor,task,crypto.randomUUID()),false);
    assert.equal(await store.cancelChatTask(quotaActor,task,room),true);
    assert.equal(await store.finishChatRound({actor:quotaActor,task,request:next.request,round:2,outcome:'COMPLETE'}),false);
    await assert.rejects(client.query('SELECT * FROM cluster_o2_chat.ai_tasks'));
    // V29: role-isolated global query, compatible migration, bounded sparse scanning,
    // lossless dictionary encoding and exact receipt cursors.
    await client.query('RESET ROLE');
    const adminSql=await readFile(new URL('../../db/010_database_admin.sql',import.meta.url),'utf8');
    await client.query(adminSql);await client.query(adminSql);
    const directorySql=await readFile(new URL('../../db/026_admin_directory.sql',import.meta.url),'utf8');
    await client.query(directorySql);await client.query(directorySql);
    await client.query('SET ROLE cluster_o2_google_worker');
    const adminEnv={...env,DATABASE_PASSWORD:'fixture-only-admin-secret'};
    const adminCall=(op,body={},cookie='')=>worker.fetch(new Request(origin+'/api/v1/database/'+op,{method:'POST',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(body)}),adminEnv);
    assert.equal((await adminCall('logs',{},compactCookie)).status,401);
    const adminLogin=await adminCall('login',{password:adminEnv.DATABASE_PASSWORD});
    assert.equal(adminLogin.status,200,await adminLogin.clone().text());
    const adminCookie=adminLogin.headers.get('Set-Cookie').split(';')[0];
    await assert.rejects(()=>store.admin.directory('0'.repeat(64),null,10),{code:'28000'});
    assert.equal((await adminCall('session',{},adminCookie)).status,200);
    const readPage=async body=>{const r=await adminCall('logs',body,adminCookie);assert.equal(r.status,200,await r.clone().text());return (await r.json()).output;};
    const unpack=p=>p.items.map(i=>({...p.bodies[i.body],...i.extra}));
    const legacy=await readPage({filters:[{type:'USER ID',q:previous.id}],and:true});
    assert(unpack(legacy).some(e=>e.actor_id===previous.id));
    const visitor=await readPage({filters:[{type:'USER ID',q:v3.profile.id}],and:true});
    assert(unpack(visitor).some(e=>e.actor_id===v3.profile.id));
    const actors=[crypto.randomUUID(),crypto.randomUUID()],chain=crypto.randomUUID();
    const makeEvent=(i,message)=>({schema_version:1,project_id:'cluster-new-o2',plugin_id:'fixture',task_id:'fixture.admin',
      event_id:crypto.randomUUID(),timestamp_utc:'2026-12-20T00:00:00.123Z',actor_id:actors[i%2],event_type:'FIXTURE',category:'EC',severity:'INFO',status:'SUCCESS',message,attributes:{source:'fixture'},chain_run_id:chain});
    const rare=makeEvent(0,'admin sparse needle');
    await store.recordSystemEvent(rare);
    await store.recordSystemEvents(Array.from({length:1100},(_,i)=>makeEvent(i,'admin duplicate body')));
    const firstPage=await readPage({});assert.equal(firstPage.items.length,25);assert(firstPage.more);assert(firstPage.bodies.length<firstPage.items.length);
    const nextPage=await readPage({before:firstPage.next});assert.equal(nextPage.items.length,25);
    assert(!unpack(firstPage).some(e=>unpack(nextPage).some(n=>n.event_id===e.event_id)));
    const previousPage=await readPage({after:nextPage.head,previous:true});assert.deepEqual(unpack(previousPage).map(e=>e.event_id),unpack(firstPage).map(e=>e.event_id));
    const sparseFilter={filters:[{type:'ALL',q:'admin sparse needle'}],and:true};
    const sparse=await readPage(sparseFilter);assert.equal(sparse.items.length,0);assert(sparse.more);assert(sparse.next);
    const found=await readPage({...sparseFilter,before:sparse.next});assert.equal(unpack(found)[0].event_id,rare.event_id);
    const latest=makeEvent(0,'late arrival');await store.recordSystemEvent(latest);
    const refreshed=await readPage({after:firstPage.head});assert(unpack(refreshed).some(e=>e.event_id===latest.event_id));
    // A second DB transaction receives an event, then commits only after
    // another session has advanced the receipt cursor past it.
    const slow=new Client({connectionString:process.env.O2_TEST_PG_URL});
    const delayed=makeEvent(1,'committed behind the cursor');
    await slow.connect();
    try{
      await slow.query('SET ROLE cluster_o2_google_worker');
      await slow.query('BEGIN');
      const slowStore=makeStore({query:(sql,args)=>slow.query(sql,args).then(r=>r.rows)});
      await slowStore.recordSystemEvent(delayed);
      const newest=makeEvent(0,'committed first');await store.recordSystemEvent(newest);
      const baseline=await readPage({});
      assert.equal(unpack(baseline)[0].event_id,newest.event_id);
      assert(!unpack(baseline).some(e=>e.event_id===delayed.event_id));
      await slow.query('COMMIT');
      const oldDelta=await readPage({after:baseline.head});
      assert(!unpack(oldDelta).some(e=>e.event_id===delayed.event_id));
      const repaired=await readPage({reconcile:unpack(baseline).map(e=>e.event_id)});
      assert.deepEqual(unpack(repaired).map(e=>e.event_id),[delayed.event_id]);
      assert.deepEqual(repaired.order.slice(0,2),[newest.event_id,delayed.event_id]);
      const continuation=await readPage({before:repaired.next});
      assert(!unpack(continuation).some(e=>repaired.order.includes(e.event_id)));
    }finally{await slow.end();}
    const detail=await adminCall('chain',{chain},adminCookie);assert.equal(detail.status,200);assert.equal((await detail.json()).output.items.length,25);
    const summary=await adminCall('summary',{filters:[{type:'Plugin',q:'fixture'}],and:true,marks:[{type:'ALL',q:'duplicate'}]},adminCookie);
    assert.equal(summary.status,200,await summary.clone().text());assert((await summary.json()).output.total>=1102);
    const download=await adminCall('export',{filters:[{type:'Plugin',q:'fixture'}]},adminCookie);
    assert.equal(download.status,200);assert.equal((await download.json()).output.items.length,100);
    for(const table of ['cluster_o2_log.events','cluster_o2_log.occurrences','cluster_o2_log.bodies','cluster_o2_admin.sessions','cluster_o2_admin.records']){
      await assert.rejects(client.query('SELECT * FROM '+table),{code:'42501'});
      // UNION view is non-updatable (55000) even before privilege checks; confirm the ACL independently.
      assert.equal((await client.query("SELECT has_table_privilege(current_user,$1,'DELETE') AS allowed",[table])).rows[0].allowed,false);
      await assert.rejects(client.query('DELETE FROM '+table));
    }
    await client.query('RESET ROLE');
    const compressedAdmin=(await client.query("SELECT count(*)::int AS n,count(distinct body_id)::int AS bodies FROM cluster_o2_log.occurrences WHERE extra->>'chain_run_id'=$1",[chain])).rows[0];
    assert.equal(compressedAdmin.n,1104);assert.equal(compressedAdmin.bodies,5);
    await client.query('SET ROLE cluster_o2_google_worker');
    assert.equal((await adminCall('logout',{},adminCookie)).status,200);assert.equal((await adminCall('logs',{},adminCookie)).status,401);




  } finally {await client.end()}
});

test('Mermaid renderer is served by Worker with opaque sandbox and restrictive CSP',async()=>{
 const worker=makeWorker(()=>{throw Error('static asset must not access DB')});
 const response=await worker.fetch(get('/assets/chat/markdown-parser/diagram-frame.html'),env);
 assert.equal(response.status,200);
 const csp=response.headers.get('Content-Security-Policy');
 assert.match(csp,/sandbox allow-scripts(?:;|$)/);
 assert.doesNotMatch(csp,/allow-same-origin/);
 assert.match(csp,/connect-src 'none'/);
 assert.match(csp,/frame-ancestors 'self'/);
 for(const path of ['/assets/chat/markdown-parser/diagram-frame.js','/assets/mermaid/mermaid.min.js','/assets/collab/factor.mjs']){
  assert.equal((await worker.fetch(get(path),env)).status,200);
 }
 assert.equal((await worker.fetch(get('/assets/collab/ledger.mjs'),env)).status,404);
});
