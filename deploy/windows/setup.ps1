# Installs the Montakun backend on this PC as one scheduled task. Run it again after changing a script.
#   powershell -ExecutionPolicy Bypass -File setup.ps1 [-Root D:\Deploy\montakun-backend]
# Without admin rights the task starts at sign-in. In an administrator window it starts with the
# PC, before anybody signs in. Touches nothing that belongs to another app.
param(
  [string]$Root = 'D:\Deploy\montakun-backend',
  [string]$NodeVersion = '24.24.0',
  [string]$TaskName = 'Montakun-Backend'
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
New-Item -ItemType Directory -Force $Root | Out-Null

# Only this Windows account, the system and administrators may read the folder: it holds .env.
$me = [Security.Principal.WindowsIdentity]::GetCurrent()
& icacls $Root /inheritance:r /grant:r "*$($me.User.Value):(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'icacls failed' }

Copy-Item -Force (Join-Path $PSScriptRoot 'montakun.ps1') $Root

$node = Join-Path $Root 'node'
if (-not (Test-Path (Join-Path $node 'node.exe'))) {
  $name = "node-v$NodeVersion-win-x64"
  $zip = Join-Path $Root "$name.zip"
  Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/v$NodeVersion/$name.zip" -OutFile $zip
  $sums = (Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/v$NodeVersion/SHASUMS256.txt").Content
  $want = ($sums -split "`n" | Where-Object { $_ -like "*  $name.zip" }).Split(' ')[0]
  if (-not $want -or (Get-FileHash $zip -Algorithm SHA256).Hash -ne $want) { throw 'The Node download is damaged' }
  Expand-Archive $zip $Root
  Rename-Item (Join-Path $Root $name) 'node'
  Remove-Item $zip
}

if (-not (Test-Path (Join-Path $Root '.env'))) {
  Write-Host "Missing: $Root\.env. Create it (README.md), then run this script again."
  exit 1
}

$admin = ([Security.Principal.WindowsPrincipal]$me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$run = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Root\montakun.ps1`""
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $run -WorkingDirectory $Root
if ($admin) {
  $start = New-ScheduledTaskTrigger -AtStartup
  $principal = New-ScheduledTaskPrincipal -UserId $me.Name -LogonType S4U -RunLevel Limited
} else {
  $start = New-ScheduledTaskTrigger -AtLogOn -User $me.Name
  $principal = New-ScheduledTaskPrincipal -UserId $me.Name -LogonType Interactive -RunLevel Limited
}
# Second trigger: if the script itself is ever killed, the task starts again within 5 minutes.
$again = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
Register-ScheduledTask -Force -TaskName $TaskName -Action $action -Trigger $start, $again -Principal $principal -Settings $settings | Out-Null
Start-ScheduledTask $TaskName
Write-Host "Task $TaskName is running (starts $(if ($admin) { 'with the PC' } else { 'at sign-in' })). Log: $Root\logs\supervisor.log"
