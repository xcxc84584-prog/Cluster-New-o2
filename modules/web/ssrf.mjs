// S4 (PRD-18, PRD-32, PRD-35): SSRF-hardened HTTP Gateway & bounded stream fetch.
// Blocks localhost, private/link-local/metadata IPv4 & IPv6, DNS rebinding,
// unsafe redirects, and oversized bodies.
import {IMAGINE_WEB_POLICY} from '../core/ai-main-core.mjs';
import {createLocatedError} from '../artifact/text-security.mjs';
import {sha256} from '../stream/vendor/sha256.mjs';

const BLOCKED_HOSTNAMES=new Set(['localhost','localhost.localdomain','metadata.google.internal','metadata.goog','169.254.169.254','[::1]','::1']);

function ipv4ToInt(ip){
 const m=ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
 if(!m)return null;
 const parts=m.slice(1).map(Number);
 if(parts.some(n=>n<0||n>255))return null;
 return ((parts[0]<<24)|(parts[1]<<16)|(parts[2]<<8)|parts[3])>>>0;
}

function ipv4FromGroups(high,low){
 return `${(high>>>8)&0xff}.${high&0xff}.${(low>>>8)&0xff}.${low&0xff}`;
}

function expandIpv6(raw){
 const clean=String(raw||'').trim().replace(/^\[|\]$/g,'').split('%')[0].toLowerCase();
 if(!clean||!clean.includes(':'))return null;
 // Handle embedded dotted-quad IPv4 suffix (e.g. ::ffff:127.0.0.1)
 let working=clean;
 const lastColon=working.lastIndexOf(':');
 const tail=working.slice(lastColon+1);
 if(tail.includes('.')){
  const v4=ipv4ToInt(tail);
  if(v4===null)return null;
  const hi=((v4>>>16)&0xffff).toString(16);
  const lo=(v4&0xffff).toString(16);
  working=`${working.slice(0,lastColon)}:${hi}:${lo}`;
 }
 const halves=working.split('::');
 if(halves.length>2)return null;
 const parsePart=part=>part===''?[]:part.split(':');
 const left=parsePart(halves[0]);
 const right=halves.length===2?parsePart(halves[1]):[];
 if(halves.length===2){
  const missing=8-(left.length+right.length);
  if(missing<0)return null;
  const groups=[...left,...Array(missing).fill('0'),...right];
  if(groups.length!==8)return null;
  const nums=groups.map(g=>/^[0-9a-f]{1,4}$/.test(g)?parseInt(g,16):-1);
  return nums.some(n=>n<0||n>0xffff)?null:nums;
 }
 if(left.length!==8)return null;
 const nums=left.map(g=>/^[0-9a-f]{1,4}$/.test(g)?parseInt(g,16):-1);
 return nums.some(n=>n<0||n>0xffff)?null:nums;
}

export function isPrivateOrReservedIp(rawIp){
 const ip=String(rawIp||'').trim().replace(/^\[|\]$/g,'').split('%')[0].toLowerCase();
 if(!ip)return true;
 const v4=ipv4ToInt(ip);
 if(v4!==null){
  const a=v4>>>24,b=(v4>>>16)&0xff,c=(v4>>>8)&0xff;
  if(a===0||a===10||a===127)return true; // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
  if(a===100&&b>=64&&b<=127)return true; // 100.64.0.0/10 CGNAT
  if(a===169&&b===254)return true; // 169.254.0.0/16 (link-local & cloud metadata)
  if(a===172&&b>=16&&b<=31)return true; // 172.16.0.0/12
  if(a===192&&b===0&&(c===0||c===2))return true; // 192.0.0.0/24, 192.0.2.0/24
  if(a===192&&b===168)return true; // 192.168.0.0/16
  if(a===198&&(b===18||b===19))return true; // 198.18.0.0/15 benchmark
  if(a>=224)return true; // multicast/reserved
  return false;
 }
 if(ip.includes(':')){
  const g=expandIpv6(ip);
  if(!g)return true; // fail closed on malformed IPv6
  const zero0to4=g[0]===0&&g[1]===0&&g[2]===0&&g[3]===0&&g[4]===0;
  // Unspecified :: and loopback ::1 and IPv4-compatible ::/96
  if(zero0to4&&g[5]===0)return true;
  // IPv4-mapped ::ffff:0:0/96 (catches Node URL normalized hex forms like [::ffff:7f00:1])
  if(zero0to4&&g[5]===0xffff){
   return isPrivateOrReservedIp(ipv4FromGroups(g[6],g[7]));
  }
  // NAT64 well-known prefix 64:ff9b::/96
  if(g[0]===0x0064&&g[1]===0xff9b&&g[2]===0&&g[3]===0&&g[4]===0&&g[5]===0){
   return isPrivateOrReservedIp(ipv4FromGroups(g[6],g[7]));
  }
  // Discard 100::/64
  if(g[0]===0x0100&&g[1]===0&&g[2]===0&&g[3]===0)return true;
  // Documentation 2001:db8::/32
  if(g[0]===0x2001&&g[1]===0x0db8)return true;
  // ULA fc00::/7
  if((g[0]&0xfe00)===0xfc00)return true;
  // Link-local fe80::/10
  if((g[0]&0xffc0)===0xfe80)return true;
  // Multicast ff00::/8
  if((g[0]&0xff00)===0xff00)return true;
  return false;
 }
 return false;
}

