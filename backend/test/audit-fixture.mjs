import {readFile} from 'node:fs/promises';

// Test files run in parallel and share a disposable PostgreSQL database.
// Serialize only the common schema bootstrap, not the actual test operations.
export async function withAuditFixtureLock(query, setup){
 await query('SELECT pg_advisory_lock(591025971, 2)');
 try{return await setup();}
 finally{await query('SELECT pg_advisory_unlock(591025971, 2)');}
}
export async function fixtureAuditSchema(query){
 return withAuditFixtureLock(query,async()=>{
  for(const name of ['001_google','002_google_audit']){
   const ddl=await readFile(new URL(`../../db/${name}.sql`,import.meta.url),'utf8');
   try{await query(ddl);await query(ddl);}
   catch(error){await query('ROLLBACK');throw error;}
  }
 });
}
