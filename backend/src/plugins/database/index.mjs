import {neon} from '@neondatabase/serverless';
import {queryObservations} from '../../observations.mjs';
import {bootstrapRegistry,legacyManagementNode,candidateConfiguration,candidateDefinition,publicNode,expectedIdentity,matchesIdentity,expectedSchemaVersion,endpointIdentity} from './registry.mjs';
import {neonAdminParameterAdapter,neonChatAiAdapter,neonDb02ShardAdapter,neonFencedChatAiAdapter,neonHealthAdapter,neonSchedulerAdapter,observedNeon} from './provider.mjs';
import {createDb02ShardRouter} from './shard-router.mjs';
import {computeRebalancePlan,createShardMigrationCoordinator} from './shard-migration.mjs';
import {createDatabaseDataPlane,neonResourceAdapter,neonResourceRouteAdapter} from './data-plane.mjs';
import {createDatabaseStatePlane,neonStateAdapter} from './state-plane.mjs';
import {createDatabaseCache,neonCacheAdapter} from './cache.mjs';
import {createIndexPlane,neonIndexAdapter} from './index-plane.mjs';
import {boundControlAdapter} from './control-budget.mjs';
import {createSyncEngine,neonSyncAdapter} from './sync.mjs';
import {adaptiveDeadline,probeBudget,PROBE_SAFETY,deriveExecutionPolicy,createAdaptiveController} from './adaptive.mjs';
import {createPermitCoordinator,createFairQueue,createAdaptiveBatcher,createJobScheduler} from './scheduler.mjs';

const instances=new WeakMap();
const fail=code=>Object.assign(Error(code),{code});
const keysOnly=(body,allowed)=>Object.keys(body).every(k=>allowed.includes(k));
const validRange=(from,to)=>Number.isSafeInteger(from)&&Number.isSafeInteger(to)&&from<to;
const METRICS=Object.freeze(['latency','requests','errors','timeout','storageBytes']);
const EXEC_METRICS=Object.freeze(['latency','queueWait','permitLatency','requests','errors','unknown','batchSize','roundTrips']);
const SHARD_METRICS=Object.freeze(['routeCacheHitRate','shardLoad','traffic','syncLag','failures']);

