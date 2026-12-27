import {systemEvent} from './log-contract.mjs';
import {oauthChallenge} from './mcp-oauth.mjs';
import {digest,sessionToken} from './google-oauth.mjs';
import {APP_VERSION} from './core/main-core.mjs';
import {TEXT_PLUGIN_POLICY} from '../../modules/core/ai-main-core.mjs';
import {parse} from '../../modules/command-core/registry.mjs';
import {defaultPluginRegistry} from '../../modules/plugin-core/registry.mjs';
import {parsePluginCommand} from '../../modules/plugin-core/gateway.mjs';
const MAX=8*1024*1024, encoder=new TextEncoder(), decoder=new TextDecoder();
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const response=(value,status=200,headers={})=>Response.json(value,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}});
const err=(code,status=400)=>response({status:'ERROR',error:{code}},status);
const ok=output=>response({status:'OK',output});
async function body(request,max=MAX){
 if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||''))throw Error('INVALID_CONTENT_TYPE');
 const reader=request.body?.getReader();if(!reader)throw Error('INVALID_JSON');
 const decoder=new TextDecoder();let n=0,parts=[];while(true){const {value,done}=await reader.read();if(done)break;n+=value.length;if(n>max){await reader.cancel();throw Error('DIRECT_LIMIT_EXCEEDED');}parts.push(decoder.decode(value,{stream:true}));}parts.push(decoder.decode());
 const result=JSON.parse(parts.join(''));if(!result||typeof result!=='object'||Array.isArray(result))throw Error('INVALID_JSON');return result;
}
async function crypt(env,session,id,kind,value,decrypt=false){
 const key=await crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',encoder.encode('cluster-o2-agent-v4:'+env.O2_FLOW_KEY)),{name:'AES-GCM'},false,['encrypt','decrypt']);
 const aad=encoder.encode(session+':'+id+':'+kind);
 if(decrypt){const bytes=Uint8Array.from(atob(value),c=>c.charCodeAt(0));return JSON.parse(decoder.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData:aad},key,bytes.slice(12))));}
 const iv=crypto.getRandomValues(new Uint8Array(12)),data=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},key,encoder.encode(JSON.stringify(value))));
 const all=new Uint8Array(iv.length+data.length);all.set(iv);all.set(data,12);let str='';for(let i=0;i<all.length;i+=8192)str+=String.fromCharCode(...all.subarray(i,i+8192));return btoa(str);
}
// No remote session UUID alone is authority: require a live claimed task for
// the authenticated actor, decrypt its original command and match the exact
// runtime operation and parameters. This grants no mounted writer access.
export async function verifyClaimedCollab(env,db,actorId,input,ownerHash){
 const remote=input.remote;
 if(!remote||Object.keys(remote).length!==2||!uuid(remote.sessionId)||!uuid(remote.taskId)||typeof db.agent?.claimedCollab!=='function')throw Error('COLLAB_REMOTE_DENIED');
 const row=await db.agent.claimedCollab(actorId,remote.sessionId,remote.taskId,ownerHash);
 if(!row)throw Error('COLLAB_REMOTE_DENIED');
 const parsed=parse(await crypt(env,remote.sessionId,remote.taskId,'request',row.request_cipher,true),64);
 if(parsed.mode!=='COLLAB'||parsed.action!=='runtime.'+input.op)throw Error('COLLAB_REMOTE_DENIED');
 const args=parsed.args;
 if(input.op==='create'&&(args.prompt!==input.prompt||Number(args.budget)!==input.budget||args.profile!==input.profileLevel))throw Error('COLLAB_REMOTE_DENIED');
 if(!['create','status'].includes(input.op)&&args['tree-id']!==input.treeId)throw Error('COLLAB_REMOTE_DENIED');
 if(input.op==='run'&&(args.drain!==undefined&&!['yes','no'].includes(args.drain)||(args.drain==='yes')!==(input.drain===true)))throw Error('COLLAB_REMOTE_DENIED');
 const remaining=Math.min(Date.parse(row.expires_at),Date.parse(row.session_expires_at))-Date.parse(row.server_now);
 if(!Number.isFinite(remaining)||remaining<=0)throw Error('COLLAB_REMOTE_DENIED');
 return {sessionId:remote.sessionId,taskId:remote.taskId,remaining};
}
const timing=row=>({created_at:row.created_at??null,expires_at:row.expires_at??null,age_ms:row.created_at?Math.max(0,new Date(row.server_now??Date.now()).getTime()-new Date(row.created_at).getTime()):null});
// Deliberately omit commands, file paths, credentials and payloads from server logs.
export const taskLog=(event,id,detail={})=>console.info(JSON.stringify({event,task_id:id,at:new Date().toISOString(),...detail}));
export function adaptivePollIntervalMs({status='QUEUED',ageMs=0,online=true}={}){
 const p=TEXT_PLUGIN_POLICY.pollIntervalsMs;
 if(status==='WAITING_FOR_PERMISSION')return p.waitingPermission;
 if(!online)return p.offlineMs;
 if(!Number.isFinite(ageMs)||ageMs<p.agedMs)return p.active;
 const steps=Math.floor(ageMs/p.agedMs);
 return Math.min(p.backoffMax,Math.round(p.active*Math.pow(p.backoffFactor,Math.min(steps,6))));
}
const cancelCommand=/^wps\s+direct\s+task\s+cancel\s+--task-id\s+([0-9a-f-]+)\s+--force\s*$/i;
const protocols=new Set(['2025-03-26','2025-06-18','2025-11-25']);
const trustedOrigins=new Set(['https://claude.ai','https://claude.com','https://chatgpt.com']);
const tool={name:'wps',description:'Execute registered MindMap local note commands (subject to note and resource RWXD), WPS Direct, mounted MD/PDF aliases, Stream and scoped Collab runtime, explicitly authorized remote-merge, remote-create, remote-delete and room-scoped remote-artifact MD/PDF/TEXT commands, and supported plugin commands: '+defaultPluginRegistry.exportCompactSummary()+'. See plugin metadata / command.list for source availability; room-bound Imagine and commands requiring structured payload are not available through this MCP transport. Submit command, poll task_id, or force-cancel a QUEUED task via cancel_task_id. Claimed/running tasks cannot be cancelled. For LPS, list or inspect registered ROOT commands through wps direct system lps; register missing commands first using JSON fixed-args and arg-schema, then execute the same id only after successful registration. Only a permitted paired LPS device can execute; no raw native shell bypass.',inputSchema:{type:'object',properties:{command:{type:'string'},task_id:{type:'string',format:'uuid'},cancel_task_id:{type:'string',format:'uuid'}},additionalProperties:false}};
function terminal(row,id){
 const marker=row.result_cipher;
 const base={task_id:id,...timing(row)};
 if(marker==='terminal:CANCELLED')return {...base,status:'CANCELLED',error:'TASK_CANCELLED'};
 if(marker==='terminal:EXPIRED')return {...base,status:'EXPIRED',error:'TASK_EXPIRED',wait_reason:'REMOTE_TASK_TTL_EXPIRED'};
 if(marker==='terminal:UNKNOWN_OUTCOME'||(row.expired&&(!marker||marker.startsWith('phase:'))))return {...base,status:'UNKNOWN_OUTCOME',error:'TASK_EXPIRED',wait_reason:'REMOTE_TASK_TTL_EXPIRED'};
 return null;
}
export async function agentRoute(request,env,db){
 const url=new URL(request.url),mcp=url.pathname==='/mcp';
 if(!mcp&&request.method!=='POST')return err('METHOD_NOT_ALLOWED',405);
 const origin=request.headers.get('Origin');if((!mcp||origin)&&origin!==url.origin&&!(mcp&&trustedOrigins.has(origin)))return err('ACCESS_DENIED',403);
 try{
  if(!db?.agent)return err('AGENT_UNAVAILABLE',503);
  const a=db.agent;
  if(mcp){
   const bearer=request.headers.get('Authorization')?.match(/^Bearer (o2o_[0-9a-f]{64})$/i);
   const session=bearer&&await a.agent(await digest(bearer[1]));
   if(!session)return response({error:'AUTH_REQUIRED'},401,{'WWW-Authenticate':oauthChallenge(url.origin)});
   const version=request.headers.get('MCP-Protocol-Version');
   if(version&&!protocols.has(version))return err('UNSUPPORTED_PROTOCOL_VERSION',400);
   // Unauthenticated GET must advertise OAuth; authenticated GET has no standalone
   // server event stream. Streamable HTTP permits a JSON response to each POST.
   if(request.method!=='POST')return response({status:'ERROR',error:{code:'METHOD_NOT_ALLOWED'}},405,{Allow:'POST'});
   const accept=request.headers.get('Accept')||'*/*';
   const accepts=type=>accept.split(',').some(part=>{const [mime,...parameters]=part.trim().toLowerCase().split(';');return !parameters.some(p=>/^\s*q=0(?:\.0*)?\s*$/.test(p))&&(mime==='*/*'||mime===type||mime===type.split('/')[0]+'/*');});
   if(!accepts('application/json')&&!accepts('text/event-stream'))return err('NOT_ACCEPTABLE',406);
   const packetResponse=packet=>accepts('application/json')?response(packet):new Response('event: message\ndata: '+JSON.stringify(packet)+'\n\n',{headers:{'Content-Type':'text/event-stream','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
   let msg;try{msg=await body(request,Math.min(MAX,session.json_mib*1024*1024||MAX))}catch{return response({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Invalid or oversized JSON'}},400);}
   const rpc=result=>{const packet={jsonrpc:'2.0',id:msg.id??null,result};return encoder.encode(JSON.stringify(packet)).length<=Math.min(MAX,session.json_mib*1024*1024||MAX)?packetResponse(packet):packetResponse({jsonrpc:'2.0',id:msg.id??null,result:{content:[{type:'text',text:JSON.stringify({status:'ERROR',error:'RESULT_LIMIT_EXCEEDED'})}],isError:true}});},rpcError=(code,message)=>packetResponse({jsonrpc:'2.0',id:msg.id??null,error:{code,message}});
   if(msg.jsonrpc!=='2.0'||typeof msg.method!=='string')return rpcError(-32600,'Invalid Request');
   if(msg.method==='notifications/initialized'&&msg.id===undefined)return new Response(null,{status:202});
   if(msg.id===undefined)return new Response(null,{status:202});
   if(msg.method==='initialize')return rpc({protocolVersion:protocols.has(msg.params?.protocolVersion)?msg.params.protocolVersion:'2025-11-25',capabilities:{tools:{},plugins:defaultPluginRegistry.toMcpMetadata()},serverInfo:{name:'Cluster-New-o2',version:APP_VERSION}});
   if(msg.method==='ping')return rpc({});
   if(msg.method==='tools/list')return rpc({tools:[tool]});
   if(msg.method!=='tools/call')return rpcError(-32601,'Method not found');
   if(msg.params?.name!=='wps')return rpcError(-32602,'Unknown tool');
   const args=msg.params.arguments, result=(o,cancelSucceeded=false)=>rpc({content:[{type:'text',text:JSON.stringify(o)}],isError:!cancelSucceeded&&['ERROR','DENIED','UNKNOWN_OUTCOME','CANCELLED','EXPIRED'].includes(o.status)});
   if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).length!==1)return rpcError(-32602,'Provide command, task_id, or cancel_task_id');
   const cancelId=args.cancel_task_id??(typeof args.command==='string'?args.command.match(cancelCommand)?.[1]:undefined);
   if(cancelId!==undefined){
    if(!uuid(cancelId))return rpcError(-32602,'Invalid cancel task ID');
    const cancelled=await a.cancel(session.id,cancelId);
    if(cancelled){taskLog('WPS_TASK_CANCELLED',cancelId);await systemEvent(db,session.actor_id,'WPS_TASK_CANCELLED','CANCELLED',{task:cancelId});return result(terminal(cancelled,cancelId),true);}
    const row=await a.poll(session.id,cancelId);
    if(!row)return result({status:'ERROR',error:'TASK_NOT_FOUND'});
    const ended=terminal(row,cancelId);
    if(ended)return result(ended,ended.status==='CANCELLED');
    return result({status:'ERROR',task_id:cancelId,error:row.state==='CLAIMED'?'TASK_ALREADY_CLAIMED':'TASK_CLOSED'});
   }
   if(uuid(args.task_id)){
    const row=await a.poll(session.id,args.task_id);if(!row)return result({status:'ERROR',error:'TASK_NOT_FOUND'});
    const ended=terminal(row,args.task_id);if(ended)return result(ended);
    if(row.state==='DONE'&&row.result_cipher&&!row.result_cipher.startsWith('phase:'))return result({...await crypt(env,session.id,args.task_id,'result',row.result_cipher,true),task_id:args.task_id});
    if(row.state==='DONE')return result({status:'UNKNOWN_OUTCOME',task_id:args.task_id,error:'TASK_RESULT_UNAVAILABLE',...timing(row)});
    const phase=row.state==='CLAIMED'&&row.result_cipher==='phase:WAITING_FOR_PERMISSION'?'WAITING_FOR_PERMISSION':row.state==='CLAIMED'&&row.result_cipher==='phase:RUNNING'?'RUNNING':row.state;
    const t=timing(row);
    return result({status:phase,task_id:args.task_id,...t,wait_reason:phase==='WAITING_FOR_PERMISSION'?'USER_BROWSER_PERMISSION_REQUIRED':row.state==='QUEUED'?'WAITING_FOR_BROWSER_CLAIM':row.state==='CLAIMED'?'WAITING_FOR_BROWSER_RESULT':null,browser_connection:row.state==='CLAIMED'?'CLAIM_OBSERVED':session.online?'HEARTBEAT_RECENT':'UNVERIFIED',poll_after_ms:adaptivePollIntervalMs({status:phase,ageMs:t.age_ms??0,online:row.state==='CLAIMED'||session.online})});
   }
   if(typeof args.command!=='string')return rpcError(-32602,'Invalid command');
   if(/^\s*(?:ext|wps\s+extension)(?:\s|$)/.test(args.command))return result({status:'ERROR',error:'EXTENSION_RUNTIME_UNAVAILABLE'});
   try{
    if(/^\s*(?:imagine|web)(?:\s|$)/.test(args.command)){const {spec}=parsePluginCommand(args.command);if(!spec.sources.mcp)return result({status:'ERROR',error:'PLUGIN_MCP_UNAVAILABLE'});}
    else parse(args.command,64,{internal:true});
   }catch(e){const code=typeof e.code==='string'?e.code:'INVALID_ARGUMENT',spec=defaultPluginRegistry.resolve(e.command);return result({status:'ERROR',error:code,...(code.startsWith('PLUGIN_')?{diagnostic:{code,retryable:false,...(spec?{command:spec.path,missing:Array.isArray(e.missing)?e.missing.filter(k=>spec.required.includes(k)):undefined}:{})}}:{})});}
   const id=crypto.randomUUID(),row=await a.enqueue(session.id,id,await crypt(env,session.id,id,'request',args.command));
   if(row){taskLog('WPS_TASK_QUEUED',id);await systemEvent(db,session.actor_id,'WPS_TASK_QUEUED','SUCCESS',{task:id,category:'HTTP',route:'/mcp',method:'POST',httpStatus:200});return result({status:'QUEUED',task_id:id,...timing(row),wait_reason:'WAITING_FOR_BROWSER_CLAIM',browser_connection:session.online?'HEARTBEAT_RECENT':'UNVERIFIED',poll_after_ms:adaptivePollIntervalMs({status:'QUEUED',ageMs:0,online:session.online})});}
   const busy=await a.busy(session.id);
   return result({status:'ERROR',error:busy?'COMMAND_BUSY':'SESSION_CHANGED',...(busy?{task_id:busy.id,active_state:busy.state,...timing(busy),poll_after_ms:adaptivePollIntervalMs({status:busy.state,ageMs:timing(busy).age_ms??0,online:session.online})}:{})});
  }
  const token=sessionToken(request);if(!token)return err('AUTH_REQUIRED',401);
  const owner=await digest(token),account=await db.session(owner);if(!account)return err('AUTH_REQUIRED',401);
  let input;try{input=await body(request)}catch(e){return err(e.message==='DIRECT_LIMIT_EXCEEDED'?e.message:'INVALID_JSON');}
  if(!uuid(input.channel))return err('INVALID_CHANNEL');
  if(input.op==='issue')return err('OAUTH_REQUIRED');
  if(input.op==='settings')return ok(await a.settings(account.id));
  if(input.op==='settings.update'){
   const x=input.settings,valid=(v,min,max)=>Number.isInteger(v)&&v>=min&&v<=max;
   if(!x||!valid(x.session_minutes,5,1440)||!valid(x.task_seconds,30,1800)||!valid(x.json_mib,1,8))return err('INVALID_SETTINGS');
   const settings=await a.setSettings(account.id,x);await systemEvent(db,account.id,'WPS_SETTINGS_UPDATED','SUCCESS');return ok(settings);
  }
  const device=input.device??null,known=input.channels??[];
  if(device!==null&&!uuid(device)||!Array.isArray(known)||known.length>17||!known.every(uuid))return err('INVALID_DEVICE');
  if(input.op==='device.list'&&device)return ok(await a.listDevice(owner,account.id,device,known));
  if(['device.revoke','account.reset','agent.revoke'].includes(input.op)&&device){
   const target=input.op==='agent.revoke'?input.id:null;
   if(input.op==='agent.revoke'&&!uuid(target))return err('INVALID_AGENT');
   const outcome=await a.revokeDevice(owner,account.id,device,known,target,input.op==='account.reset');
   if(outcome!=='OK'){await systemEvent(db,account.id,'WPS_AGENT_MANAGEMENT','ERROR',{error:outcome});return err(outcome,outcome==='AGENT_NOT_FOUND'?404:409);}
   await systemEvent(db,account.id,'WPS_'+input.op.toUpperCase().replace('.','_'),'SUCCESS');
   console.info(JSON.stringify({event:'WPS_AGENT_MANAGEMENT',operation:input.op,at:new Date().toISOString()}));
   return ok({revoked:true});
  }
  if(input.op==='revoke'){const outcome=await a.revoke(owner,account.id,input.channel);return outcome&&outcome!=='OK'?err(outcome,409):ok({revoked:true});}
  if(input.op==='device.claim'&&device){
   const row=await a.claimDevice(owner,account.id,device,known);
   if(!row)return ok(null);
   taskLog('WPS_TASK_CLAIMED',row.id);await systemEvent(db,account.id,'WPS_TASK_CLAIMED','SUCCESS',{task:row.id,category:'HTTP',route:'/api/v1/agent',method:'POST',httpStatus:200});
   return ok({id:row.id,session:row.session_id,channel:row.channel,json_mib:row.json_mib,...timing(row),claimed_at:row.claimed_at,session_expires_at:row.session_expires_at,server_now:row.server_now,command:await crypt(env,row.session_id,row.id,'request',row.request_cipher,true)});
  }
  const session=await a.browser(owner,account.id,input.channel,device);
  if(input.op==='status')return ok(session);
  if(!session)return err('AGENT_SESSION_CLOSED',401);
  if(input.op==='claim'){
   const row=await a.claim(session.id);if(row){taskLog('WPS_TASK_CLAIMED',row.id);await systemEvent(db,account.id,'WPS_TASK_CLAIMED','SUCCESS',{task:row.id});}return ok(row?{id:row.id,session:session.id,json_mib:session.json_mib||8,...timing(row),claimed_at:row.claimed_at??null,session_expires_at:session.expires_at,server_now:row.server_now??new Date().toISOString(),command:await crypt(env,session.id,row.id,'request',row.request_cipher,true)}:null);
  }
  if(!uuid(input.id))return err('INVALID_TASK');
  if(input.op==='validate'){if(await a.validate(session.id,input.id))return ok(true);const row=await a.poll(session.id,input.id);return err(row?.expired?'TASK_EXPIRED':'TASK_CLOSED',403);}
  if(input.op==='phase'&&['WAITING_FOR_PERMISSION','RUNNING'].includes(input.phase)){
   const row=await a.phase(session.id,input.id,input.phase);if(row){taskLog('WPS_TASK_PHASE',input.id,{phase:input.phase});await systemEvent(db,account.id,'WPS_TASK_'+input.phase,'SUCCESS',{task:input.id});}return row?ok(true):err('TASK_CLOSED',409);
  }
  if(input.op==='complete'&&input.result&&typeof input.result==='object'){
   const row=await a.complete(session.id,input.id,await crypt(env,session.id,input.id,'result',{...input.result,timing:{...input.result.timing,finished_at:new Date().toISOString()}}));if(row){taskLog('WPS_TASK_COMPLETED',input.id);const status=['SUCCESS','ERROR','DENIED','CANCELLED','UNKNOWN_OUTCOME'].includes(input.result.status)?input.result.status:'UNKNOWN_OUTCOME';await systemEvent(db,account.id,'WPS_TASK_COMPLETED',status,{task:input.id,category:'HTTP',route:'/api/v1/agent',method:'POST',httpStatus:200});}return row?ok(true):err('TASK_CLOSED',409);
  }
  return err('INVALID_OPERATION');
 }catch{return err('AGENT_UNAVAILABLE',503);}
}
