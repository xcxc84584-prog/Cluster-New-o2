import {POLICY} from '../../core/main-core.mjs';
import {cookie,SESSION,digest,sessionToken} from '../../google-oauth.mjs';
// API/Component: opaque session token, never the recyclable display ID.
export async function enterVisitor(request,db) {
  const prior=sessionToken(request);
  if(prior) {
    const account=await db.session(await digest(prior));
    if(account) return {account,cookie:cookie(SESSION,prior,account.kind==='visitor'?POLICY.visitorSeconds:30*86400)};
  }
  const token=btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  const account=await db.createVisitor(crypto.randomUUID(),await digest(token),POLICY.visitorSeconds);
  return {account,cookie:cookie(SESSION,token,POLICY.visitorSeconds)};
}
