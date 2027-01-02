# Keeps the Montakun backend running on a Windows PC. One scheduled task runs this script (setup.ps1).
#   - starts the release named in current.txt and starts it again when it dies or stops answering,
#   - every 5 minutes looks for a newer release that CI has already put on Render, builds it in its
#     own folder, tries it on a spare port and only then switches; a bad release is skipped,
#   - every 10 minutes writes the response time of this PC and of Render to logs\compare.csv.
# It only ever stops the processes it started itself. Works in Windows PowerShell 5.1.
param(
  [string]$Root = (Split-Path -Parent $MyInvocation.MyCommand.Path),
  [int]$Port = 4100,
  [int]$TryPort = 4101,
  [string]$Repo = 'Montakun/backend',
  [string]$RenderUrl = 'https://montakun-backend.onrender.com',
  [int]$TickSeconds = 15,
  [switch]$Once # start, check and leave the server running: for a first test by hand
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$EnvFile = Join-Path $Root '.env'
$Releases = Join-Path $Root 'releases'
$Logs = Join-Path $Root 'logs'
$CurrentFile = Join-Path $Root 'current.txt'
$PidFile = Join-Path $Root 'server.pid'
$BadFile = Join-Path $Root 'bad-releases.txt'
New-Item -ItemType Directory -Force $Releases, $Logs | Out-Null
# Its own Node (setup.ps1), so that switching versions for another app on this PC changes nothing here.
$NodeDir = Join-Path $Root 'node'
if (Test-Path $NodeDir) { $env:PATH = $NodeDir + [IO.Path]::PathSeparator + $env:PATH }

function Log([string]$text) {
  $file = Join-Path $Logs 'supervisor.log'
  if ((Test-Path $file) -and (Get-Item $file).Length -gt 5MB) { Move-Item -Force $file "$file.old" }
  $line = '{0:yyyy-MM-dd HH:mm:ss} {1}' -f (Get-Date), $text
  Add-Content -Path $file -Value $line -Encoding UTF8
  Write-Host $line
}

function Get-Current { if (Test-Path $CurrentFile) { (Get-Content $CurrentFile -TotalCount 1).Trim() } }

function Get-Setting([string]$name) {
  $line = Get-Content $EnvFile | Where-Object { $_ -like "$name=*" } | Select-Object -Last 1
  if ($line) { $line.Substring($name.Length + 1).Trim().Trim('"') }
}

function Test-Health([int]$onPort, [switch]$Deep) {
  $q = ''
  if ($Deep) { $q = '?deep=1' }
  try {
    $r = Invoke-RestMethod -Uri "http://127.0.0.1:$onPort/api/health$q" -TimeoutSec 10
    return [bool]($r.ok -and $r.db -eq 'postgres' -and $r.auth -eq 'supabase')
  } catch { return $false }
}

function Start-Backend([string]$tag, [int]$onPort) {
  $dir = Join-Path $Releases $tag
  $name = "server-$onPort"
  foreach ($kind in 'out', 'err') {
    $f = Join-Path $Logs "$name.$kind.log"
    if (Test-Path $f) { Move-Item -Force $f "$f.old" }
  }
  # Set here, not in .env: these belong to this PC. Render alone changes the database (DB_MIGRATE).
  $env:NODE_ENV = 'production'; $env:AUTH_MODE = 'supabase'; $env:HOST = '127.0.0.1'; $env:PORT = "$onPort"
  $env:DB_MIGRATE = '0'; $env:SEED = '0'; $env:TRUST_PROXY = '0'; $env:MONTAKUN_PC = '1'
  $p = @{
    FilePath = 'node'; WorkingDirectory = $dir; PassThru = $true
    ArgumentList = @('--max-old-space-size=512', "`"--env-file=$EnvFile`"", 'dist/server.js')
    RedirectStandardOutput = (Join-Path $Logs "$name.out.log")
    RedirectStandardError = (Join-Path $Logs "$name.err.log")
  }
  if ($env:OS -eq 'Windows_NT') { $p.WindowStyle = 'Hidden' }
  $proc = Start-Process @p
  $null = $proc.Handle # keeps the exit code readable
  if ($onPort -eq $Port) { Set-Content $PidFile "$($proc.Id) $($proc.StartTime.ToFileTimeUtc())" }
  return $proc
}

function Stop-Backend($proc) {
  if ($proc -and -not $proc.HasExited) { $proc.Kill(); $null = $proc.WaitForExit(10000) }
}

# A script that was killed leaves its server behind, holding the port. Id and start time together
# make sure it is that server and not another process that got the same id later.
function Stop-Leftover {
  if (-not (Test-Path $PidFile)) { return }
  $id, $started = (Get-Content $PidFile -TotalCount 1).Split(' ')
  $left = Get-Process -Id $id -ErrorAction SilentlyContinue
  if ($left -and [Math]::Abs($left.StartTime.ToFileTimeUtc() - [long]$started) -lt 20000000) { # 2 s
    Log "stopping the server left by the last run ($id)"
    Stop-Backend $left
  }
}

function Wait-Healthy($proc, [int]$onPort, [int]$seconds = 90) {
  $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end -and -not $proc.HasExited) {
    if (Test-Health $onPort -Deep) { return $true }
    Start-Sleep -Seconds 2
  }
  return $false
}

# The newest v* tag whose whole CI run passed, which includes the deploy to Render.
function Get-LatestRelease {
  $url = "https://api.github.com/repos/$Repo/actions/workflows/ci.yml/runs?event=push&status=success&per_page=50"
  $runs = (Invoke-RestMethod -Uri $url -TimeoutSec 30 -Headers @{ 'User-Agent' = 'montakun-pc' }).workflow_runs
  $runs | Where-Object { $_.head_branch -match '^v\d+\.\d+\.\d+$' } |
    Sort-Object { [version]$_.head_branch.Substring(1) } | Select-Object -Last 1 |
    ForEach-Object { [pscustomobject]@{ Tag = $_.head_branch; Sha = $_.head_sha } }
}

# git and pnpm write progress to stderr, which 'Stop' would turn into an error in PowerShell 5.1.
function Invoke-Tool([string]$exe, [string[]]$arguments) {
  $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { & $exe @arguments 2>&1 | ForEach-Object { "$_" } | Add-Content (Join-Path $Logs 'build.log') -Encoding UTF8 }
  finally { $ErrorActionPreference = $old }
  if ($LASTEXITCODE -ne 0) { throw "$exe $($arguments[0]) failed with code $LASTEXITCODE, see logs\build.log" }
}

function Install-Release($release) {
  $dir = Join-Path $Releases $release.Tag
  if (Test-Path (Join-Path $dir '.ready')) { return }
  if (Test-Path $dir) { Remove-Item -Recurse -Force $dir }
  # The build must not see the secrets or the production settings of this process.
  $env:NODE_ENV = ''; $env:HUSKY = '0'
  Invoke-Tool 'git' @('clone', '--quiet', '--depth', '1', '--branch', $release.Tag, "https://github.com/$Repo.git", $dir)
  $sha = (& git -C $dir rev-parse HEAD).Trim()
  if ($sha -ne $release.Sha) { throw "$($release.Tag) is $sha, but CI checked $($release.Sha)" }
  Invoke-Tool 'pnpm' @('--dir', $dir, 'install', '--frozen-lockfile', '--ignore-scripts')
  # Releases up to v0.1.25 build with `mv`, which Windows only has in Git's own tools.
  $oldPath = $env:PATH
  $gitTools = "$env:ProgramFiles\Git\usr\bin"
  if ($env:OS -eq 'Windows_NT' -and (Test-Path $gitTools)) { $env:PATH += ";$gitTools" }
  try { Invoke-Tool 'pnpm' @('--dir', $dir, 'build') } finally { $env:PATH = $oldPath }
  New-Item -ItemType File (Join-Path $dir '.ready') | Out-Null
}

# Returns the running process: the new one after an update, else the one passed in.
function Update-Backend($proc) {
  $release = Get-LatestRelease
  $current = Get-Current
  if (-not $release -or $release.Tag -eq $current) { return $proc }
  if ($current -and [version]$release.Tag.Substring(1) -lt [version]$current.Substring(1)) { return $proc }
  if ((Test-Path $BadFile) -and (Get-Content $BadFile) -contains $release.Tag) { return $proc }
  Log "new release $($release.Tag) (now: $current)"
  Install-Release $release
  $trial = Start-Backend $release.Tag $TryPort
  $ok = Wait-Healthy $trial $TryPort
  Stop-Backend $trial
  if ($ok) {
    Stop-Backend $proc
    $proc = Start-Backend $release.Tag $Port
    if (Wait-Healthy $proc $Port) {
      Set-Content $CurrentFile $release.Tag
      Log "$($release.Tag) is running"
      # Keep this release and the one before it.
      Get-ChildItem $Releases -Directory | Where-Object { $_.Name -notin @($release.Tag, $current) } |
        Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
      return $proc
    }
    Stop-Backend $proc
    if ($current) { $proc = Start-Backend $current $Port } else { $proc = $null }
  }
  Add-Content $BadFile $release.Tag
  Log "$($release.Tag) does not work here; staying on $current. Delete bad-releases.txt to try again."
  return $proc
}

function Measure-Feed([string]$base, [string]$secret) {
  $watch = [Diagnostics.Stopwatch]::StartNew()
  try {
    $null = Invoke-WebRequest -UseBasicParsing -Uri "$base/api/prompts" -TimeoutSec 20 -Headers @{ 'x-montakun-edge' = $secret }
    return $watch.ElapsedMilliseconds
  } catch { return 'error' }
}

function Write-Comparison {
  $secret = Get-Setting 'EDGE_SECRET'
  $file = Join-Path $Logs 'compare.csv'
  if (-not (Test-Path $file)) { Set-Content $file 'time,pc_ms,render_ms' }
  Add-Content $file ('{0:s},{1},{2}' -f (Get-Date), (Measure-Feed "http://127.0.0.1:$Port" $secret), (Measure-Feed $RenderUrl $secret))
}

if (-not (Test-Path $EnvFile)) { throw "$EnvFile is missing, see README.md" }
Stop-Leftover
$proc = $null; $misses = 0
$nextUpdate = Get-Date; $nextCompare = (Get-Date).AddMinutes(2)
if (Get-Current) { $proc = Start-Backend (Get-Current) $Port; $null = Wait-Healthy $proc $Port }
try {
  while ($true) {
    try {
      if ((Get-Date) -ge $nextUpdate) { $nextUpdate = (Get-Date).AddMinutes(5); $proc = Update-Backend $proc }
      $tag = Get-Current
      if ($tag) {
        if (Test-Health $Port) { $misses = 0 } else { $misses++ }
        if (-not $proc -or $proc.HasExited -or $misses -ge 4) {
          Log "the backend is not answering, starting $tag again"
          Stop-Backend $proc
          $proc = Start-Backend $tag $Port
          $misses = 0
          $null = Wait-Healthy $proc $Port
        }
      }
      if ((Get-Date) -ge $nextCompare) { $nextCompare = (Get-Date).AddMinutes(10); Write-Comparison }
    } catch { Log "error: $($_.Exception.Message)" }
    if ($Once) { break }
    Start-Sleep -Seconds $TickSeconds
  }
} finally { if (-not $Once) { Stop-Backend $proc } }
