// Immutable transaction lineage and CAS transitions. No direct file writes.
// Account/actor/session identity and storage CAS are supplied by the trusted host.
import {netOperations} from './clearing.mjs';
import {digest} from '../stream/core.mjs';
const fail=code=>{throw Object.assign(Error(code),{code})};
const id=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(x);
const record=(s,k)=>s.transactions.find(t=>t.id===k)||fail('COLLAB_TRANSACTION_NOT_FOUND');
const mutate=(s,revision)=>{if(s.revision!==revision)fail('COLLAB_STATE_CONFLICT');return structuredClone(s)};
const next=(s,event)=>{s.revision++;return {state:s,event:{...event,revision:s.revision}}};
export function newLedger({actorId,treeId}){
 if(typeof actorId!=='string'||!actorId||!id(treeId))fail('COLLAB_LEDGER_INVALID');
 return {schema:1,actorId,treeId,revision:0,transactions:[]};
}
function create(s,transactionId,ownerId,operations,inputs,protectedInputs){
 if(!id(transactionId)||!id(ownerId))fail('COLLAB_TRANSACTION_INVALID');
 const manifest=netOperations(operations,{protectedInputs});
 const fingerprint=digest(JSON.stringify({ownerId,inputs,manifestHash:manifest.manifestHash}));
 const existing=s.transactions.find(t=>t.id===transactionId);
 if(existing){if(existing.fingerprint!==fingerprint)fail('COLLAB_TRANSACTION_CONFLICT');return {existing}}
 const tx={id:transactionId,ownerId,status:'PREPARED',manifest,fingerprint,inputs:[...inputs],recipientId:null,consumedBy:null};
 s.transactions.push(tx);return {tx};
}
export function prepare(state,{expected,transactionId,ownerId,operations,protectedInputs=[]}){
 const s=mutate(state,expected),{existing,tx}=create(s,transactionId,ownerId,operations,[],protectedInputs);
 if(existing)return {state:structuredClone(state),event:null};
 return next(s,{type:'TRANSACTION_PREPARED',transactionId,manifestHash:tx.manifest.manifestHash});
}
export function settle(state,{expected,transactionId,senderId,recipientId,isParent}){
 const s=mutate(state,expected),t=record(s,transactionId);
 if(t.ownerId!==senderId||!id(recipientId)||recipientId===senderId||isParent!==true)fail('COLLAB_SETTLEMENT_DENIED');
 if(t.status==='SETTLED'&&t.recipientId===recipientId)return {state:structuredClone(state),event:null};
 if(t.status!=='PREPARED')fail('COLLAB_TRANSACTION_STATE');
 t.status='SETTLED';t.recipientId=recipientId;
 return next(s,{type:'SETTLEMENT_COMPLETED',transactionId,senderId,recipientId,manifestHash:t.manifest.manifestHash});
}
export function aggregate(state,{expected,transactionId,ownerId,sourceIds,protectedInputs=[]}){
 const s=mutate(state,expected);
 if(!Array.isArray(sourceIds)||!sourceIds.length||new Set(sourceIds).size!==sourceIds.length||sourceIds.includes(transactionId))fail('COLLAB_TRANSACTION_INVALID');
 const sources=sourceIds.map(k=>record(s,k));
 if(sources.some(t=>t.recipientId!==ownerId))fail('COLLAB_SETTLEMENT_DENIED');
 protectedInputs=[...new Set([...protectedInputs,...sources.flatMap(t=>t.manifest.protectedInputs)])].sort();
 const prior=s.transactions.find(t=>t.id===transactionId);
 if(prior&&sources.every(t=>t.status==='CONSUMED'&&t.consumedBy===transactionId)&&prior.ownerId===ownerId&&JSON.stringify(prior.inputs)===JSON.stringify(sourceIds)&&JSON.stringify(prior.manifest.protectedInputs)===JSON.stringify(protectedInputs))
  return {state:structuredClone(state),event:null};
 if(sources.some(t=>t.status!=='SETTLED'))fail('COLLAB_SETTLEMENT_CONSUMED');
 // Keep complete source lineage rather than executing already-netted child plans.
 const ops=sources.flatMap(t=>t.manifest.lineage);
 const {existing,tx}=create(s,transactionId,ownerId,ops,sourceIds,protectedInputs);
 if(existing)fail('COLLAB_TRANSACTION_CONFLICT');
 for(const t of sources){t.status='CONSUMED';t.consumedBy=transactionId}
 return next(s,{type:'TRANSACTION_AGGREGATED',transactionId,sourceIds:[...sourceIds],manifestHash:tx.manifest.manifestHash,operationsBefore:ops.length,operationsAfter:tx.manifest.plan.length});
}
