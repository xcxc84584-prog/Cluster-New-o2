// Shared MainCore policy; secrets remain Worker bindings.
export const POLICY = Object.freeze({visitorSeconds:7*86400, logLimit:250, logWriteBatch:250, schemaVersion:1});
export const ROUTES = Object.freeze({guest:'/api/v1/auth/visitor',logs:'/api/v1/log/system'});

// Product releases use V1, V2, V3...; increment by one per release.
export const APP_VERSION = 'V41';
export const TOOLBAR_COLLAPSE_MS = 200;

export {CHAT_POLICY,PROFILE_VERSION,PROFILE_PARAMETERS,PROFILE_LEVELS,DEFAULT_PROFILE,MODEL_MODES,LPS_POLICY} from '../../../modules/core/ai-main-core.mjs';

// Admin log protocol: bounded read batches; no client-specified resource ceilings.
export const ADMIN_POLICY = Object.freeze({
  sessionSeconds:1800, passwordMinBytes:16, passwordMaxBytes:1024,
  loginWindowSeconds:600, loginPerSubject:5, loginGlobal:30,
  bodyBytes:16384, filters:16, queryChars:200, pageSize:25, exportSize:100,
  statisticsHours:24, statisticsScan:5000, queryScan:1000,
  summaryCacheMs:5000, summaryCacheEntries:24, summaryConcurrent:4, scrollLookaheadPx:2
});
