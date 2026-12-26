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
    }
  });
}
