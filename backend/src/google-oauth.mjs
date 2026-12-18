import {createRemoteJWKSet,jwtVerify} from 'jose';
import {authEvents} from './log-contract.mjs';

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const KEYS = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'),{timeoutDuration:6000});
const ISSUER = ['https://accounts.google.com','accounts.google.com'];
const CALLBACK = '/auth/google/callback';
const FLOW = '__Host-o2-google-flow';
export const SESSION = '__Host-cluster-o2';
const FLOW_LIFE = 600;
const SESSION_LIFE = 30 * 24 * 60 * 60;
const utf8 = new TextEncoder();
const text = new TextDecoder();
const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/g,'');
const from64 = string => Uint8Array.from(atob(string.replace(/-/g,'+').replace(/_/g,'/')), c=>c.charCodeAt(0));
const random = () => b64(crypto.getRandomValues(new Uint8Array(32)));
const sha = value => crypto.subtle.digest('SHA-256',utf8.encode(value));
export const digest = async value => Array.from(new Uint8Array(await sha(value)), x=>x.toString(16).padStart(2,'0')).join('');
const validRandom = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

export function getCookie(request,key) {
  const rows = (request.headers.get('Cookie') || '').split(';').map(x=>x.trim()).filter(x=>x.startsWith(key+'='));
  return rows.length===1 ? rows[0].slice(key.length+1) : null;
}
export const sessionToken = request => {
  const token = getCookie(request,SESSION);
  return validRandom(token) ? token : null;
};
// Lax permits the top-level Google OAuth redirect. State-changing API methods
// separately require a same-origin POST; no credentialed cross-origin API.
export const cookie = (key,value,age) => `${key}=${value}; Path=/; Max-Age=${age}; Secure; HttpOnly; SameSite=Lax`;
const signKey = value => crypto.subtle.importKey('raw',utf8.encode(value),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
async function seal(flow, key) {
  const body = b64(utf8.encode(JSON.stringify(flow)));
  const mac = await crypto.subtle.sign('HMAC',await signKey(key),utf8.encode(body));
  return body+'.'+b64(mac);
}
async function unseal(encoded, key) {
  if (typeof encoded !== 'string' || !/^[\w-]{1,768}\.[\w-]{43}$/.test(encoded)) return null;
  const [body,mac] = encoded.split('.');
  if (!await crypto.subtle.verify('HMAC',await signKey(key),from64(mac),utf8.encode(body))) return null;
  const state = JSON.parse(text.decode(from64(body)));
  if (!Number.isSafeInteger(state.expires) || !Number.isSafeInteger(state.started) ||
      state.expires !== state.started + FLOW_LIFE*1000 || state.expires < Date.now() ||
      state.started > Date.now()+30000 || typeof state.run !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(state.run) ||
      ![state.state,state.nonce,state.verifier].every(validRandom)) return null;
  return state;
}
const redirect = (location,cookies=[]) => {
  const headers = new Headers({Location:location,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
  for (const c of cookies) headers.append('Set-Cookie',c);
  return new Response(null,{status:303,headers});
};

export async function beginGoogle(env) {
  const started=Date.now();
  const flow={run:crypto.randomUUID(),started,state:random(),nonce:random(),verifier:random(),expires:started+FLOW_LIFE*1000};
  const url = new URL(AUTH);
  url.search = new URLSearchParams({
    client_id:env.O2_GOOGLE_CLIENT_ID,redirect_uri:env.O2_ORIGIN+CALLBACK,response_type:'code',
    scope:'openid profile',state:flow.state,nonce:flow.nonce,
    code_challenge_method:'S256',code_challenge:b64(await sha(flow.verifier))
  });
  return redirect(url.toString(),[cookie(FLOW,await seal(flow,env.O2_FLOW_KEY),FLOW_LIFE)]);
}

const EXCHANGE_FAILED = 'TOKEN_EXCHANGE_FAILED';
const VERIFY_FAILED = 'ID_TOKEN_VERIFICATION_FAILED';
const GOOGLE_ERROR_CODES = new Set(['invalid_client','invalid_grant','unauthorized_client',
  'invalid_request','server_error','temporarily_unavailable']);
const joseReasons = new Map([
  ['ERR_JWT_CLAIM_VALIDATION_FAILED','claim_invalid'],
  ['ERR_JWT_EXPIRED','token_expired'],
  ['ERR_JWS_SIGNATURE_VERIFICATION_FAILED','signature_invalid'],
  ['ERR_JWKS_NO_MATCHING_KEY','signing_key_unavailable'],
  ['ERR_JWKS_TIMEOUT','signing_key_unavailable'],
  ['ERR_JWKS_INVALID','signing_key_unavailable'],
  ['ERR_JWT_INVALID','invalid_token'],
  ['ERR_JWS_INVALID','invalid_token'],
  ['ERR_JOSE_ALG_NOT_ALLOWED','invalid_token'],
]);

class GoogleAuthFailure extends Error {
  constructor(outcome,reason) {
    super(outcome);
    this.outcome=outcome;
    this.reason=reason;
  }
}

export async function exchangeGoogle(code,flow,env,{fetcher=fetch,verify=verifyGoogleIdToken}={}) {
  let response;
  try {
    response=await fetcher(TOKEN,{
      // This Worker's compatibility date predates redirect:'error'. 'manual'
      // plus a rejected 3xx prevents forwarding the code or client secret.
      method:'POST',redirect:'manual',signal:AbortSignal.timeout(6500),
      headers:{'Content-Type':'application/x-www-form-urlencoded','Accept':'application/json'},
      body:new URLSearchParams({code,code_verifier:flow.verifier,client_id:env.O2_GOOGLE_CLIENT_ID,
        client_secret:env.O2_GOOGLE_CLIENT_SECRET,redirect_uri:env.O2_ORIGIN+CALLBACK,grant_type:'authorization_code'}).toString()
    });
  } catch (error) {
    throw new GoogleAuthFailure(EXCHANGE_FAILED,error?.name==='TimeoutError'?'timeout':'transport');
  }
  if (response.status >= 300 && response.status < 400) {
    throw new GoogleAuthFailure(EXCHANGE_FAILED,'redirect_blocked');
  }
  if (!response.ok) {
    let providerCode;
    try { providerCode=(await response.json())?.error; } catch {}
    throw new GoogleAuthFailure(EXCHANGE_FAILED,GOOGLE_ERROR_CODES.has(providerCode)?providerCode:'http_rejected');
  }
  let data;
  try {data=await response.json();} catch {throw new GoogleAuthFailure(EXCHANGE_FAILED,'invalid_response')}
  if (typeof data?.id_token !== 'string' || !data.id_token || data.id_token.length > 8192) {
    throw new GoogleAuthFailure(VERIFY_FAILED,'missing_token');
  }
  try {return await verify(data.id_token,flow,env)} catch (error) {
    if (error instanceof GoogleAuthFailure && error.outcome===VERIFY_FAILED) throw error;
    throw new GoogleAuthFailure(VERIFY_FAILED,joseReasons.get(error?.code)||'verification_error');
  }
}

export async function verifyGoogleIdToken(token,flow,env,keys=KEYS) {
  const {payload} = await jwtVerify(token,keys,{
    issuer:ISSUER,audience:env.O2_GOOGLE_CLIENT_ID,algorithms:['RS256'],
    requiredClaims:['sub','iat','exp','nonce'],maxTokenAge:'10 min',clockTolerance:'30 sec'
  });
  if (payload.nonce !== flow.nonce) throw new GoogleAuthFailure(VERIFY_FAILED,'nonce_mismatch');
  if (Array.isArray(payload.aud)) throw new GoogleAuthFailure(VERIFY_FAILED,'audience_mismatch');
  if (payload.azp !== undefined && payload.azp !== env.O2_GOOGLE_CLIENT_ID) {
    throw new GoogleAuthFailure(VERIFY_FAILED,'authorized_party_mismatch');
  }
  return payload;
}

export async function finishGoogle(request,env,db,exchange=exchangeGoogle) {
  const clear = cookie(FLOW,'',0);
  const failure = () => redirect('/signin?error=google',[clear]);
  try {
    const url = new URL(request.url);
    const flow = await unseal(getCookie(request,FLOW),env.O2_FLOW_KEY);
    if (!flow || url.searchParams.getAll('state').length!==1 || url.searchParams.get('state')!==flow.state) return failure();
    // Only a callback tied to this browser's signed flow can write a rejection.
    // Do not store provider response fields, URL query, state or headers.
    const reject = async (outcome,stage,reason) => {
      await db.recordRejectedSignIn({run:flow.run,events:authEvents(flow,outcome,stage,reason)});
      return failure();
    };
    if (url.searchParams.has('error')) {
      return await reject(url.searchParams.get('error') === 'access_denied' ? 'CANCELLED' : 'INVALID_RESPONSE');
    }
    const code = url.searchParams.get('code');
    if (url.searchParams.getAll('code').length!==1 || !code || code.length>2048) return await reject('INVALID_RESPONSE');
    const started = new Date().toISOString(), clock = performance.now();
    const stage = () => ({started,durationMs:performance.now()-clock});
    let profile;
    try {profile = await exchange(code,flow,env)} catch (error) {
      if (error instanceof GoogleAuthFailure) return await reject(error.outcome,stage(),error.reason);
      return await reject('PROVIDER_REJECTED',stage());
    }
    const measured = stage();
    if (typeof profile?.sub !== 'string' || !/^[A-Za-z0-9_-]{1,255}$/.test(profile.sub)) return await reject(VERIFY_FAILED,measured,'invalid_subject');
    const name = [...(typeof profile.name === 'string'?profile.name.trim():'')].slice(0,120).join('') || 'Google user';
    const token = random();
    const previous = sessionToken(request);
    await db.signIn({id:crypto.randomUUID(),subject:profile.sub,name,tokenHash:await digest(token),
      previous:previous ? await digest(previous) : null,
      audit:{run:flow.run,events:authEvents(flow,'SUCCESS',measured)}});
    return redirect('/cloud/workspace',[clear,cookie(SESSION,token,SESSION_LIFE)]);
  } catch {
    // Never issue a session if the required audit write did not commit.
    return failure();
  }
}
