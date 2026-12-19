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
export function validRedirect(s){
 if(typeof s!=='string'||s.length>2048)return false;
 try{const u=new URL(s);return !u.hash&&!u.username&&!u.password&&(u.protocol==='https:'||(u.protocol==='http:'&&['127.0.0.1','[::1]','localhost'].includes(u.hostname)));}catch{return false;}
}
function redirect(uri,fields){const u=new URL(uri);for(const [k,v] of Object.entries(fields))if(v!==undefined&&v!==null)u.searchParams.set(k,v);return new Response(null,{status:303,headers:{Location:u.href,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});}
const consentWords={
 title:['Cluster MCP 授權','Cluster MCP authorization','Autorisation Cluster MCP','Cluster MCP 認証','Autorización de Cluster MCP','Cluster MCP अनुमति'],
 signinTitle:['請先登入','Sign in first','Connectez-vous d’abord','先にログインしてください','Inicia sesión primero','पहले साइन इन करें'],
 signinHelp:['在新分頁登入 Cluster，返回此頁並重新整理以授權 MCP 連線。','Sign in to Cluster in a new tab, then return here and reload to authorize the MCP connection.','Connectez-vous à Cluster dans un nouvel onglet, revenez ici et actualisez pour autoriser MCP.','新しいタブで Cluster にログインし、このページに戻って更新してください。','Inicia sesión en Cluster en otra pestaña, vuelve aquí y recarga para autorizar MCP.','नए टैब में Cluster पर साइन इन करें, यहाँ लौटें और MCP अनुमति के लिए रीफ़्रेश करें।'],
 signin:['登入','Sign in','Se connecter','ログイン','Iniciar sesión','साइन इन करें'],
 authorizeTitle:['授權 Cluster WPS','Authorize Cluster WPS','Autoriser Cluster WPS','Cluster WPS を承認','Autorizar Cluster WPS','Cluster WPS को अनुमति दें'],
 app:['應用程式','Application','Application','アプリ','Aplicación','ऐप'],
 redirect:['重新導向','Redirect','Redirection','リダイレクト','Redirección','रीडायरेक्ट'],
 help:['允許此客戶端在此瀏覽器請求 WPS 命令。既有命令與 RWXD 權限驗證仍有效。若已有 Agent Session，請先在 WPS 設定撤銷，再授權新客戶端。','Allow this client to request WPS commands in this browser. Existing command and RWXD permission checks still apply. If a previous Agent Session exists, revoke it in WPS settings before authorizing a new client.','Autorisez ce client à demander des commandes WPS dans ce navigateur. Les contrôles de commandes et RWXD restent actifs. Révoquez toute session Agent précédente dans les réglages WPS avant une nouvelle autorisation.','このクライアントによる WPS コマンド要求を許可します。既存のコマンドと RWXD 権限検査は有効です。新規承認前に既存の Agent セッションを WPS 設定で取り消してください。','Permite que este cliente solicite comandos WPS en este navegador. Las comprobaciones de comandos y permisos RWXD siguen activas. Revoca cualquier sesión Agent previa en los ajustes WPS antes de autorizar otra.','इस क्लाइंट को इस ब्राउज़र में WPS कमांड अनुरोध करने दें। मौजूदा कमांड और RWXD अनुमति जाँच लागू रहेंगी। नए क्लाइंट को अनुमति देने से पहले WPS सेटिंग्स में पिछला Agent सत्र रद्द करें।'],
 allow:['授權','Authorize','Autoriser','承認','Autorizar','अनुमति दें'],
 deny:['拒絕','Deny','Refuser','拒否','Denegar','अस्वीकार']
};
function html(content,nonce=random(),redirectOrigin=''){
 const dictionary=JSON.stringify(consentWords).replace(/</g,'\\u003c');
 return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Cluster MCP authorization</title><style>
 :root{--bg:#14151b;--panel:#1e2029;--fg:#eeedf5;--button:#303344;--button-fg:#eeedf5;--control-border:#85889c;--selected:#494e67;--selected-fg:#fff}
 *{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 system-ui,sans-serif;padding:24px 16px}
 main{max-width:500px;margin:clamp(0px,7vh,64px) auto;background:var(--panel);border:1px solid var(--control-border);border-radius:16px;padding:clamp(16px,4vw,30px)}
 h1{font-size:1.45rem;line-height:1.35;overflow-wrap:anywhere}p{overflow-wrap:anywhere}button,a{font:inherit;display:inline-flex;align-items:center;justify-content:center;text-align:center;min-height:44px;padding:10px;border-radius:8px;border:1px solid var(--control-border);background:var(--button);color:var(--button-fg);overflow-wrap:anywhere;text-decoration:none}
 form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}button:first-of-type{background:var(--selected);color:var(--selected-fg)}button:disabled{opacity:.65;cursor:not-allowed}button:focus-visible,a:focus-visible{outline:2px solid var(--control-border);outline-offset:3px}
 </style><main>${content}</main><script nonce="${nonce}" src="/assets/theme.js"></script><script nonce="${nonce}">(()=>{const words=${dictionary},langs=['zh-TW','en','fr','ja','es','hi'];let index=langs.findIndex(l=>l.split('-')[0]===navigator.language.split('-')[0]);try{const saved=localStorage.getItem('cluster-o2-lang');if(/^[0-5]$/.test(saved||''))index=Number(saved);const palette=localStorage.getItem('cluster-o2-palette');if(/^#[0-9a-f]{6}$/i.test(palette||''))globalThis.ClusterPalette?.apply(palette)}catch{}if(index<0)index=1;document.documentElement.lang=langs[index];document.title=words.title[index];document.querySelectorAll('[data-i18n]').forEach(e=>e.textContent=words[e.dataset.i18n][index]);})();</script></html>`,{headers:{'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'strict-origin','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-"+nonce+"'; form-action 'self' "+redirectOrigin+"; frame-ancestors 'none'; base-uri 'none'"}});
}
export const oauthPaths=new Set(['/.well-known/oauth-protected-resource','/.well-known/oauth-protected-resource/mcp','/.well-known/oauth-authorization-server','/oauth/register','/oauth/authorize','/oauth/token']);
export function oauthChallenge(origin){return 'Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource/mcp", scope="wps"';}
export async function oauthRoute(request,env,db){
 const u=new URL(request.url),origin=u.origin,resource=origin+'/mcp',path=u.pathname;
 if(request.method==='GET'&&path.startsWith('/.well-known/oauth-protected-resource'))return json({resource,authorization_servers:[origin],scopes_supported:[scope],bearer_methods_supported:['header']});
 if(request.method==='GET'&&path==='/.well-known/oauth-authorization-server')return json({issuer:origin,authorization_endpoint:origin+'/oauth/authorize',token_endpoint:origin+'/oauth/token',registration_endpoint:origin+'/oauth/register',response_types_supported:['code'],grant_types_supported:['authorization_code','refresh_token'],code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none'],scopes_supported:[scope]});
 try{
  const a=db?.agent;if(!a)return error('temporarily_unavailable',503);
  if(path==='/oauth/register'&&request.method==='POST'){
   const p=await read(request,'application/json');
   if(!p||!Array.isArray(p.redirect_uris)||!p.redirect_uris.length||p.redirect_uris.length>8||!p.redirect_uris.every(validRedirect)||(p.token_endpoint_auth_method&&p.token_endpoint_auth_method!=='none')||(p.grant_types&&(!Array.isArray(p.grant_types)||!p.grant_types.every(x=>['authorization_code','refresh_token'].includes(x)))))return error('invalid_client_metadata');
   const id=crypto.randomUUID(),name=typeof p.client_name==='string'?p.client_name.slice(0,120):'MCP client';
   await a.register(id,name,p.redirect_uris);
   return json({client_id:id,client_name:name,redirect_uris:p.redirect_uris,token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code'],scope},201);
  }
  if(path==='/oauth/authorize'&&['GET','POST'].includes(request.method)){
   const raw=sessionToken(request),owner=raw&&await digest(raw),account=owner&&await db.session(owner);
   if(!account)return html('<h1 data-i18n="signinTitle">Sign in first</h1><p data-i18n="signinHelp">Sign in to Cluster in a new tab, then return here and reload to authorize the MCP connection.</p><a target="_blank" rel="noopener" href="/signin" data-i18n="signin">Sign in</a>');
   let p;
   if(request.method==='GET'){
    if([...u.searchParams.keys()].some(k=>u.searchParams.getAll(k).length!==1))return error('invalid_request');
    p=Object.fromEntries(u.searchParams);
   }else{
    if(request.headers.get('Origin')!==origin)return error('access_denied',403);
    const form=await read(request,'application/x-www-form-urlencoded');
    const signed=form.payload,mac=form.signature;
    if(!signed||!mac||!await verify(env,signed,mac))return error('invalid_request');
    p=JSON.parse(signed);if(p.owner!==owner||p.expires<Date.now()||!uuid(form.channel))return error('invalid_request');
    p.channel=form.channel;p.decision=form.decision;
   }
   const client=uuid(p.client_id)&&await a.client(p.client_id);
   if(!client||!client.redirect_uris.includes(p.redirect_uri)||!validRedirect(p.redirect_uri))return error('invalid_client');
   if(p.response_type!=='code'||p.code_challenge_method!=='S256'||!/^[A-Za-z0-9_-]{43}$/.test(p.code_challenge||'')||(p.scope&&p.scope!==scope)||(p.resource&&p.resource!==resource))return error('invalid_request');
   if(request.method==='GET'){
    const payload=JSON.stringify({...p,owner,expires:Date.now()+600000}),sig=await signature(env,payload),nonce=random();
    const storageKey='cluster-o2:oauth-channel:'+JSON.stringify([account.kind||'google',account.id]);
    return html('<h1 data-i18n="authorizeTitle">Authorize Cluster WPS</h1><p><span data-i18n="app">Application</span>: '+safe(client.name)+'</p><p><span data-i18n="redirect">Redirect</span>: '+safe(p.redirect_uri)+'</p><p data-i18n="help">Allow this client to request WPS commands in this browser. Existing command and RWXD permission checks still apply. If a previous Agent Session exists, revoke it in WPS settings before authorizing a new client.</p><form method="post" action="/oauth/authorize"><input type="hidden" name="payload" value="'+safe(payload)+'"><input type="hidden" name="signature" value="'+sig+'"><input id="channel" type="hidden" name="channel"><button name="decision" value="allow" id="allow" data-i18n="allow" disabled>Authorize</button><button name="decision" value="deny" data-i18n="deny">Deny</button></form><script nonce="'+nonce+'">const k='+JSON.stringify(storageKey).replace(/</g,'\\u003c')+';let c=localStorage.getItem(k);if(!c){c=crypto.randomUUID();localStorage.setItem(k,c)}document.getElementById("channel").value=c;document.getElementById("allow").disabled=false;</script>',nonce,new URL(p.redirect_uri).origin);
   }
   if(p.decision!=='allow')return redirect(p.redirect_uri,{error:'access_denied',state:p.state,iss:origin});
   const code='o2c_'+random();await a.authorize(await digest(code),p.client_id,p.redirect_uri,p.code_challenge,owner,account.id,p.channel);
   return redirect(p.redirect_uri,{code,state:p.state,iss:origin});
  }
  if(path==='/oauth/token'&&request.method==='POST'){
   const p=await read(request,'application/x-www-form-urlencoded');
   if(!uuid(p.client_id)||(p.resource&&p.resource!==resource))return error('invalid_grant');
   const access='o2o_'+random(),refresh='o2r_'+random(),accessHash=await digest(access),refreshHash=await digest(refresh);
   let row;
   if(p.grant_type==='authorization_code'){
    if(!/^o2c_[0-9a-f]{64}$/.test(p.code||'')||!validRedirect(p.redirect_uri)||!/^[A-Za-z0-9._~-]{43,128}$/.test(p.code_verifier||''))return error('invalid_grant');
    const challenge=b64(await crypto.subtle.digest('SHA-256',encoder.encode(p.code_verifier)));
    row=await a.exchange(await digest(p.code),p.client_id,p.redirect_uri,challenge,crypto.randomUUID(),accessHash,refreshHash);
   }else if(p.grant_type==='refresh_token'){
    if(!/^o2r_[0-9a-f]{64}$/.test(p.refresh_token||''))return error('invalid_grant');
    row=await a.refresh(await digest(p.refresh_token),p.client_id,accessHash,refreshHash);
   }else return error('unsupported_grant_type');
   return row?json({access_token:access,refresh_token:refresh,token_type:'Bearer',expires_in:row.seconds,scope}):error('invalid_grant');
  }
  return error('invalid_request',405);
 }catch{return error('temporarily_unavailable',503);}
}
