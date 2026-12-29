// MainCore AI parameter domain. This file is shared verbatim with the Worker and
// browser. It contains static policy only: never credentials or user settings.
const KiB=1024, MiB=1024*KiB, second=1000, minute=60*second;
export const PROFILE_VERSION='3';
export const PROFILE_LEVELS=Object.freeze(['L0','L1','L2','L3','L4','L5','L6','L7','INF']);
export const DEFAULT_PROFILE='L3';
export const MODEL_MODES=Object.freeze(['none','web','luna','sol','custom']);
export const STORAGE_POLICY=Object.freeze({attachmentUploadBytes:20*MiB,attachmentPendingBytes:32*MiB,attachmentGroupFiles:64,markdownAttachmentChunkBytes:384*KiB,artifactFileBytes:16*MiB,artifactRoomBytes:128*MiB,artifactDocuments:96});
export const RENDER_POLICY=Object.freeze({markdownRenderBytes:2*MiB,markdownSourcePreviewBytes:512*KiB,markdownMathReflowNodes:160,markdownMathReflowBatch:24,pdfCanvasPixels:4*MiB,pdfMaxPages:2000,pdfOpenTimeoutMs:60000,
 pdfViewer:Object.freeze({low:Object.freeze({canvasBytes:32*MiB,dpr:1.5,marginPx:0}),standard:Object.freeze({canvasBytes:64*MiB,dpr:2,marginPx:420}),high:Object.freeze({canvasBytes:128*MiB,dpr:3,marginPx:760})}),
 pdfIndex:Object.freeze({schema:1,pageBytes:128*KiB,memoryBytes:2*MiB,diskBytes:16*MiB,maxEntries:4096,maxIdentifiers:8})
});
export const CHAT_LOADING_POLICY=Object.freeze({pageMessages:20,chatRowsLow:80,chatRowsHigh:120,virtualRowsMin:20,virtualRowsMax:40,virtualOverscan:8,virtualEstimatePx:84,virtualHeightEntries:1024,libraryRowsLow:30,libraryRowsHigh:60,thumbnailSide:256,inlineSide:512,previewSide:1280,thumbnailMemoryBytes:32*MiB,thumbnailMemoryEntries:256,thumbnailDiskBytes:128*MiB,thumbnailDiskEntries:1024,thumbnailMaxBytes:2*MiB,thumbnailWorkersLow:1,thumbnailWorkersHigh:2,thumbnailTimeoutMs:15000,markdownCacheBytes:8*MiB,markdownCacheEntries:128,markdownCacheSourceChars:65536,markdownCacheNodes:1000});
export const NOTE_BACKUP_POLICY=Object.freeze({chunkBytes:256*KiB,yieldMs:12,probeMs:10000,notes:2000,syncPage:6,syncScan:32,records:40000,nodes:10000,chain:64,messages:10000});
export const MINDMAP_POLICY=Object.freeze({tile:256,width:184,height:72,limit:240,page:50,batch:100,degree:64,maxCoordinate:1048576,minZoom:.35,maxZoom:3,overscan:160,maxTiles:512,cache:480});
export const NOTE_LOADING_POLICY=Object.freeze({page:20,cache:100,overscan:6,rowHeight:76,scan:128,migration:64,debounce:160,openMs:10000});
export const RECYCLE_LOADING_POLICY=Object.freeze({page:6,debounce:160,prefetchPx:72,yieldMs:24});
export const CHAT_REPLICA_POLICY=Object.freeze({version:1,takeoverWaitMs:2500,patchRows:64});
export const TRANSFER_POLICY=Object.freeze({threshold:8*MiB,chunkBytes:MiB,inflight:1,retries:3,previewBytes:64*KiB,stageBytes:256*MiB,stagingReserveBytes:8*MiB,sessionMs:360000,pdfStageResumeMs:30*minute});
export const CHAT_POLICY=Object.freeze({
 models:Object.freeze({luna:'gpt-6-luna',sol:'gpt-6.2-sol'}),
 defaultWebModel:'gpt-6-luna',defaultMode:'web',guestLimit:10000,memberLimit:100000,
 // Higher levels now have real headroom. INF still has absolute safety limits.
 maxBodyBytes:16*MiB,maxCompletion:262144,unverifiedOutputCap:65536,maxHistory:2000,maxRounds:512,maxTools:1024,
 maxBufferedChatBytes:16*MiB,maxActiveChatStreams:16,maxActiveChatRequests:24,chatControlReserveBytes:64*KiB,maxChatControlBytes:8*KiB,maxProviderStreamBytes:32*MiB,maxProviderEventBytes:4*MiB,modelStreamBatchMs:20,modelStreamBatchChars:16*KiB,
 maxModelMs:600*second,maxTaskMs:480*minute,maxCallsPerResponse:16,maxProviderItems:64,
 maxToolArgumentBytes:1*MiB,maxToolResultBytes:512*KiB,maxArtifactCalls:1024,
 ...STORAGE_POLICY,...RENDER_POLICY,
 artifactQueue:48,artifactReceipts:512,artifactTaskCache:128,
 verifyMs:15*second,maxKeyLength:1024,maxModelIdLength:128,maxCallIdLength:200,
 maxArtifactRefs:8,taskRetentionMs:7*24*60*minute,taskActivePerActor:4,admissionSettlementGraceMs:minute,
 maxRepeatedTool:3,minOutputTokens:16,
 chainId:'CHAT_V2',streamCheckpointMs:350,
});
const p=CHAT_POLICY;
const spec=(id,unit,scope,hard,values)=>Object.freeze({id,dataType:'integer',unit,scope,
 defaultValue:values[PROFILE_LEVELS.indexOf(DEFAULT_PROFILE)],minimum:0,maximum:Math.max(...values.filter(v=>v!==null)),
 hardLimit:hard,profileVersion:PROFILE_VERSION,values:Object.freeze(values)});
