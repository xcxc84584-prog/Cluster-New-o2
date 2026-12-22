import test from 'node:test';
import assert from 'node:assert/strict';
import {parse,UI_COMMANDS,exportCommandCatalog} from '../../modules/command-core/registry.mjs';
import {createPolicy} from '../../modules/command-core/policy.mjs';
test('MindMap leaf commands share the existing parser and policy tree',()=>{
 const commands=UI_COMMANDS.filter(c=>c.engine==='MindMap');assert.equal(commands.length,16);
 for(const c of commands)assert.ok(exportCommandCatalog().includes(c.id));
 const r=parse('mindmap node move --note n1 --id n2 --if-version 4 --x 20 --y 11');
 assert.equal(r.command,'MindMap node move');assert.equal(r.args['if-version'],'4');
 assert.throws(()=>parse('MindMap node move --note n1 --id n2 --if-version 4 --x 20'),/INVALID_ARGUMENT/);
 assert.throws(()=>parse('MindMap node read --note ../bad --id n2'),/INVALID_ARGUMENT/);
 assert.throws(()=>parse('MindMap node read --note n1 --id n2 --actor other'),/INVALID_ARGUMENT/);
 const memory=new Map(),p=createPolicy({actorId:'u',storage:{getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v)}});
 p.setRule('MindMap','DENY');assert.equal(p.effective(r.command),'DENY');assert.equal(p.effective('wps direct file read'),'AUTO');
});