export function assertSafeHttpUrl(rawUrl){
 let parsed;
 try{parsed=new URL(rawUrl);}catch{
  throw createLocatedError('WEB_INVALID_URL','modules/web/ssrf.mjs:assertSafeHttpUrl','Malformed URL');
 }
 if(parsed.protocol!=='https:'&&parsed.protocol!=='http:'){
  throw createLocatedError('WEB_UNSAFE_PROTOCOL','modules/web/ssrf.mjs:assertSafeHttpUrl',`Disallowed URL scheme: ${parsed.protocol}`);
 }
 if(parsed.username||parsed.password){
  throw createLocatedError('WEB_URL_CREDENTIALS_FORBIDDEN','modules/web/ssrf.mjs:assertSafeHttpUrl','Embedded URL credentials are forbidden');
 }
 const host=parsed.hostname.toLowerCase().replace(/^\[|\]$/g,'').replace(/\.+$/,'');
 if(!host||BLOCKED_HOSTNAMES.has(host)||host.endsWith('.local')||host.endsWith('.internal')||host.endsWith('.localhost')){
  throw createLocatedError('WEB_SSRF_BLOCKED','modules/web/ssrf.mjs:assertSafeHttpUrl',`Blocked private or local hostname: ${host}`);
 }
 if(/^\d+$/.test(host)||/^0x[0-9a-f]+$/i.test(host)){
  throw createLocatedError('WEB_SSRF_BLOCKED','modules/web/ssrf.mjs:assertSafeHttpUrl','Numeric/hex IP hostnames are disallowed');
 }
 if(isPrivateOrReservedIp(host)&&(ipv4ToInt(host)!==null||host.includes(':'))){
  throw createLocatedError('WEB_SSRF_BLOCKED','modules/web/ssrf.mjs:assertSafeHttpUrl',`Blocked private or reserved IP: ${host}`);
 }
 return parsed;
}

async function resolveAndCheckHost(hostname,resolveHost){
 if(typeof resolveHost!=='function')return null;
 const addrs=await resolveHost(hostname);
 if(!Array.isArray(addrs)||addrs.length===0){
  throw createLocatedError('WEB_DNS_FAILED','modules/web/ssrf.mjs:resolveAndCheckHost',`DNS resolution returned no addresses for ${hostname}`);
 }
 for(const ip of addrs){
  if(isPrivateOrReservedIp(ip)){
   throw createLocatedError('WEB_SSRF_BLOCKED','modules/web/ssrf.mjs:resolveAndCheckHost',`Resolved address ${ip} for ${hostname} is private or reserved`);
  }
 }
 return addrs;
}