export const PROFILE_PARAMETERS=Object.freeze([
 spec('outputTokens','token','request',p.maxCompletion,[512,4096,8192,16384,32768,65536,131072,262144,null]),
 spec('rounds','count','task',p.maxRounds,[1,8,16,32,64,128,256,512,null]),
 spec('history','message','request',p.maxHistory,[16,32,64,128,256,500,1000,2000,null]),
 spec('requestBytes','byte','request',p.maxBodyBytes,[128*KiB,MiB,2*MiB,4*MiB,8*MiB,16*MiB,32*MiB,64*MiB,null]),
 spec('tools','count','task',p.maxTools,[0,16,32,64,128,256,512,1024,null]),
 spec('artifactFileBytes','byte','file',p.artifactFileBytes,[0,64*KiB,256*KiB,512*KiB,MiB,2*MiB,8*MiB,16*MiB,null]),
 spec('artifactRoomBytes','byte','room',p.artifactRoomBytes,[0,MiB,4*MiB,8*MiB,16*MiB,32*MiB,64*MiB,128*MiB,null]),
 spec('modelMs','ms','request',p.maxModelMs,[30,90,180,240,300,420,540,600,null].map(v=>v===null?null:v*second)),
 spec('taskMs','ms','task',p.maxTaskMs,[1,5,15,30,60,120,240,480,null].map(v=>v===null?null:v*minute)),
]);
export const PROFILE_ERRORS=Object.freeze({
 invalid:'INVALID_AI_PROFILE',version:'AI_PROFILE_VERSION_MISMATCH',invalidModel:'INVALID_MODEL',
 budget:'AI_PROFILE_BUDGET_EXCEEDED',request:'AI_REQUEST_SIZE_LIMIT',history:'AI_HISTORY_LIMIT',
 rounds:'TOOL_ROUND_LIMIT',tools:'AI_TOOL_LIMIT',deadline:'AI_TASK_TIMEOUT',
 backpressure:'AI_REQUEST_BUSY',stream:'AI_STREAM_LIMIT',
 loop:'AI_TOOL_LOOP',snapshot:'AI_SNAPSHOT_MISMATCH',unknown:'UNKNOWN_OUTCOME',
});

