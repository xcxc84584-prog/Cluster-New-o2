import {ARTIFACT_ASSET_PATHS} from './artifact-assets.mjs';
import {PLUGIN_ASSET_PATHS} from './plugin-assets.mjs';
import {CODE_EDITOR_ASSET_PATHS,isCodeMirrorAssetPath,isImmutableCodeMirrorAsset,isCacheableCodeEditorAsset} from './code-editor-assets.mjs';
import {LPS_ASSET_PATHS} from './lps-assets.mjs';
import {EXTENSION_ASSET_PATHS} from './extension-assets.mjs';
import {lpsRoute} from './lps-api.mjs';
import {databaseAdminRoute} from './plugins/database-admin-api.mjs';
import {databasePluginFor} from './plugins/database/index.mjs';
import {chatRoute,recoverQueuedChatTasks,parseOutputCaps} from './plugins/chat-api.mjs';
import {createChatRepository} from './plugins/chat-repository.mjs';
import {adminCatalogsFor} from './plugins/admin-catalog-api.mjs';
import {CHAT_BG_RETENTION_MAX_MS,getEffectiveChatConfig} from './plugins/chat-admin-registration.mjs';
import {collabRoute} from './plugins/collab-api.mjs';
import {systemEvent} from './log-contract.mjs';
import {oauthPaths,oauthRoute} from './mcp-oauth.mjs';
import {agentRoute} from './agent.mjs';
import {configured,storeFor} from './google-store.mjs';
import {beginGoogle,finishGoogle,sessionToken,digest,cookie,SESSION} from './google-oauth.mjs';

import {ROUTES,APP_VERSION} from './core/main-core.mjs';
import {enterVisitor,visitorCookies} from './plugins/visitor/task.mjs';

const SESSION_ACTIONS = new Set(['/api/v1/auth/session','/api/v1/auth/logout']);
const HTML = new Map([['/','/signin.html'],['/signin','/signin.html'],['/cloud/workspace','/workspace.html'],['/database','/workspace.html']]);
const STATIC = new Set([...['panel.html','ai-error-contract.mjs','ai-task-contract.mjs','ai-transport.mjs','provider-sse.mjs','local-byok.mjs','openai-responses-contract.mjs','extension-ai-service.mjs','pure-model-contract.mjs','extension-documents.mjs','chat-service.mjs','room-replica.mjs','local-task-runtime.mjs','live-queue.mjs','progress-engine.mjs','loading.mjs','thumbnail-worker.mjs','modal-interaction.mjs','viewer-zoom.mjs','viewer-shell.mjs','viewer-service.mjs','html-preview.mjs','html-preview-frame.html','composer-clipboard.mjs','text-overflow.mjs','artifact-host.mjs','markdown-viewer.mjs','text-viewer.mjs','text-viewer.css','markdown-math-layout.mjs','markdown-viewer.css','pdf-viewer.mjs','pdf-memory.mjs','document-index.mjs','pdf-viewer.css','pdf-render.mjs','pdf-analysis.mjs','pdf-review-page.mjs','linker.mjs','storage.mjs','stream-checkpoint.mjs','history.mjs','history-zip.mjs','history.css','usage-ledger.mjs','attachment-cards.css','attachment-cards.mjs','image-viewer.mjs','image-viewer.css','wps-linker.mjs','markdown-parser/task.mjs','markdown-parser/math.mjs','markdown-parser/fonts/stix-two-math.woff2','markdown-parser/fonts/OFL.txt','markdown-parser/vendor/katex-0.19.1.mjs','markdown-parser/svg.mjs','markdown-parser/diagram.mjs','markdown-parser/diagram-frame.html','markdown-parser/diagram-frame.js','ai-chat-interface/task.mjs','ai-io-processor/input.mjs','ai-io-processor/output.mjs','ai-io-processor/model-attachments.mjs'].map(name=>'/assets/chat/'+name),'/assets/theme.js','/assets/style.js','/assets/appearance.css','/assets/starlight.css','/assets/starlight.js','/assets/portal.js','/assets/cloud-workspace.js','/assets/database-management.mjs','/assets/database-management.css','/assets/admin-catalog.mjs','/assets/admin-catalog.css','/assets/workspace-sidebar.js','/assets/user-log.js','/assets/favicon.svg','/assets/permission-host.mjs','/assets/agent-bridge.mjs','/assets/chat/tool-activity.mjs','/assets/collab/factor.mjs','/assets/collab/native-merge.mjs','/assets/collab/agent-executor.mjs','/assets/collab/autonomous-orchestrator.mjs','/assets/runtime/tree.mjs','/assets/mermaid/mermaid.min.js','/assets/mermaid/LICENSE','/assets/md/document.mjs','/assets/md/write-journal.mjs','/assets/stream/core.mjs','/assets/stream/session.mjs','/assets/stream/storage.mjs','/assets/stream/vendor/sha256.mjs',
  ...['index.mjs','resource-id.mjs','inheritance.mjs','storage.mjs','mounts.mjs','mount-storage.mjs','bridge.mjs','panel.mjs','panel.css'].map(name=>'/assets/permission-registry/'+name),
  ...['registry.mjs','policy.mjs','linker.mjs','index.mjs'].map(name=>'/assets/command-core/'+name),
  ...PLUGIN_ASSET_PATHS,
  ...CODE_EDITOR_ASSET_PATHS,
  ...LPS_ASSET_PATHS,
  ...EXTENSION_ASSET_PATHS,
  ...['compact-number.mjs','metering-engine.mjs','metering-state.mjs','ai-main-core.mjs','ai-profile.mjs','resource-policy-linker.mjs','execution-contract.mjs','collab-lps-logger.mjs'].map(n=>'/assets/core/'+n),...ARTIFACT_ASSET_PATHS,
  ...['index.mjs','panel.mjs','panel.css'].map(name=>'/assets/wps/'+name),'/assets/mind-map-note/index.mjs','/assets/mind-map-note/loading.mjs','/assets/mind-map-note/graph.mjs','/assets/mind-map-note/canvas.mjs','/assets/mind-map-note/canvas.css','/assets/mind-map-note/cli.mjs','/assets/mind-map-note/recycle.mjs','/assets/mind-map-note/recycle-ui.mjs',...['backup-format.mjs','backup-data.mjs','backup-store.mjs','backup-ui.mjs','backup-zip.mjs'].map(n=>'/assets/mind-map-note/'+n)]);
