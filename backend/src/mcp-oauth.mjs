import {systemEvent} from './log-contract.mjs';
import {consentCopy} from './mcp-consent-copy.mjs';
import {digest,sessionToken} from './google-oauth.mjs';
const scope='wps', encoder=new TextEncoder();
const random=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join('');
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const b64=x=>btoa(String.fromCharCode(...new Uint8Array(x))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const safe=x=>String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const json=(x,status=200)=>Response.json(x,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}});
const error=(code,status=400)=>json({error:code},status);
const key=env=>crypto.subtle.importKey('raw',encoder.encode('mcp-oauth-v5:'+env.O2_FLOW_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
async function signature(env,body){return b64(await crypto.subtle.sign('HMAC',await key(env),encoder.encode(body)));}
async function verify(env,body,mac){if(typeof mac!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(mac))return false;return crypto.subtle.verify('HMAC',await key(env),Uint8Array.from(atob(mac.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0)),encoder.encode(body));}
async function read(request,type){
 if(!request.headers.get('content-type')?.toLowerCase().startsWith(type))throw Error('invalid_request');
 const reader=request.body?.getReader();if(!reader)throw Error('invalid_request');const pieces=[];let size=0;
 while(true){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>16384){await reader.cancel();throw Error('invalid_request');}pieces.push(value);}
 const all=new Uint8Array(size);let at=0;for(const piece of pieces){all.set(piece,at);at+=piece.length;}
 const txt=new TextDecoder().decode(all);if(type==='application/json')return JSON.parse(txt);
 const params=new URLSearchParams(txt),obj=Object.create(null);for(const [k,v] of params){if(Object.hasOwn(obj,k))throw Error('invalid_request');obj[k]=v;}return obj;
}
// Explicit published client metadata endpoints only. Never fetch a caller-supplied
// arbitrary URL or follow redirects (SSRF defense). DCR remains the generic path.
const cimdIds=new Set(['https://claude.ai/oauth/mcp-oauth-client-metadata','https://claude.com/oauth/mcp-oauth-client-metadata','https://claude.ai/oauth/claude-code-client-metadata']);
async function internalClientId(id){
 if(uuid(id))return id;
 if(!cimdIds.has(id))return null;
 const hash=await digest('cluster-o2-cimd-v9:'+id);
 return hash.slice(0,8)+'-'+hash.slice(8,12)+'-5'+hash.slice(13,16)+'-a'+hash.slice(17,20)+'-'+hash.slice(20,32);
}
async function resolveClient(a,id,fetcher,loadMetadata){
 const internal=await internalClientId(id);if(!internal)return null;
 if(uuid(id)||!loadMetadata){const client=await a.client(internal);return client?{...client,id:internal}:null;}
 const r=await fetcher(id,{redirect:'manual',signal:AbortSignal.timeout(5000),headers:{Accept:'application/json'}});
 if(!r.ok||r.redirected||!/^application\/json(?:;|$)/i.test(r.headers.get('content-type')||''))return null;
 const doc=await read(r,'application/json');
 if(doc.client_id!==id||typeof doc.client_name!=='string'||!doc.client_name||!Array.isArray(doc.redirect_uris)||!doc.redirect_uris.length||doc.redirect_uris.length>8||!doc.redirect_uris.every(validRedirect)||doc.token_endpoint_auth_method!=='none'||(doc.response_types&&(!Array.isArray(doc.response_types)||!doc.response_types.includes('code')))||(doc.grant_types&&(!Array.isArray(doc.grant_types)||!doc.grant_types.includes('authorization_code'))))return null;
 // A public CIMD may declare other grants; this server only implements code+refresh.
 await a.registerMetadata(internal,doc.client_name.slice(0,120),doc.redirect_uris);
 return {id:internal,name:doc.client_name.slice(0,120),redirect_uris:doc.redirect_uris};
}
const oauthEvent=(stage,code)=>console.info(JSON.stringify({event:'MCP_OAUTH',stage,code,at:new Date().toISOString()}));
export function validRedirect(s){
 if(typeof s!=='string'||s.length>2048)return false;
 try{const u=new URL(s);return !u.hash&&!u.username&&!u.password&&(u.protocol==='https:'||(u.protocol==='http:'&&['127.0.0.1','[::1]','localhost'].includes(u.hostname)));}catch{return false;}
}
function redirect(uri,fields){const u=new URL(uri);for(const [k,v] of Object.entries(fields))if(v!==undefined&&v!==null)u.searchParams.set(k,v);return new Response(null,{status:303,headers:{Location:u.href,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});}
function html(content,locale,nonce='',redirectOrigin=''){return new Response('<!doctype html><html lang="'+locale.lang+'"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+locale.title+'</title><style>body{font:16px system-ui;max-width:420px;margin:48px auto;padding:16px;color-scheme:light dark}button,a{padding:10px}form{display:grid;gap:12px}p{overflow-wrap:anywhere}</style>'+content+'</html>',{headers:{'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'strict-origin','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-"+nonce+"'; form-action 'self' "+redirectOrigin+"; frame-ancestors 'none'; base-uri 'none'"}});}
export const oauthPaths=new Set(['/.well-known/oauth-protected-resource','/.well-known/oauth-protected-resource/mcp','/.well-known/oauth-authorization-server','/oauth/register','/oauth/authorize','/oauth/token']);
export function oauthChallenge(origin){return 'Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource/mcp", scope="wps"';}
export async function oauthRoute(request,env,db,{fetcher=fetch}={}){
 const u=new URL(request.url),origin=u.origin,resource=origin+'/mcp',path=u.pathname;
 if(request.method==='GET'&&path.startsWith('/.well-known/oauth-protected-resource'))return json({resource,authorization_servers:[origin],scopes_supported:[scope],bearer_methods_supported:['header']});
 if(request.method==='GET'&&path==='/.well-known/oauth-authorization-server')return json({issuer:origin,authorization_endpoint:origin+'/oauth/authorize',token_endpoint:origin+'/oauth/token',registration_endpoint:origin+'/oauth/register',response_types_supported:['code'],grant_types_supported:['authorization_code','refresh_token'],code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none'],client_id_metadata_document_supported:true,authorization_response_iss_parameter_supported:true,scopes_supported:[scope]});
 try{
  const a=db?.agent;if(!a)return error('temporarily_unavailable',503);
  if(path==='/oauth/register'&&request.method==='POST'){
   let p;try{p=await read(request,'application/json')}catch{return error('invalid_request');}
   if(!p||!Array.isArray(p.redirect_uris)||!p.redirect_uris.length||p.redirect_uris.length>8||!p.redirect_uris.every(validRedirect)||(p.token_endpoint_auth_method&&p.token_endpoint_auth_method!=='none')||(p.grant_types&&(!Array.isArray(p.grant_types)||!p.grant_types.every(x=>['authorization_code','refresh_token'].includes(x)))))return error('invalid_client_metadata');
   const id=crypto.randomUUID(),name=typeof p.client_name==='string'?p.client_name.slice(0,120):'MCP client';
   await a.register(id,name,p.redirect_uris);oauthEvent('registration','success');
   return json({client_id:id,client_name:name,redirect_uris:p.redirect_uris,token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code'],scope},201);
  }
  if(path==='/oauth/authorize'&&['GET','POST'].includes(request.method)){
   const raw=sessionToken(request),owner=raw&&await digest(raw),account=owner&&await db.session(owner);
   const locale=consentCopy(request.headers.get('Accept-Language'));
   if(!account)return html('<h1>'+locale.signInTitle+'</h1><p>'+locale.signInHint+'</p><a target="_blank" rel="noopener" href="/signin">'+locale.signIn+'</a>',locale);
   let p;
   if(request.method==='GET'){
    if([...u.searchParams.keys()].some(k=>u.searchParams.getAll(k).length!==1))return error('invalid_request');
    p=Object.fromEntries(u.searchParams);
   }else{
    if(request.headers.get('Origin')!==origin)return error('access_denied',403);
    const form=await read(request,'application/x-www-form-urlencoded');
    const signed=form.payload,mac=form.signature;
    if(!signed||!mac||!await verify(env,signed,mac))return error('invalid_request');
    p=JSON.parse(signed);if(p.owner!==owner||p.expires<Date.now()||!uuid(form.channel)||(form.device!==undefined&&!uuid(form.device)))return error('invalid_request');
    p.channel=form.channel;p.device=form.device||null;p.decision=form.decision;
   }
   const client=await resolveClient(a,p.client_id,fetcher,request.method==='GET');
   if(!client||!client.redirect_uris.includes(p.redirect_uri)||!validRedirect(p.redirect_uri)){oauthEvent('authorize','invalid_client_or_redirect');return error('invalid_client');}
   if(p.response_type!=='code'||p.code_challenge_method!=='S256'||!/^[A-Za-z0-9_-]{43}$/.test(p.code_challenge||'')||(p.scope&&p.scope!==scope)||(p.resource&&p.resource!==resource))return error('invalid_request');
   if(request.method==='GET'){
    const payload=JSON.stringify({...p,owner,expires:Date.now()+600000}),sig=await signature(env,payload),nonce=random();
    const storageKey='cluster-o2:oauth-channel:'+JSON.stringify([account.kind||'google',account.id]);
    const clientKey=storageKey+':client:'+client.id;
    return html('<h1>'+locale.authorizeTitle+'</h1><p>'+locale.application+': '+safe(client.name)+'</p><p>'+locale.redirect+': '+safe(p.redirect_uri)+'</p><p>'+locale.permissionHint+'</p><form method="post" action="/oauth/authorize"><input type="hidden" name="payload" value="'+safe(payload)+'"><input type="hidden" name="signature" value="'+sig+'"><input id="channel" type="hidden" name="channel"><input id="device" type="hidden" name="device"><button name="decision" value="allow" id="allow" disabled>'+locale.allow+'</button><button name="decision" value="deny">'+locale.deny+'</button></form><script nonce="'+nonce+'">const k='+JSON.stringify(storageKey).replace(/</g,'\\u003c')+';const ck='+JSON.stringify(clientKey).replace(/</g,'\\u003c')+';let c=localStorage.getItem(ck);if(!c){const count=Object.keys(localStorage).filter(x=>x.startsWith(k+":client:")).length;if(count>=16)throw Error("CHANNEL_LIMIT");c=crypto.randomUUID();localStorage.setItem(ck,c)}if(!localStorage.getItem(k))localStorage.setItem(k,crypto.randomUUID());document.getElementById("channel").value=c;document.getElementById("device").value=localStorage.getItem(k);document.getElementById("allow").disabled=false;</script>',locale,nonce,new URL(p.redirect_uri).origin);
   }
   if(p.decision!=='allow'){await systemEvent(db,account.id,'MCP_OAUTH_DENIED','DENIED',{source:'backend/src/mcp-oauth.mjs'});return redirect(p.redirect_uri,{error:'access_denied',state:p.state,iss:origin});}
   const code='o2c_'+random();await a.authorize(await digest(code),client.id,p.redirect_uri,p.code_challenge,owner,account.id,p.channel,p.device);
   await systemEvent(db,account.id,'MCP_OAUTH_AUTHORIZED','SUCCESS',{source:'backend/src/mcp-oauth.mjs'});return redirect(p.redirect_uri,{code,state:p.state,iss:origin});
  }
  if(path==='/oauth/token'&&request.method==='POST'){
   let p;try{p=await read(request,'application/x-www-form-urlencoded')}catch{return error('invalid_request');}
   const internal=await internalClientId(p.client_id);
   if(!internal||(p.resource&&p.resource!==resource))return error('invalid_grant');
   const access='o2o_'+random(),refresh='o2r_'+random(),accessHash=await digest(access),refreshHash=await digest(refresh);
   let row;
   if(p.grant_type==='authorization_code'){
    if(!/^o2c_[0-9a-f]{64}$/.test(p.code||'')||!validRedirect(p.redirect_uri)||!/^[A-Za-z0-9._~-]{43,128}$/.test(p.code_verifier||''))return error('invalid_grant');
    const challenge=b64(await crypto.subtle.digest('SHA-256',encoder.encode(p.code_verifier)));
    row=await a.exchange(await digest(p.code),internal,p.redirect_uri,challenge,crypto.randomUUID(),accessHash,refreshHash);
   }else if(p.grant_type==='refresh_token'){
    if(!/^o2r_[0-9a-f]{64}$/.test(p.refresh_token||''))return error('invalid_grant');
    row=await a.refresh(await digest(p.refresh_token),internal,accessHash,refreshHash);
   }else return error('unsupported_grant_type');
   oauthEvent(p.grant_type,row?'success':'invalid_grant');
   if(row&&db.recordSystemEvent){try{const session=await a.agent(accessHash);await systemEvent(db,session?.actor_id,p.grant_type==='refresh_token'?'MCP_TOKEN_REFRESHED':'MCP_TOKEN_ISSUED','SUCCESS',{source:'backend/src/mcp-oauth.mjs',category:'HTTP',route:'/oauth/token',method:'POST',httpStatus:200});}catch{console.error(JSON.stringify({event:'SYSTEM_AUDIT_WRITE_FAILED',operation:'MCP_TOKEN_LIFECYCLE'}));}}
   return row?json({access_token:access,refresh_token:refresh,token_type:'Bearer',expires_in:row.seconds,scope}):error('invalid_grant');
  }
  return error('invalid_request',405);
 }catch{oauthEvent(path,'temporarily_unavailable');return error('temporarily_unavailable',503);}
}
