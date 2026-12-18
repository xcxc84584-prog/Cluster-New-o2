const encoder = new TextEncoder();
const COOKIE = '__Host-cluster-o2';
const MAX_AGE = 30 * 24 * 60 * 60;
const h = bytes => Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2,'0')).join('');
const digest = async value => h(await crypto.subtle.digest('SHA-256', encoder.encode(value)));

const cookie = (token,age) => `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${age}`;

export function parseSession(header) {
  const rows = (header || '').split(';').map(s => s.trim()).filter(s => s.startsWith(COOKIE+'='));
  const value = rows.length === 1 ? rows[0].slice(COOKIE.length+1) : null;
  return /^[0-9a-f]{64}$/.test(value || '') ? value : null;
}

function reply(code, data, extra = {}) {
  return Response.json(data,{status:code,headers:{
    'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
    'X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",
    ...extra
  }});
}
const error = (status,code,extra) => reply(status,{status:'ERROR', error:{code}},extra);
const ok = (output,extra) => reply(200,{status:'OK',output},extra);

async function boundedJSON(request) {
  if (request.headers.get('Content-Type')?.split(';',1)[0].toLowerCase() !== 'application/json' || !request.body) {
    throw Error('expected JSON');
  }
  const reader = request.body.getReader(), decoder = new TextDecoder('utf-8',{fatal:true});
  let bytes = 0, body = '';
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 2048) throw Error('body limit');
      body += decoder.decode(value,{stream:true});
    }
    const data = JSON.parse(body + decoder.decode());
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('expected object');
    return data;
  } catch (e) {
    await reader.cancel().catch(() => {});
    throw e;
  }
}

export async function handleV13(request, env, store) {
  const url = new URL(request.url);
  const action = url.pathname.split('/').at(-1);
  if (request.method !== 'POST') return error(405,'METHOD_NOT_ALLOWED');
  if (url.origin !== env.O2_ORIGIN || request.headers.get('Origin') !== url.origin) {
    return error(403,'ACCESS_DENIED');
  }
  if (!['login','register','session','logout'].includes(action)) return error(404,'ROUTE_NOT_FOUND');
  let data;
  try { data = await boundedJSON(request); } catch { return error(400,'INVALID_ARGUMENT'); }
  const raw = parseSession(request.headers.get('Cookie'));
  const previous = raw ? await digest(raw) : null;
  const clear = {'Set-Cookie':cookie('',0)};
  try {
    if (action === 'session') {
      if (!previous) return error(401,'AUTH_REQUIRED');
      const user = await store.session(previous);
      return user ? ok({id:user.id,name:user.login,kind:'cloud'}) : error(401,'AUTH_REQUIRED',clear);
    }
    if (action === 'logout') {
      if (previous) await store.logout(previous);
      return ok({revoked:true},clear);
    }
    if (action === 'register' && env.O2_REGISTER !== '1') return error(403,'REGISTRATION_CLOSED');
    const account = typeof data.account === 'string' ? data.account.trim().toLowerCase() : '';
    const bytes = typeof data.password === 'string' ? encoder.encode(data.password) : new Uint8Array();
    if (!/^[a-z0-9][a-z0-9_.-]{2,31}$/.test(account) || bytes.length < 1 || bytes.length > 256) {
      return error(400,'INVALID_ARGUMENT');
    }
    if (action === 'register' && (bytes.length < 12 || data.password !== data.confirmation)) {
      return error(400, data.password !== data.confirmation ? 'PASSWORD_MISMATCH' : 'PASSWORD_TOO_SHORT');
    }
    // Cloudflare's ingress sets this header. No client-provided fallback.
    const ip = request.headers.get('CF-Connecting-IP');
    if (!ip || ip.length > 64 || !/^[0-9a-f:.]+$/i.test(ip)) return error(503,'AUTH_UNAVAILABLE');
    const key = await crypto.subtle.importKey('raw',encoder.encode(env.O2_PEPPER),
      {name:'HMAC',hash:'SHA-256'},false,['sign']);
    const mac = async text => h(await crypto.subtle.sign('HMAC',key,encoder.encode(text)));
    const network = await mac(`rate:\0${action}\0network\0${ip}`);
    const name = await mac(`rate:\0${action}\0account\0${account}`);
    if (!await store.limit(network,name,action)) return error(429,'LOGIN_RATE_LIMIT',{'Retry-After':'300'});
    // The boundary sends a fixed 64-byte, keyed prehash to PostgreSQL, not a raw password.
    const prehash = await mac(`password:\0${data.password}`);
    const next = h(crypto.getRandomValues(new Uint8Array(32)));
    const nextDigest = await digest(next);
    let id;
    if (action === 'register') {
      id = crypto.randomUUID();
      if (!await store.registerAndRotate(id,account,prehash,nextDigest,previous)) {
        return error(409,'ACCOUNT_UNAVAILABLE');
      }
    } else {
      id = await store.verify(account,prehash);
      if (!id) return error(401,'INVALID_CREDENTIALS');
      await store.rotate(nextDigest,id,previous);
    }
    return ok({id,name:account,kind:'cloud'},{'Set-Cookie':cookie(next,MAX_AGE)});
  } catch {
    // Never emit provider exceptions, details, credentials, or file auth claims.
    return error(503,'AUTH_UNAVAILABLE');
  }
}
