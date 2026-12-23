// Artifact Lifecycle Core (PRD-06, PRD-07, PRD-08, PRD-09)
// Shared contracts for document-scoped metadata/chunk storage, schema compatibility
// & rollback, Revision/Version CAS, Standard 02 change records, and Standard 03
// split validation (integrity vs version_availability).
import {TEXT_PLUGIN_POLICY} from '../core/ai-main-core.mjs';
import {createLocatedError} from './text-security.mjs';

export const ARTIFACT_SCHEMA_LEGACY=1;
export const ARTIFACT_SCHEMA_DOC_SCOPED=2;

/**
 * Standard 03 — Evaluate integrity and version availability independently.
 * Returns structured status, error_code, location, and actionable repair_hint.
 */
export function evaluateValidation({
 integrityOk=true,
 integrityCode=null,
 integrityLocation=null,
 integrityRepair=null,
 requestedVersion=null,
 actualVersion=null,
 committed=true,
 requestedRevision=null,
 actualRevision=null,
}={}){
 let versionOk=true,versionCode=null,versionLocation=null,versionRepair=null;
 if(requestedVersion!==null&&actualVersion!==requestedVersion){
  versionOk=false;
  versionCode='ARTIFACT_VERSION_CONFLICT';
  versionLocation='modules/artifact/lifecycle.mjs:evaluateValidation';
  versionRepair='Reload the requested committed version or drop the stale --if-version guard';
 }else if(requestedRevision!==null&&actualRevision!==requestedRevision){
  versionOk=false;
  versionCode='ARTIFACT_REVISION_CONFLICT';
  versionLocation='modules/artifact/lifecycle.mjs:evaluateValidation';
  versionRepair='Inspect the latest draft revision and retry with --if-revision';
 }else if(!committed){
  versionOk=false;
  versionCode='ARTIFACT_UNCOMMITTED_VERSION';
  versionLocation='modules/artifact/lifecycle.mjs:evaluateValidation';
  versionRepair='Run validate and commit before requesting a committed version';
 }
 const ok=Boolean(integrityOk)&&versionOk;
 return Object.freeze({
  status:ok?'PASS':'FAIL',
  integrity:Object.freeze({
   ok:Boolean(integrityOk),
   error_code:integrityOk?null:(integrityCode||'ARTIFACT_INTEGRITY_FAILED'),
   location:integrityOk?null:(integrityLocation||'modules/artifact/lifecycle.mjs:evaluateValidation'),
   repair_hint:integrityOk?null:(integrityRepair||'Re-upload or restore the intact draft/chunks from history'),
  }),
  version_availability:Object.freeze({
   ok:versionOk,
   error_code:versionCode,
   location:versionLocation,
   repair_hint:versionRepair,
   requested_version:requestedVersion,
   actual_version:actualVersion,
   requested_revision:requestedRevision,
   actual_revision:actualRevision,
   committed:Boolean(committed),
  }),
 });
}

/**
 * Verify optimistic concurrency guards (Revision CAS & Version CAS).
 */
export function verifyCasGuards(doc,params={}){
 const currentVersion=doc.commit?.version??0;
 if(params['if-version']!==undefined&&Number(params['if-version'])!==currentVersion){
  throw createLocatedError(
   'ARTIFACT_VERSION_CONFLICT',
   'modules/artifact/lifecycle.mjs:verifyCasGuards',
   `Expected version ${params['if-version']}, actual version ${currentVersion}`,
   'Inspect the document version and retry with the latest --if-version'
  );
 }
 if(params['if-revision']!==undefined&&Number(params['if-revision'])!==doc.revision){
  throw createLocatedError(
   'ARTIFACT_VERSION_CONFLICT',
   'modules/artifact/lifecycle.mjs:verifyCasGuards',
   `Expected revision ${params['if-revision']}, actual revision ${doc.revision}`,
   'Inspect the document draft_revision and retry with the latest --if-revision'
  );
 }
}

/**
 * Standard 02.4 — Immutable committed change record with explicit commit sequence.
 * Concurrent ordering is determined by commit_seq, never timestamps alone.
 */
export function buildChangeRecord({
 actorId,
 prevVersion=null,
 nextVersion=0,
 commitSeq=1,
 operation='COMMIT',
 changeRef=null,
 digest=null,
 now=Date.now,
}={}){
 return Object.freeze({
  event_id:'chg_'+crypto.randomUUID().replaceAll('-',''),
  actor_id:actorId||'unknown',
  committed_at:new Date(now()).toISOString(),
  commit_seq:commitSeq,
  operation,
  prev_version:prevVersion,
  next_version:nextVersion,
  change_ref:changeRef,
  digest,
 });
}