export const INTERACTION_POLICY=Object.freeze({holdMs:480,movePx:9,actionMinWidth:48,actionMaxColumns:5,auditIntervalMs:1500});
export const PDF_COMPILER_POLICY=Object.freeze({deadlineMs:120000,guardIntervalMs:300,idleMs:15000,idleWasmBytes:256*MiB,maxJobs:8,desktopMemoryGiB:8,desktopConcurrency:2,assetBytes:128*1024*1024,sourceChars:16*MiB});
// Review is optional, revision-bound, and never a quality gate on its own.
export const PDF_VISION_POLICY=Object.freeze({levels:Object.freeze(['L7','INF']),maxReviewsPerTask:2,maxSide:1024,maxRangeBytes:512*KiB,maxBase64Chars:260000,timeoutMs:20000});
// Deterministic PDF layout analysis; semantic/vision capability is negotiated separately.
export const PDF_QUALITY_POLICY=Object.freeze({samplePages:12,repairAttempts:2,rasterSide:480,maxIssues:32,maxItems:20000,timeoutMs:90000,rangeBytes:65536,rasterCaps:Object.freeze([0,0,0,0,4,12,2000,2000,2000])});

export const PDF_TEMPLATE_POLICY=Object.freeze({maxPrompt:MiB,maxFile:16*MiB,maxTotal:64*MiB,maxTemplates:96,maxFiles:16,chunkBytes:64*KiB,featureCacheBytes:MiB,featureCacheEntries:64,analyzerVersion:2,analysisConfig:'default-v1'});


export const PDF_AUDIT_POLICY=Object.freeze({
 phases:Object.freeze(['TYPST_LOADING','TYPST_INIT','TYPST_COMPILE','VISUAL_CHECK','INSPECTING','SLICING','REASSEMBLING','TRANSFERRING','VERIFYING','WAIT_CHUNK','PAUSED','COMMITTING','COMMITTED','PDF_REPAIR','PDF_SOURCE_SAVED','PDF_TEMPLATE_LOADED','PDF_COMMITTING','PDF_COMMITTED','PDF_EXPORTING','PDF_EXPORTED','PDF_REVIEW_RENDERING','PDF_REVIEW_PAGE_READY']),
 events:Object.freeze(['PDF_COMPILE_START','PDF_COMPILE_END','PDF_WORKER_REUSE','PDF_WORKER_RELEASE','PDF_TEMPLATE_CACHE_HIT','PDF_TEMPLATE_CACHE_MISS','PDF_RESOURCE_BUDGET_EXCEEDED','PDF_STREAM_START','PDF_STREAM_COMMIT','PDF_QUALITY_ANALYZE','PDF_REVIEW_PAGE_READY','PDF_REPAIR_START','PDF_REPAIR_END']),
 qualityCompletions:Object.freeze(['FINISHED','INCOMPLETE','TIMED_OUT']),
 qualityStatuses:Object.freeze(['INCOMPLETE','REVIEW_REQUIRED','STRUCTURE_ONLY','NO_ISSUES_IN_SAMPLE','NO_HEURISTIC_ISSUES','TEXT_INVENTORY_ONLY']),
 maxCounter:65535
});

// L0..L7 limit total live subagents in one Main Agent tree to 2^L (Main excluded).
// INF imposes no level-based subagent count ceiling. Depth and direct-child caps
// are intentionally removed (PRD 06, PRD 07); deprecated keys remain accepted
// only for backward compatibility with legacy CLI factor storage.
export const COLLAB_LEVEL_MAX_SUBAGENTS=Object.freeze({L0:1,L1:2,L2:4,L3:8,L4:16,L5:32,L6:64,L7:128,INF:null});

// Collab factor schema: static defaults and hard safety boundaries.
export const COLLAB_FACTOR=Object.freeze({
 maxSubagents:Object.freeze({default:8,min:1,max:128}),
 maxAgentDepth:Object.freeze({default:3,min:0,max:12,deprecated:true}),
 maxChildAgents:Object.freeze({default:3,min:0,max:64,deprecated:true}),
 maxAgentsPerTree:Object.freeze({default:9,min:2,max:256}),
 maxConcurrentAgents:Object.freeze({default:4,min:1,max:32}),
 treeTokenBudget:Object.freeze({default:200000,min:1,max:5000000}),
 heartbeatSeconds:Object.freeze({default:15,min:5,max:300}),
 leaseSeconds:Object.freeze({default:60,min:15,max:1800}),
});