async function readBoundedBytes(response,maxBytes,signal){
 if(!response.body||typeof response.body.getReader!=='function'){
  const buf=new Uint8Array(await response.arrayBuffer());
  if(buf.byteLength>maxBytes)throw createLocatedError('WEB_RESPONSE_TOO_LARGE','modules/web/ssrf.mjs:readBoundedBytes',`Response exceeded ${maxBytes} bytes`);
  return {bytes:buf,truncated:false};
 }
 const reader=response.body.getReader();
 const chunks=[];
 let total=0;
 try{
  while(true){
   if(signal?.aborted)throw createLocatedError('PLUGIN_CANCELLED','modules/web/ssrf.mjs:readBoundedBytes','Fetch cancelled during stream read');
   const {value,done}=await reader.read();
   if(done)break;
   total+=value.byteLength;
   if(total>maxBytes){
    await reader.cancel().catch(()=>{});
    throw createLocatedError('WEB_RESPONSE_TOO_LARGE','modules/web/ssrf.mjs:readBoundedBytes',`Response stream exceeded ${maxBytes} bytes`);
   }
   chunks.push(value);
  }
 }finally{
  try{reader.releaseLock();}catch{}
 }
 const merged=new Uint8Array(total);
 let offset=0;
 for(const c of chunks){merged.set(c,offset);offset+=c.byteLength;}
 return {bytes:merged,truncated:false};
}

const SENSITIVE_REDIRECT_HEADERS=new Set(['authorization','cookie','proxy-authorization','x-api-key']);

function sanitizeRequestHeaders(rawHeaders,{stripSensitive=false}={}){
 const out={};
 if(!rawHeaders||typeof rawHeaders!=='object')return out;
 const entries=typeof rawHeaders.entries==='function'?[...rawHeaders.entries()]:Object.entries(rawHeaders);
 for(const [k,v] of entries){
  const lower=String(k||'').trim().toLowerCase();
  if(!lower||lower==='host')continue;
  if(stripSensitive&&SENSITIVE_REDIRECT_HEADERS.has(lower))continue;
  if(v===undefined||v===null)continue;
  out[k]=String(v);
 }
 return out;
}

/**
 * Safe HTTP fetch with explicit egress policy, manual redirect hopping,
 * DNS re-validation, cross-origin sensitive header stripping, bounded body size,
 * and timeout enforcement.
 *
 * NOTE (R2 §4 / PRD-10): Pre-flight `resolveHost()` checks do NOT bind the
 * underlying HTTP socket to the resolved IP in standard Fetch runtimes.
 * Therefore `STRICT_FAIL_CLOSED` (the default) rejects untrusted fetches with
 * `WEB_EGRESS_UNPINNED` unless routed through a `TRUSTED_PROXY`, an explicit
 * `pinnedTransport`, `INJECTED_VERIFIER`, or unit-test `allowUnpinnedFetch: true`.
 */
