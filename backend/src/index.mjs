import {configured, storeFor} from './v13-store.mjs';
import {handleV13, parseSession} from './v13-auth.mjs';

const AUTH = new Set(['login','register','session','logout'].map(x=>'/api/v1/auth/'+x));
const HTML = new Map([['/','/signin.html'],['/signin','/signin.html'],['/cloud/workspace','/workspace.html']]);
const STATIC = new Set(['/assets/portal.js','/assets/cloud-workspace.js']);
const headers = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
  'X-Frame-Options':'DENY','Permissions-Policy':'camera=(), microphone=(), geolocation=()'};
const json = (body,status=200) => Response.json(body,{status,headers});

export function makeWorker(createStore = storeFor) {
  return {
    async fetch(request,env) {
      const url = new URL(request.url);
      const cloud = configured(env) && !!env.ASSETS && url.origin === env.O2_ORIGIN;
      const ready = async db => { try { return !!db && await db.ready(); } catch { return false; } };
      const openDb = () => { try { return cloud ? createStore(env) : null; } catch { return null; } };
      const missing = () => json({status:'ERROR',error:{code:'ROUTE_NOT_FOUND'}},404);
      if (url.pathname === '/health' && request.method === 'GET') {
        const available = await ready(openDb());
        return json({status:'OK',service:'cluster-new-o2-api',cloud_auth:available,database_verified:available,
          local_gateway_exposed:false});
      }
      if (!cloud) return missing();
      if (AUTH.has(url.pathname)) {
        const db = openDb();
        if (request.method === 'POST' && request.headers.get('Origin') === url.origin && !await ready(db)) {
          return json({status:'ERROR',error:{code:'AUTH_UNAVAILABLE'}},503);
        }
        return handleV13(request,env,db);
      }
      if (request.method !== 'GET') return missing();
      if (STATIC.has(url.pathname)) return env.ASSETS.fetch(request);
      if (!HTML.has(url.pathname)) return missing();
      if (url.pathname === '/cloud/workspace' && !parseSession(request.headers.get('Cookie'))) {
        return new Response(null,{status:303,headers:{...headers,Location:'/signin'}});
      }
      const asset = await env.ASSETS.fetch(new Request(new URL(HTML.get(url.pathname),url)));
      return new Response(asset.body,{status:asset.status,headers:{...headers,'Content-Type':'text/html; charset=utf-8',
        'Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"}});
    }
  };
}
export default makeWorker();