// Profile preferences are not execution authority. INF uses null ceilings and
// resolves against hard/system/account bounds before a tree is created.
const collabProfileKeys=['maxSubagents','maxAgentDepth','maxChildAgents','maxAgentsPerTree','maxConcurrentAgents','treeTokenBudget'];
const collabProfileRows=[
 [1,null,null,2,1,4096],
 [2,null,null,3,2,16000],
 [4,null,null,5,4,80000],
 [8,null,null,9,4,200000],
 [16,null,null,17,6,400000],
 [32,null,null,33,8,800000],
 [64,null,null,65,12,2000000],
 [128,null,null,129,16,5000000],
 [null,null,null,null,16,null],
];
export const COLLAB_PROFILE_FACTORS=Object.freeze(Object.fromEntries(PROFILE_LEVELS.map((level,i)=>[level,
 Object.freeze({...Object.fromEntries(collabProfileKeys.map((key,j)=>[key,collabProfileRows[i][j]])),heartbeatSeconds:15,leaseSeconds:60})])));

// Renewable collaboration work horizons are a sliding inactivity window,
 // not a total runtime cap. Actual provider/request/lease bounds still apply.
export const COLLAB_LIFECYCLE_POLICY=Object.freeze({
 version:1,minIdleWindowMs:2*minute,leaseSafetyMultiplier:2,maxWindowMs:24*60*minute,
 schedulerYieldEvery:64,awaitRefreshMs:10000,
});
// Unified actor admission policy: reserve outer Chat/control headroom out of
// CHAT_POLICY.taskActivePerActor without loosening hard concurrency limits.
export const COLLAB_ADMISSION_POLICY=Object.freeze({
 version:1,outerChatReserve:1,queueBaseMs:250,queueMaxMs:4000,queueJitterMs:120,
 maxWaitAttempts:64,maxWaitMs:2*minute,
});
// Static rendering limits are intentionally finite even at INF profile.
export const DIAGRAM_POLICY=Object.freeze({sourceChars:20000,svgChars:700000,maxQueue:24,timeoutMs:15000,cacheBytes:2*MiB,cacheEntries:16,svgSourceChars:256000,svgNodes:1600,svgDepth:32,svgIntrinsicSide:4096});

// Staging authority is not a capability to execute. Keep these hard ceilings
// aligned with the Collab database schema before exposing any trusted route.
export const COLLAB_AUTHORITY_POLICY=Object.freeze({maxTasksPerTree:256,maxSnapshotBytes:384*KiB,maxLifetimeMs:15*60*1000,maxDependencies:64});

// Staging lease references are short-lived and never outlive the lease.
export const COLLAB_CERTIFICATE_POLICY=Object.freeze({leaseTtlSeconds:60});

// Bounds for the staged System Log projection; mirror the ceiling in migration 015.
export const COLLAB_AUDIT_POLICY=Object.freeze({batchSize:32,maxBatchSize:128});

// Text Plugin V1.3 authority policy (Standard 11: MainCore is the single source
// of truth for thresholds, limits, polling cadence, and supported formats).
// Values are benchmark-tunable defaults, never hardcoded inside Task logic cores.
// Claim polling is a scheduling hint only; server session/fence verification
// remains authoritative and all active-task validation is unchanged.
export const AGENT_CLAIM_POLICY=Object.freeze({
 baseMs:second,idleStepMs:second,idleMaxMs:10*second,failureMaxMs:30*second,
 jitterMs:250,offlineMs:10*second,heartbeatMs:15*second,concurrency:4
});

