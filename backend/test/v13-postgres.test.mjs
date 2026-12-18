import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Client} from 'pg';
import {makeWorker} from '../src/index.mjs';
import {makeStore} from '../src/v13-store.mjs';

// Separate PG adapter to exercise the identical parameterized production SQL
// against an ephemeral PostgreSQL fixture, without an external Neon account.
function adapter(client) {
  class Query {
    constructor(text,values) { this.text=text; this.values=values; }
    then(resolve,reject) {
      return client.query(this.text,this.values).then(r=>r.rows).then(resolve,reject);
    }
  }
  return {
    query:(text,values)=>new Query(text,values),
    async transaction(queries) {
      await client.query('BEGIN');
      try {
        for (const q of queries) await q;
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
  };
}

test('V13 worker through real PostgreSQL: isolated roles, durable session and expiry',
  {skip:!process.env.V13_TEST_PG_URL},async()=>{
  const client=new Client({connectionString:process.env.V13_TEST_PG_URL});
  await client.connect();
  try {
    const migration=await readFile(new URL('../../db/001_v13.sql',import.meta.url),'utf8');
    await client.query(migration);
    await client.query(migration);
    assert.equal(await makeStore(adapter(client)).ready(),false);
    await client.query('SET ROLE cluster_o2_worker');
    const store=makeStore(adapter(client));
    assert.equal(await store.ready(),true);
    const worker=makeWorker(()=>store);
    const origin='https://v13.example.test';
    const env={O2_ENABLED:'1',O2_REGISTER:'1',O2_ORIGIN:origin,
      O2_PEPPER:'a7'.repeat(32),O2_DATABASE_URL:'postgresql://test:fixture@ep-test.neon.tech/test',
      ASSETS:{fetch:()=>new Response('fixture')}};
    const action=(name,body={},cookie='')=>worker.fetch(new Request(origin+'/api/v1/auth/'+name,{
      method:'POST',headers:{Origin:origin,'Content-Type':'application/json','CF-Connecting-IP':'192.0.2.8',Cookie:cookie},
      body:JSON.stringify(body)
    }),env);
    const secret='Fixture contraseña—12345';
    const credentials={account:'fixture.user',password:secret,confirmation:secret};
    const signup=await action('register',credentials);
    assert.equal(signup.status,200);
    const raw=signup.headers.get('Set-Cookie').split(';')[0];
    const row=(await client.query('SELECT verifier FROM cluster_o2_auth.accounts WHERE login=$1',['fixture.user'])).rows[0];
    assert.match(row.verifier,/^\$2[aby]\$12\$/);
    assert(!row.verifier.includes(secret));
    const [{digest}]=(await client.query('SELECT digest FROM cluster_o2_auth.sessions')).rows;
    assert.notEqual(digest,raw.split('=')[1]);
    assert.equal((await action('session',{},raw)).status,200);
    assert.equal((await action('login',{...credentials,password:'incorrect'})).status,401);
    assert.equal((await action('register',credentials)).status,409);
    const next=await action('login',credentials,raw);
    assert.equal(next.status,200);
    assert.equal((await action('session',{},raw)).status,401);
    const nextCookie=next.headers.get('Set-Cookie').split(';')[0];
    await assert.rejects(client.query('DELETE FROM cluster_o2_auth.accounts'),{code:'42501'});
    await client.query('RESET ROLE');
    await client.query("UPDATE cluster_o2_auth.sessions SET expires_at=now()-interval '1 second'");
    await client.query('SET ROLE cluster_o2_worker');
    assert.equal((await action('session',{},nextCookie)).status,401);
    assert.equal((await action('logout',{},nextCookie)).status,200);
    assert.equal((await client.query('SELECT count(*) FROM cluster_o2_auth.sessions')).rows[0].count,'0');
  } finally {
    await client.end();
  }
});
