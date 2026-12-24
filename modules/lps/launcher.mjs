// Zero-environment Windows CMD launcher generator with pinned SHA-256 verification (PR-11, PR-12, PR-13, PR-14, PR-30).
// Never auto-elevates UAC, never installs permanent auto-start / Scheduled Task / Run key.
import {LPS_POLICY} from '../core/ai-main-core.mjs';
import {lpsError,validateDurationMinutes,validateLocalPort} from './contracts.mjs';

const SHA256_RE=/^[a-f0-9]{64}$/;
const TOKEN_SAFE_RE=/^[A-Za-z0-9._~=-]{8,256}$/;
const UUID_SAFE_RE=/^[0-9a-f-]{8,64}$/i;

function sanitizeOrigin(origin){
 let parsed;
 try{parsed=new URL(String(origin||''));}catch{throw lpsError('LPS_INVALID_ORIGIN','Invalid launcher origin URL');}
 if(parsed.protocol!=='https:'&&!(parsed.protocol==='http:'&&['127.0.0.1','localhost'].includes(parsed.hostname))){
  throw lpsError('LPS_INVALID_ORIGIN','Launcher origin must use HTTPS');
 }
 return parsed.origin;
}

export function generateLpsSetupCmd({
 origin,
 durationMinutes=LPS_POLICY.defaultDurationMinutes,
 pairingId,
 pairingToken,
 localPort=LPS_POLICY.defaultLocalPort,
 runtimeSha256,
 locale='zh',
}={}){
 const mins=validateDurationMinutes(durationMinutes);
 const port=validateLocalPort(localPort);
 const safeOrigin=sanitizeOrigin(origin);
 if(!UUID_SAFE_RE.test(String(pairingId||'')))throw lpsError('LPS_INVALID_PAIRING','Invalid pairing ID');
 if(!TOKEN_SAFE_RE.test(String(pairingToken||'')))throw lpsError('LPS_INVALID_TOKEN','Invalid pairing token format');
 if(!SHA256_RE.test(String(runtimeSha256||'')))throw lpsError('LPS_INVALID_RUNTIME_HASH','Pinned SHA-256 digest is required');

 const messages={
  zh:{title:'Cluster New-o2 LPS 啟動器',noPs:'找不到內建 PowerShell，無法啟動 LPS。',hashFail:'runtime.ps1 SHA-256 校驗失敗，已中止啟動。',launched:'LPS 已在背景啟動（關閉此視窗不會終止執行）。'},
  en:{title:'Cluster New-o2 LPS Launcher',noPs:'Built-in PowerShell not found; cannot start LPS.',hashFail:'runtime.ps1 SHA-256 verification failed; aborting.',launched:'LPS started in background (closing this window will not stop it).'},
 };
 const m=messages[locale]||messages.en;
 const runtimeUrl=`${safeOrigin}/assets/lps/runtime.ps1`;
 const lines=[
  '@echo off',
  'setlocal EnableExtensions',
  'chcp 65001 >nul',
  `title ${m.title}`,
  `set "LPS_ORIGIN=${safeOrigin}"`,
  `set "LPS_DURATION_MINUTES=${mins}"`,
  `set "LPS_LOCAL_PORT=${port}"`,
  `set "LPS_PAIRING_ID=${pairingId}"`,
  `set "LPS_PAIRING_TOKEN=${pairingToken}"`,
  `set "LPS_RUNTIME_SHA256=${runtimeSha256}"`,
  'set "LPS_HOME=%LOCALAPPDATA%\\ClusterNewO2"',
  'if not exist "%LPS_HOME%" mkdir "%LPS_HOME%"',
  'set "LPS_SCRIPT=%LPS_HOME%\\runtime.ps1"',
  'set "LPS_PS="',
  'where pwsh >nul 2>nul && set "LPS_PS=pwsh"',
  'if not defined LPS_PS (where powershell >nul 2>nul && set "LPS_PS=powershell")',
  'if not defined LPS_PS (',
  `  echo [ERROR] ${m.noPs}`,
  '  exit /b 2',
  ')',
  `"%LPS_PS%" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; try { Invoke-WebRequest -UseBasicParsing -Uri '${runtimeUrl}' -OutFile $env:LPS_SCRIPT } catch { Write-Error $_.Exception.Message; exit 3 }; $h=(Get-FileHash -Algorithm SHA256 -Path $env:LPS_SCRIPT).Hash.ToLower(); if($h -ne $env:LPS_RUNTIME_SHA256){ Remove-Item -Force $env:LPS_SCRIPT -ErrorAction SilentlyContinue; Write-Error 'HASH_MISMATCH'; exit 4 }"`,
  'if errorlevel 1 (',
  `  echo [ERROR] ${m.hashFail}`,
  '  exit /b 4',
  ')',
  'start "" /b "%LPS_PS%" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "%LPS_SCRIPT%" -Origin "%LPS_ORIGIN%" -DurationMinutes %LPS_DURATION_MINUTES% -LocalPort %LPS_LOCAL_PORT% -PairingId "%LPS_PAIRING_ID%" -PairingToken "%LPS_PAIRING_TOKEN%"',
  'echo.',
  `echo ${m.launched}`,
  `echo Runtime Duration: ${mins} min`,
  `echo Local Port: ${port}`,
  `echo Pairing Token: ${pairingToken}`,
  'echo.',
  'echo Enter the Port and Pairing Token above into Cluster New-o2 Settings -> LPS -> Bind Device.',
  'echo No administrator rights requested. No permanent auto-start registered.',
  'exit /b 0',
 ];
 return lines.join('\r\n')+'\r\n';
}

export function launcherFilename(durationMinutes){
 const mins=validateDurationMinutes(durationMinutes);
 return `LPS-Setup-${mins}min.cmd`;
}
