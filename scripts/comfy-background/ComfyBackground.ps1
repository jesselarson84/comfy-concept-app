# ComfyBackground.ps1 - keeps ComfyUI running hidden in the background (port 8188).
# Started at logon by the "ComfyUI Background" scheduled task (see Install-ComfyBackground.ps1).
# Uses the same python, arguments, base path and models as ComfyUI Desktop does.
# Restarts ComfyUI if it crashes. If something else already holds port 8188 (for example
# ComfyUI Desktop), it waits and does not fight over the port.
param(
    [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'Comfy-Desktop\ComfyUI-Installs\ComfyUI'),
    [string]$SharedRoot  = (Join-Path $env:LOCALAPPDATA 'Comfy-Desktop\ComfyUI-Shared'),
    [string]$ModelPathsYaml = '',  # empty = the newest one Comfy Desktop wrote (its name changes with every install)
    [int]$Port = 8188,
    [string]$LogDir = (Join-Path $env:LOCALAPPDATA 'ComfyBackground')
)
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
$log = Join-Path $LogDir 'comfy.log'
if ((Test-Path $log) -and (Get-Item $log).Length -gt 5MB) { Move-Item $log "$log.old" -Force }
function Say($m) { "$((Get-Date).ToString('s')) $m" | Add-Content -Path (Join-Path $LogDir 'supervisor.log') }

$python = Join-Path $InstallRoot 'ComfyUI\.venv\Scripts\python.exe'
if (-not (Test-Path $python)) { Say "python not found: $python"; exit 2 }
$args = @('-s', 'ComfyUI\main.py', '--port', "$Port", '--enable-assets', '--enable-manager', '--disable-partner-nodes', '--fast',
          '--input-directory', (Join-Path $SharedRoot 'input'), '--output-directory', (Join-Path $SharedRoot 'output'))
if (-not $ModelPathsYaml) {
    $yamlDir = Join-Path $env:APPDATA 'Comfy Desktop\instance-model-paths'
    $newest = Get-ChildItem -LiteralPath $yamlDir -Filter '*.yaml' -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($newest) { $ModelPathsYaml = $newest.FullName }
}
if (-not $ModelPathsYaml -or -not (Test-Path -LiteralPath $ModelPathsYaml)) { Say "WARNING: no model paths file found ($(if ($ModelPathsYaml) { $ModelPathsYaml } else { $yamlDir })); ComfyUI starts without its extra model folders" }
else { $args += @('--extra-model-paths-config', $ModelPathsYaml) }
$argLine = ($args | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -join ' '

# Two of these can run: one from before you signed in (scripts\before-sign-in, session 0) and the normal one. ComfyUI takes
# up to a minute to open its port, so a copy that just started counts as busy; and once you are signed in, the early one
# leaves the next start to the normal one.
function JustStarted { [bool](Get-CimInstance Win32_Process -Filter "Name='python.exe'" | Where-Object { $_.CommandLine -match 'ComfyUI\\main\.py' -and $_.CommandLine -match "--port $Port\b" -and $_.CreationDate -gt (Get-Date).AddMinutes(-3) }) }
$early = (Get-Process -Id $PID).SessionId -eq 0
function PortBusy { [bool](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) }

Say "supervisor started (pid $PID)"
$ran = $false
while ($true) {
    if ($early -and $ran -and (Get-Process -Name explorer -ErrorAction SilentlyContinue)) { Say 'signed in: the normal supervisor goes on'; exit 0 }
    if ((PortBusy) -or (-not $ran -and (JustStarted))) { Start-Sleep -Seconds 15; continue }
    Say "starting ComfyUI"
    $env:PYTHONUTF8 = '1'
    $p = Start-Process -FilePath $python -ArgumentList $argLine -WorkingDirectory $InstallRoot -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput $log -RedirectStandardError "$log.err"
    $p.WaitForExit(); $ran = $true
    Say "ComfyUI exited with code $($p.ExitCode); restarting in 10 s"
    Start-Sleep -Seconds 10
}
