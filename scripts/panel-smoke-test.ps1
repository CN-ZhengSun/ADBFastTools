$ErrorActionPreference = 'Stop'
$root = (Resolve-Path '.').Path
$logDir = Join-Path $root '.tmp'
New-Item -ItemType Directory -Force $logDir | Out-Null
$outLog = Join-Path $logDir 'panel-dev.stdout.log'
$errLog = Join-Path $logDir 'panel-dev.stderr.log'
if (Test-Path $outLog) { Remove-Item $outLog -Force }
if (Test-Path $errLog) { Remove-Item $errLog -Force }

function Get-DescendantProcessIds([int]$RootProcessId) {
  $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId
  $children = @{}
  foreach ($p in $all) {
    if (-not $children.ContainsKey($p.ParentProcessId)) {
      $children[$p.ParentProcessId] = New-Object System.Collections.Generic.List[int]
    }
    $children[$p.ParentProcessId].Add([int]$p.ProcessId)
  }

  $result = New-Object System.Collections.Generic.List[int]
  $queue = New-Object System.Collections.Generic.Queue[int]
  $queue.Enqueue($RootProcessId)

  while ($queue.Count -gt 0) {
    $current = $queue.Dequeue()
    if ($children.ContainsKey($current)) {
      foreach ($c in $children[$current]) {
        $result.Add($c)
        $queue.Enqueue($c)
      }
    }
  }
  return $result
}

$proc = Start-Process -FilePath 'npm.cmd' -ArgumentList @('run', 'panel:dev') -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $outLog -RedirectStandardError $errLog -PassThru
$serverReady = $false
$electronReady = $false
$deadline = (Get-Date).AddSeconds(45)

while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 800

  if ($proc.HasExited) {
    break
  }

  try {
    $resp = Invoke-WebRequest -Uri 'http://127.0.0.1:3000/' -UseBasicParsing -TimeoutSec 2
    if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 500) {
      $serverReady = $true
    }
  } catch {}

  $electron = Get-Process -Name electron -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -ne $electron) { $electronReady = $true }

  if ($serverReady -and $electronReady) { break }
}

$desc = @()
if (-not $proc.HasExited) {
  $desc = Get-DescendantProcessIds -RootProcessId $proc.Id
}

foreach ($id in ($desc | Sort-Object -Descending)) {
  try { Stop-Process -Id $id -Force -ErrorAction Stop } catch {}
}
try { if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force -ErrorAction Stop } } catch {}

$stdout = if (Test-Path $outLog) { Get-Content -Raw $outLog } else { '' }
$stderr = if (Test-Path $errLog) { Get-Content -Raw $errLog } else { '' }

if ($serverReady -and $electronReady) {
  Write-Output 'PANEL_SMOKE_TEST=PASS'
  Write-Output ('SERVER_READY=' + $serverReady)
  Write-Output ('ELECTRON_READY=' + $electronReady)
  exit 0
}

Write-Output 'PANEL_SMOKE_TEST=FAIL'
Write-Output ('SERVER_READY=' + $serverReady)
Write-Output ('ELECTRON_READY=' + $electronReady)
Write-Output ('PROC_EXITED=' + $proc.HasExited)
if ($stdout) {
  Write-Output '--- STDOUT ---'
  Write-Output $stdout
}
if ($stderr) {
  Write-Output '--- STDERR ---'
  Write-Output $stderr
}
exit 1
