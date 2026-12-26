import {Client} from 'pg';
import {pathToFileURL} from 'node:url';
import {migrationPlan} from './database-plugin-migrate.mjs';
import {candidateConfiguration,candidateDefinition,expectedSchemaVersion,matchesIdentity} from '../src/plugins/database/registry.mjs';

const fail=code=>Object.assign(Error(code),{safeCode:code});
const transitions=['READY','DRAINING','DISABLED'];

export function lifecyclePlan(env){
 const node=candidateDefinition(env.DATABASE_PLUGIN_CANDIDATE_NODE);
 const target=node&&candidateConfiguration(env,node);
 const next=env.DATABASE_PLUGIN_CANDIDATE_STATE,revision=env.DATABASE_PLUGIN_REGISTRY_REVISION;
 if(!target||!transitions.includes(next)||typeof revision!=='string'||!/^(0|[1-9]\d{0,18})$/.test(revision)||
    BigInt(revision)>9223372036854775807n||env.DATABASE_PLUGIN_LIFECYCLE_CONFIRM!==`${node.nodeId}:${target.id}:${next}`)
  throw fail('LIFECYCLE_TARGET_CONFIRMATION_REQUIRED');
 const control=migrationPlan(env);
 if(control.cluster!=='DB02'||control.node!=='DB02-01')throw fail('LIFECYCLE_CONTROL_REQUIRED');
 const url=new URL(target.connection);
 if(next==='READY'&&(url.searchParams.getAll('sslmode').length!==1||url.searchParams.get('sslmode')!=='verify-full'||
    [...url.searchParams.keys()].some(key=>!['sslmode','channel_binding'].includes(key))))throw fail('LIFECYCLE_TRANSPORT_INVALID');
 return {control,node,target,next,revision,candidateDatabase:decodeURIComponent(url.pathname.slice(1))};
}

// Separate connections are intentional. The DB02 CAS binds the observation to
// the exact candidate identity and registry revision. It grants no write route.
export async function applyCandidateLifecycle(control,candidate,plan){
 let observed=null;
 if(plan.next==='READY'){
  const {rows}=await candidate.query(`SELECT i.*,current_database() AS database,
   NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls)
   AND NOT EXISTS(SELECT 1 FROM pg_roles p WHERE p.oid<>r.oid AND pg_has_role(r.oid,p.oid,'MEMBER')
     AND (p.rolsuper OR p.rolcreaterole OR p.rolcreatedb OR p.rolbypassrls OR p.rolname IN ('pg_read_all_data','pg_write_all_data')))
   AND NOT has_schema_privilege(current_user,'cluster_db_plugin','CREATE')
   AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='cluster_db_plugin'
     AND p.oid<>to_regprocedure('cluster_db_plugin.identity()') AND has_function_privilege(current_user,p.oid,'EXECUTE'))
   AND NOT EXISTS(SELECT 1 FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='cluster_db_plugin'
     AND t.relkind IN ('r','p','v','m','f') AND (has_table_privilege(current_user,t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       OR has_any_column_privilege(current_user,t.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS restricted
   FROM cluster_db_plugin.identity() i CROSS JOIN pg_roles r WHERE r.rolname=current_user`);
  const row=rows.length===1?rows[0]:null;
  if(!row?.restricted||row.database!==plan.candidateDatabase||!matchesIdentity(row,plan.node,plan.target.id))
   throw fail('LIFECYCLE_CANDIDATE_NOT_VERIFIED');
  observed=row.schema_version;
 }
 const {rows}=await control.query(`SELECT cluster_db_plugin.transition_candidate($1,$2,$3,$4,$5)::text AS revision
   FROM cluster_db_plugin.identity() i WHERE i.cluster_id='DB02' AND i.node_id='DB02-01'
   AND i.instance_id=$6 AND i.schema_version=$7 AND current_database()=$8 AND current_user=$9`,
  [plan.revision,plan.node.nodeId,plan.target.id,plan.next,observed,plan.control.instance,expectedSchemaVersion.DB02,plan.control.database,plan.control.owner]);
 if(rows.length!==1)throw fail('LIFECYCLE_CONTROL_MISMATCH');
 return {node:plan.node.nodeId,lifecycle:plan.next,revision:rows[0].revision};
}

async function main(){
 const plan=lifecyclePlan(process.env);
 const settings={connectionTimeoutMillis:plan.control.budget,statement_timeout:plan.control.budget,query_timeout:plan.control.budget};
 const control=new Client({...settings,connectionString:plan.control.migrationUrl});
 const candidate=plan.next==='READY'?new Client({...settings,connectionString:plan.target.connection}):null;
 try{
  await control.connect();
  await candidate?.connect();
  console.log(JSON.stringify(await applyCandidateLifecycle(control,candidate,plan)));
 }finally{await Promise.allSettled([control.end(),candidate?.end()]);}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 main().catch(error=>{console.error(JSON.stringify({status:'not_verified',error:error.safeCode||'LIFECYCLE_REJECTED_OR_OUTCOME_UNKNOWN'}));process.exitCode=1;});
}
