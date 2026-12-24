// Zero-environment Windows CMD launcher generator with pinned SHA-256 verification (PR-11..14, PRD-32..34).
// Carries ONLY the single-use bootstrap token (never the manual bind token).
// Runtime generates CSPRNG bind token, registers PENDING_BIND, hands off once via temp file,
// CMD prints Port + Bind Token + expiry and deletes handoff file immediately.
// Never auto-elevates UAC, never installs permanent auto-start / Scheduled Task / Run key.
import {LPS_POLICY} from '../core/ai-main-core.mjs';
import {lpsError,validateDurationMinutes,validateLocalPort} from './contracts.mjs';

const SHA256_RE=/^[a-f0-9]{64}$/;
const TOKEN_SAFE_RE=/^[A-Za-z0-9._~=-]{16,256}$/;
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
 bootstrapToken,
 localPort=LPS_POLICY.defaultLocalPort,
 runtimeSha256,
 locale='zh',
}={}){
 const mins=validateDurationMinutes(durationMinutes);
 const port=validateLocalPort(localPort);
 const safeOrigin=sanitizeOrigin(origin);
 if(!UUID_SAFE_RE.test(String(pairingId||'')))throw lpsError('LPS_INVALID_PAIRING','Invalid pairing ID');
 if(!TOKEN_SAFE_RE.test(String(bootstrapToken||'')))throw lpsError('LPS_INVALID_TOKEN','Invalid bootstrap token format');
 if(!SHA256_RE.test(String(runtimeSha256||'')))throw lpsError('LPS_INVALID_RUNTIME_HASH','Pinned SHA-256 digest is required');

 const messages={
  zh:{title:'Cluster New-o2 LPS 啟動器',noPs:'找不到內建 PowerShell，無法啟動 LPS。',hashFail:'runtime.ps1 SHA-256 校驗失敗，已中止啟動。',launched:'LPS 已在背景啟動（關閉此視窗不會終止執行，待您於網頁手動確認綁定）。',hint:'請回到 Cluster New-o2「設定 → 裝置設定 → 完成綁定」，輸入上方顯示的 Port 與 Pairing Token。',pauseHint:'複製完成後按任意鍵關閉此視窗…'},
  en:{title:'Cluster New-o2 LPS Launcher',noPs:'Built-in PowerShell not found; cannot start LPS.',hashFail:'runtime.ps1 SHA-256 verification failed; aborting.',launched:'LPS started in background (closing this window will not stop it; awaiting manual confirmation in Cluster).',hint:'Return to Cluster New-o2 Settings -> Devices -> Complete Bind and enter the Port and Pairing Token above.',pauseHint:'Press any key after copying to close this window...'},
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
  `set "LPS_BOOTSTRAP_TOKEN=${bootstrapToken}"`,
  `set "LPS_RUNTIME_SHA256=${runtimeSha256}"`,
  'set "LPS_HOME=%LOCALAPPDATA%\\ClusterNewO2"',
  'if not exist "%LPS_HOME%" mkdir "%LPS_HOME%"',
  'set "LPS_SCRIPT=%LPS_HOME%\\runtime.ps1"',
  'set "LPS_READY=%LPS_HOME%\\pair-ready-%LPS_PAIRING_ID%.json"',
  'if exist "%LPS_READY%" del /f /q "%LPS_READY%" >nul 2>nul',
  'set "LPS_PS="',
  'where pwsh >nul 2>nul && set "LPS_PS=pwsh"',
  'if not defined LPS_PS (where powershell >nul 2>nul && set "LPS_PS=powershell")',
  'if not defined LPS_PS (',
  `  echo [ERROR] ${m.noPs}`,
  '  exit /b 2',
  ')',
  `"%LPS_PS%" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}; try { Invoke-WebRequest -UseBasicParsing -Uri '${runtimeUrl}' -OutFile $env:LPS_SCRIPT } catch { Write-Error $_.Exception.Message; exit 3 }; $h=(Get-FileHash -Algorithm SHA256 -Path $env:LPS_SCRIPT).Hash.ToLower(); if($h -ne $env:LPS_RUNTIME_SHA256){ Remove-Item -Force $env:LPS_SCRIPT -ErrorAction SilentlyContinue; Write-Error 'HASH_MISMATCH'; exit 4 }"`,
  'if errorlevel 1 (',
  `  echo [ERROR] ${m.hashFail}`,
  '  exit /b 4',
  ')',
  `"%LPS_PS%" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$q=[char]34; Start-Process -FilePath $env:LPS_PS -WindowStyle Hidden -ArgumentList @('-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',($q+$env:LPS_SCRIPT+$q),'-Origin',$env:LPS_ORIGIN,'-DurationMinutes',$env:LPS_DURATION_MINUTES,'-PreferredPort',$env:LPS_LOCAL_PORT,'-PairingId',$env:LPS_PAIRING_ID,'-BootstrapToken',$env:LPS_BOOTSTRAP_TOKEN)"`,
  `"%LPS_PS%" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$p=$env:LPS_READY; $dl=(Get-Date).AddSeconds(20); while((Get-Date) -lt $dl -and -not (Test-Path -LiteralPath $p)){ Start-Sleep -Milliseconds 250 }; if(-not (Test-Path -LiteralPath $p)){ Write-Error 'LPS_RUNTIME_START_TIMEOUT'; exit 5 }; try { $d=Get-Content -LiteralPath $p -Raw -Encoding UTF8 | ConvertFrom-Json } finally { Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue }; if($d.error){ Write-Host ('[ERROR] ' + $d.error); exit 6 }; Write-Host ('Status: ' + $d.status); Write-Host ('Local Port: ' + $d.local_port); Write-Host ('Pairing Token: ' + $d.bind_token); Write-Host ('Bind Expires: ' + $d.bind_expires_at); Write-Host ('Runtime Expires: ' + $d.expires_at)"`,
  'if errorlevel 1 (',
  '  echo [ERROR] LPS_RUNTIME_START_FAILED',
  '  if /i not "%LPS_NO_PAUSE%"=="1" pause >nul',
  '  exit /b 5',
  ')',
  'echo.',
  `echo ${m.launched}`,
  `echo Runtime Duration: ${mins} min`,
  `echo ${m.hint}`,
  'echo No administrator rights requested. No permanent auto-start registered.',
  `if /i not "%LPS_NO_PAUSE%"=="1" (echo. & echo ${m.pauseHint} & pause >nul)`,
  'exit /b 0',
 ];
 return lines.join('\r\n')+'\r\n';
}

export function launcherFilename(durationMinutes){
 const mins=validateDurationMinutes(durationMinutes);
 return `LPS-Setup-${mins}min.cmd`;
}
