param(
  [Parameter(Mandatory=$true)][string]$Origin,
  [Parameter(Mandatory=$true)][ValidateRange(1,1440)][int]$DurationMinutes,
  [Parameter(Mandatory=$true)][ValidateRange(1024,65535)][int]$LocalPort,
  [Parameter(Mandatory=$true)][string]$PairingId,
  [Parameter(Mandatory=$true)][string]$PairingToken,
  [int]$MaxSessions = 8
)

$ErrorActionPreference = 'Stop'
$HomeDir = Join-Path $env:LOCALAPPDATA 'ClusterNewO2'
if (-not (Test-Path $HomeDir)) { New-Item -ItemType Directory -Path $HomeDir -Force | Out-Null }
$StatePath = Join-Path $HomeDir 'lps-state.json'

$StartedAt = [DateTimeOffset]::UtcNow
$ExpiresAt = $StartedAt.AddMinutes($DurationMinutes)
$Children = @{}

function Save-State($DeviceId, $Status) {
  $doc = @{
    device_id = $DeviceId
    status = $Status
    local_port = $LocalPort
    started_at = $StartedAt.ToString('o')
    expires_at = $ExpiresAt.ToString('o')
    child_pids = @($Children.Values | ForEach-Object { $_.Process.Id })
  }
  $doc | ConvertTo-Json -Depth 4 | Set-Content -Path $StatePath -Encoding UTF8
}

function Stop-AllChildren {
  foreach ($key in @($Children.Keys)) {
    $entry = $Children[$key]
    try {
      if ($entry.Process -and -not $entry.Process.HasExited) {
        $entry.Process.Kill($true)
      }
    } catch {}
    $Children.Remove($key)
  }
}

function Invoke-LpsApi($Route, $Body, $DeviceToken) {
  $headers = @{ 'Content-Type' = 'application/json' }
  if ($DeviceToken) { $headers['Authorization'] = "Bearer $DeviceToken" }
  $json = $Body | ConvertTo-Json -Depth 8 -Compress
  return Invoke-RestMethod -Method Post -Uri "$Origin$Route" -Headers $headers -Body $json -TimeoutSec 20
}

# Register with outbound HTTPS only; Cloudflare Worker never calls localhost.
$reg = Invoke-LpsApi '/api/v1/lps/device/register' @{
  pairing_id = $PairingId
  pairing_token = $PairingToken
  name = $env:COMPUTERNAME
  local_port = $LocalPort
  duration_minutes = $DurationMinutes
  max_sessions = $MaxSessions
  protocol_version = '1.0'
  capabilities = @('powershell')
} $null

if ($reg.status -ne 'OK') { exit 10 }
$DeviceId = $reg.output.device_id
$DeviceToken = $reg.output.device_token
Save-State $DeviceId 'ONLINE'

try {
  while ([DateTimeOffset]::UtcNow -lt $ExpiresAt) {
    # Reap completed child PowerShell sessions
    foreach ($taskId in @($Children.Keys)) {
      $entry = $Children[$taskId]
      if ($entry.Process.HasExited) {
        $out = [IO.File]::ReadAllText($entry.Stdout)
        $err = [IO.File]::ReadAllText($entry.Stderr)
        if ($out.Length -gt 524288) { $out = $out.Substring(0, 524288) }
        if ($err.Length -gt 524288) { $err = $err.Substring(0, 524288) }
        $exitCode = $entry.Process.ExitCode
        Remove-Item -Force -ErrorAction SilentlyContinue $entry.Stdout, $entry.Stderr
        $Children.Remove($taskId)
        $null = Invoke-LpsApi '/api/v1/lps/device/event' @{
          device_id = $DeviceId
          task_id = $taskId
          status = $(if ($exitCode -eq 0) { 'COMPLETED' } else { 'FAILED' })
          exit_code = $exitCode
          stdout = $out
          stderr = $err
        } $DeviceToken
        Save-State $DeviceId 'ONLINE'
      }
    }

    $hb = Invoke-LpsApi '/api/v1/lps/device/heartbeat' @{
      device_id = $DeviceId
      active_sessions = $Children.Count
    } $DeviceToken
    if ($hb.output.revoked -or $hb.output.status -eq 'STOPPED' -or $hb.output.status -eq 'EXPIRED') {
      break
    }

    if ($Children.Count -lt $MaxSessions) {
      $poll = Invoke-LpsApi '/api/v1/lps/device/poll' @{ device_id = $DeviceId } $DeviceToken
      $task = $poll.output
      if ($task -and $task.task_id) {
        $stdoutFile = Join-Path $HomeDir "$($task.task_id).out.log"
        $stderrFile = Join-Path $HomeDir "$($task.task_id).err.log"
        $safeCmdId = ($task.command_id -replace '[^a-zA-Z0-9_-]', '')
        $safeDir = if ($task.working_directory) { ($task.working_directory -replace "'", "''") } else { $null }
        $envScript = if ($safeDir) {
          "Set-Location -LiteralPath '$safeDir'; Write-Output 'LPS_TASK:$safeCmdId';"
        } else {
          "Write-Output 'LPS_TASK:$safeCmdId';"
        }
        $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($envScript))
        $proc = Start-Process -FilePath (Get-Process -Id $PID).Path -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand',$encoded) -RedirectStandardOutput $stdoutFile -RedirectStandardError $stderrFile -WindowStyle Hidden -PassThru
        $Children[$task.task_id] = @{ Process = $proc; Stdout = $stdoutFile; Stderr = $stderrFile }
        Save-State $DeviceId 'ONLINE'
      }
    }
    Start-Sleep -Seconds 2
  }
} finally {
  Stop-AllChildren
  Save-State $DeviceId 'EXPIRED'
}