/**
 * Check schema compatibility without throwing on supported versions (PRD-08).
 */
export function checkSchemaCompatibility(saved){
 if(!saved)return Object.freeze({compatible:true,schema:ARTIFACT_SCHEMA_LEGACY,needsMigration:false});
 if(saved.schema===ARTIFACT_SCHEMA_LEGACY&&Array.isArray(saved.docs)&&Array.isArray(saved.receipts)){
  return Object.freeze({compatible:true,schema:ARTIFACT_SCHEMA_LEGACY,needsMigration:false});
 }
 if(saved.schema===ARTIFACT_SCHEMA_DOC_SCOPED&&saved.index&&typeof saved.index==='object'&&saved.docsById&&typeof saved.docsById==='object'&&Array.isArray(saved.receipts)){
  return Object.freeze({compatible:true,schema:ARTIFACT_SCHEMA_DOC_SCOPED,needsMigration:false});
 }
 return Object.freeze({compatible:false,schema:saved.schema??null,needsMigration:false});
}

/**
 * Reversible migration from legacy flat array state (schema 1) to document-scoped
 * state (schema 2). Retains full document fidelity and never mutates input.
 */
export function migrateArtifactState(saved){
 if(!saved)return {schema:ARTIFACT_SCHEMA_DOC_SCOPED,index:{},docsById:{},chunks:{},receipts:[],repairAttempts:[]};
 if(saved.schema===ARTIFACT_SCHEMA_DOC_SCOPED)return saved;
 if(!checkSchemaCompatibility(saved).compatible){
  throw createLocatedError('ARTIFACT_STORAGE_SCHEMA','modules/artifact/lifecycle.mjs:migrateArtifactState','Unsupported artifact storage schema');
 }
 const index={},docsById={};
 for(const doc of saved.docs){
  docsById[doc.id]=structuredClone(doc);
  index[doc.id]={
   id:doc.id,
   kind:doc.kind||'md',
   name:doc.name,
   state:doc.state,
   revision:doc.revision??0,
   version:doc.commit?.version??0,
   size:doc.draftSize??0,
   updated:doc.updated??0,
  };
 }
 return {
  schema:ARTIFACT_SCHEMA_DOC_SCOPED,
  index,
  docsById,
  chunks:saved.chunks?structuredClone(saved.chunks):{},
  receipts:structuredClone(saved.receipts),
  ...(saved.repairAttempts?{repairAttempts:structuredClone(saved.repairAttempts)}:{}),
 };
}

/**
 * Roll back document-scoped state (schema 2) to legacy flat array state (schema 1).
 */
export function rollbackArtifactState(migrated){
 if(!migrated)return {schema:ARTIFACT_SCHEMA_LEGACY,docs:[],receipts:[]};
 if(migrated.schema===ARTIFACT_SCHEMA_LEGACY)return migrated;
 if(!checkSchemaCompatibility(migrated).compatible){
  throw createLocatedError('ARTIFACT_STORAGE_SCHEMA','modules/artifact/lifecycle.mjs:rollbackArtifactState','Cannot roll back unrecognized schema');
 }
 const docs=Object.values(migrated.docsById).map(doc=>structuredClone(doc));
 return {
  schema:ARTIFACT_SCHEMA_LEGACY,
  docs,
  ...(migrated.chunks&&Object.keys(migrated.chunks).length?{chunks:structuredClone(migrated.chunks)}:{}),
  receipts:structuredClone(migrated.receipts),
  ...(migrated.repairAttempts?{repairAttempts:structuredClone(migrated.repairAttempts)}:{}),
 };
}

/**
 * Document-scoped store wrapper (PRD-07).
 * Single-document reads/updates touch only the requested document and metadata index
 * instead of structuredClone-ing all unrelated document bodies.
 */
