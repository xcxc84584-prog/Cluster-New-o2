import {POLICY} from '../../core/main-core.mjs';
import {cookie,SESSION,digest,sessionToken,getCookie} from '../../google-oauth.mjs';
export const DEVICE='__Host-cluster-o2-visitor-device';
const random=()=>btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const deviceToken=request=>{
  const value=getCookie(request,DEVICE);
  return /^[A-Za-z0-9_-]{43}$/.test(value||'')?value:null;
};
// Only a valid, active Session may bind a device to a legacy visitor generation.
export async function visitorCookies(request,db,token) {
  let device=deviceToken(request);
  const sessionHash=await digest(token);
  // Confirm the device actually belongs to this session; never renew a
  // mismatched device cookie (e.g. a concurrent first login in another tab).
  if(!device || !await db.bindVisitorDevice(sessionHash,await digest(device))){
    device=random();
    if(!await db.bindVisitorDevice(sessionHash,await digest(device))) throw Error('Visitor device binding failed');
  }
  return [cookie(SESSION,token,POLICY.visitorSeconds),cookie(DEVICE,device,POLICY.visitorSeconds)];
}
export async function enterVisitor(request,db) {
  const prior=sessionToken(request);
  if(prior) {
    const account=await db.session(await digest(prior));
    if(account) return {account,cookies:account.kind==='visitor'?await visitorCookies(request,db,prior):[cookie(SESSION,prior,30*86400)]};
  }
  const token=random(),device=deviceToken(request)||random();
  const account=await db.createVisitor(crypto.randomUUID(),await digest(token),POLICY.visitorSeconds,await digest(device));
  return {account,cookies:[cookie(SESSION,token,POLICY.visitorSeconds),cookie(DEVICE,device,POLICY.visitorSeconds)]};
}