const headers = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
  'X-Frame-Options':'DENY','Permissions-Policy':'camera=(), microphone=(), geolocation=()'};
const json = (body,status=200,more={}) => Response.json(body,{status,headers:{...headers,...more}});
const error = (status,code,more) => json({status:'ERROR',error:{code}},status,more);
const ok = (output,more) => json({status:'OK',output},200,more);
const withCookies=(output,values)=>{
  const response=ok(output);
  for(const value of values)response.headers.append('Set-Cookie',value);
  return response;
};
const unavailable = () => error(503,'AUTH_UNAVAILABLE');
const missing = () => error(404,'ROUTE_NOT_FOUND');

async function sessionAction(request,url,db,env) {
  if (request.method !== 'POST') return error(405,'METHOD_NOT_ALLOWED');
  if (request.headers.get('Origin') !== url.origin) return error(403,'ACCESS_DENIED');
  const token = sessionToken(request);
  const clear = {'Set-Cookie':cookie(SESSION,'',0)};
  if (!token) return url.pathname.endsWith('/logout') ? ok({revoked:true},clear) : error(401,'AUTH_REQUIRED');
  try {
    const hashed = await digest(token);
    if (url.pathname.endsWith('/logout')) {
      const account=await db.session(hashed);
      const remembered=account?.kind==='visitor'?(await visitorCookies(request,db,token))[1]:null;
      await db.logout(hashed);
      if(account?.kind!=='visitor')await systemEvent(db,account?.id,'GOOGLE_SIGN_OUT','SUCCESS',{category:'SECURITY',source:'backend/src/index.mjs'});
      return withCookies({revoked:true},[clear['Set-Cookie'],...(remembered?[remembered]:[])]);

    }
    const account = await db.session(hashed);
    if(!account)return error(401,'AUTH_REQUIRED',clear);
    // Keep explicit provider gateways on the Worker route. Local direct
    // applies only to personal OpenAI keys, never shared/Web credentials.
    const outputCaps=parseOutputCaps(env?.AI_OUTPUT_CAPS);
    const localByok=env?.O2_LOCAL_BYOK==='1'&&!env.CHAT_AI_GATEWAY_URL&&outputCaps!==null
      ?{enabled:true,outputCaps,nativeWeb:env.O2_NATIVE_WEB_SEARCH==='1',visionModels:typeof env.AI_PDF_VISION_MODELS==='string'?env.AI_PDF_VISION_MODELS.split(',').map(x=>x.trim()):[]}:null;
    const output=localByok?{...account,localByok}:account;
    return account.kind==='visitor'?withCookies(output,await visitorCookies(request,db,token)):ok(output);
  } catch { return unavailable(); }
}

