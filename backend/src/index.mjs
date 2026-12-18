import {configured,storeFor} from './google-store.mjs';
import {beginGoogle,finishGoogle,sessionToken,digest,cookie,SESSION} from './google-oauth.mjs';

const SESSION_ACTIONS = new Set(['/api/v1/auth/session','/api/v1/auth/logout']);
const HTML = new Map([['/','/signin.html'],['/signin','/signin.html'],['/cloud/workspace','/workspace.html']]);
const STATIC = new Set(['/assets/portal.js','/assets/cloud-workspace.js']);
const headers = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
  'X-Frame-Options':'DENY','Permissions-Policy':'camera=(), microphone=(), geolocation=()'};
const json = (body,status=200,more={}) => Response.json(body,{status,headers:{...headers,...more}});
const error = (status,code,more) => json({status:'ERROR',error:{code}},status,more);
const ok = (output,more) => json({status:'OK',output},200,more);
const unavailable = () => error(503,'AUTH_UNAVAILABLE');
const missing = () => error(404,'ROUTE_NOT_FOUND');

async function sessionAction(request,url,db) {
  if (request.method !== 'POST') return error(405,'METHOD_NOT_ALLOWED');
  if (request.headers.get('Origin') !== url.origin) return error(403,'ACCESS_DENIED');
  const token = sessionToken(request);
  const clear = {'Set-Cookie':cookie(SESSION,'',0)};
  if (!token) return url.pathname.endsWith('/logout') ? ok({revoked:true},clear) : error(401,'AUTH_REQUIRED');
  try {
    const hashed = await digest(token);
    if (url.pathname.endsWith('/logout')) {
      await db.logout(hashed);
      return ok({revoked:true},clear);
    }
    const account = await db.session(hashed);
    return account ? ok({id:account.id,name:account.name}) : error(401,'AUTH_REQUIRED',clear);
  } catch { return unavailable(); }
}

export function makeWorker(createStore = storeFor, exchange) {
  const ready = async db => {try{return !!db && await db.ready()}catch{return false}};
  return {
    async fetch(request,env) {
      const url = new URL(request.url);
      const path = url.pathname;
      const cloud = configured(env) && !!env.ASSETS && url.origin === env.O2_ORIGIN;
      const openDb = () => {try{return cloud ? createStore(env) : null}catch{return null}};
      if (path === '/health' && request.method === 'GET') {
        const available = await ready(openDb());
        return json({status:'OK',service:'cluster-new-o2-api',cloud_auth:available,database_verified:available,
          local_gateway_exposed:false});
      }
      if (!cloud) return missing();
      if (SESSION_ACTIONS.has(path)) return sessionAction(request,url,openDb());
      if (request.method !== 'GET') return missing();
      if (path === '/auth/google/start' || path === '/auth/google/callback') {
        const db = openDb();
        if (!await ready(db)) return unavailable();
        return path.endsWith('/start') ? beginGoogle(env) : finishGoogle(request,env,db,exchange);
      }
      if (STATIC.has(path)) return env.ASSETS.fetch(request);
      if (!HTML.has(path)) return missing();
      if (path === '/cloud/workspace' && !sessionToken(request)) {
        return new Response(null,{status:303,headers:{...headers,Location:'/signin'}});
      }
      const asset = await env.ASSETS.fetch(new Request(new URL(HTML.get(path),url)));
      return new Response(asset.body,{status:asset.status,headers:{...headers,'Content-Type':'text/html; charset=utf-8',
        'Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}});
    }
  };
}
export default makeWorker();
