import {Client} from 'pg';

// Read-only inventory for an independently approved, disposable database.
// Database/role names cannot establish the Cloudflare/Neon project identity.
const tables=['cluster_o2_log.events',...[
 'tree_state','tree_outbox','resource_lease','lease_receipt','write_intent',
 'outbox_delivery','event_inbox','lease_certificate','event_audit'
].map(name=>'cluster_o2_collab.'+name)];
const functions=[
 'commit_tree(uuid,text,integer,uuid,text,jsonb,text,text)',
 'change_lease(uuid,uuid,text,uuid,text,text,bigint,text,integer,uuid)',
 'claim_tree_event(uuid,uuid)',
 'finish_tree_event(uuid,text,integer,uuid,bigint,boolean)',
 'use_lease_certificate(uuid,uuid,uuid,text,uuid,text,text,bigint,integer,text,uuid)',
 'project_tree_audit(uuid,integer)'
].map(signature=>'cluster_o2_collab.'+signature);

const inventory=`
WITH chosen_role AS (SELECT oid,rolsuper,rolcreaterole,rolcreatedb,rolbypassrls FROM pg_roles WHERE rolname=$1),
relations AS (SELECT name,to_regclass(name) AS id FROM unnest($2::text[]) a(name)),
routines AS (SELECT name,to_regprocedure(name) AS id FROM unnest($3::text[]) a(name))
SELECT current_database()=$4 AS database_matches,
 current_setting('transaction_read_only')='on' AS read_only,
 EXISTS(SELECT 1 FROM chosen_role WHERE NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls)) AS worker_is_restricted,
 EXISTS(SELECT 1 FROM pg_namespace n CROSS JOIN chosen_role w
   WHERE n.nspname='cluster_o2_collab' AND NOT has_schema_privilege(w.oid,n.oid,'USAGE, CREATE')
   AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) acl WHERE acl.grantee=0)) AS schema_is_private,
 NOT EXISTS(SELECT 1 FROM relations r LEFT JOIN pg_class c ON c.oid=r.id
   WHERE c.oid IS NULL OR c.relkind NOT IN ('r','p')) AS required_tables_present,
 NOT EXISTS(SELECT 1 FROM relations r JOIN pg_class c ON c.oid=r.id CROSS JOIN chosen_role w
   WHERE r.name LIKE 'cluster_o2_collab.%' AND (
     has_table_privilege(w.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_any_column_privilege(w.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
     OR EXISTS (SELECT 1 FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) acl WHERE acl.grantee=0)
     OR EXISTS (SELECT 1 FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) acl
       WHERE a.attrelid=c.oid AND acl.grantee=0)
   )) AS no_collab_table_grants,
 NOT EXISTS(SELECT 1 FROM routines r LEFT JOIN pg_proc f ON f.oid=r.id
   WHERE f.oid IS NULL OR NOT f.prosecdef
   OR NOT coalesce(f.proconfig @> ARRAY['search_path=pg_catalog, pg_temp'],false)) AS required_private_functions_present,
 NOT EXISTS(SELECT 1 FROM routines r JOIN pg_proc f ON f.oid=r.id CROSS JOIN chosen_role w
   WHERE has_function_privilege(w.oid,f.oid,'EXECUTE') OR EXISTS(
    SELECT 1 FROM aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) acl WHERE acl.grantee=0
   )) AS no_collab_execute_grants`;

async function main(){
 const {O2_CP01_TARGET_URL:url,O2_CP01_EXPECTED_DB:database,O2_CP01_WORKER_ROLE:role}=process.env;
 if(!url||!database||!role)throw Error('TARGET_DB_AND_WORKER_ROLE_REQUIRED');
 const parsed=new URL(url);
 if(!['postgres:','postgresql:'].includes(parsed.protocol)||!parsed.hostname||
    decodeURIComponent(parsed.pathname.slice(1))!==database)throw Error('TARGET_DATABASE_MISMATCH');
 const client=new Client({connectionString:url,connectionTimeoutMillis:5000,statement_timeout:5000,query_timeout:6000});
 try{
  await client.connect();
  await client.query('BEGIN READ ONLY');
  const {rows:[result]}=await client.query(inventory,[role,tables,functions,database]);
  await client.query('ROLLBACK');
  const ok=Object.values(result).every(value=>value===true);
  console.log(JSON.stringify({check:'CP01_READ_ONLY_INVENTORY',pass:ok,checks:result}));
  if(!ok)process.exitCode=1;
 }finally{await client.end();}
}
main().catch(error=>{
 // Never log the connection string, role name, raw diagnostic or credentials.
 const safe=['TARGET_DB_AND_WORKER_ROLE_REQUIRED','TARGET_DATABASE_MISMATCH'].includes(error.message)
  ? error.message : 'TARGET_UNREACHABLE_OR_CHECK_FAILED';
 console.error(JSON.stringify({check:'CP01_READ_ONLY_INVENTORY',pass:false,error:safe}));
 process.exitCode=1;
});
