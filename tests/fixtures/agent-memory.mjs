// Test-only transport persistence; SQL is separately exercised against PostgreSQL.
export function memoryAgent(owners){
 const sessions=new Map(),tasks=new Map(),clients=new Map(),codes=new Map(),settings=new Map();
 const live=s=>s&&owners.has(s.owner)&&owners.get(s.owner).id===s.actor;
 const channelMatch=(s,o,a,c)=>s.owner===o&&s.actor===a&&s.channel===c;
 return {
  async settings(actor){return settings.get(actor)||{session_minutes:60,task_seconds:360,json_mib:8};},
  async setSettings(actor,x){settings.set(actor,x);return x;},
  async register(id,name,redirect_uris){clients.set(id,{name,redirect_uris});},
  async registerMetadata(id,name,redirect_uris){clients.set(id,{name,redirect_uris});},
  async client(id){return clients.get(id);},
  async authorize(hash,client,uri,challenge,owner,actor,channel,device=null){codes.set(hash,{client,uri,challenge,owner,actor,channel,device});},
  async exchange(hash,client,uri,challenge,id,access,refresh){const c=codes.get(hash);if(!c||c.client!==client||c.uri!==uri||c.challenge!==challenge||!live(c)||[...sessions.values()].some(s=>channelMatch(s,c.owner,c.actor,c.channel)))return null;codes.delete(hash);const seconds=(settings.get(c.actor)?.session_minutes||60)*60;sessions.set(id,{...c,id,hash:access,refresh,expires_at:new Date(Date.now()+seconds*1000).toISOString()});return {seconds};},
  async refresh(hash,client,access,refresh){const row=[...sessions.values()].find(s=>s.refresh===hash&&s.client===client&&live(s));if(!row)return null;row.hash=access;row.refresh=refresh;return {seconds:3600};},
  async issue(id,hash,owner,actor,channel){for(const s of sessions.values())if(channelMatch(s,owner,actor,channel))sessions.delete(s.id);const row={id,hash,owner,actor,channel,expires_at:new Date(Date.now()+3600000).toISOString()};sessions.set(id,row);return {id,expires_at:row.expires_at};},
  async agent(hash){const s=[...sessions.values()].find(s=>s.hash===hash&&live(s)&&Date.parse(s.expires_at)>Date.now());return s&&{...s,actor_id:s.actor};},
  async browser(o,a,c,d){const s=[...sessions.values()].find(s=>(channelMatch(s,o,a,c)||s.actor===a&&s.channel===c&&s.device&&s.device===d)&&live(s));return s?{id:s.id,expires_at:s.expires_at}:null;},
  async artifactBrowser(a,c,d,id){const s=sessions.get(id);return live(s)&&s.actor===a&&s.channel===c&&s.device===d&&Date.parse(s.expires_at)>Date.now()?{id,expires_at:s.expires_at}:null;},
  async listDevice(o,a,d,known){
   for(const s of sessions.values())if(s.actor===a&&s.owner===o&&!s.device&&known.includes(s.channel))s.device=d;
   return [...sessions.values()].filter(s=>s.actor===a&&s.device===d).map(s=>({id:s.id,channel:s.channel,name:clients.get(s.client)?.name||'Agent',expires_at:s.expires_at,online:!!s.online}));
  },
  async revokeDevice(o,a,d,known,target=null,reset=false){
   const match=s=>s.actor===a&&(reset||d&&s.device===d||!s.device&&s.owner===o&&known.includes(s.channel));
   const rows=[...sessions.values()].filter(s=>match(s)&&(!target||s.id===target));
   if(target&&!rows.length)return 'AGENT_NOT_FOUND';
   if([...tasks.values()].some(t=>rows.some(s=>s.id===t.session)&&t.state==='CLAIMED'&&Date.parse(t.expires_at)>Date.now()))return 'TASK_ALREADY_CLAIMED';
   for(const [h,c] of codes)if(match(c)&&(!target||rows.some(s=>s.channel===c.channel&&s.owner===c.owner)))codes.delete(h);
   for(const s of rows)sessions.delete(s.id);
   if(reset)settings.delete(a);return 'OK';
  },
  async revoke(o,a,c){const s=[...sessions.values()].find(s=>channelMatch(s,o,a,c));return this.revokeDevice(o,a,s?.device,[c],s?.id);},
  async claimDevice(o,a,d,known,grantIds=[]){
   await this.listDevice(o,a,d,known);
   for(const s of sessions.values())if(s.actor===a&&s.device===d&&live(s)){
    s.online=true;const t=await this.claim(s.id,grantIds);
    if(t)return {...t,session_id:s.id,channel:s.channel,session_expires_at:s.expires_at,server_now:new Date().toISOString(),json_mib:8};
   }return null;
  },
  async expire(s,id=null){for(const t of tasks.values())if(t.session===s&&(!id||id===t.id)&&t.state!=='DONE'&&Date.parse(t.expires_at)<=Date.now()){t.result_cipher='terminal:'+(t.state==='QUEUED'?'EXPIRED':'UNKNOWN_OUTCOME');t.state='DONE';}},
  async busy(s){return [...tasks.values()].find(t=>t.session===s&&t.state!=='DONE'&&Date.parse(t.expires_at)>Date.now());},
  async cancel(s,id){const t=tasks.get(id);if(!live(sessions.get(s))||t?.session!==s||t.state!=='QUEUED'||Date.parse(t.expires_at)<=Date.now())return null;t.state='DONE';t.result_cipher='terminal:CANCELLED';return t;},
  async enqueue(session,id,cipher,expiresAt=null){await this.expire(session);if(tasks.has(id)||!live(sessions.get(session))||[...tasks.values()].some(t=>t.session===session&&t.state!=='DONE'))return null;const t={id,session,request_cipher:cipher,state:'QUEUED',created_at:new Date().toISOString(),expires_at:new Date(Math.min(Date.now()+360000,expiresAt??Infinity)).toISOString()};tasks.set(id,t);return t;},
  async poll(s,id){await this.expire(s,id);const t=tasks.get(id);return live(sessions.get(s))&&t?.session===s?{...t,expired:Date.parse(t.expires_at)<=Date.now()}:null;},
  async claim(s,grantIds=[]){const t=[...tasks.values()].find(t=>t.session===s&&t.state==='QUEUED'&&Date.parse(t.expires_at)>Date.now()&&(!t.request_cipher.startsWith('artifact-v1:')||grantIds.includes(t.request_cipher.split(':')[1])));if(!t||!live(sessions.get(s)))return null;t.state='CLAIMED';t.claimed_at=new Date().toISOString();return t;},
  async validate(s,id){const t=tasks.get(id);return live(sessions.get(s))&&t?.session===s&&t.state==='CLAIMED'?t:null;},
  async phase(s,id,phase){const t=await this.validate(s,id);if(!t)return null;t.result_cipher='phase:'+phase;return t;},
  async complete(s,id,cipher){const t=tasks.get(id);if(!live(sessions.get(s))||t?.session!==s||t.state!=='CLAIMED')return null;t.result_cipher=cipher;t.state='DONE';return t;}
 };
}
