import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeRates,quotaSummary,runAdminSystem} from '../src/plugins/admin-system.mjs';
import {bestCompact,compactCandidates} from '../../modules/core/compact-number.mjs';
const cfg={guestDailyTokenLimit:10000,memberDailyTokenLimit:100000};
test('effective quota separates daily remaining and bonus and denies blacklist',()=>{
 assert.deepEqual(quotaSummary({usedTokens:'123',bonusTokens:'500',role:'visitor'},'google',cfg),{role:'visitor',limit:10000,used:123,bonus:500,remaining:9877,available:10377});
 assert.equal(quotaSummary({usedTokens:'100001',bonusTokens:'10',role:'member'},'google',cfg).available,10);
 assert.equal(quotaSummary({usedTokens:'0',bonusTokens:'999',role:'blacklist'},'google',cfg).available,0);
 assert.throws(()=>quotaSummary({usedTokens:'-1'},'visitor',cfg),/CHAT_STORAGE_UNAVAILABLE/);
});
test('rate import uses exact nonnegative decimal strings, unique model IDs and explicit cache availability',()=>{
 const doc={currency:'USD',unit_tokens:1000000,rates:[{model:'openai/gpt-test',input:'0.000000000001',output:1.5,cached_input:null}]};
 assert.deepEqual(normalizeRates(doc),[{model:'openai/gpt-test',input:'0.000000000001',output:'1.5',cached_input:null}]);
 for(const bad of [{...doc,currency:'TWD'},{...doc,unit_tokens:1000},{...doc,rates:[{...doc.rates[0],input:-1}]},{...doc,rates:[doc.rates[0],doc.rates[0]]}])assert.throws(()=>normalizeRates(bad),/ADMIN_RATE_FORMAT/);
});
test('admin mutations are unavailable on DB00 and rate writes recheck authorization',async()=>{
 const body={actionId:crypto.randomUUID(),revision:'0',document:{currency:'USD',unit_tokens:1000000,rates:[]}};
 const base={op:'system-rates-write',body,db:{admin:{valid:async()=>false}},hash:'fixture',pluginFor:()=>({adminSystemStore:()=>()=>assert.fail('must not write')})};
 await assert.rejects(()=>runAdminSystem({...base,env:{}}),/ADMIN_DB02_REQUIRED/);
 await assert.rejects(()=>runAdminSystem({...base,env:{CHAT_DB02_ENABLED:'1'}}),/ADMIN_AUTH_REQUIRED/);
});
test('compact display prioritizes exact precision and lower units when space permits',()=>{
 assert.deepEqual(bestCompact(10039,'en',()=>true),{number:'10,039',unit:'',error:0n,level:0});
 assert.equal(bestCompact(10039,'en',x=>x.unit==='thousand').number,'10.04');
 assert.equal(bestCompact(1000000,'en',x=>x.unit.length>0).unit,'thousand');
 assert.equal(bestCompact(1000000,'en',x=>x.unit==='million').number,'1');
 assert.ok(compactCandidates(Number.MAX_SAFE_INTEGER).every(x=>!x.number.includes('e+')));
});