export const TEXT_PLUGIN_POLICY=Object.freeze({
 schemaVersion:1,
 directBlobMaxBytes:64*KiB,
 chunkBytes:64*KiB,
 streamThresholdBytes:8*MiB,
 maxFileBytes:STORAGE_POLICY.artifactFileBytes,
 maxReadRangeBytes:512*KiB,
 maxDocuments:STORAGE_POLICY.artifactDocuments,
 maxHistoryVersions:32,
 maxOutboxBatch:32,
 maxOutboxLimit:128,
 collabSnapshotMaxBytes:900000,
 gcGraceMs:24*60*minute,
 rwxdaBits:5,
 pollIntervalsMs:Object.freeze({active:3000,waitingPermission:5000,idle:10000,agedMs:60*second,backoffFactor:1.5,backoffMax:15000,offlineMs:10000}),
 supportedExtensions:Object.freeze([
  '.txt','.log','.csv','.c','.cpp','.h','.hpp','.py','.js','.mjs','.cjs',
  '.ts','.tsx','.jsx','.html','.htm','.css','.svg','.json','.jsonl',
  '.xml','.yaml','.yml','.toml','.ini','.conf','.sql','.sh','.bat',
  '.rs','.go','.java','.kt','.swift','.cs','.rb','.php','.typ','.tex','.cfg'
 ]),
 sandboxExtensions:Object.freeze(['.html','.htm','.svg']),
});

// Unified logging policy contract (Standard 12). High-frequency PERF events may
// be sampled; SECURITY and COMMIT records must never be dropped by sampling.
export const PLUGIN_LOGGING_POLICY=Object.freeze({
 schemaVersion:1,
 categories:Object.freeze(['EC','HTTP','PERF','SECURITY']),
 severities:Object.freeze(['TRACE','DEBUG','INFO','WARN','ERROR','FATAL']),
 maxMessageChars:512,
 maxLocationChars:256,
 redactedKeys:Object.freeze(['authorization','cookie','set-cookie','api_key','apikey','token','secret','password','private_key','o2_flow_key','o2_database_url','content','text','payload']),
});

// Imagine x Web Plugin V1.2 authority policy (PRD-05, PRD-07, PRD-18, PRD-26).
// Never exceeds existing STORAGE_POLICY / CHAT_POLICY ceilings.
export const IMAGINE_WEB_POLICY=Object.freeze({
 schemaVersion:1,
 maxImageBytes:STORAGE_POLICY.attachmentUploadBytes,
 maxImageSide:16384,
 maxImagePixels:24000000,
 maxImagesPerTask:8,
 maxLocalResizePixels:16000000,
 maxWebSearchResults:20,
 maxWebFetchBytes:4*MiB,
 maxWebExtractChars:128*KiB,
 maxWebRedirects:5,
 webFetchTimeoutMs:15*second,
 imagineTimeoutMs:60*second,
 imagineModelDefault:'gpt-image-2.6-flare',
 imagineModels:Object.freeze(['gpt-image-2.6-flare','gpt-image-2.6-sunburst','gpt-image-2.5-flare','gpt-image-2.5-sunburst','gpt-image-2.5-flare-2026-09-08','gpt-image-2.5-sunburst-2026-09-08','gpt-image-2','gpt-image-2-2026-04-21']),
 imagineWorkerResponseBytes:8*MiB, // legacy JSON envelope only
 imagineStreamBatchBytes:STORAGE_POLICY.attachmentPendingBytes,
 imagineStreamMetadataBytes:256*KiB,
 // Bounded wire allowance for documented opaque edit state, never stored.
 imagineStreamEditStateBytes:Math.ceil(STORAGE_POLICY.attachmentPendingBytes/3)*4,
 imagineStreamChunkBytes:TRANSFER_POLICY.chunkBytes,
 imagineWorkerConcurrent:2,
 imaginePromptMaxChars:1024,
 imagineReceiptLimit:256,
 imagineReceiptTtlMs:10*minute,
 activityThrottleMs:120,
 maxToolRefSummaryChars:2048,
 webRefCacheMaxEntries:128,
 webRefCacheMaxBytes:4*MiB,
 webRefCacheTtlMs:5*minute,
 nativeWebMaxRetries:2,
 nativeWebRetryBaseMs:250,
 nativeWebRetryMaxMs:4000,
 nativeWebMaxCitations:50,
 nativeWebMaxResponseBytes:2*MiB,
 nativeWebTimeoutMs:25*second,
 nativeWebMaxQueryChars:1000,
 nativeWebProbeMaxTokens:64,
});

