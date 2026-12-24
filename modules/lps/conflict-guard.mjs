// Per-target write & Git worktree conflict guard for parallel LPS sessions (PR-20).
// Never imposes a device-level mutex: independent targets run concurrently.
import {lpsError} from './contracts.mjs';

function normalizePath(p){
 const s=String(p||'').trim().replaceAll('\\','/').replace(/\/+/g,'/').replace(/\/$/,'');
 if(!s||s.split('/').some(part=>part==='..')||/[\0\r\n]/.test(s)){
  throw lpsError('LPS_INVALID_PATH','Invalid path for conflict guard');
 }
 return s.toLowerCase();
}

export function createLpsConflictGuard(){
 const writeLeases=new Map(); // `${deviceId}\0${normPath}` -> {sessionId, expectedVersion}
 const gitLeases=new Map();   // `${deviceId}\0${normRepo}\0${branch}` -> sessionId
 const sessionTargets=new Map(); // sessionId -> {writes: Set, gits: Set}

 function ensureSession(sessionId){
  let s=sessionTargets.get(sessionId);
  if(!s){s={writes:new Set(),gits:new Set()};sessionTargets.set(sessionId,s);}
  return s;
 }

 function acquireWriteTarget({deviceId,sessionId,path,expectedVersion=null,currentVersion=null}){
  if(!deviceId||!sessionId||!path)throw lpsError('LPS_INVALID_ARGUMENTS','deviceId, sessionId, and path are required');
  if(expectedVersion&&currentVersion&&expectedVersion!==currentVersion){
   throw lpsError('LPS_VERSION_CONFLICT',`Version mismatch for ${path}: expected ${expectedVersion}, got ${currentVersion}`);
  }
  const norm=normalizePath(path);
  const key=`${deviceId}\0${norm}`;
  const existing=writeLeases.get(key);
  if(existing&&existing.sessionId!==sessionId){
   throw lpsError('LPS_WRITE_TARGET_CONFLICT',`Path "${path}" is currently held by session ${existing.sessionId}`);
  }
  writeLeases.set(key,{sessionId,expectedVersion:expectedVersion||null});
  ensureSession(sessionId).writes.add(key);
  return Object.freeze({key,deviceId,sessionId,path:norm,expectedVersion:expectedVersion||null});
 }

 function prepareGitWorktreePlan({deviceId,sessionId,repoPath,branch='HEAD'}){
  if(!deviceId||!sessionId||!repoPath)throw lpsError('LPS_INVALID_ARGUMENTS','deviceId, sessionId, and repoPath are required');
  const normRepo=normalizePath(repoPath);
  const cleanBranch=String(branch||'HEAD').trim();
  if(!cleanBranch||cleanBranch.length>128||/[\0\r\n;|&|`$<>\s]/.test(cleanBranch)||cleanBranch.includes('..')){
   throw lpsError('LPS_INVALID_ARGUMENTS','Invalid Git branch name');
  }
  const key=`${deviceId}\0${normRepo}\0${cleanBranch}`;
  const existing=gitLeases.get(key);
  if(existing&&existing!==sessionId){
   throw lpsError('LPS_GIT_WORKTREE_CONFLICT',`Branch "${cleanBranch}" in "${repoPath}" is held by session ${existing}`);
  }
  const safeSession=String(sessionId).replace(/[^a-zA-Z0-9_-]/g,'').slice(0,48)||'session';
  gitLeases.set(key,sessionId);
  ensureSession(sessionId).gits.add(key);
  return Object.freeze({
   key,
   deviceId,
   sessionId,
   repoPath:String(repoPath).replace(/[\\/]+$/,''),
   branch:cleanBranch,
   worktreeDir:`${String(repoPath).replace(/[\\/]+$/,'')}/.cluster-lps-worktrees/${safeSession}`,
  });
 }

 function releaseSession(sessionId){
  const s=sessionTargets.get(sessionId);
  if(!s)return 0;
  let released=0;
  for(const key of s.writes){
   if(writeLeases.get(key)?.sessionId===sessionId){writeLeases.delete(key);released++;}
  }
  for(const key of s.gits){
   if(gitLeases.get(key)===sessionId){gitLeases.delete(key);released++;}
  }
  sessionTargets.delete(sessionId);
  return released;
 }

 function activeStats(){
  return Object.freeze({writeTargets:writeLeases.size,gitWorktrees:gitLeases.size,sessions:sessionTargets.size});
 }

 return Object.freeze({acquireWriteTarget,prepareGitWorktreePlan,releaseSession,activeStats});
}
