import {prepareTextMerge} from '../collab/native-merge.mjs';
import {childId} from '../permission-registry/resource-id.mjs';
import {COMMANDS,UI_COMMANDS,getExtensionCommands,canonical,commandFor,usage,fail} from '../command-core/registry.mjs';
import {locate,patchBlob,patchSource,writeMarkdownBlob} from '../md/document.mjs';
import {resumeMarkdownWrite} from '../md/write-journal.mjs';
import {scan,route,digest,readMountedSnapshot} from '../stream/core.mjs';
import {transfer,transferCrud,readRange} from '../stream/session.mjs';
import {TRANSFER_POLICY as policy} from '../core/ai-main-core.mjs';
const source='modules/wps/index.mjs';
const catalogLeaf=id=>/^artifact pdf reference (list|use)$/.test(id)?'reference':/^artifact pdf template (list|inspect|read-file|use|analyze)$/.test(id)?'template-read':null;
const known=new Map([['NotFoundError','FILE_NOT_FOUND'],['NotAllowedError','BROWSER_PERMISSION_REQUIRED'],['SecurityError','BROWSER_PERMISSION_REQUIRED'],['TypeMismatchError','INVALID_PATH'],['InvalidModificationError','CONFLICT'],['AbortError','CANCELLED']]);
const bytes=new TextEncoder();
const requiredMode=op=>typeof op==='string'&&/[WD]/.test(op)?'readwrite':'read';
const stamp=f=>[f.size,f.lastModified].join(':');
// Trusted data-operation verifier. Linker only checks the API contract.
export function createWps({permissions,mounts,mergeStore,execution}){
 async function execute(request,context){
  const {action,args}=request,{guard,settings}=context;
  const max=settings.limitMiB*1048576;
  function size(n){if(n>max)throw fail('DIRECT_LIMIT_EXCEEDED');}
  async function cap(id){
   try{return await mounts.capability(id);}catch{throw fail('MOUNT_LOST');}
  }
  try{
   guard();if(context.verifyRemote)await context.verifyRemote();guard();
   if(action==='system.status')return {...(execution?{execution}:{}),engine:'WPS',mode:'DIRECT',settings,capabilities:['read','write','sha256','delete','list','create'],streaming:true,collab:false,localMergeSupported:true,mcpMergeSupported:true,mcpCrudSupported:true,mcpRoomArtifactSupported:true,collabMode:'OWNER_LOCAL_AND_MCP_SESSION',lps:false};
   if(action==='command.list'){
    const scopedCaps=context.chatAgent?.treeId&&Array.isArray(context.chatAgent.capabilities)?new Set(context.chatAgent.capabilities):null;
    const rawCommands=[...COMMANDS,...getExtensionCommands(),...UI_COMMANDS.filter(c=>c.engine==='Plugin'||c.internalOnly||c.id.startsWith('MindMap ')||c.id.startsWith('artifact ')&&!c.chatOnly&&(!/^(artifact pdf (template|reference) )/.test(c.id)||catalogLeaf(c.id)))].filter(c=>{
     if(!scopedCaps)return true;
     if(c.id.startsWith('wps collab remote-')||['factor.set','factor.reset'].includes(c.action))return false;
     if(c.mode==='COLLAB'&&c.action.startsWith('runtime.')&&c.action!=='runtime.status')return false;
     const op=c.engine==='Plugin'?c.rwxd:(c.operation||'');
     if(op.includes('R')&&!scopedCaps.has('read'))return false;
     if(/[WD]/.test(op)&&!scopedCaps.has('write'))return false;
     if(op.includes('X')&&!scopedCaps.has('execute'))return false;
     return true;
    });
    const commands=rawCommands.map(c=>({command:c.id,usage:usage(c),policy:c.policyId??c.id,
     ...(c.id.startsWith('wps collab agent-')?{agentScoped:true,requiresConsent:true}:{}),
     ...(c.id.startsWith('wps collab merge ')?{agentScoped:true}:{}),
     ...(['factor.set','factor.reset'].includes(c.action)?{ownerOnly:true}:{}),
     ...(c.id.startsWith('wps collab remote-')?{mcpClaimOnly:true,requiresConsent:true}:{}),
     ...(c.internalOnly?{mountedAlias:true,mcpSupported:true}:{}),
     ...(c.engine==='Extension'?{displayPath:c.displayPath,runtime:'BROWSER_HOST_REQUIRED',mcpSupported:false,requiresConsent:c.requiresConsent,rwxd:c.rwxd,required:c.required,optional:c.optional,description:c.description}:{}),
     ...(c.engine==='Plugin'?{commandId:c.commandId,plugin:c.plugin,capability:c.capability,requiresProvider:c.requiresProvider,asyncPhase:c.asyncPhase,rwxd:c.rwxd,requiresConsent:c.requiresConsent,sources:c.sources,mcpSupported:c.sources.mcp,required:c.required,optional:c.optional,description:c.description}:{}),
     ...(c.id.startsWith('artifact ')?{mcpSupported:true,via:'wps collab remote-artifact '+(catalogLeaf(c.id)??'run'),roomScoped:true,...(catalogLeaf(c.id)==='template-read'?{accountScoped:true,mountedTemplateAccess:false}:{})}:{})
    }));
    const root=canonical(args.root?.trim().toLowerCase()),query=args.query?.trim().toLowerCase();
    if(root&&root.length>120||query&&query.length>256)throw fail('INVALID_ARGUMENT');
    const filtered=commands.filter(c=>(!root||c.command.toLowerCase()===root||c.command.toLowerCase().startsWith(root+' '))&&(!query||[c.command,c.usage,...Object.values(c.description||{})].some(v=>v.toLowerCase().includes(query))));
    const paging=args.offset!==undefined||args.limit!==undefined||Boolean(root||query);
    const compact=Boolean(context.catalogCompact)&&!paging;
    const offset=Number(args.offset??0),limit=Number(args.limit??(paging?30:filtered.length));
    if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1&&paging||paging&&limit>100)throw fail('INVALID_ARGUMENT');
    const selected=filtered.slice(offset,offset+limit);
    const scopeTag=scopedCaps?'agent:'+[...scopedCaps].sort().join(''):'full';
    const extensionRevision=digest(bytes.encode(JSON.stringify(commands.filter(c=>c.runtime==='BROWSER_HOST_REQUIRED'))));
    const catalogRevision='cat-v1:'+String(context.policyRevision??0)+':'+scopeTag+':'+commands.length+':'+extensionRevision;
    const roots=compact?[...new Set(commands.map(c=>(c.displayPath??c.command).split(' ',2).join(' ')))]:undefined;
    // AI sees a minimal discovery index with all authorized command names,
    // revision and roots, and fetches full usage/flags only via filtered queries.
    // Human CLI / MCP exports retain the complete catalog.
    return {commands:compact?selected.map(c=>({command:c.command,...(c.mcpClaimOnly?{mcpClaimOnly:true}:{}),...(c.ownerOnly?{ownerOnly:true}:{}),...(c.requiresConsent?{requiresConsent:true}:{}),...(c.agentScoped?{agentScoped:true}:{}),...(c.runtime?{displayPath:c.displayPath,runtime:c.runtime,mcpSupported:false}:{})})):selected,
     catalogRevision,
     ...(roots?{roots}:{}),
     ...(paging?{total:filtered.length,offset,nextOffset:offset+selected.length<filtered.length?offset+selected.length:null,hint:'Use wps direct command list --root "imagine" --query "generate" --limit 30 --offset 0 to discover details.'}:compact?{total:filtered.length,compact:true,hint:'Use wps direct command list --root "<root>" --query "<term>" --limit 30 --offset 0 to fetch full usage and flags.'}:{})};
   }
   if(action==='mount.list'){const result=await mounts.list();if(context.verifyRemote)await context.verifyRemote();guard();size(bytes.encode(JSON.stringify(result)).length);return {mounts:result};}
   const path=args.path?.split('/')||[];
   let id=args.resource;
   for(const part of path)id=childId(id,part);
   const initial=await cap(args.resource),root=initial.handle;
   if(path.length&&initial.kind!=='directory')throw fail('INVALID_PATH');
   if(action==='permission.get'){const policy=await permissions.get(id);if(context.verifyRemote)await context.verifyRemote();guard();return {resource:id,policy};}
   const op=commandFor(request.command).operation;
   const needed=op==='X'?['R','X']:op==='RW'?['R','W']:op&&op.length>1?op.split(''):[op];
   const parentId=(action==='file.create'||action.startsWith('merge.create.'))?path.slice(0,-1).reduce(childId,args.resource):null;
   // Only the authenticated CommandCore provides fullPermission and its
   // revision guard; never accept it via CLI arguments. Read configured rules
   // for permission.get above, preserve native grants and mount identity.
   const readPolicy=async resource=>{guard();return context.fullPermission===true?{R:'A',W:'A',X:'A',D:'A'}:permissions.get(resource);};
   const parentPolicy=parentId?await readPolicy(parentId):null;
   if(parentPolicy&&needed.some(right=>parentPolicy[right]==='-'))throw fail('RWXD_DENIED');
   const current=await readPolicy(id);const consent=new Set();
   for(const right of needed){
    if(current[right]==='-')throw fail('RWXD_DENIED');
    if(current[right]==='Q'){
     if(!await context.approve({kind:'resource',operation:right,resource:id}))throw fail('RWXD_DENIED');
     consent.add(right);
    }
   }
   async function verify({recover=false}={}){
    guard();if(context.verifyRemote)await context.verifyRemote();guard();
    const p=await readPolicy(id);
    if(parentId){const parent=await readPolicy(parentId);if(needed.some(right=>parent[right]!==parentPolicy[right]||parent[right]==='-'))throw fail('RWXD_DENIED');}
    for(const right of needed)if(p[right]!==current[right]||p[right]==='-'||p[right]==='Q'&&!consent.has(right))throw fail('RWXD_DENIED');
    const now=await cap(args.resource);
    if(now.revision!==initial.revision||now.handle!==root)throw fail('MOUNT_CHANGED');
    if(typeof root.queryPermission!=='function')throw fail('NOT_SUPPORTED');
    const opts={mode:requiredMode(op)};
    if(await root.queryPermission(opts)!=='granted'){
     if(recover&&opts.mode==='readwrite'){
      // Never launch a native dialog from a background MCP task.
      // The existing approval button is the only interactive grant path.
      if(!await context.approve({kind:'browser',operation:op,resource:args.resource,requestPermission:()=>root.requestPermission(opts)}))throw fail('BROWSER_PERMISSION_REQUIRED');
      // Revalidate the authorization, mount and session after the native prompt.
      return verify();
     }
     throw fail('BROWSER_PERMISSION_REQUIRED');
    }
    guard();
   }
   await verify({recover:true});
   async function directory(parts){let h=root;for(const name of parts){guard();h=await h.getDirectoryHandle(name);}return h;}
   async function file(){if(!path.length){if(initial.kind!=='file')throw fail('INVALID_PATH');return root;}return (await directory(path.slice(0,-1))).getFileHandle(path.at(-1));}
   const progress=context.progress||(()=>{});
   const checkVersion=async f=>{
    const hash=await scan(f,{verify,progress});
    if(args['if-version']&&args['if-version']!==hash)throw fail('STREAM_VERSION_CONFLICT');
    return hash;
   };
   if(action==='document.index'||action==='document.search')return locate(await (await file()).getFile(),args,{verify,progress});
   if(action==='stream.read')return readRange(await (await file()).getFile(),args,verify,progress);
   if(/^merge\.(create|delete)\./.test(action)){
    const scoped=request.collabAgentScope,remote=request.command.startsWith('wps collab remote-');
    if((remote?!request.agentSession:!scoped)||typeof context.verifyRemote!=='function'||!path.length||initial.kind!=='directory')throw fail('COLLAB_AUTHORITY_REQUIRED');
    const [,type,phase]=action.split('.'),kind=type.toUpperCase(),parent=await directory(path.slice(0,-1)),name=path.at(-1);
    const verifyParent=async()=>{await verify();if(typeof parent.isSameEntry!=='function'||!await parent.isSameEntry(await directory(path.slice(0,-1))))throw fail('STREAM_VERSION_CONFLICT')};
    const observe=async()=>{
     await verifyParent();
     let handle;try{handle=await parent.getFileHandle(name)}catch(e){if(e.name==='NotFoundError'){await verify();return {version:null,handle:null}}throw e}
     let version;
     await readMountedSnapshot({handle,resolve:file,verify,conflict:'STREAM_VERSION_CONFLICT',compare:async snapshot=>{version=await scan(snapshot,{verify,progress})}});
     return {version,handle};
    };
    const create=async({parts,size,hash,verify,markMutation,progress})=>{
     if((await observe()).version!==null)throw fail('STREAM_VERSION_CONFLICT');
     await verifyParent();markMutation();
     const h=await parent.getFileHandle(name,{create:true}),original=await h.getFile(),before=stamp(original);
     if(original.size!==0)throw fail('CONFLICT');
     if(typeof h.createWritable!=='function')throw fail('NOT_SUPPORTED');
     const writer=await h.createWritable({keepExistingData:false,mode:'exclusive'});let done=false,written=0;
     try{
      for await(const block of parts){await verify();await writer.write(block);written+=block.length;progress('REASSEMBLING',written,size)}
      await readMountedSnapshot({handle:h,resolve:file,verify,conflict:'STREAM_VERSION_CONFLICT',compare:async snapshot=>{if(stamp(snapshot)!==before)throw fail('STREAM_VERSION_CONFLICT')}});
      await verify();await writer.close();done=true;
     }finally{if(!done)await writer.abort().catch(()=>{})}
     if((await observe()).version!==hash)throw fail('UNKNOWN_OUTCOME');
    };
    const remove=async({prior,base,verify,markMutation})=>{
     const now=await observe();
     if(now.version!==base||!prior.handle||!await prior.handle.isSameEntry(now.handle))throw fail('STREAM_VERSION_CONFLICT');
     await verifyParent();markMutation();await parent.removeEntry(name,{recursive:false});
    };
    return transferCrud(phase,args,{kind,scope:[context.actorId,scoped?[scoped.treeId,scoped.agentId,scoped.fence]:request.agentSession,id,initial.revision,path,scoped?'COLLAB_AGENT_CRUD_V1':'COLLAB_MCP_CRUD_V1',kind],mergeScope:scoped?'COLLAB_AGENT':'MCP_SESSION',
     observe,create,remove,verify,progress,markMutation:context.markMutation,...(mergeStore?{store:mergeStore}:{})});
   }
   if(action.startsWith('merge.')){
    const remote=request.command.startsWith('wps collab remote-merge ');
    if(remote&&(!request.agentSession||typeof context.verifyRemote!=='function'))throw fail('COLLAB_MCP_CLAIM_REQUIRED');
    const scoped=request.collabAgentScope;
    if(scoped&&typeof context.verifyRemote!=='function')throw fail('COLLAB_AUTHORITY_REQUIRED');
    const env={scope:[context.actorId,scoped?[scoped.treeId,scoped.agentId,scoped.fence]:remote?request.agentSession:null,id,initial.revision,path,scoped?'COLLAB_AGENT_MERGE_V1':remote?'COLLAB_MCP_MERGE_V1':'COLLAB_OWNER_MERGE_V1'],file,verify,progress,markMutation:context.markMutation,strictMerge:true,mergeScope:scoped?'COLLAB_AGENT':remote?'MCP_SESSION':'OWNER_LOCAL',...(mergeStore?{store:mergeStore}:{})};
    const run=(op,options)=>transfer(op,options,env);
    if(action==='merge.prepare')return prepareTextMerge(args,{file,verify,progress,transfer:run,limit:max});
    return run(action.slice(6),args);
   }
   if(request.mode==='STREAM')return transfer(action.slice(7),args,{
    scope:[context.actorId,request.agentSession||null,id,initial.revision,path],file,verify,progress,markMutation:context.markMutation
   });
   const confirmMounted=(handle,resolve,before,{requiresVersion=false}={})=>readMountedSnapshot({
    handle,resolve,verify,compare:async snapshot=>{
     if(requiresVersion)await checkVersion(snapshot);
     if(stamp(snapshot)!==before)throw fail('CONFLICT');
    }
   });
   if(action==='file.inspect'){
    const f=await (await file()).getFile();
    return {bytes:f.size,version:await checkVersion(f),mode:route({size:f.size,limit:max})};
   }
   if(request.pdf&&action==='file.read'){
    const f=await (await file()).getFile();
    const offset=Number(args.offset??0),length=Number(args.length??Math.min(policy.previewBytes,f.size-offset));
    const version=await checkVersion(f),r=await readRange(f,{offset,length},verify,progress);
    return {...r,version,mode:'STREAM',next:offset+length<f.size?offset+length:null};
   }
   let readSnapshot;
   if(action==='file.read'&&(request.md||args.offset!==undefined||args.length!==undefined)){
    const f=readSnapshot=await (await file()).getFile();
    const ranged=args.offset!==undefined||args.length!==undefined;
    // Only the internal Markdown alias auto-switches. Explicit WPS Direct
    // keeps its previous contract. Budget for worst-case JSON text escaping.
    const directBudget=Math.min(max,policy.previewBytes);
    const automatic=request.md&&route({size:f.size,wire:f.size,limit:directBudget})==='STREAM';
    if(ranged||automatic){
     const offset=Number(args.offset??0),length=Number(args.length??policy.previewBytes);
     if(!Number.isSafeInteger(offset)||offset<0||offset>f.size||!Number.isSafeInteger(length)||length<=0||length>policy.previewBytes)throw fail('INVALID_RANGE');
     const version=automatic||args['if-version']?await checkVersion(f):null;
     const b=new Uint8Array(await f.slice(offset,offset+length).arrayBuffer());
     const more=offset+b.length<f.size;
     let text;
     try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b,{stream:!!(request.md&&more)})}catch{throw fail('UNSUPPORTED_ENCODING')}
     const read=request.md?bytes.encode(text).byteLength:b.length;
     if(more&&!read)throw fail('INVALID_RANGE');
     await verify();
     return {text,bytes:read,offset,total:f.size,truncated:offset+read<f.size,
      ...(request.md?{mode:'STREAM',next:offset+read<f.size?offset+read:null,...(version?{version}:{})}:{})};
    }
   }
   if(action==='file.read'||action==='file.execute'){
    const f=readSnapshot??await (await file()).getFile();if(args['if-version'])await checkVersion(f);size(f.size);guard();
    const data=await f.arrayBuffer();size(data.byteLength);await verify();
    if(action==='file.execute'){
     if(args.executor!=='sha256')throw fail('NOT_SUPPORTED');
     const digest=await crypto.subtle.digest('SHA-256',data);await verify();
     return {bytes:data.byteLength,sha256:[...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,'0')).join('')};
    }
    if(args.encoding==='base64'){
     size(Math.ceil(data.byteLength/3)*4);
     const view=new Uint8Array(data);let str='';
     for(let i=0;i<view.length;i+=32768)str+=String.fromCharCode(...view.subarray(i,i+32768));
     return {bytes:data.byteLength,encoding:'base64',data:btoa(str)};
    }
    // Direct text is lossless UTF-8; binary can be requested explicitly as base64.
    let text;try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data);}catch{throw fail('UNSUPPORTED_ENCODING');}
    return {bytes:data.byteLength,text};
   }
   if(action==='fold.list'){
    const dir=await directory(path);if(dir.kind!=='directory')throw fail('INVALID_PATH');
    const entries=[];let total=2;
    for await(const [name,h] of dir.entries()){
     guard();
     if((await readPolicy(childId(id,name))).R!=='A')continue;
     const item={name,kind:h.kind,resource_id:childId(id,name)};
     total+=bytes.encode(JSON.stringify(item)).length+1;size(total);entries.push(item);
    }
    await verify();return {entries,bytes:total};
   }
   if(action==='fold.create'){
    if(!path.length)throw fail('INVALID_PATH');
    const dir=await directory(path.slice(0,-1));
    try{await dir.getDirectoryHandle(path.at(-1));await verify();return {created:false,alreadyExists:true};}
    catch(e){if(e.name!=='NotFoundError')throw e;}
    await verify();context.markMutation();await dir.getDirectoryHandle(path.at(-1),{create:true});return {created:true};
   }
   if(action==='fold.delete'){
    const parent=await directory(path.slice(0,-1)),name=path.at(-1);
    const dir=await parent.getDirectoryHandle(name);
    for await(const item of dir.entries())throw fail('DIRECTORY_NOT_EMPTY');
    await verify();
    if(!await dir.isSameEntry(await parent.getDirectoryHandle(name)))throw fail('CONFLICT');
    await verify();context.markMutation();await parent.removeEntry(name,{recursive:false});return {deleted:true};
   }
   if(action==='file.delete'){
    if(!path.length||args.confirm!=='yes')throw fail('NOT_SUPPORTED');
    const parent=await directory(path.slice(0,-1)),h=await parent.getFileHandle(path.at(-1));
    const original=await h.getFile(),before=stamp(original);if(args['if-version'])await checkVersion(original);await verify();
    await confirmMounted(h,file,before,{requiresVersion:!!args['if-version']});
    context.markMutation();await parent.removeEntry(path.at(-1),{recursive:false});return {deleted:true};
   }
   if(action==='file.create'){
    if(request.md&&args.data?.includes('\0'))throw fail('ARTIFACT_INVALID_MARKDOWN');
    if(!path.length||initial.kind!=='directory')throw fail('INVALID_PATH');
    let data;
    try{data=args.encoding==='base64'?Uint8Array.from(atob(args.data??''),c=>c.charCodeAt(0)):bytes.encode(args.data??'');}catch{throw fail('INVALID_ARGUMENT');}
    size(data.length);
    if(request.pdf&&new TextDecoder().decode(data.subarray(0,5))!=='%PDF-')throw fail('PDF_INVALID_OUTPUT');
    const mode=(request.md||request.pdf)?route({size:data.length,limit:max}):null;
    const parent=await directory(path.slice(0,-1)),name=path.at(-1);
    async function assertAbsent(){
     try{await parent.getFileHandle(name);throw fail('FILE_ALREADY_EXISTS');}
     catch(e){if(e.name==='TypeMismatchError')throw fail('FILE_ALREADY_EXISTS');if(e.name!=='NotFoundError')throw e;}
    }
    await assertAbsent();await verify();await assertAbsent();context.markMutation();
    let h,stream,before,committed=false;
    try{
     h=await parent.getFileHandle(name,{create:true});
     const original=await h.getFile();before=stamp(original);
     if(original.size!==0)throw fail('CONFLICT');
     if(typeof h.createWritable!=='function')throw fail('NOT_SUPPORTED');
     stream=await h.createWritable({keepExistingData:false,mode:'exclusive'});
     if(mode==='STREAM')await writeMarkdownBlob(new Blob([data]),stream,{verify,progress});
     else await stream.write(data);
     await confirmMounted(h,file,before);
     if(mode==='STREAM')progress('COMMITTING',data.length,data.length);
     await stream.close();committed=true;
     // No separate ACL write: the registry resolves effective ancestor rights by path.
     return {created:true,bytes:data.length,resource:id,...(mode?{mode}:{})};
    }catch(error){
     if(stream&&!committed)try{await stream.abort();}catch{/* only remove a verified untouched entry */}
     if(h&&before&&!committed&&error.code!=='CONFLICT'){
      try{
       const now=await cap(args.resource),latest=await parent.getFileHandle(name);
       if(now.revision!==initial.revision||now.handle!==root||!await h.isSameEntry(latest)||stamp(await latest.getFile())!==before)throw fail('CONFLICT');
       if(await root.queryPermission({mode:'readwrite'})!=='granted')throw fail('BROWSER_PERMISSION_REQUIRED');
       await parent.removeEntry(name,{recursive:false});context.markRolledBack?.();
      }catch{throw fail('CREATE_ROLLBACK_UNCERTAIN');}
     }
     throw error;
    }
   }
   if(action==='file.write'||action==='file.append'||action==='document.patch'){
    if(request.md&&args.data?.includes('\0'))throw fail('ARTIFACT_INVALID_MARKDOWN');
    let data;
    if(args.encoding==='base64'){try{data=Uint8Array.from(atob(args.data),c=>c.charCodeAt(0));}catch{throw fail('INVALID_ARGUMENT');}}
    else data=bytes.encode(args.data);
    size(data.length);
    if(request.pdf&&new TextDecoder().decode(data.subarray(0,5))!=='%PDF-')throw fail('PDF_INVALID_OUTPUT');
    let h;
    if(path.length){
     const parent=await directory(path.slice(0,-1));
     try{h=await parent.getFileHandle(path.at(-1));}
     catch(e){if(e.name==='NotFoundError')throw fail('FILE_NOT_FOUND');throw e;}
    }else h=await file();
    const original=await h.getFile(),before=stamp(original);await verify();
    if(typeof h.createWritable!=='function')throw fail('NOT_SUPPORTED');
    const append=action==='file.append',patch=action==='document.patch';
    const total=(append?original.size:0)+data.length;
    const mode=patch?'STREAM':(request.md||request.pdf)?route({size:total,limit:max}):null;
    if(mode==='STREAM'&&!patch&&total>policy.stageBytes)throw fail('STREAM_SIZE_LIMIT');
    if(request.md&&mode==='STREAM'&&typeof context.actorId==='string'&&context.actorId){
     const options={keepExistingData:false,mode:'exclusive'};
     return await resumeMarkdownWrite({
      scope:[context.actorId,request.agentSession??null,id,initial.revision,path],
      base:args['if-version'],descriptor:[action,args.offset??null,args.length??null,digest(data)],
      current:()=>readMountedSnapshot({handle:h,resolve:file,verify}),
      verifyMountedVersion:expected=>readMountedSnapshot({handle:h,resolve:file,verify,conflict:'STREAM_VERSION_CONFLICT',
       compare:async snapshot=>{if(await scan(snapshot,{verify})!==expected)throw fail('STREAM_VERSION_CONFLICT')}}),
      async prepare(live){const blob=patch?await patchBlob(live,args):new Blob(append?[live,data]:[data]);return {blob,resultBytes:patch?blob.size:data.length};},
      writer:()=>h.createWritable(options),verify,progress,markMutation:context.markMutation
     });
    }
    if(args['if-version'])await checkVersion(original);await verify();
    const stream=await h.createWritable({keepExistingData:false,mode:'exclusive'});let committed=false;
    try{
     let written=data.length;
     if(patch)written=await patchSource(original,args,stream,{verify,progress});
     else if(mode==='STREAM'){
      await writeMarkdownBlob(new Blob(append?[original,data]:[data]),stream,{verify,progress});
     }else{
      if(append){
       const hash=await scan(original,{verify,progress,phase:'REASSEMBLING',consume:block=>stream.write(block)});
       if(hash!==args['if-version'])throw fail('STREAM_VERSION_CONFLICT');
      }
      await stream.write(data);
     }
     await confirmMounted(h,file,before,{requiresVersion:!!args['if-version']});
     context.markMutation();
     if(mode==='STREAM')progress('COMMITTING',patch?written:total,patch?written:total);
     await stream.close();committed=true;
     return {bytes:written,written:true,...(mode?{mode,totalBytes:patch?written:total}:{})};
    }finally{if(!committed)try{await stream.abort();}catch{/* outcome is not claimed rolled back */}}
   }
   throw fail('UNKNOWN_COMMAND');
  }catch(error){const err=typeof error.code==='string'?error:fail(known.get(error.name)||'IO_ERROR');err.source=source;throw err;}
 }
 return Object.freeze({execute});
}