// S0 registry is a deny-by-default management operation registry, not a public
// SQL endpoint. Caller identity is verified by database-admin-api before entry.
export function createDatabasePlugin(env,{adapter=neonHealthAdapter,schedulerAdapter=neonSchedulerAdapter,jobHandlers={},syncAdapter,syncCoordinatorFactory,shardTopologyLoader,now=Date.now}={}) {
  let state='initialized',scheduledTick=null;
  const lifecycle=new AbortController();
  const joinedSignal=signal=>signal?AbortSignal.any([signal,lifecycle.signal]):lifecycle.signal;
  const entries=bootstrapRegistry(env), samples=[], running=new Map(), dataOperations=new Set(), caches=new Set();
  const managementEntries=[legacyManagementNode(env),...entries];
  const nodeIds=new Set(managementEntries.map(e=>e.nodeId));
  const latestProbes=new Map(),queryEvidence=queryObservations(env,{now});
  const db01Client=observedNeon(queryEvidence,'DB01-01');
  const db02Client=observedNeon(queryEvidence,'DB02-01');
  let lastAutoProbe=-Infinity;
  const budget=probeBudget(env);
  const execPolicy=deriveExecutionPolicy(env);
  const controller=createAdaptiveController({policy:execPolicy,now});
  const fairQueue=createFairQueue({maxDepth:execPolicy.maxQueueDepth,now,onDepthChange:n=>controller.setQueueDepth(n)});
  const batcher=createAdaptiveBatcher({controller,maxBatchSize:execPolicy.maxBatchSize,now});
  const schedulerEnabled=env.DATABASE_PLUGIN_SCHEDULER_ENABLED==='1'&&env.DATABASE_PLUGIN_ENABLED!=='0';
  const stateEnabled=schedulerEnabled&&env.DATABASE_PLUGIN_STATE_ENABLED==='1';
  const syncEnabled=schedulerEnabled&&env.DATABASE_PLUGIN_SYNC_ENABLED==='1';
  const syncEngine=createSyncEngine(env,{adapter:syncAdapter,adapterForNode:(connection,node)=>neonSyncAdapter(connection,observedNeon(queryEvidence,node)),coordinatorFactory:syncCoordinatorFactory,controller,now});
  const stateEntry=entries.find(e=>e.id==='DB02');
  const stateInstance=expectedIdentity(env,stateEntry);
  const db02Router=createDb02ShardRouter(env,{nodeClientFactory:db02Client,now,...(shardTopologyLoader?{topologyLoader:shardTopologyLoader}:{})});
  const hasSecondaryDb02=Object.keys(env||{}).some(k=>/^DATABASE_URL_3_NODE_[0-9]{2}$/.test(k));
  function requireState(){
    if(state!=='started'||!stateEnabled||stateEntry.configuration!=='configured'||!stateInstance||!endpointIdentity(env.O2_DATABASE_URL))
      throw fail('DB_PLUGIN_STATE_UNAVAILABLE');
  }
  function stateCoordinator(options){
    return options.permitCoordinator||createPermitCoordinator(env,{adapter:options.schedulerAdapter||schedulerAdapter,poolId:'db02.state',now});
  }
  async function tracked(fn){
    requireState();
    const work=Promise.resolve().then(fn);dataOperations.add(work);
    try{return await work;}finally{dataOperations.delete(work);}
  }
  // One authority-owned pool covers all data-bearing DB02 operations. Registry
  // and scheduler control RPCs never recurse through this data pool.
  function controlAdapter(adapter,coordinator,operations,realtime=false){
    return boundControlAdapter(adapter,{coordinator,policy:execPolicy,controller,operations,realtime,now});
  }
  const select=(id)=>managementEntries.find(e=>e.nodeId===id);
  const probeEvidence=(row,at=now())=>row?{...row,stale:at-row.observedAt>(row.health==='healthy'?60000:120000)}:null;
  function snapshot(){
    return {version:1,scope:'isolate',clusters:managementEntries.map(e=>({id:e.id,role:e.role,passive:queryEvidence.summary(e.id),nodes:[{...publicNode(e),legacy:e.legacy===true,probe:probeEvidence(latestProbes.get(e.nodeId)),passive:queryEvidence.summary(e.nodeId)}]})),
      features:{writes:false,state:false,backup:false,history:false,scheduler:schedulerEnabled},
      metrics:METRICS,executionMetrics:EXEC_METRICS,shardingMetrics:SHARD_METRICS,probeBudgetMs:budget,
      execution:{policy:controller.policy(),profile:controller.profile(),runtime:controller.runtime()}};
  }
  function record(sample){
    samples.push(sample);
    while(samples.length>PROBE_SAFETY.maxSamples)samples.shift();
  }
  async function probe(entry, signal, candidate, {includeStorage=false}={}) {
    const node={...publicNode(entry),...(candidate?{lifecycle:candidate.lifecycle}:null)};
    if(entry.configuration!=='configured')return node;
    if(budget===null)throw fail('DB_PLUGIN_POLICY_INVALID');
    if(signal?.aborted)throw fail('DB_PLUGIN_ABORTED');
    if(running.has(entry.nodeId))throw fail('DB_PLUGIN_BUSY');
    const prior=samples.filter(s=>s.node===entry.nodeId);
    const timeoutMs=adaptiveDeadline(prior,budget);
    const deadline=AbortSignal.timeout(timeoutMs);
    const joined=signal?AbortSignal.any([signal,deadline]):deadline;
    const started=now();
    const operation=(async()=>{
      let ok=false,schemaStatus=entry.legacy?'not-applicable':'unverified',storageBytes=null;
      try {
        const provider=adapter(candidate?.connection??env[entry.binding]);
        await provider.health(joined);
        ok=!joined.aborted;
        const expected=entry.legacy?null:candidate?.id??expectedIdentity(env,entry);
        if(ok&&expected){
          try{
            const row=await provider.identity(joined);
            schemaStatus=joined.aborted?'unavailable':matchesIdentity(row,entry,expected)?'verified':'mismatch';
          }catch{schemaStatus='unavailable';}
        }
        if(ok&&includeStorage&&typeof provider.storage==='function'&&!joined.aborted){
          try{storageBytes=await provider.storage(joined);}catch{/* Optional measurement can stay unknown. */}
        }
      } catch { /* provider messages may contain connection details; do not expose */ }
      if(signal?.aborted)throw fail('DB_PLUGIN_ABORTED');
      const observedAt=now(),durationMs=Math.max(0,observedAt-started);
      const health=ok?'healthy':deadline.aborted?'timeout':'unavailable';
      record({node:entry.nodeId,cluster:entry.id,at:observedAt,durationMs,timeoutMs,ok,storageBytes});
      const previous=latestProbes.get(entry.nodeId);
      const evidence={...node,health,schemaStatus,schemaVerified:schemaStatus==='verified',observedAt,durationMs,timeoutMs,
        source:'probe',scope:'isolate',legacy:entry.legacy===true,
        storage:storageBytes===null?previous?.storage??null:{bytes:storageBytes,at:observedAt,method:'pg_database_size'}};
      latestProbes.set(entry.nodeId,evidence);
      if(latestProbes.size>32)latestProbes.delete(latestProbes.keys().next().value);
      return evidence;
    })();
    running.set(entry.nodeId,operation);
    try{return await operation;}finally{running.delete(entry.nodeId);}
  }
  const operations=Object.freeze({
    'overview':async(body)=>{
      if(!keysOnly(body,[]))throw fail('DB_PLUGIN_INVALID');
      return snapshot();
    },
    'probe':async(body,signal)=>{
      if(!keysOnly(body,['node'])||typeof body.node!=='string')throw fail('DB_PLUGIN_INVALID');
      if(nodeIds.has(body.node))return probe(select(body.node),signal,undefined,{includeStorage:true});
      const entry=candidateDefinition(body.node);
      if(!entry)throw fail('DB_PLUGIN_INVALID');
      const candidate=await operations.registry({},signal,entry.nodeId);
      const config=candidateConfiguration(env,entry);
      if(!config||config.id!==candidate.instance||!['VALIDATING','READY','DRAINING'].includes(candidate.lifecycle))throw fail('DB_PLUGIN_NOT_READY');
      return probe({...entry,configuration:'configured'},signal,{...config,lifecycle:candidate.lifecycle},{includeStorage:true});
    },
    'probe-intent':async(body,signal)=>{
      if(!keysOnly(body,[]))throw fail('DB_PLUGIN_INVALID');
      const at=now();
      const status=(probed=null)=>({scope:'isolate',probed,items:[...latestProbes.values()].filter(row=>nodeIds.has(row.id)).map(row=>probeEvidence(row))});
      if(budget===null||at-lastAutoProbe<10000||running.size)return status();
      const eligible=managementEntries.filter(entry=>{
        if(entry.configuration!=='configured')return false;
        const cached=latestProbes.get(entry.nodeId);
        const passive=queryEvidence.summary(entry.nodeId,at-60000,at);
        if(passive?.successRate===1)return false;
        return !cached||at-cached.observedAt>(cached.health==='healthy'?60000:120000);
      });
      const target=eligible.find(entry=>!latestProbes.has(entry.nodeId))??eligible.sort((a,b)=>latestProbes.get(a.nodeId).observedAt-latestProbes.get(b.nodeId).observedAt)[0];
      if(!target)return status();
      lastAutoProbe=at;
      return status((await probe(target,signal)).id);
    },
    'registry':async(body,signal,requestedCandidate)=>{
      if(!keysOnly(body,[]))throw fail('DB_PLUGIN_INVALID');
      const entry=entries.find(e=>e.id==='DB02'),instance=expectedIdentity(env,entry);
      if(entry.configuration!=='configured'||!instance||budget===null)throw fail('DB_PLUGIN_NOT_READY');
      if(signal?.aborted)throw fail('DB_PLUGIN_ABORTED');
      if(running.has(entry.nodeId))throw fail('DB_PLUGIN_BUSY');
      const timeout=AbortSignal.timeout(adaptiveDeadline(samples.filter(s=>s.node===entry.nodeId),budget));
      const joined=signal?AbortSignal.any([signal,timeout]):timeout;
      const operation=(async()=>{
        let snapshot;
        // DB02 v13/v14 append parameter & Chat/AI authority storage and leave the v12 registry
        // snapshot contract intact. Keep read-only inventory available before migration.
        try{snapshot=await adapter(env[entry.binding]).registry({instance,versions:[12,13,14,15,16,17,18,19,expectedSchemaVersion.DB02]},joined);}
        catch{throw fail('DB_PLUGIN_NOT_READY');}
        if(joined.aborted||!snapshot||typeof snapshot.version!=='string'||!/^\d+$/.test(snapshot.version)||
           !Array.isArray(snapshot.nodes)||snapshot.nodes.length>entries.length)throw fail('DB_PLUGIN_NOT_READY');
        const seen=new Set();
        const nodes=snapshot.nodes.map(n=>{
          const known=entries.find(e=>e.id===n?.cluster);
          if(!known||seen.has(known.id)||known.nodeId!==n.node||known.binding!==n.binding||
              typeof n.version!=='string'||!/^\d+$/.test(n.version)||BigInt(n.version)>BigInt(snapshot.version))throw fail('DB_PLUGIN_NOT_READY');
          seen.add(known.id);
          const id=expectedIdentity(env,known);
          return {cluster:known.id,node:known.nodeId,binding:known.binding,version:n.version,
            configurationMatches:known.configuration==='configured'&&!!id&&id===n.instance};
        });
        const inventory=snapshot.candidates??[];
        if(!Array.isArray(inventory)||inventory.length>294)throw fail('DB_PLUGIN_NOT_READY');
        const candidateIds=new Set();
        const candidates=inventory.map(candidate=>{
          const {cluster,node,binding,lifecycle,version}=candidate??{};
          const definition=candidateDefinition(node);
          if(!definition||definition.id!==cluster||binding!==definition.binding||candidateIds.has(node)||!['REGISTERED','VALIDATING','READY','DRAINING','DISABLED'].includes(lifecycle)||
             typeof version!=='string'||!/^\d+$/.test(version)||BigInt(version)>BigInt(snapshot.version))throw fail('DB_PLUGIN_NOT_READY');
          candidateIds.add(node);
          const configured=candidateConfiguration(env,definition);
          const configuration=typeof env[binding]!=='string'||!env[binding]?'missing':configured?.id===candidate.instance?'configured':'invalid';
          return {cluster,node,binding,lifecycle,version,configuration,health:'unknown',schemaVerified:false};
        });
        if(requestedCandidate){
          const index=candidates.findIndex(item=>item.node===requestedCandidate);
          if(index<0)throw fail('DB_PLUGIN_NOT_READY');
          return {...candidates[index],instance:inventory[index].instance};
        }
        return {version:1,registryVersion:snapshot.version,nodes,candidates};
      })();
      running.set(entry.nodeId,operation);
      try{return await operation;}finally{running.delete(entry.nodeId);}
    },
    'backups':async(body,signal)=>{
      if(!keysOnly(body,[]))throw fail('DB_PLUGIN_INVALID');
      const entry=entries.find(e=>e.id==='DB03'),instance=expectedIdentity(env,entry);
      if(entry.configuration!=='configured'||!instance||budget===null)throw fail('DB_PLUGIN_NOT_READY');
      if(signal?.aborted)throw fail('DB_PLUGIN_ABORTED');
      if(running.has(entry.nodeId))throw fail('DB_PLUGIN_BUSY');
      const deadline=AbortSignal.timeout(adaptiveDeadline(samples.filter(s=>s.node===entry.nodeId),budget));
      const joined=signal?AbortSignal.any([signal,deadline]):deadline;
      const operation=(async()=>{
        try{
          const rows=await adapter(env[entry.binding]).backupOverview(instance,joined);
          if(joined.aborted||!Array.isArray(rows)||rows.length>2)throw fail('DB_PLUGIN_NOT_READY');
          const seen=new Set();
          return {version:1,sources:rows.map(row=>{
            const {source,usedBytes,maxBytes,rpoSeconds,pending,completedAt,kind,dueAt}=row??{};
            const decimal=v=>typeof v==='string'&&/^\d{1,19}$/.test(v);
            const timestamp=v=>v===null||typeof v==='string'&&Number.isFinite(Date.parse(v));
            if(!['DB01','DB02'].includes(source)||seen.has(source)||!decimal(usedBytes)||!decimal(maxBytes)||
              !Number.isSafeInteger(rpoSeconds)||rpoSeconds<=0||typeof pending!=='boolean'||!timestamp(completedAt)||!timestamp(dueAt)||
              !(completedAt===null?kind===null:['full','incremental','differential'].includes(kind)))throw fail('DB_PLUGIN_NOT_READY');
            seen.add(source);
            return {source,usedBytes,maxBytes,rpoSeconds,pending,completedAt,kind,dueAt};
          })};
        }catch{throw fail('DB_PLUGIN_NOT_READY');}
      })();
      running.set(entry.nodeId,operation);
      try{return await operation;}finally{running.delete(entry.nodeId);}
    },
    'shards':async(body,signal)=>{
      if(!keysOnly(body,[]))throw fail('DB_PLUGIN_INVALID');
      if(stateEnabled&&stateEntry.configuration==='configured'&&stateInstance){
        try{await db02Router.loadTopology({signal});}catch{/* preserve cached/degraded topology snapshot */}
      }
      const topo=db02Router.snapshot();
      return {version:1,scope:'isolate',...topo,rebalancePlan:computeRebalancePlan({topology:topo,executionPolicy:controller.policy()})};
    },
    'metrics':async(body)=>{
      const candidate=candidateDefinition(body.node),observedCandidate=candidate&&samples.some(sample=>sample.node===body.node);
      if(!keysOnly(body,['metric','module','cluster','node','from','to'])||
        !validRange(body.from,body.to)||
        !(body.cluster==='all'||managementEntries.some(e=>e.id===body.cluster))||
        !(body.node==='all'||nodeIds.has(body.node)||body.module==='health'&&observedCandidate||body.module==='sharding'&&/^DB02-[0-9]{2}$/.test(body.node))||
        (body.node!=='all'&&body.cluster!=='all'&&(candidate||select(body.node)).id!==body.cluster))throw fail('DB_PLUGIN_INVALID');
      if(body.module==='execution'){
        if(!EXEC_METRICS.includes(body.metric))throw fail('DB_PLUGIN_INVALID');
        return controller.metricsSeries({metric:body.metric,cluster:body.cluster,node:body.node,from:body.from,to:body.to});
      }
      if(body.module==='sharding'){
        if(!SHARD_METRICS.includes(body.metric))throw fail('DB_PLUGIN_INVALID');
        const list=db02Router.samples().filter(s=>s.at>=body.from&&s.at<=body.to&&(body.cluster==='all'||body.cluster==='DB02')&&(body.node==='all'||body.node===s.node));
        const points=list.map(s=>({at:s.at,node:s.node,value:Number(s[body.metric]??0)})).filter(p=>Number.isFinite(p.value)&&p.value>=0).sort((a,b)=>a.at-b.at);
        const unit=body.metric==='routeCacheHitRate'?'ratio':body.metric==='shardLoad'?'ms':'count';
        return {version:1,scope:'isolate',module:'sharding',metric:body.metric,points,unit,truncated:list.length>=PROBE_SAFETY.maxSamples};
      }
      if(!METRICS.includes(body.metric)||body.module!=='health')throw fail('DB_PLUGIN_INVALID');
      const selected=samples.filter(s=>s.at>=body.from&&s.at<=body.to&&(body.cluster==='all'||body.cluster===s.cluster)&&(body.node==='all'||body.node===s.node));
      // Raw probe observations only; never pretend this isolate is global history.
      const points=selected.map(s=>({at:s.at,node:s.node,value:body.metric==='latency'?s.durationMs:body.metric==='timeout'?s.timeoutMs:body.metric==='requests'?1:body.metric==='storageBytes'?
        s.storageBytes===null?null:Number(s.storageBytes):Number(!s.ok)})).filter(point=>point.value!==null&&
        (body.metric!=='storageBytes'||Number.isSafeInteger(point.value))).sort((a,b)=>a.at-b.at);
      return {version:1,scope:'isolate',module:'health',metric:body.metric,points,unit:body.metric==='storageBytes'?'bytes':['latency','timeout'].includes(body.metric)?'ms':'count',truncated:samples.length===PROBE_SAFETY.maxSamples};
    }
  });
  function jobScheduler(options={}){
    return createJobScheduler(env,{adapter:options.adapter||schedulerAdapter,ownerId:options.ownerId,handlers:options.handlers||jobHandlers,now});
  }
  return Object.freeze({
    init(){return state;},
    validate(){return snapshot();},
    controller:()=>controller,
    db02Router:()=>db02Router,
    db02ShardStore(connection=env[stateEntry?.binding]){
      requireState();
      return neonDb02ShardAdapter(connection,db02Client);
    },
    adminJobStore(){
      requireState();
      const shard=neonDb02ShardAdapter(env[stateEntry.binding],db02Client);
      const port=controlAdapter(shard,stateCoordinator({}),{batchJobRecord:{name:'admin.job',tenant:false},batchJobList:{name:'admin.job',tenant:false}});
      return Object.freeze({
        record:(body,signal)=>tracked(()=>port.batchJobRecord([stateInstance,JSON.stringify(body)],joinedSignal(signal))),
        list:(limit=50,signal)=>tracked(()=>port.batchJobList([stateInstance,limit],joinedSignal(signal))),
      });
    },
    shardMigrationCoordinator(options={}){
      requireState();
      return createShardMigrationCoordinator({
        router:db02Router,
        controlAdapter:options.controlAdapter||neonDb02ShardAdapter(env[stateEntry.binding],db02Client),
        controlInstance:stateInstance,
        nodeAdapterFor:options.nodeAdapterFor||(node=>neonDb02ShardAdapter(node.connection,db02Client)),
        adaptiveController:controller,
        now,
        onEvent:options.onEvent,
      });
    },
    jobScheduler,
    adminParameterStore(options={}){
      requireState();
      const port=controlAdapter(neonAdminParameterAdapter(env[stateEntry.binding],db02Client),stateCoordinator({}),{
        read:{name:'parameter.read',tenant:false},write:{name:'parameter.write',tenant:false}
      },options.realtime===true);
      return Object.freeze({
        read:signal=>tracked(()=>port.read([stateInstance],joinedSignal(signal))),
        write:(revision,values,signal)=>tracked(()=>port.write([stateInstance,revision,JSON.stringify(values)],joinedSignal(signal)))
      });
    },
    adminSystemStore(){
      requireState();
      const port=controlAdapter(neonChatAiAdapter(env[stateEntry.binding],db02Client),stateCoordinator({}),{adminSystem:{name:'admin.system',tenant:false}});
      return (op,body,signal)=>tracked(()=>port.adminSystem([stateInstance,op,JSON.stringify(body)],joinedSignal(signal)));
    },
    chatAiStore(options={}){
      requireState();
      const raw=options.adapter||neonChatAiAdapter(env[stateEntry.binding],db02Client);
      const rawShard=options.shardAdapter||neonDb02ShardAdapter(env[stateEntry.binding],db02Client);
      const coordinator=stateCoordinator(options);
      const port=controlAdapter(raw,coordinator,{
        submitTask:{name:'chat.submit',tenant:false},
        claimTask:{name:'chat.claim',tenant:false},
        renewLease:{name:'chat.renew',tenant:false},
        checkpointTask:{name:'chat.checkpoint',tenant:false},
        appendEvents:{name:'chat.events.append',tenant:false},
        beginRound:{name:'chat.round.begin',tenant:false},
        markSubmitted:{name:'chat.round.submit',tenant:false},
        finishRound:{name:'chat.round.finish',tenant:false},
        finishRoundEvents:{name:'chat.round.finish.events',tenant:false},
        transitionTask:{name:'chat.transition',tenant:false},
        cancelTask:{name:'chat.cancel',tenant:false},
        readTask:{name:'chat.read',tenant:false},
        readEvents:{name:'chat.events.read',tenant:false},
        readUsage:{name:'chat.usage',tenant:false},
        takeDispatches:{name:'chat.dispatch.take',tenant:false},
        sweep:{name:'chat.sweep',tenant:false},
        recordProviderMetric:{name:'chat.metrics.record',tenant:false},
        listProviderMetrics:{name:'chat.metrics.list',tenant:false}
      },options.realtime===true);
      const billPort=controlAdapter(rawShard,coordinator,{
        recordBill:{name:'db02.bill',tenant:false},
        listBills:{name:'db02.bill',tenant:false},
      },options.realtime===true);
      const nodePort=(route,write)=>{
        if(!hasSecondaryDb02||options.adapter||route.nodeId==='DB02-01')return {instance:stateInstance,port};
        return {instance:route.instanceId,port:write?neonFencedChatAiAdapter(route.connection,route.authorityEpoch,neon):neonChatAiAdapter(route.connection,db02Client)};
      };
      const forActor=(actorId,write,fn,s)=>!hasSecondaryDb02||options.adapter
        ?tracked(()=>fn(stateInstance,port,joinedSignal(s)))
        :tracked(()=>db02Router.executeForActor(actorId,route=>{
          const target=nodePort(route,write);
          return fn(target.instance,target.port,joinedSignal(s));
        },{write,idempotent:!write,signal:joinedSignal(s)}));
      const nodeBillPort=(route,write)=>{
        if(!hasSecondaryDb02||options.shardAdapter||route.nodeId==='DB02-01')return {instance:stateInstance,port:billPort};
        return {instance:route.instanceId,port:write?neonDb02ShardAdapter(route.connection,neon,{expectedEpoch:route.authorityEpoch}):neonDb02ShardAdapter(route.connection,db02Client)};
      };
      const billForActor=(actorId,write,fn,s)=>!hasSecondaryDb02||options.shardAdapter
        ?tracked(()=>fn(stateInstance,billPort,joinedSignal(s)))
        :tracked(()=>db02Router.executeForActor(actorId,route=>{
          const target=nodeBillPort(route,write);
          return fn(target.instance,target.port,joinedSignal(s));
        },{write,idempotent:!write,signal:joinedSignal(s)}));
      return Object.freeze({
        submitTask:(a,s)=>forActor(a.actorId,true,(inst,p,sig)=>p.submitTask([inst,a.actorId,a.taskId,a.roomId,a.idempotencyKey,a.requestHash,JSON.stringify(a.snapshot),a.credentialRef??null,String(a.ttlMs??86400000)],sig),s),
        claimTask:(a,s)=>forActor(a.actorId,true,(inst,p,sig)=>p.claimTask([inst,a.actorId,a.taskId,a.ownerId,a.runtimeId??null,a.leaseMs??30000],sig),s),
        renewLease:(a,s)=>forActor(a.actorId,true,(inst,p,sig)=>p.renewLease([inst,a.actorId,a.taskId,a.ownerId,String(a.leaseEpoch),a.leaseMs??30000],sig),s),
        checkpointTask:(a,s)=>forActor(a.actorId,true,(inst,p,sig)=>p.checkpointTask([inst,a.actorId,a.taskId,a.ownerId,String(a.leaseEpoch),String(a.expectedVersion),a.checkpoint===null?null:JSON.stringify(a.checkpoint),a.continuationDigest??null],sig),s),
        appendEvents:(a,s)=>forActor(a.actorId,true,(inst,p,sig)=>p.appendEvents([inst,a.actorId,a.taskId,a.ownerId,String(a.leaseEpoch),JSON.stringify(a.events||[])],sig),s),
        beginRound:(a,s)=>forActor(a.actorId,true,(inst,p,sig)=>p.beginRound([inst,a.actorId,a.taskId,a.ownerId,String(a.leaseEpoch),a.round,a.requestId,a.operationId,a.attemptId,a.providerId||'openai',a.runtimeId??null,String(a.requestBytes??0),String(a.reservedTokens??0),String(a.dailyQuota??0),a.maxActive??4],sig),s),
        markSubmitted:(a,s)=>forActor(a.actorId,true,(inst,p,sig)=>p.markSubmitted([inst,a.actorId,a.taskId,a.ownerId,String(a.leaseEpoch),a.round,a.providerRequestId??null],sig),s),
        finishRound:(a,s)=>forActor(a.actorId,true,(inst,p,sig)=>p.finishRound([inst,a.actorId,a.taskId,a.ownerId,String(a.leaseEpoch),a.round,a.outcome,a.usage?JSON.stringify(a.usage):null,a.actualTokens===null||a.actualTokens===undefined?null:String(a.actualTokens),a.errorCode??null],sig),s),
        finishRoundEvents:(a,s)=>forActor(a.actorId,true,(inst,p,sig)=>p.finishRoundEvents([inst,a.actorId,a.taskId,a.ownerId,String(a.leaseEpoch),a.round,a.outcome,a.usage?JSON.stringify(a.usage):null,a.actualTokens===null||a.actualTokens===undefined?null:String(a.actualTokens),a.errorCode??null,JSON.stringify(a.events||[])],sig),s),
        transitionTask:(a,s)=>forActor(a.actorId,true,(inst,p,sig)=>p.transitionTask([inst,a.actorId,a.taskId,a.ownerId??null,a.leaseEpoch===null||a.leaseEpoch===undefined?null:String(a.leaseEpoch),a.toState,a.errorCode??null],sig),s),
        cancelTask:(a,s)=>forActor(a.actorId,true,(inst,p,sig)=>p.cancelTask([inst,a.actorId,a.taskId],sig),s),
        readTask:(a,s)=>forActor(a.actorId,false,(inst,p,sig)=>p.readTask([inst,a.actorId,a.taskId],sig),s),
        readEvents:(a,s)=>forActor(a.actorId,false,(inst,p,sig)=>p.readEvents([inst,a.actorId,a.taskId,String(a.afterSeq??0),a.limit??100],sig),s),
        readUsage:(a,s)=>forActor(a.actorId,false,(inst,p,sig)=>p.readUsage([inst,a.actorId],sig),s),
        recordBill:(a,s)=>billForActor(a.actorId,true,(inst,p,sig)=>p.recordBill([inst,a.actorId,JSON.stringify(a.bill)],sig),s),
        listBills:(a,s)=>billForActor(a.actorId,false,(inst,p,sig)=>p.listBills([inst,a.actorId,a.from??null,a.to??null,a.limit??200],sig),s),
        takeDispatches:s=>tracked(()=>port.takeDispatches([stateInstance],joinedSignal(s))),
        sweep:(a={},s)=>tracked(()=>port.sweep([stateInstance,String(a.retentionMs??86400000)],joinedSignal(s))),
        recordProviderMetric:(a,s)=>tracked(()=>port.recordProviderMetric([stateInstance,a.serviceId,Boolean(a.ok),Math.round(Number(a.latencyMs)||0),a.status||'UNKNOWN'],joinedSignal(s))),
        listProviderMetrics:(s)=>tracked(()=>port.listProviderMetrics([stateInstance],joinedSignal(s)))
      });
    },
    start(){if(state==='disposed'||state==='draining')throw fail('DB_PLUGIN_NOT_READY');state='started';return state;},
    // Trusted modules may request the internal data gateway. No external
    // management operation exposes it, and plugin drain closes admission.
    dataPlane(options={}){
      const permitCoordinator=options.permitCoordinator||(schedulerEnabled?createPermitCoordinator(env,{adapter:options.schedulerAdapter||schedulerAdapter,poolId:options.poolId||'db01.data',now}):null);
      const gateway=createDatabaseDataPlane(env,{
        ...options,
        adapter:options.adapter||(connection=>neonResourceAdapter(connection,db01Client)),
        routeAdapter:options.routeAdapter||((connection,instance)=>neonResourceRouteAdapter(connection,instance,db02Client)),
        controller:options.controller||controller,
        permitCoordinator,
        fairQueue:options.fairQueue||(permitCoordinator?fairQueue:null),
        batcher:options.batcher!==undefined?options.batcher:(permitCoordinator?batcher:null),
        now
      });
      return Object.freeze({async execute(request,context,execution){
        if(state!=='started')return {version:1,status:'failed',error:{code:'DB_PLUGIN_NOT_READY'}};
        // No production gateway may silently execute with only local controls.
        // Explicit trusted fixture injection remains possible, but without a
        // configured, available DB02 coordinator admission fails before DB01.
        if(!permitCoordinator||permitCoordinator.ready===false)return {version:1,status:'failed',error:{code:'DB_PLUGIN_SCHEDULER_UNAVAILABLE'}};
        const work=gateway.execute(request,context,{...execution,signal:joinedSignal(execution?.signal)});
        dataOperations.add(work);
        try{return await work;}finally{dataOperations.delete(work);}
      }});
    },
    // Internal factories, not public /database operation names. No feature
    // activation or caller migration happens merely by installing schema v6.
    statePlane(options={}){
      requireState();
      const gateway=createDatabaseStatePlane(env,{...options,adapter:options.adapter||(connection=>neonStateAdapter(connection,db02Client)),permitCoordinator:stateCoordinator(options),now,telemetrySink:sample=>{controller.recordPhysical({cluster:"DB02",node:"DB02-01",...sample});options.telemetrySink?.(sample);}});
      return Object.freeze({async execute(request,context,execution={}){
        return tracked(()=>gateway.execute(request,context,{...execution,signal:joinedSignal(execution.signal)}));
      }});
    },
    cache(options={}){
      requireState();
      if(caches.size>=execPolicy.maxQueueDepth)throw fail('DB_PLUGIN_OVERLOADED');
      const coordinator=stateCoordinator(options);
      const adapter=controlAdapter(options.adapter||neonCacheAdapter(env[stateEntry.binding],db02Client),coordinator,{
        claim:{name:'cache.claim'},publish:{name:'cache.publish'},invalidate:{name:'cache.invalidate'}
      });
      const impl=createDatabaseCache({...options,enabled:true,instance:stateInstance,adapter,now,signal:lifecycle.signal,
        budgetMs:Math.min(options.budgetMs??execPolicy.operationBudgetMs,execPolicy.operationBudgetMs)});
      caches.add(impl);
      return Object.freeze({
        read:(request,context,execution={})=>tracked(()=>impl.read(request,context,{...execution,signal:joinedSignal(execution.signal)})),
        invalidate:(request,context,execution={})=>tracked(()=>impl.invalidate(request,context,{...execution,signal:joinedSignal(execution.signal)})),
        metrics:impl.metrics,
        dispose(){impl.dispose();caches.delete(impl);}
      });
    },
    indexPlane(options={}){
      requireState();
      const coordinator=stateCoordinator(options);
      const create=options.adapter||(connection=>neonIndexAdapter(connection,db02Client));
      const adapter=connectionString=>controlAdapter(create(connectionString),coordinator,{
        mapping:{name:'index.mapping',tenant:false},page:{name:'index.page'},apply:{name:'index.apply'}
      });
      const impl=createIndexPlane(env,{...options,adapter});
      const call=(method,request,context)=>tracked(()=>impl[method]({...request,signal:joinedSignal(request?.signal)},context));
      return Object.freeze({mapping:(r,c)=>call('mapping',r,c),page:(r,c)=>call('page',r,c),apply:(r,c)=>call('apply',r,c)});
    },
    async runScheduledTick(options={}){
      const idle=status=>({status,processed:0,completed:0,retried:0,failed:0,unknown:0});
      if(state!=='started'||!schedulerEnabled)return idle('disabled');
      if(scheduledTick)return idle('busy');
      const scheduler=jobScheduler(options);
      const budgetCeiling=Math.min(5000,execPolicy.operationBudgetMs);
      const ttlCeiling=Math.min(5000,execPolicy.permitTtlMs);
      const bounded=(value,ceiling)=>Number.isSafeInteger(value)&&value>0?Math.min(value,ceiling):ceiling;
      const jobWork=scheduler.runTick({
        jobTypes:options.jobTypes??null,
        budgetMs:bounded(options.budgetMs,budgetCeiling),
        maxSteps:bounded(options.maxSteps,8),
        leaseTtlMs:bounded(options.leaseTtlMs,ttlCeiling),
        signal:joinedSignal(options.signal)
      });
      // Independent sync lanes run even when the job registry has no handler
      // or a job tick fails. DB00 remains independently scheduled.
      const tasks=[jobWork];
      const cleanup=stateEnabled?stateCoordinator(options).sweepPermits({signal:AbortSignal.any([joinedSignal(options.signal),AbortSignal.timeout(bounded(options.budgetMs,budgetCeiling))])}):null;
      if(syncEnabled)tasks.push(syncEngine.runTick({budgetMs:bounded(options.budgetMs,budgetCeiling),signal:joinedSignal(options.signal)}));
      // Chat expiry/retention is independently scheduled by the Worker using
      // the authoritative admin retention parameter; do not sweep again here.
      if(cleanup)tasks.push(cleanup);
      const work=tasks.length===1?jobWork:Promise.allSettled(tasks).then(([job,second,third])=>({
        ...(job.status==='fulfilled'?job.value:idle('unknown')),
        ...(syncEnabled?{sync:second?.status==='fulfilled'?second.value:{status:'unknown',lanes:[]}}:{}),
        ...(cleanup?{permitRecovery:(syncEnabled?third:second)?.status==='fulfilled'?(syncEnabled?third:second).value:{status:'unknown'}}:{})
      }));
      scheduledTick=work;
      dataOperations.add(work);
      try{return await work;}finally{dataOperations.delete(work);if(scheduledTick===work)scheduledTick=null;}
    },
    async drain({budgetMs=Math.min(5000,execPolicy.operationBudgetMs)}={}){
      if(state==='disposed')return {status:'drained',pending:0};
      if(!Number.isSafeInteger(budgetMs)||budgetMs<=0)throw fail('DB_PLUGIN_POLICY_INVALID');
      state='draining';fairQueue.drain();
      for(const cache of caches)cache.dispose();caches.clear();
      const pending=[...running.values(),...dataOperations];
      if(!pending.length)return {status:'drained',pending:0};
      let timeout;
      try{
        const settled=await Promise.race([
          Promise.allSettled(pending).then(()=>true),
          new Promise(resolve=>{timeout=setTimeout(()=>resolve(false),Math.min(budgetMs,5000,execPolicy.operationBudgetMs));})
        ]);
        if(settled)return {status:'drained',pending:0};
        // Abort remaining local work, but an HTTP client abort is not proof
        // that remote SQL stopped. Retain draining state and report honestly.
        lifecycle.abort();
        return {status:'timed_out',pending:running.size+dataOperations.size};
      }finally{clearTimeout(timeout);}
    },
    async dispose(options){
      const result=await this.drain(options);
      if(result.status!=='drained')return result;
      samples.length=0;latestProbes.clear();state='disposed';return result;
    },
    async execute(operation,body, {authorized=false,signal}={}){
      if(!authorized)throw fail('DB_PLUGIN_DENIED');
      if(state!=='started')throw fail('DB_PLUGIN_NOT_READY');
      if(!Object.hasOwn(operations,operation)||!body||typeof body!=='object'||Array.isArray(body))throw fail('DB_PLUGIN_INVALID');
      return operations[operation](body,joinedSignal(signal));
    }
  });
}

export function databasePluginFor(env) {
  let instance=instances.get(env);
  if(!instance){instance=createDatabasePlugin(env);instance.start();instances.set(env,instance);}
  return instance;
}