export function makeWorker(createStore = storeFor, exchange, databasePluginFactory, adminCatalogFactory) {
  const ready = async db => {try{return !!db && await db.ready()}catch{return false}};
  return {
    async scheduled(_event,env){
      if(_event?.cron==='* * * * *'){
        if(env.CHAT_DB02_ENABLED!=='1')return;
        try{
          await recoverQueuedChatTasks(env,createChatRepository(env,null,databasePluginFactory),()=>
            getEffectiveChatConfig(env,{catalogs:(adminCatalogFactory||adminCatalogsFor)(env,databasePluginFactory||databasePluginFor),requireAuthoritative:true,fresh:true}));
        }catch{console.error(JSON.stringify({event:'CHAT_BG_RECOVERY_FAILED',code:'CHAT_STORAGE_UNAVAILABLE'}));}
        return;
      }
      // The existing DB00 sweeps retain their order and error semantics. DB02
      // is independent: a rejected sweep or disabled DB00 auth must not block it.
      const original=async()=>{
        if(!configured(env))return;
        const db=createStore(env);await db.agent.sweep();await db.lps?.sweep?.();await db.sweepChatTasks?.();
      };
      const scheduler=async()=>{
        if(env.DATABASE_PLUGIN_SCHEDULER_ENABLED!=='1'||env.DATABASE_PLUGIN_ENABLED==='0')return;
        try{
          const plugin=(databasePluginFactory||databasePluginFor)(env);
          const outcome=await plugin.runScheduledTick();
          if(outcome?.sync&&outcome.sync.status!=='disabled'&&outcome.sync.status!=='busy'){
            // Safe counts only: never emit source event payloads or endpoints.
            console.info(JSON.stringify({event:'DB_PLUGIN_SYNC_TICK',status:outcome.sync.status,lanes:(outcome.sync.lanes||[]).map(l=>({
              source:l.source,consumer:l.consumer,status:l.status,claimed:l.claimed,acked:l.acked,
              retry:l.retry,poison:l.poison,unknown:l.unknown,backlog:l.backlog,backlogLowerBound:l.backlogLowerBound,poisonBacklog:l.poisonBacklog,poisonLowerBound:l.poisonLowerBound
            }))}));
          }
          if(outcome?.permitRecovery&&(outcome.permitRecovery.released>0||outcome.permitRecovery.status==='unknown')){
            console.info(JSON.stringify({event:'DB_PLUGIN_PERMIT_RECOVERY',status:outcome.permitRecovery.status==='unknown'?'unknown':'ok',
              released:Number.isSafeInteger(outcome.permitRecovery.released)?outcome.permitRecovery.released:null}));
          }
          if((outcome?.status!=='ok'&&outcome?.status!=='disabled'&&outcome?.status!=='busy')||outcome?.unsupportedTypeCount>0){
            console.warn(JSON.stringify({event:'DB_PLUGIN_SCHEDULED_TICK',status:
              ['ok','not_ready','no_handlers','unsupported_handlers','unknown'].includes(outcome?.status)?outcome.status:'unavailable',
              ...(Number.isSafeInteger(outcome?.unknown)?{unknown:outcome.unknown}:{}),
              ...(Number.isSafeInteger(outcome?.unsupportedTypeCount)?{unsupportedTypeCount:outcome.unsupportedTypeCount}:{})}));
          }
        }catch(err){
          // Never log a provider message or environment/connection details.
          const code=['DB_PLUGIN_SCHEDULER_UNAVAILABLE','DB_PLUGIN_DEADLINE','DB_PLUGIN_NOT_READY','JOB_CLAIM_TYPE_MISMATCH','JOB_INPUT_INVALID'].includes(err?.code)?err.code:'DB_PLUGIN_SCHEDULED_FAILED';
          console.error(JSON.stringify({event:'DB_PLUGIN_SCHEDULED_TICK_FAILED',code}));
        }
      };
      const chatSweep=async()=>{
        if(env.CHAT_DB02_ENABLED!=='1')return;
        try{
          // This cron is the single DB02 Chat sweep owner. Fresh config is
          // required for destructive purges; if unavailable, retain terminal
          // rows for the maximum supported duration while fencing stale tasks.
          let retentionMs=CHAT_BG_RETENTION_MAX_MS;
          try{
            const cfg=await getEffectiveChatConfig(env,{catalogs:(adminCatalogFactory||adminCatalogsFor)(env,databasePluginFactory||databasePluginFor),requireAuthoritative:true,fresh:true});
            retentionMs=cfg.bgTaskRetentionMs;
          }catch{console.warn(JSON.stringify({event:'CHAT_DB02_SWEEP_RETENTION',code:'CHAT_STORAGE_UNAVAILABLE',retention:'maximum-safe'}));}
          await createChatRepository(env,null,databasePluginFactory).sweepChatTasks(retentionMs);
        }catch{console.error(JSON.stringify({event:'CHAT_DB02_SWEEP_FAILED',code:'CHAT_STORAGE_UNAVAILABLE'}));}
      };
      // Keep the DB00 promise rejection observable by the cron infrastructure.
      const [old]=await Promise.allSettled([original(),scheduler().finally(chatSweep)]);
      if(old.status==='rejected')throw old.reason;
    },
    async fetch(request,env,ctx) {
      const url = new URL(request.url);
      const path = url.pathname;
      const cloud = configured(env) && !!env.ASSETS && url.origin === env.O2_ORIGIN;
      const openDb = () => {try{return cloud ? createStore(env) : null}catch{return null}};
      if (path === '/health' && request.method === 'GET') {
        const available = await ready(openDb());
        return json({status:'OK',service:'cluster-new-o2-api',version:APP_VERSION,cloud_auth:available,database_verified:available,
          local_gateway_exposed:false});
      }
      if (!cloud) return missing();
      if(path.startsWith('/api/v1/database/'))return databaseAdminRoute(request,env,openDb(),databasePluginFactory,adminCatalogFactory);
      if(oauthPaths.has(path))return oauthRoute(request,env,openDb());
      if(path==='/api/v1/chat')return chatRoute(request,env,openDb(),{...(databasePluginFactory?{databasePluginFactory}:{}),...(env.CHAT_DB02_ENABLED==='1'?{adminCatalogs:(adminCatalogFactory||adminCatalogsFor)(env,databasePluginFactory||databasePluginFor)}:{}),...(typeof ctx?.waitUntil==='function'?{waitUntil:promise=>ctx.waitUntil(promise)}:{})});
      if(path==='/api/v1/collab')return collabRoute(request,env,openDb());
      if(path==='/api/v1/lps'||path.startsWith('/api/v1/lps/device/'))return lpsRoute(request,env,openDb());
      if(path==='/mcp'||path==='/api/v1/agent')return agentRoute(request,env,openDb());
      if(path===ROUTES.guest || path===ROUTES.logs) {
        if(request.method!=='POST') return error(405,'METHOD_NOT_ALLOWED');
        if(request.headers.get('Origin')!==url.origin) return error(403,'ACCESS_DENIED');
        const db=openDb();
        try {
          if(path===ROUTES.guest) {
            const {account,cookies:issued}=await enterVisitor(request,db);
            return withCookies(account,issued);
          }
          const token=sessionToken(request);
          if(!token) return error(401,'AUTH_REQUIRED');
          const hashed=await digest(token);
          const account=await db.session(hashed);
          if(!account) return error(401,'AUTH_REQUIRED');
          const logs=await db.systemLogs(hashed);
          return account.kind==='visitor'?withCookies(logs,await visitorCookies(request,db,token)):ok(logs);
        } catch {return error(503,path===ROUTES.guest?'VISITOR_UNAVAILABLE':'LOG_UNAVAILABLE');}
      }
      if (SESSION_ACTIONS.has(path)) return sessionAction(request,url,openDb(),env);
      if (request.method !== 'GET') return missing();
      if (path === '/auth/google/start' || path === '/auth/google/callback') {
        const db = openDb();
        if (!await ready(db)) return unavailable();
        return path.endsWith('/start') ? beginGoogle(env) : finishGoogle(request,env,db,exchange);
      }
      if (STATIC.has(path)||isCodeMirrorAssetPath(path)||/^\/assets\/typst\/(?:compiler\.mjs|manifest\.json|wasm-[0-9]+\.bin|NotoSansCJK-(?:Regular|Bold)\.ttc|math\.ttf|FONT-LICENSE|MATH-LICENSE|COMPILER-LICENSE)$/.test(path)||/^\/assets\/pdfjs\/(?:pdf(?:\.worker)?\.min\.mjs|LICENSE|(?:cmaps|standard_fonts|wasm|iccs)\/[a-zA-Z0-9_.-]+)$/.test(path)) {const asset=await env.ASSETS.fetch(request);if(path==='/assets/artifact/pdf-worker.mjs')return new Response(asset.body,{status:asset.status,headers:{...headers,'Content-Type':'text/javascript','Content-Security-Policy':"default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'none'; object-src 'none'; base-uri 'none'"}});if(path==='/assets/chat/thumbnail-worker.mjs')return new Response(asset.body,{status:asset.status,headers:{...headers,'Content-Type':'text/javascript','Content-Security-Policy':"default-src 'none'; script-src 'self'; connect-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'"}});if(path==='/assets/chat/markdown-parser/diagram-frame.html')return new Response(asset.body,{status:asset.status,headers:{...headers,'X-Frame-Options':'SAMEORIGIN','Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"sandbox allow-scripts; default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"}});if(path==='/assets/extensions/sandbox-frame.html')return new Response(asset.body,{status:asset.status,headers:{...headers,'X-Frame-Options':'SAMEORIGIN','Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline' blob:; style-src 'unsafe-inline' blob:; img-src data: blob:; font-src data: blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"}});if(path==='/assets/chat/html-preview-frame.html')return new Response(asset.body,{status:asset.status,headers:{...headers,'X-Frame-Options':'SAMEORIGIN','Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src data:; frame-ancestors 'self'"}});if(path==='/assets/chat/panel.html')return new Response(asset.body,{status:asset.status,headers:{...headers,'X-Frame-Options':'SAMEORIGIN','Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self' https://api.openai.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"}});if(isCacheableCodeEditorAsset(path)&&asset.status===200){const cc=isImmutableCodeMirrorAsset(path)?'public, max-age=31536000, immutable':'public, max-age=0, must-revalidate';const ct=asset.headers.get('Content-Type')||(/\.m?js$/.test(path)?'text/javascript':path.endsWith('.css')?'text/css':path.endsWith('.json')?'application/json':'text/plain; charset=utf-8');let etag=asset.headers.get('ETag');let body=asset.body;if(!etag){const bytes=await asset.arrayBuffer();const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('').slice(0,32);etag='"'+hash+'"';body=bytes;}const outHeaders={'Cache-Control':cc,'Content-Type':ct,'ETag':etag,'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};const inm=request.headers.get('If-None-Match');if(inm&&inm.split(',').map(x=>x.trim()).some(x=>x==='*'||x===etag||x==='W/'+etag))return new Response(null,{status:304,headers:outHeaders});return new Response(body,{status:200,headers:outHeaders});}return asset;}
      if (!HTML.has(path)) return missing();
      if (path === '/cloud/workspace' && !sessionToken(request)) {
        return new Response(null,{status:303,headers:{...headers,Location:'/signin'}});
      }
      const asset = await env.ASSETS.fetch(new Request(new URL(HTML.get(path),url)));
      return new Response(asset.body,{status:asset.status,headers:{...headers,'Content-Type':'text/html; charset=utf-8',
        'Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}});
    }
  };
}
export { ChatTaskAgent } from './plugins/cloudflare-chat-agent.mjs';
export default makeWorker();