export function createDocumentScopedStore({initial=null}={}){
 let index={},docsById=new Map(),chunks=new Map(),receipts=new Map(),receiptOrder=[],repairAttempts=[];
 let metrics={docReads:0,docWrites:0,indexReads:0,clonedDocs:0,bytesWritten:0,bytesRead:0};
 const encoder=new TextEncoder();
 const approxBytes=value=>encoder.encode(JSON.stringify(value)).byteLength;

 if(initial){
  const compat=checkSchemaCompatibility(initial);
  if(!compat.compatible)throw createLocatedError('ARTIFACT_STORAGE_SCHEMA','modules/artifact/lifecycle.mjs:createDocumentScopedStore','Incompatible initial store schema');
  const migrated=migrateArtifactState(initial);
  index={...migrated.index};
  for(const [id,doc] of Object.entries(migrated.docsById))docsById.set(id,structuredClone(doc));
  for(const [hash,bytes] of Object.entries(migrated.chunks||{}))chunks.set(hash,bytes);
  for(const r of migrated.receipts){receipts.set(r.key,structuredClone(r));receiptOrder.push(r.key);}
  repairAttempts=structuredClone(migrated.repairAttempts||[]);
 }

 const updateIndex=doc=>{
  index[doc.id]={
   id:doc.id,
   kind:doc.kind||'md',
   name:doc.name,
   state:doc.state,
   revision:doc.revision??0,
   version:doc.commit?.version??0,
   size:doc.draftSize??0,
   updated:doc.updated??0,
  };
 };

 return Object.freeze({
  mode:'document-scoped',
  getDocCount:()=>docsById.size,
  getMetrics:()=>Object.freeze({...metrics}),
  resetMetrics:()=>{metrics={docReads:0,docWrites:0,indexReads:0,clonedDocs:0,bytesWritten:0,bytesRead:0};},
  async loadIndex(){
   metrics.indexReads++;
   return Object.freeze({...index});
  },
  async loadDoc(id){
   metrics.docReads++;
   const doc=docsById.get(id);
   if(!doc)return null;
   metrics.clonedDocs++;
   const clone=structuredClone(doc);
   metrics.bytesRead+=approxBytes(clone);
   return clone;
  },
  async saveDoc(doc){
   metrics.docWrites++;
   const clone=structuredClone(doc);
   metrics.clonedDocs++;
   metrics.bytesWritten+=approxBytes(clone);
   docsById.set(doc.id,clone);
   updateIndex(clone);
  },
  async deleteDoc(id){
   metrics.docWrites++;
   docsById.delete(id);
   delete index[id];
  },
  async loadReceipt(key){
   const r=receipts.get(key);
   return r?structuredClone(r):null;
  },
  async saveReceipt(receipt,maxReceipts=512){
   if(!receipts.has(receipt.key))receiptOrder.push(receipt.key);
   receipts.set(receipt.key,structuredClone(receipt));
   while(receiptOrder.length>maxReceipts){
    const oldest=receiptOrder.shift();
    receipts.delete(oldest);
   }
  },
  async putChunk(hash,bytes){
   if(!chunks.has(hash)){
    const copy=bytes instanceof Uint8Array?bytes.slice():new Uint8Array(bytes);
    chunks.set(hash,copy);
    metrics.bytesWritten+=copy.byteLength;
   }
  },
  async getChunk(hash){
   const found=chunks.get(hash);
   if(!found)return null;
   metrics.bytesRead+=found.byteLength;
   return found.slice();
  },
  async hasChunk(hash){
   return chunks.has(hash);
  },
  async deleteChunk(hash){
   return chunks.delete(hash);
  },
  listChunkHashes(){
   return [...chunks.keys()];
  },
  // Compatibility adapter for callers still invoking store.load() / store.save()
  async load(){
   const docs=[...docsById.values()].map(d=>{metrics.clonedDocs++;return structuredClone(d);});
   return {
    schema:ARTIFACT_SCHEMA_LEGACY,
    docs,
    receipts:receiptOrder.map(k=>structuredClone(receipts.get(k))),
    ...(repairAttempts.length?{repairAttempts:structuredClone(repairAttempts)}:{}),
   };
  },
  async save(state){
   if(!state||state.schema!==ARTIFACT_SCHEMA_LEGACY||!Array.isArray(state.docs)||!Array.isArray(state.receipts)){
    throw createLocatedError('ARTIFACT_STORAGE_SCHEMA','modules/artifact/lifecycle.mjs:createDocumentScopedStore.save','Invalid legacy state');
   }
   docsById.clear();
   index={};
   for(const doc of state.docs){
    docsById.set(doc.id,structuredClone(doc));
    updateIndex(doc);
    metrics.clonedDocs++;
   }
   receipts.clear();
   receiptOrder=[];
   for(const r of state.receipts){
    receipts.set(r.key,structuredClone(r));
    receiptOrder.push(r.key);
   }
   repairAttempts=structuredClone(state.repairAttempts||[]);
   metrics.docWrites++;
  },
  chunkCount:()=>chunks.size,
  policy:TEXT_PLUGIN_POLICY,
 });
}
