param(
  [Parameter(Mandatory=$true)][string]$Origin,
  [Parameter(Mandatory=$true)][ValidateRange(1,1440)][int]$DurationMinutes,
  [Parameter(Mandatory=$true)][ValidateRange(1024,65535)][int]$PreferredPort,
  [Parameter(Mandatory=$true)][string]$PairingId,
  [Parameter(Mandatory=$true)][string]$BootstrapToken,
  [int]$MaxSessions = 8
)

$ErrorActionPreference = 'Stop'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}

$HomeDir = Join-Path $env:LOCALAPPDATA 'ClusterNewO2'
if (-not (Test-Path -LiteralPath $HomeDir)) { New-Item -ItemType Directory -Path $HomeDir -Force | Out-Null }
$StatePath = Join-Path $HomeDir 'lps-state.json'
$ReadyPath = Join-Path $HomeDir "pair-ready-$PairingId.json"
$BlockedPorts = @(1719,1720,1723,2049,3659,4045,5060,5061,6000,6566,6665,6666,6667,6668,6669,6697,10080)
$MaxOutputBytes = 262144
$ReceiptLimit = 32
$OutboxPath = Join-Path $HomeDir 'lps-receipts'
$PendingReceipts = @{}
$MaxSessions = [Math]::Max(1, [Math]::Min(8, $MaxSessions))
if (-not (Test-Path -LiteralPath $OutboxPath)) { New-Item -ItemType Directory -Path $OutboxPath -Force | Out-Null }
Get-ChildItem -LiteralPath $OutboxPath -Filter '*.receipt' -File |
  Where-Object { $_.LastWriteTimeUtc -lt [DateTime]::UtcNow.AddHours(-24) } |
  Remove-Item -Force -ErrorAction SilentlyContinue

function Write-Utf8NoBom($Path, $Text) {
  $utf8 = New-Object Text.UTF8Encoding($false)
  [IO.File]::WriteAllText($Path, $Text, $utf8)
}

function Select-FreePort([int]$StartPort) {
  for ($offset = 0; $offset -lt 64; $offset++) {
    $candidate = $StartPort + $offset
    if ($candidate -gt 65535) { $candidate = 1024 + ($candidate - 65536) }
    if ($BlockedPorts -contains $candidate) { continue }
    $listener = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, $candidate)
    try {
      $listener.Server.ExclusiveAddressUse = $true
      $listener.Start()
      return $candidate
    } catch {
      continue
    } finally {
      try { $listener.Stop() } catch {}
    }
  }
  throw 'LPS_NO_FREE_PORT'
}