// Code Editor Plugin V1.1 authority policy (Standard 11).
// Small tiers keep existing chat/artifact ceilings untouched:
//   - DIRECT (<= 64 KiB), CONTROLLED (<= 2 MiB), TEXT_VIEWER_PAGED (<= 20 MiB for chat-artifact).
// Large tiers use decimal MB = 1,000,000 bytes (1,000 MB = 1,000,000,000 bytes ~= 953.67 MiB)
// and are enabled ONLY on sources verified for bounded range read + streaming commit.
export const CODE_EDITOR_POLICY=Object.freeze({
 schemaVersion:2,
 decimalMB:1000000,
 directEditableMaxBytes:TEXT_PLUGIN_POLICY.directBlobMaxBytes,
 maxEditableBytes:RENDER_POLICY.markdownRenderBytes,
 maxPreviewBytes:STORAGE_POLICY.attachmentUploadBytes,
 maxOutlineBytes:512*KiB,
 maxOutlineItems:500,
 maxSearchMatches:1000,
 searchDebounceMs:120,
 outlineDebounceMs:220,
 pagedRangeBytes:TEXT_PLUGIN_POLICY.chunkBytes,
 pagedCachePages:8,
 maxLineLengthWarning:10000,
 largeFileMaxBytes:1000000000,
 largeTier20MB:20000000,
 largeTier100MB:100000000,
 largeTier500MB:500000000,
 largeWindowMinBytes:512*KiB,
 largeWindowDefaultBytes:2*MiB,
 largeWindowMaxBytes:4*MiB,
 largeChunkBytes:256*KiB,
 largeLineAlignMaxBytes:64*KiB,
 largeIndexStrideBytes:MiB,
 largeIndexMaxCheckpoints:4096,
 largeJournalSpillBytes:256*KiB,
 largeJournalHeapBudgetBytes:4*MiB,
 largeSearchBatchSize:50,
 largeSearchMaxMatches:1000,
 largeSearchYieldChunks:4,
 largeCommitChunkBytes:MiB,
 largeReserveRatio:0.1,
 largeReserveMinBytes:16*MiB,
 largeSyntaxDegradeBytes:20000000,
 largeSyntaxMaxLineLen:8192,
});

// Explicit per-source capability matrix (PR-01, PR-08).
// Never claim 1,000 MB support for sources capped by Chat, Artifact CLI, Neon, or Worker limits.
export const CODE_EDITOR_SOURCE_CAPABILITIES=Object.freeze({
 'chat-artifact':Object.freeze({maxPreviewBytes:STORAGE_POLICY.attachmentUploadBytes,maxDirectEditBytes:RENDER_POLICY.markdownRenderBytes,maxWindowedEditBytes:0,supportsInPlaceWrite:true,commitAtomicity:'CAS_VERSIONED',fallbackAction:'IMPORT_TO_LOCAL_WORKSPACE'}),
 'artifact-cli':Object.freeze({maxPreviewBytes:STORAGE_POLICY.artifactFileBytes,maxDirectEditBytes:RENDER_POLICY.markdownRenderBytes,maxWindowedEditBytes:0,supportsInPlaceWrite:true,commitAtomicity:'CAS_VERSIONED',fallbackAction:'IMPORT_TO_LOCAL_WORKSPACE'}),
 'mindmap':Object.freeze({maxPreviewBytes:STORAGE_POLICY.attachmentUploadBytes,maxDirectEditBytes:RENDER_POLICY.markdownRenderBytes,maxWindowedEditBytes:0,supportsInPlaceWrite:true,commitAtomicity:'LOCK_REPLACED',fallbackAction:'IMPORT_TO_LOCAL_WORKSPACE'}),
 'mount':Object.freeze({maxPreviewBytes:1000000000,maxDirectEditBytes:RENDER_POLICY.markdownRenderBytes,maxWindowedEditBytes:1000000000,supportsInPlaceWrite:true,commitAtomicity:'NON_ATOMIC_COMMIT',fallbackAction:null}),
 'opfs':Object.freeze({maxPreviewBytes:1000000000,maxDirectEditBytes:RENDER_POLICY.markdownRenderBytes,maxWindowedEditBytes:1000000000,supportsInPlaceWrite:true,commitAtomicity:'ATOMIC_RENAME_IF_SUPPORTED',fallbackAction:null}),
 'local-import':Object.freeze({maxPreviewBytes:1000000000,maxDirectEditBytes:RENDER_POLICY.markdownRenderBytes,maxWindowedEditBytes:1000000000,supportsInPlaceWrite:false,commitAtomicity:'READ_ONLY',fallbackAction:'IMPORT_TO_LOCAL_WORKSPACE'}),
 'worker-api':Object.freeze({maxPreviewBytes:CHAT_POLICY.maxBodyBytes,maxDirectEditBytes:0,maxWindowedEditBytes:0,supportsInPlaceWrite:false,commitAtomicity:'UNSUPPORTED',fallbackAction:'IMPORT_TO_LOCAL_WORKSPACE'}),
});

