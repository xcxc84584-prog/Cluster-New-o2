// MainCore AI parameter domain. This file is shared verbatim with the Worker and
// browser. It contains static policy only: never credentials or user settings.
const KiB=1024, MiB=1024*KiB, second=1000, minute=60*second;
export const PROFILE_VERSION='2';
export const PROFILE_LEVELS=Object.freeze(['L0','L1','L2','L3','L4','L5','L6','L7','INF']);
export const DEFAULT_PROFILE='L3';
export const MODEL_MODES=Object.freeze(['none','web','luna','sol','custom']);
export const CHAT_POLICY=Object.freeze({
 models:Object.freeze({luna:'gpt-6-luna',sol:'gpt-6.2-sol'}),
 defaultWebModel:'gpt-6-luna',defaultMode:'web',guestLimit:10000,memberLimit:100000,
 // Higher levels now have real headroom. INF still has absolute safety limits.
 maxBodyBytes:16*MiB,maxCompletion:65536,maxHistory:500,maxRounds:256,maxTools:256,
 maxBufferedChatBytes:16*MiB,maxActiveChatStreams:16,maxActiveChatRequests:24,chatControlReserveBytes:64*KiB,maxChatControlBytes:8*KiB,maxProviderStreamBytes:32*MiB,maxProviderEventBytes:4*MiB,
 maxModelMs:180*second,maxTaskMs:15*minute,maxCallsPerResponse:16,maxProviderItems:64,
 maxToolArgumentBytes:1*MiB,maxToolResultBytes:512*KiB,maxArtifactCalls:128,
 artifactFileBytes:16*MiB,artifactRoomBytes:32*MiB,artifactDocuments:48,
 markdownRenderBytes:2*MiB,
 artifactQueue:48,artifactReceipts:512,artifactTaskCache:128,
 verifyMs:15*second,maxKeyLength:1024,maxModelIdLength:128,maxCallIdLength:200,
 maxArtifactRefs:8,taskRetentionMs:7*24*60*minute,taskActivePerActor:4,
 maxRepeatedTool:3,contextMessageOverhead:128,quotaReserveOverhead:512,
 chainId:'CHAT_V2',streamCheckpointMs:350,
});
const p=CHAT_POLICY;
const spec=(id,unit,scope,hard,values)=>Object.freeze({id,dataType:'integer',unit,scope,
 defaultValue:values[PROFILE_LEVELS.indexOf(DEFAULT_PROFILE)],minimum:0,maximum:Math.max(...values.filter(v=>v!==null)),
 hardLimit:hard,profileVersion:PROFILE_VERSION,values:Object.freeze(values)});
export const PROFILE_PARAMETERS=Object.freeze([
 spec('outputTokens','token','request',p.maxCompletion,[512,1024,2048,4096,8192,16384,32768,65536,null]),
 spec('rounds','count','task',p.maxRounds,[1,3,6,12,24,48,96,128,null]),
 spec('history','message','request',p.maxHistory,[16,32,64,128,256,500,1000,2000,null]),
 spec('requestBytes','byte','request',p.maxBodyBytes,[128*KiB,256*KiB,512*KiB,2*MiB,2*MiB,4*MiB,8*MiB,16*MiB,null]),
 spec('tools','count','task',p.maxTools,[0,4,12,24,48,96,192,256,null]),
 spec('artifactFileBytes','byte','file',p.artifactFileBytes,[0,64*KiB,256*KiB,512*KiB,MiB,2*MiB,8*MiB,16*MiB,null]),
 spec('artifactRoomBytes','byte','room',p.artifactRoomBytes,[0,MiB,4*MiB,8*MiB,16*MiB,32*MiB,64*MiB,128*MiB,null]),
 spec('modelMs','ms','request',p.maxModelMs,[30,60,120,180,300,600,1200,1800,null].map(v=>v===null?null:v*second)),
 spec('taskMs','ms','task',p.maxTaskMs,[1,3,5,15,30,60,180,360,null].map(v=>v===null?null:v*minute)),
]);
export const PROFILE_ERRORS=Object.freeze({
 invalid:'INVALID_AI_PROFILE',version:'AI_PROFILE_VERSION_MISMATCH',invalidModel:'INVALID_MODEL',
 budget:'AI_PROFILE_BUDGET_EXCEEDED',request:'AI_REQUEST_SIZE_LIMIT',history:'AI_HISTORY_LIMIT',
 rounds:'TOOL_ROUND_LIMIT',tools:'AI_TOOL_LIMIT',deadline:'AI_TASK_TIMEOUT',
 backpressure:'AI_REQUEST_BUSY',stream:'AI_STREAM_LIMIT',
 loop:'AI_TOOL_LOOP',snapshot:'AI_SNAPSHOT_MISMATCH',unknown:'UNKNOWN_OUTCOME',
});
