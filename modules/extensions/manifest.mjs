import {EXTENSION_POLICY} from '../core/ai-main-core.mjs';
import {extError} from './api-registry.mjs';

const MOD_ID_RE=/^[a-z0-9][a-z0-9_-]{1,47}$/;
const SEMVER_RE=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/;
const ACTION_RE=/^[a-z0-9][a-z0-9_-]{0,31}$/;
const SERVICE_RE=/^[a-z0-9][a-z0-9._-]{0,47}$/;
const FLAG_RE=/^[a-z][a-z0-9_-]{0,31}$/;
const API_ID_RE=/^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*){1,4}$/;
const ALLOWED_CAPABILITIES=new Set(['sidebar','cli','services']);
const FORBIDDEN_PERMISSIONS=new Set(['extension.install','extension.uninstall']);
const ICON_RE=/^[a-z][a-z0-9-]{0,31}$/;

export const isValidSemver=v=>SEMVER_RE.test(String(v||''));

export function compareSemver(a,b){
 const ma=SEMVER_RE.exec(String(a||'')),mb=SEMVER_RE.exec(String(b||''));
 if(!ma||!mb)throw extError('INVALID_VERSION',`Invalid semver comparison: ${a} vs ${b}`);
 for(let i=1;i<=3;i++){
  const diff=+ma[i]-+mb[i];
  if(diff!==0)return diff>0?1:-1;
 }
 if(ma[4]===mb[4])return 0;
 if(!ma[4])return 1;
 if(!mb[4])return -1;
 return ma[4].localeCompare(mb[4]);
}

export function satisfiesRange(version,range){
 if(!isValidSemver(version))return false;
 const r=String(range||'').trim();
 if(!r||r==='*')return true;
 if(r.startsWith('^')){
  const base=r.slice(1);
  if(!isValidSemver(base))return false;
  if(compareSemver(version,base)<0)return false;
  const mv=SEMVER_RE.exec(version),mb=SEMVER_RE.exec(base);
  if(+mb[1]>0)return +mv[1]===+mb[1];
  if(+mb[2]>0)return +mv[1]===0&&+mv[2]===+mb[2];
  return +mv[1]===0&&+mv[2]===0&&+mv[3]===+mb[3];
 }
 if(r.startsWith('~')){
  const base=r.slice(1);
  if(!isValidSemver(base))return false;
  if(compareSemver(version,base)<0)return false;
  const mv=SEMVER_RE.exec(version),mb=SEMVER_RE.exec(base);
  return +mv[1]===+mb[1]&&+mv[2]===+mb[2];
 }
 if(r.startsWith('>=')){
  const base=r.slice(2).trim();
  return isValidSemver(base)&&compareSemver(version,base)>=0;
 }
 return isValidSemver(r)&&compareSemver(version,r)===0;
}

