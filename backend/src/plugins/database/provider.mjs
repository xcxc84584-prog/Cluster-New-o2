import {neon} from '@neondatabase/serverless';

// HTTP adapter: only a fixed read-only query is exposed in S0. Transaction,
// write and server-side cancellation capabilities are deliberately unavailable.
export function neonHealthAdapter(connectionString, createClient = neon) {
  return Object.freeze({
    capabilities:Object.freeze({health:true,transaction:false,write:false,serverCancel:false}),
    async health(signal) {
      const client = createClient(connectionString);
      const rows = await client.query('SELECT 1 AS healthy', [], {fetchOptions:{signal}});
      if (rows?.[0]?.healthy !== 1) throw Error('PROBE_INVALID_RESULT');
    },
    async identity(signal) {
      const client=createClient(connectionString);
      const rows=await client.query('SELECT cluster_id,node_id,instance_id::text,schema_version FROM cluster_db_plugin.identity()',[],{fetchOptions:{signal}});
      return rows?.length===1?rows[0]:null;
    },
    async registry(expected,signal){
      const client=createClient(connectionString);
      const rows=await client.query(
        'SELECT CASE WHEN cluster_id=$1 AND node_id=$2 AND instance_id=$3::uuid AND schema_version=$4 THEN cluster_db_plugin.registry_snapshot() ELSE NULL END AS snapshot FROM cluster_db_plugin.identity()',
        ['DB02','DB02-01',expected.instance,expected.version],{fetchOptions:{signal}});
      return rows?.length===1?rows[0].snapshot:null;
    }
  });
}