function New-RandomToken([string]$Prefix, [int]$ByteCount = 24) {
  $bytes = New-Object byte[] $ByteCount
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  return $Prefix + ([BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
}

function Get-Sha256Hex([string]$Text) {
  $bytes = [Text.Encoding]::UTF8.GetBytes($Text)
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    return ([BitConverter]::ToString($sha.ComputeHash($bytes)) -replace '-', '').ToLowerInvariant()
  } finally {
    $sha.Dispose()
  }
}

function Format-WindowsArg([string]$Arg) {
  if ($Arg -eq '') { return '""' }
  if ($Arg -notmatch '[\s"]') { return $Arg }
  $sb = New-Object Text.StringBuilder
  [void]$sb.Append('"')
  $bs = 0
  foreach ($ch in $Arg.ToCharArray()) {
    if ($ch -eq '\') {
      $bs++
    } elseif ($ch -eq '"') {
      [void]$sb.Append(('\' * ($bs * 2 + 1)))
      [void]$sb.Append('"')
      $bs = 0
    } else {
      if ($bs -gt 0) { [void]$sb.Append(('\' * $bs)); $bs = 0 }
      [void]$sb.Append($ch)
    }
  }
  if ($bs -gt 0) { [void]$sb.Append(('\' * ($bs * 2))) }
  [void]$sb.Append('"')
  return $sb.ToString()
}

function Resolve-SafeExecutable([string]$Exe) {
  if ([string]::IsNullOrWhiteSpace($Exe)) { throw 'LPS_INVALID_EXECUTABLE' }
  if ($Exe -match '[;&|`$<>"\r\n\0]') { throw 'LPS_INVALID_EXECUTABLE' }
  if ($Exe -match '(^|[\\/])\.\.([\\/]|$)') { throw 'LPS_INVALID_EXECUTABLE' }
  if ($Exe.Contains('\') -or $Exe.Contains('/')) {
    if (-not (Test-Path -LiteralPath $Exe -PathType Leaf)) { throw 'LPS_EXECUTABLE_NOT_FOUND' }
    return (Resolve-Path -LiteralPath $Exe).Path
  }
  $cmd = Get-Command -Name $Exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd) { return $cmd.Source }
  $alias = Get-Command -Name $Exe -CommandType Alias -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($alias) { throw 'LPS_ALIAS_REQUIRES_POWERSHELL' }
  $psCmd = Get-Command -Name $Exe -CommandType Cmdlet,Function -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($psCmd) { throw 'LPS_CMDLET_REQUIRES_POWERSHELL' }
  throw 'LPS_EXECUTABLE_NOT_FOUND'
}

function Stop-ProcessTree($Proc) {
  if (-not $Proc) { return }
  try {
    if ($Proc.HasExited) { return }
    $taskkill = Get-Command -Name 'taskkill.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($taskkill) {
      & $taskkill.Source /PID $Proc.Id /T /F 2>$null | Out-Null
    }
  } catch {}
  try {
    if (-not $Proc.HasExited) { $Proc.Kill() }
  } catch {}
}

function Stop-AllChildren {
  foreach ($key in @($Children.Keys)) {
    $entry = $Children[$key]
    Stop-ProcessTree $entry.Process
    try { $entry.Process.Dispose() } catch {}
    $Children.Remove($key)
  }
}

function Invoke-LpsApi([string]$Route, $Body, [string]$DeviceToken) {
  $headers = @{}
  if ($DeviceToken) { $headers['Authorization'] = "Bearer $DeviceToken" }
  $json = $Body | ConvertTo-Json -Depth 8 -Compress
  $bytes = [Text.Encoding]::UTF8.GetBytes($json)
  return Invoke-RestMethod -Method Post -Uri "$Origin$Route" -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $bytes -TimeoutSec 20
}

function Save-State($DeviceId, $Status) {
  # Never persist bootstrap, bind, or device tokens to disk state.
  $doc = @{
    device_id = $DeviceId
    status = $Status
    local_port = $LocalPort
    started_at = $StartedAt.ToString('o')
    expires_at = $ExpiresAt.ToString('o')
    pending_receipts = $PendingReceipts.Count
    child_pids = @($Children.Values | ForEach-Object { $_.Process.Id })
  }
  Write-Utf8NoBom $StatePath ($doc | ConvertTo-Json -Depth 4)
}

# Drain both output pipes concurrently while retaining only a bounded prefix.
# Byte totals include discarded bytes; decoding drops a partial final UTF-8 rune.
function Initialize-Capture {
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Threading.Tasks;

public sealed class ClusterLpsCapture {
  public string Text { get; set; }
  public bool Truncated { get; set; }

  public static async Task<ClusterLpsCapture> Drain(Stream source, int limit) {
    byte[] buffer = new byte[8192];
    byte[] prefix = new byte[limit];
    int count = 0;
    bool truncated = false;
    try {
      int length;
      while ((length = await source.ReadAsync(buffer, 0, buffer.Length).ConfigureAwait(false)) != 0) {
        int keep = Math.Min(length, limit - count);
        Array.Copy(buffer, 0, prefix, count, keep);
        count += keep;
        truncated |= keep < length;
      }
    } catch (IOException) {
      truncated = true;
    } catch (ObjectDisposedException) {
      truncated = true;
    }
    Decoder decoder = Encoding.UTF8.GetDecoder();
    char[] chars = new char[Encoding.UTF8.GetMaxCharCount(count)];
    int used = decoder.GetChars(prefix, 0, count, chars, 0, !truncated);
    return new ClusterLpsCapture { Text = new string(chars, 0, used), Truncated = truncated };
  }

  public static string Prefix(string text, int limit) {
    byte[] bytes = Encoding.UTF8.GetBytes(text);
    if (bytes.Length <= limit) return text;
    Decoder decoder = Encoding.UTF8.GetDecoder();
    char[] chars = new char[Encoding.UTF8.GetMaxCharCount(limit)];
    int used = decoder.GetChars(bytes, 0, limit, chars, 0, false);
    return new string(chars, 0, used);
  }
}
'@
}

function Read-TaskCapture($ReadTask) {
  try {
    if (-not $ReadTask.IsCompleted) { $null = $ReadTask.Wait(1000) }
    if ($ReadTask.Status -eq 'RanToCompletion') { return $ReadTask.Result }
  } catch {}
  return @{ Text = ''; Truncated = $true }
}

function Save-TerminalReceipt([string]$TaskId, $Receipt) {
  # Keep the request under the Worker body limit even for output with lots of JSON escapes.
  $limit = $MaxOutputBytes
  $json = $Receipt | ConvertTo-Json -Depth 8 -Compress
  while ([Text.Encoding]::UTF8.GetByteCount($json) -gt 900000 -and $limit -gt 0) {
    $limit = [int][Math]::Floor($limit / 2)
    $Receipt.stdout = [ClusterLpsCapture]::Prefix([string]$Receipt.stdout, $limit)
    $Receipt.stderr = [ClusterLpsCapture]::Prefix([string]$Receipt.stderr, $limit)
    $Receipt.output_truncated = $true
    $json = $Receipt | ConvertTo-Json -Depth 8 -Compress
  }
  $PendingReceipts[$TaskId] = @{ Body = $Receipt; Path = $null; Attempts = 0; Next = [DateTimeOffset]::UtcNow }
  try {
    $path = Join-Path $OutboxPath "$DeviceId-$TaskId.receipt"
    # ConvertFrom-SecureString without a key uses Windows DPAPI for this user.
    $protected = ConvertTo-SecureString $json -AsPlainText -Force | ConvertFrom-SecureString
    Write-Utf8NoBom "$path.tmp" $protected
    Move-Item -LiteralPath "$path.tmp" -Destination $path -Force
    $PendingReceipts[$TaskId].Path = $path
  } catch {
    Write-Warning 'LPS_RECEIPT_PERSIST_FAILED'
  }
}

function Send-PendingReceipts {
  $sent = 0
  foreach ($key in @($PendingReceipts.Keys)) {
    $item = $PendingReceipts[$key]
    if ($sent -ge 2 -or [DateTimeOffset]::UtcNow -lt $item.Next) { continue }
    $sent++
    try {
      $reply = Invoke-LpsApi '/api/v1/lps/device/event' $item.Body $DeviceToken
      if ($reply.status -ne 'OK') { throw 'LPS_RECEIPT_NOT_ACKNOWLEDGED' }
      if ($item.Path) { Remove-Item -LiteralPath $item.Path -Force -ErrorAction SilentlyContinue }
      $PendingReceipts.Remove($key)
    } catch {
      $item.Attempts++
      $item.Next = [DateTimeOffset]::UtcNow.AddSeconds([Math]::Min(30, [Math]::Pow(2, [Math]::Min(5, $item.Attempts))))
      if ($item.Attempts -eq 1) { Write-Warning 'LPS_RECEIPT_PENDING_ACK' }
    }
  }
}

$StartedAt = [DateTimeOffset]::UtcNow
$ExpiresAt = $StartedAt.AddMinutes($DurationMinutes)
$Children = @{}
$DeviceId = $null
$DeviceToken = $null
$LocalPort = $PreferredPort
$ReadyDeleteAt = [DateTimeOffset]::UtcNow.AddSeconds(30)

try {
  Initialize-Capture
  $LocalPort = Select-FreePort $PreferredPort
  $BindToken = New-RandomToken 'lps_bind_' 24
  $BindTokenDigest = Get-Sha256Hex $BindToken

  # Outbound HTTPS registration only; Worker never calls localhost.
  $reg = Invoke-LpsApi '/api/v1/lps/device/register' @{
    pairing_id = $PairingId
    bootstrap_token = $BootstrapToken
    bind_token_digest = $BindTokenDigest
    name = $env:COMPUTERNAME
    local_port = $LocalPort
    duration_minutes = $DurationMinutes
    max_sessions = $MaxSessions
    protocol_version = '1.0'
    capabilities = @('powershell')
  } $null

  if ($reg.status -ne 'OK') { throw 'LPS_REGISTER_FAILED' }
  $DeviceId = [string]$reg.output.device_id
  $DeviceToken = [string]$reg.output.device_token

  # Transient single-use handoff for CMD window display; removed immediately by CMD or after 30s.
  $handoff = @{
    status = 'PENDING_BIND'
    local_port = $LocalPort
    bind_token = $BindToken
    bind_expires_at = [string]$reg.output.bind_expires_at
    expires_at = [string]$reg.output.expires_at
  }
  Write-Utf8NoBom $ReadyPath ($handoff | ConvertTo-Json -Depth 4 -Compress)
  $BindToken = $null
  $BootstrapToken = $null
  Save-State $DeviceId 'PENDING_BIND'

  $currentStatus = 'PENDING_BIND'
  $idleDelayMs = 1000
  while ([DateTimeOffset]::UtcNow -lt $ExpiresAt) {
    $didWork = $false
    if ((Test-Path -LiteralPath $ReadyPath) -and ([DateTimeOffset]::UtcNow -ge $ReadyDeleteAt)) {
      Remove-Item -LiteralPath $ReadyPath -Force -ErrorAction SilentlyContinue
    }

    # Reap completed or timed-out child processes
    foreach ($taskId in @($Children.Keys)) {
      $entry = $Children[$taskId]
      $timedOut = [DateTimeOffset]::UtcNow -ge $entry.Deadline
      if ($entry.Process.HasExited -or $timedOut) {
        $didWork = $true
        if ($timedOut -and -not $entry.Process.HasExited) {
          Stop-ProcessTree $entry.Process
        }
        $out = Read-TaskCapture $entry.StdoutTask
        $err = Read-TaskCapture $entry.StderrTask
        $exitCode = if ($timedOut) { -1 } else { $entry.Process.ExitCode }
        $durationMs = [int][Math]::Round($entry.Stopwatch.Elapsed.TotalMilliseconds)
        $finalState = if ($timedOut -or $exitCode -ne 0) { 'FAILED' } else { 'COMPLETED' }
        $errCode = if ($timedOut) { 'LPS_TASK_TIMEOUT' } elseif ($exitCode -ne 0) { 'LPS_NONZERO_EXIT' } else { $null }
        Save-TerminalReceipt $taskId @{
          task_id = $taskId
          session_id = $entry.SessionId
          terminal_event_id = "term_${taskId}_$($entry.SessionId)"
          started_at = $entry.StartedAtIso
          status = $finalState
          exit_code = $exitCode
          duration_ms = $durationMs
          error_code = $errCode
          stdout = $out.Text
          stderr = $err.Text
          output_truncated = $out.Truncated -or $err.Truncated
        }
        try { $entry.Process.Dispose() } catch {}
        $Children.Remove($taskId)
        Save-State $DeviceId $currentStatus
      }
    }

    $activeTaskIds = @($Children.Keys)
    $wantTask = ($currentStatus -in @('PENDING_BIND','ONLINE') -and $Children.Count -lt $MaxSessions -and
      $Children.Count + $PendingReceipts.Count -lt $ReceiptLimit)
    try {
      $hb = Invoke-LpsApi '/api/v1/lps/device/heartbeat' @{
        active_sessions = $Children.Count
        active_task_ids = $activeTaskIds
        include_task = $wantTask
      } $DeviceToken
      if ($hb.status -ne 'OK' -or -not $hb.output.status) { throw 'LPS_HEARTBEAT_INVALID' }
    } catch {
      $httpStatus = $null
      try { $httpStatus = [int]$_.Exception.Response.StatusCode } catch {}
      if ($httpStatus -in @(401,403,410)) { break }
      Save-State $DeviceId 'OFFLINE'
      $idleDelayMs = [Math]::Min(15000, $idleDelayMs * 2)
      Start-Sleep -Milliseconds $idleDelayMs
      continue
    }

    $currentStatus = [string]$hb.output.status
    if ($hb.output.cancelled_task_ids) {
      foreach ($cid in @($hb.output.cancelled_task_ids)) {
        if ($Children.ContainsKey([string]$cid)) {
          $didWork = $true
          $entry = $Children[[string]$cid]
          Stop-ProcessTree $entry.Process
          try { $entry.Process.Dispose() } catch {}
          $Children.Remove([string]$cid)
        }
      }
    }
    Save-State $DeviceId $currentStatus
    if ($hb.output.revoked -or $currentStatus -in @('STOPPED','EXPIRED','UNBOUND')) {
      break
    }

    Send-PendingReceipts

    # Poll and execute real structured ROOT commands ONLY after manual bind confirmation (ONLINE).
    if ($wantTask -and $currentStatus -eq 'ONLINE' -and $Children.Count -lt $MaxSessions) {
      $task = $null
      if ($null -ne $hb.output.PSObject.Properties['task']) {
        $task = $hb.output.task
      } else {
        try {
          $poll = Invoke-LpsApi '/api/v1/lps/device/poll' @{} $DeviceToken
          $task = $poll.output
        } catch { Write-Warning 'LPS_POLL_UNAVAILABLE' }
      }
      if ($task -and $task.task_id) {
        $didWork = $true
        $sessionId = 'lps_sess_' + ([Guid]::NewGuid().ToString('N'))
        $taskStartedIso = [DateTimeOffset]::UtcNow.ToString('o')
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $proc = $null
        $spawned = $false
        try {
          $exePath = Resolve-SafeExecutable ([string]$task.executable)
          $psi = New-Object Diagnostics.ProcessStartInfo
          $psi.FileName = $exePath
          $psi.UseShellExecute = $false
          $psi.CreateNoWindow = $true
          $psi.RedirectStandardOutput = $true
          $psi.RedirectStandardError = $true
          $psi.StandardOutputEncoding = New-Object Text.UTF8Encoding($false)
          $psi.StandardErrorEncoding = New-Object Text.UTF8Encoding($false)
          $argItems = @()
          if ($task.argv) { $argItems = @($task.argv | ForEach-Object { [string]$_ }) }
          if ($psi.PSObject.Properties['ArgumentList']) {
            foreach ($a in $argItems) { [void]$psi.ArgumentList.Add($a) }
          } else {
            $psi.Arguments = (($argItems | ForEach-Object { Format-WindowsArg $_ }) -join ' ')
          }
          if ($task.working_directory) {
            if (-not (Test-Path -LiteralPath ([string]$task.working_directory) -PathType Container)) {
              throw 'LPS_INVALID_PATH'
            }
            $psi.WorkingDirectory = (Resolve-Path -LiteralPath ([string]$task.working_directory)).Path
          }
          $proc = New-Object Diagnostics.Process
          $proc.StartInfo = $psi
          if (-not $proc.Start()) { throw 'LPS_SPAWN_FAILED' }
          $spawned = $true
          $stdoutTask = [ClusterLpsCapture]::Drain($proc.StandardOutput.BaseStream, $MaxOutputBytes)
          $stderrTask = [ClusterLpsCapture]::Drain($proc.StandardError.BaseStream, $MaxOutputBytes)
          $timeoutSec = if ($task.timeout_sec -and [int]$task.timeout_sec -ge 1) { [int]$task.timeout_sec } else { 300 }
          $Children[[string]$task.task_id] = @{
            Process = $proc
            StdoutTask = $stdoutTask
            StderrTask = $stderrTask
            Stopwatch = $sw
            SessionId = $sessionId
            StartedAtIso = $taskStartedIso
            Deadline = [DateTimeOffset]::UtcNow.AddSeconds($timeoutSec)
          }
          # An unavailable RUNNING acknowledgement must not interrupt or
          # misclassify a process that has already started and is tracked.
          try {
            $null = Invoke-LpsApi '/api/v1/lps/device/event' @{
              task_id = [string]$task.task_id
              session_id = $sessionId
              started_at = $taskStartedIso
              status = 'RUNNING'
            } $DeviceToken
          } catch { Write-Warning 'LPS_RUNNING_ACK_UNAVAILABLE' }
          try { Save-State $DeviceId $currentStatus } catch { Write-Warning 'LPS_STATE_PERSIST_FAILED' }
        } catch {
          $errCode = if ($_.Exception.Message -match '^LPS_[A-Z0-9_]+$') { $_.Exception.Message } else { 'LPS_SPAWN_FAILED' }
          if ($proc) {
            if ($spawned) { Stop-ProcessTree $proc }
            try { $proc.Dispose() } catch {}
          }
          # If the process began before capture/tracking failed, its side
          # effects cannot be assumed absent. Record an unknown outcome.
          $finalState = if ($spawned) { 'UNKNOWN_OUTCOME' } else { 'FAILED' }
          Save-TerminalReceipt ([string]$task.task_id) @{
            task_id = [string]$task.task_id
            session_id = $sessionId
            terminal_event_id = "term_$($task.task_id)_$sessionId"
            started_at = $taskStartedIso
            status = $finalState
            exit_code = -1
            duration_ms = [int][Math]::Round($sw.Elapsed.TotalMilliseconds)
            error_code = $errCode
            stdout = ''
            stderr = $errCode
          }
        }
      }
    }
    if ($didWork -or $Children.Count -gt 0) {
      $idleDelayMs = 1000
    } else {
      $idleDelayMs = [Math]::Min(15000, $idleDelayMs * 2)
    }
    Start-Sleep -Milliseconds $idleDelayMs
  }
} catch {
  try {
    if (-not $DeviceId) {
      $startupCode = if ($_.Exception.Message -match '^LPS_[A-Z0-9_]+$') { $_.Exception.Message } else { 'LPS_RUNTIME_INITIALIZATION_FAILED' }
      Write-Utf8NoBom $ReadyPath (@{ error = $startupCode } | ConvertTo-Json -Depth 2 -Compress)
    }
  } catch {}
  exit 10
} finally {
  Stop-AllChildren
  if ($DeviceId -and (Test-Path -LiteralPath $ReadyPath)) {
    Remove-Item -LiteralPath $ReadyPath -Force -ErrorAction SilentlyContinue
  }
  if ($DeviceId) {
    try { Save-State $DeviceId 'EXPIRED' } catch {}
  }
}
