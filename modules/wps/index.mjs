import {childId} from '../permission-registry/resource-id.mjs';
import {COMMANDS,commandFor,usage,fail} from '../command-core/registry.mjs';
const source='modules/wps/index.mjs';
const known=new Map([['NotFoundError','MOUNT_LOST'],['NotAllowedError','BROWSER_PERMISSION_REQUIRED'],['SecurityError','BROWSER_PERMISSION_REQUIRED'],['TypeMismatchError','INVALID_PATH'],['InvalidModificationError','CONFLICT'],['AbortError','CANCELLED']]);
const bytes=new TextEncoder();
const requiredMode=op=>['W','D','WX'].includes(op)?'readwrite':'read';
const stamp=f=>[f.size,f.lastModified].join(':');
// Trusted data-operation verifier. Linker only checks the API contract.
export function createWps({permissions,mounts}){
 async function execute(request,context){
  const {action,args}=request,{guard,settings}=context;
  const max=settings.limitMiB*1048576;
  function size(n){if(n>max)throw fail('DIRECT_LIMIT_EXCEEDED');}
  async function cap(id){
   try{return await mounts.capability(id);}catch{throw fail('MOUNT_LOST');}
  }
  try{
   guard();if(context.verifyRemote)await context.verifyRemote();guard();
   if(action==='system.status')return {engine:'WPS',mode:'DIRECT',settings,capabilities:['read','write','sha256','delete','list','create'],streaming:false,collab:false,lps:false};
   if(action==='command.list')return {commands:COMMANDS.map(c=>({command:c.id,usage:usage(c)}))};
   if(action==='mount.list'){const result=await mounts.list();if(context.verifyRemote)await context.verifyRemote();guard();size(bytes.encode(JSON.stringify(result)).length);return {mounts:result};}
   const path=args.path?.split('/')||[];
   let id=args.resource;
   for(const part of path)id=childId(id,part);
   const initial=await cap(args.resource),root=initial.handle;
   if(path.length&&initial.kind!=='directory')throw fail('INVALID_PATH');
   if(action==='permission.get'){const policy=await permissions.get(id);if(context.verifyRemote)await context.verifyRemote();guard();return {resource:id,policy};}
   const op=commandFor(request.command).operation;
   const needed=op==='X'?['R','X']:op==='WX'?['W','X']:[op];
   const parentId=action==='file.create'?path.slice(0,-1).reduce(childId,args.resource):null;
   const parentPolicy=parentId?await permissions.get(parentId):null;
   if(parentPolicy&&needed.some(right=>parentPolicy[right]==='-'))throw fail('RWXD_DENIED');
   const current=await permissions.get(id);const consent=new Set();
   for(const right of needed){
    if(current[right]==='-')throw fail('RWXD_DENIED');
    if(current[right]==='Q'){
     if(!await context.approve({kind:'resource',operation:right,resource:id}))throw fail('RWXD_DENIED');
     consent.add(right);
    }
   }
   async function verify({recover=false}={}){
    guard();if(context.verifyRemote)await context.verifyRemote();guard();
    const p=await permissions.get(id);
    if(parentId){const parent=await permissions.get(parentId);if(needed.some(right=>parent[right]!==parentPolicy[right]||parent[right]==='-'))throw fail('RWXD_DENIED');}
    for(const right of needed)if(p[right]!==current[right]||p[right]==='-'||p[right]==='Q'&&!consent.has(right))throw fail('RWXD_DENIED');
    const now=await cap(args.resource);
    if(now.revision!==initial.revision||now.handle!==root)throw fail('MOUNT_CHANGED');
    if(typeof root.queryPermission!=='function')throw fail('NOT_SUPPORTED');
    const opts={mode:requiredMode(op)};
    if(await root.queryPermission(opts)!=='granted'){
     if(recover&&opts.mode==='readwrite'){
      // Background requests may fail because only a real user gesture can grant access.
      try{await root.requestPermission?.(opts);}catch{/* prompt in trusted UI below */}
      guard();
      if(await root.queryPermission(opts)!=='granted'){
       if(!await context.approve({kind:'browser',operation:op,resource:args.resource,requestPermission:()=>root.requestPermission(opts)}))throw fail('BROWSER_PERMISSION_REQUIRED');
      }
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
   if(action==='file.read'||action==='file.execute'){
    const h=await file(),f=await h.getFile();size(f.size);guard();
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
   if(action==='file.delete'){
    if(!path.length||args.confirm!=='yes')throw fail('NOT_SUPPORTED');
    const parent=await directory(path.slice(0,-1)),h=await parent.getFileHandle(path.at(-1));
    const before=stamp(await h.getFile());await verify();
    const latest=await parent.getFileHandle(path.at(-1));
    if(!await h.isSameEntry(latest)||stamp(await latest.getFile())!==before)throw fail('CONFLICT');
    await verify();context.markMutation();await parent.removeEntry(path.at(-1),{recursive:false});return {deleted:true};
   }
   if(action==='file.create'){
    if(!path.length||initial.kind!=='directory')throw fail('INVALID_PATH');
    let data;
    try{data=args.encoding==='base64'?Uint8Array.from(atob(args.data??''),c=>c.charCodeAt(0)):bytes.encode(args.data??'');}catch{throw fail('INVALID_ARGUMENT');}
    size(data.length);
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
     await stream.write(data);await verify();
     const latest=await parent.getFileHandle(name);
     if(!await h.isSameEntry(latest)||stamp(await latest.getFile())!==before)throw fail('CONFLICT');
     await verify();await stream.close();committed=true;
     // No separate ACL write: the registry resolves effective ancestor rights by path.
     return {created:true,bytes:data.length,resource:id};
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
   if(action==='file.write'){
    let data;
    if(args.encoding==='base64'){try{data=Uint8Array.from(atob(args.data),c=>c.charCodeAt(0));}catch{throw fail('INVALID_ARGUMENT');}}
    else data=bytes.encode(args.data);
    size(data.length);
    let h;
    if(path.length){
     const parent=await directory(path.slice(0,-1));
     try{h=await parent.getFileHandle(path.at(-1));}
     catch(e){if(e.name==='NotFoundError')throw fail('FILE_NOT_FOUND');throw e;}
    }else h=await file();
    const before=stamp(await h.getFile());await verify();
    if(typeof h.createWritable!=='function')throw fail('NOT_SUPPORTED');
    const stream=await h.createWritable({keepExistingData:false});let committed=false;
    try{
     await stream.write(data);await verify();
     const latest=await file();
     if(!await h.isSameEntry(latest)||stamp(await latest.getFile())!==before)throw fail('CONFLICT');
     await verify();context.markMutation();await stream.close();committed=true;
     return {bytes:data.length,written:true};
    }finally{if(!committed)try{await stream.abort();}catch{/* outcome is not claimed rolled back */}}
   }
   throw fail('UNKNOWN_COMMAND');
  }catch(error){const err=error.code?error:fail(known.get(error.name)||'IO_ERROR');err.source=source;throw err;}
 }
 return Object.freeze({execute});
}