export const LPS_POLICY=Object.freeze({
 schemaVersion:1,
 protocolVersion:'1.0',
 defaultDurationMinutes:60,
 minDurationMinutes:1,
 maxDurationMinutes:1440,
 durationPresets:Object.freeze([30,60,180,360,720,1440]),
 maxDevicesPerActor:16,
 maxConcurrentSessionsPerDevice:8,
 maxCommandsPerActor:256,
 maxOutputBytes:MiB,
 pairingTokenTtlSec:600,
 bindTokenTtlSec:600,
 heartbeatStaleSec:45,
 defaultTaskTimeoutSec:300,
 maxTaskTimeoutSec:1800,
 localPortMin:1024,
 localPortMax:65535,
 defaultLocalPort:8765,
 blockedPorts:Object.freeze([1719,1720,1723,2049,3659,4045,5060,5061,6000,6566,6665,6666,6667,6668,6669,6697,10080]),
});

// Dynamic progress recalibration & starlight policy (Standard 11, PR-07).
// Zero AI token, DB table, or Worker API overhead; shared verbatim by browser and tests.
export const PROGRESS_POLICY=Object.freeze({
 schemaVersion:2,
 starlightK:9.0,
 minPeriodSec:1.2,
 maxPeriodSec:8.0,
 defaultPeriodSec:3.0,
 rateTransitionMs:400,
 retreatDurationMs:600,
 forwardDurationMs:280,
 mergeThresholdPct:2.0,
 majorChangePct:5.0,
 minDisplayVelocity:0.05,
 maxUnverifiedAdvancePct:14,
 idleDecayHalfLifeSec:12,
 asymptoteThresholdPct:85,
 hardCapPct:99,
 completeHideMs:320,
 weights:Object.freeze({
  initialTask:100,
  modelRound:20,
  toolDefault:20,
  liveAdoption:40,
  reworkDefault:25,
  collabSubtask:30,
  maxTrackedUnits:512,
 }),
 maxDedupEntries:512,
});

// Extension System V1 policy (PRD-01..PRD-50). Shared verbatim across browser,
// Worker asset checks, and unit tests; zero parallel config constants.
export const EXTENSION_POLICY=Object.freeze({
 schemaVersion:1,
 idbName:'cluster-o2-extensions',
 idbVersion:1,
 backupFormat:'cluster-extension-backup-v1',
 maxZipBytes:16*1024*1024,
 maxUnpackedBytes:32*1024*1024,
 maxFiles:256,
 maxFileBytes:8*1024*1024,
 maxCompressionRatio:50,
 maxPathLength:180,
 maxPathDepth:10,
 maxManifestBytes:128*1024,
 maxModulesPerActor:64,
 maxModuleDataBytes:4*1024*1024,
 maxBridgePayloadBytes:256*1024,
 bridgeTimeoutMs:15000,
 maxConcurrentBridgeCalls:8,
 maxCliPerModule:32,
 maxServicesPerModule:16,
 maxApisPerModule:32,
 allowedExtensions:Object.freeze(['.html','.htm','.css','.js','.mjs','.json','.svg','.png','.jpg','.jpeg','.webp','.gif','.ico','.woff2','.woff','.ttf','.txt','.md']),
});


