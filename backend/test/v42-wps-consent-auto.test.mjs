import test from 'node:test';
import assert from 'node:assert/strict';
import {createPolicy} from '../../modules/command-core/policy.mjs';
import {DEFAULTS,COMMANDS} from '../../modules/command-core/registry.mjs';
const target='wps collab merge commit';
test('WPS explicit AUTO migration, persisted choice, denial precedence and cascade revocation',()=>{
 const data=new Map(),storage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)};
 const policy=()=>createPolicy({storage,actorId:'fixture'});
 const p=policy();
 storage.setItem(p.key,JSON.stringify({schema:4,revision:7,rules:{wps:'AUTO',[target]:'AUTO'},grants:[],settings:{...DEFAULTS}}));
 assert.equal(p.effective(target),'QUERY');
 for(const command of COMMANDS.filter(c=>c.requiresConsent)){
   p.setRule(command.id,'AUTO');
   assert.equal(policy().effective(command.id),'AUTO');
   p.setRule(command.id,'QUERY');
   assert.equal(policy().effective(command.id),'QUERY');
 }
 p.setRule(target,'AUTO');assert.equal(policy().effective(target),'AUTO');
 p.setRule('wps collab','DENY');assert.equal(p.effective(target),'DENY');
 p.setRule('wps collab','AUTO',true);assert.equal(policy().effective(target),'QUERY');
 assert.equal(p.effective('artifact pdf review-page'),'QUERY');
});