function normalizeRelativeFile(raw,filesMap,label){
 if(typeof raw!=='string'||!raw.trim())throw extError('INVALID_MANIFEST',`Missing ${label} path`);
 const cleaned=raw.replace(/\\/g,'/').replace(/^\.\//,'');
 if(cleaned.startsWith('/')||cleaned.includes('..')||/^[A-Za-z]:/.test(cleaned)){
  throw extError('PATH_TRAVERSAL',`Unsafe ${label} path: ${raw}`);
 }
 if(!filesMap.has(cleaned))throw extError('MISSING_ENTRY_FILE',`Referenced ${label} file missing: ${cleaned}`);
 return cleaned;
}

function normalizeLabel(value,maxLen,label){
 if(typeof value==='string'){
  const t=value.trim();
  if(!t||t.length>maxLen)throw extError('INVALID_MANIFEST',`Invalid ${label}`);
  return t;
 }
 if(value&&typeof value==='object'&&!Array.isArray(value)){
  const out={};
  for(const [k,v] of Object.entries(value)){
   if(!['zh','en','fr','ja','es','hi'].includes(k)||typeof v!=='string'||v.length>maxLen)continue;
   if(v.trim())out[k]=v.trim();
  }
  if(!Object.keys(out).length)throw extError('INVALID_MANIFEST',`Empty localized ${label}`);
  return Object.freeze(out);
 }
 throw extError('INVALID_MANIFEST',`Invalid ${label}`);
}

/**
 * Validates extension manifest v1 (PRD-20, PRD-26, PRD-30).
 * Capabilities sidebar/cli/services are all optional and combinable.
 */
export function validateExtensionManifest(manifestInput,filesMap,limits=EXTENSION_POLICY){
 let raw;
 if(typeof manifestInput==='string'){
  try{raw=JSON.parse(manifestInput);}catch{throw extError('INVALID_MANIFEST','manifest.json is not valid JSON');}
 }else raw=manifestInput;
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw extError('INVALID_MANIFEST','Manifest must be an object');
 if(raw.schema_version!==1)throw extError('INVALID_MANIFEST','manifest.schema_version must be 1');
 if(typeof raw.id!=='string'||!MOD_ID_RE.test(raw.id))throw extError('INVALID_MANIFEST',`Invalid module id: ${raw.id}`);
 const name=normalizeLabel(raw.name,80,'name');
 if(!isValidSemver(raw.version))throw extError('INVALID_MANIFEST',`Invalid semver version: ${raw.version}`);
 const description=raw.description!==undefined?normalizeLabel(raw.description,300,'description'):'';
 const author=typeof raw.author==='string'?raw.author.trim().slice(0,80):'';
 const icon=typeof raw.icon==='string'&&ICON_RE.test(raw.icon)?raw.icon:'modules';
 const minClusterVersion=typeof raw.min_cluster_version==='string'?raw.min_cluster_version.trim():null;

 const permissions=[];
 if(raw.permissions!==undefined){
  if(!Array.isArray(raw.permissions))throw extError('INVALID_MANIFEST','permissions must be an array');
  if(raw.permissions.length>limits.maxApisPerModule)throw extError('INVALID_MANIFEST','Too many requested permissions');
  const seen=new Set();
  for(const p of raw.permissions){
   if(typeof p!=='string'||!API_ID_RE.test(p))throw extError('INVALID_MANIFEST',`Invalid permission API id: ${p}`);
   if(FORBIDDEN_PERMISSIONS.has(p))throw extError('FORBIDDEN_PERMISSION',`Extension cannot request internal permission: ${p}`);
   if(!seen.has(p)){seen.add(p);permissions.push(p);}
  }
 }

 const dependencies={};
 if(raw.dependencies!==undefined){
  if(!raw.dependencies||typeof raw.dependencies!=='object'||Array.isArray(raw.dependencies)){
   throw extError('INVALID_MANIFEST','dependencies must be an object');
  }
  for(const [depId,range] of Object.entries(raw.dependencies)){
   if(!MOD_ID_RE.test(depId)||depId===raw.id)throw extError('INVALID_MANIFEST',`Invalid dependency id: ${depId}`);
   if(typeof range!=='string'||!range.trim())throw extError('INVALID_MANIFEST',`Invalid version range for ${depId}`);
   dependencies[depId]=range.trim();
  }
 }

 const caps=raw.capabilities;
 if(!caps||typeof caps!=='object'||Array.isArray(caps)){
  throw extError('INVALID_CAPABILITIES','Manifest must declare capabilities object');
 }
 const capKeys=Object.keys(caps);
 if(!capKeys.length)throw extError('INVALID_CAPABILITIES','At least one capability is required');
 for(const k of capKeys){
  if(!ALLOWED_CAPABILITIES.has(k))throw extError('INVALID_CAPABILITIES',`Unknown capability: ${k}`);
 }

 const capabilities={};
 if(caps.sidebar!==undefined){
  const s=caps.sidebar;
  if(!s||typeof s!=='object'||Array.isArray(s))throw extError('INVALID_CAPABILITIES','capabilities.sidebar must be an object');
  const entry=normalizeRelativeFile(s.entry,filesMap,'sidebar.entry');
  if(!/\.(html|htm)$/i.test(entry))throw extError('INVALID_CAPABILITIES','sidebar.entry must be an HTML file');
  const title=s.title!==undefined?normalizeLabel(s.title,48,'sidebar.title'):name;
  const sIcon=typeof s.icon==='string'&&ICON_RE.test(s.icon)?s.icon:icon;
  capabilities.sidebar=Object.freeze({title,icon:sIcon,entry});
 }

 if(caps.cli!==undefined){
  if(!Array.isArray(caps.cli)||!caps.cli.length)throw extError('INVALID_CAPABILITIES','capabilities.cli must be a non-empty array');
  if(caps.cli.length>limits.maxCliPerModule)throw extError('INVALID_CAPABILITIES','Too many CLI commands');
  const seenActions=new Set();
  const list=[];
  for(const item of caps.cli){
   if(!item||typeof item!=='object')throw extError('INVALID_CAPABILITIES','CLI entry must be an object');
   if(!ACTION_RE.test(item.action||''))throw extError('INVALID_CAPABILITIES',`Invalid CLI action: ${item.action}`);
   if(seenActions.has(item.action))throw extError('INVALID_CAPABILITIES',`Duplicate CLI action: ${item.action}`);
   seenActions.add(item.action);
   const handler=normalizeRelativeFile(item.handler,filesMap,`cli[${item.action}].handler`);
   if(!/\.(m?js)$/i.test(handler))throw extError('INVALID_CAPABILITIES','CLI handler must be a JS/MJS file');
   const required=Array.isArray(item.required)?item.required.filter(f=>typeof f==='string'&&FLAG_RE.test(f)):[];
   const optional=Array.isArray(item.optional)?item.optional.filter(f=>typeof f==='string'&&FLAG_RE.test(f)&&!required.includes(f)):[];
   const rwxd=typeof item.rwxd==='string'&&/^[RWXD]{1,4}$/.test(item.rwxd)?item.rwxd:'X';
   const desc=item.description!==undefined?normalizeLabel(item.description,180,`cli[${item.action}].description`):item.action;
   list.push(Object.freeze({
    action:item.action,
    handler,
    description:desc,
    required:Object.freeze(required),
    optional:Object.freeze(optional),
    rwxd,
    requiresConsent:Boolean(item.requiresConsent),
   }));
  }
  capabilities.cli=Object.freeze(list);
 }

 if(caps.services!==undefined){
  if(!Array.isArray(caps.services)||!caps.services.length)throw extError('INVALID_CAPABILITIES','capabilities.services must be a non-empty array');
  if(caps.services.length>limits.maxServicesPerModule)throw extError('INVALID_CAPABILITIES','Too many services');
  const seenNames=new Set();
  const list=[];
  for(const item of caps.services){
   if(!item||typeof item!=='object')throw extError('INVALID_CAPABILITIES','Service entry must be an object');
   if(!SERVICE_RE.test(item.name||''))throw extError('INVALID_CAPABILITIES',`Invalid service name: ${item.name}`);
   if(seenNames.has(item.name))throw extError('INVALID_CAPABILITIES',`Duplicate service name: ${item.name}`);
   seenNames.add(item.name);
   const handler=normalizeRelativeFile(item.handler,filesMap,`services[${item.name}].handler`);
   if(!/\.(m?js)$/i.test(handler))throw extError('INVALID_CAPABILITIES','Service handler must be a JS/MJS file');
   const desc=item.description!==undefined?normalizeLabel(item.description,180,`services[${item.name}].description`):item.name;
   const timeoutMs=Number.isInteger(item.timeoutMs)&&item.timeoutMs>0?Math.min(item.timeoutMs,limits.bridgeTimeoutMs):limits.bridgeTimeoutMs;
   list.push(Object.freeze({
    name:item.name,
    handler,
    description:desc,
    inputSchema:item.inputSchema&&typeof item.inputSchema==='object'?item.inputSchema:null,
    outputSchema:item.outputSchema&&typeof item.outputSchema==='object'?item.outputSchema:null,
    timeoutMs,
   }));
  }
  capabilities.services=Object.freeze(list);
 }

 return Object.freeze({
  schema_version:1,
  id:raw.id,
  name,
  version:raw.version,
  description,
  author,
  icon,
  min_cluster_version:minClusterVersion,
  permissions:Object.freeze(permissions),
  dependencies:Object.freeze(dependencies),
  capabilities:Object.freeze(capabilities),
 });
}