export async function safeFetch({
 url,
 method='GET',
 headers={},
 body=undefined,
 maxBytes=IMAGINE_WEB_POLICY.maxWebFetchBytes,
 maxRedirects=IMAGINE_WEB_POLICY.maxWebRedirects,
 timeoutMs=IMAGINE_WEB_POLICY.webFetchTimeoutMs,
 signal=null,
 fetcher=globalThis.fetch,
 resolveHost=null,
 egressPolicy='STRICT_FAIL_CLOSED',
 trustedProxyOrigin=null,
 allowUnpinnedFetch=false,
 pinnedTransport=false,
}={}){
 const upper=String(method||'GET').toUpperCase();
 if(upper!=='GET'&&upper!=='POST'&&upper!=='HEAD'){
  throw createLocatedError('WEB_UNSUPPORTED_METHOD','modules/web/ssrf.mjs:safeFetch',`Unsupported HTTP method: ${upper}`);
 }
 const timer=AbortSignal.timeout(timeoutMs);
 const combinedSignal=signal?AbortSignal.any([signal,timer]):timer;
 let currentUrl=assertSafeHttpUrl(url).toString();
 let initialOrigin=new URL(currentUrl).origin;
 let activeHeaders=sanitizeRequestHeaders(headers,{stripSensitive:false});
 let redirects=0;
 let proxyOrigin=null;

 if(egressPolicy==='TRUSTED_PROXY'){
  if(!trustedProxyOrigin){
   throw createLocatedError('WEB_EGRESS_UNPINNED','modules/web/ssrf.mjs:safeFetch','TRUSTED_PROXY egressPolicy requires trustedProxyOrigin');
  }
  const parsedProxy=new URL(trustedProxyOrigin);
  if(parsedProxy.protocol!=='https:'&&parsedProxy.protocol!=='http:'){
   throw createLocatedError('WEB_UNSAFE_PROTOCOL','modules/web/ssrf.mjs:safeFetch','trustedProxyOrigin must use http(s)');
  }
  proxyOrigin=parsedProxy.origin;
 }else if(egressPolicy!=='STRICT_FAIL_CLOSED'&&egressPolicy!=='INJECTED_VERIFIER'){
  throw createLocatedError('WEB_INVALID_EGRESS_POLICY','modules/web/ssrf.mjs:safeFetch',`Unsupported egressPolicy: ${egressPolicy}`);
 }

 while(true){
  const parsed=assertSafeHttpUrl(currentUrl);
  // Re-verify DNS before every hop to mitigate DNS rebinding (PRD-18 / PRD-10).
  await resolveAndCheckHost(parsed.hostname,resolveHost);

  const dnsIpBound=Boolean(pinnedTransport||egressPolicy==='TRUSTED_PROXY');
  if(egressPolicy==='STRICT_FAIL_CLOSED'&&!dnsIpBound&&allowUnpinnedFetch!==true){
   throw createLocatedError(
    'WEB_EGRESS_UNPINNED',
    'modules/web/ssrf.mjs:safeFetch',
    'Refusing unpinned fetch: pre-flight resolveHost() is not bound to the socket IP; configure TRUSTED_PROXY or pass a pinned transport'
   );
  }

  const targetFetchUrl=proxyOrigin
   ?`${proxyOrigin}/egress?url=${encodeURIComponent(currentUrl)}`
   :currentUrl;
  const hopHeaders=proxyOrigin
   ?{...activeHeaders,'X-Cluster-Target-Url':currentUrl}
   :activeHeaders;

  let res;
  try{
   res=await fetcher(targetFetchUrl,{
    method:redirects>0&&upper==='POST'?'GET':upper,
    headers:hopHeaders,
    body:redirects>0?undefined:body,
    redirect:'manual',
    signal:combinedSignal,
   });
  }catch(err){
   if(signal?.aborted)throw createLocatedError('PLUGIN_CANCELLED','modules/web/ssrf.mjs:safeFetch','Request cancelled');
   if(timer.aborted)throw createLocatedError('WEB_TIMEOUT','modules/web/ssrf.mjs:safeFetch',`Request timed out after ${timeoutMs} ms`);
   throw createLocatedError('WEB_NETWORK_ERROR','modules/web/ssrf.mjs:safeFetch',err?.message||'Network request failed');
  }

  if(res.status>=300&&res.status<400){
   const loc=res.headers?.get?.('location');
   try{await res.body?.cancel?.();}catch{}
   if(!loc)throw createLocatedError('WEB_REDIRECT_INVALID','modules/web/ssrf.mjs:safeFetch','Redirect missing Location header');
   if(++redirects>maxRedirects){
    throw createLocatedError('WEB_TOO_MANY_REDIRECTS','modules/web/ssrf.mjs:safeFetch',`Exceeded max redirects (${maxRedirects})`);
   }
   const nextUrl=assertSafeHttpUrl(new URL(loc,currentUrl).toString()).toString();
   const nextOrigin=new URL(nextUrl).origin;
   if(nextOrigin!==initialOrigin){
    activeHeaders=sanitizeRequestHeaders(activeHeaders,{stripSensitive:true});
    initialOrigin=nextOrigin;
   }
   currentUrl=nextUrl;
   continue;
  }

  const {bytes}=await readBoundedBytes(res,maxBytes,combinedSignal);
  return Object.freeze({
   url:currentUrl,
   status:res.status,
   ok:res.status>=200&&res.status<300,
   content_type:res.headers?.get?.('content-type')||'application/octet-stream',
   redirects,
   egress_policy:egressPolicy,
   dns_ip_bound:dnsIpBound,
   size:bytes.byteLength,
   sha256:sha256(bytes),
   bytes,
  });
 }
}
