# Install-ComfyBackground.ps1 - one-time setup (safe to run again).
#  1. registers the "ComfyUI Background" task: starts hidden at logon, restarts if it stops
#  2. turns off Auto start in ComfyUI Desktop so the two never fight over port 8188
#  3. adds a "Use ComfyUI Desktop" Start menu shortcut
$ErrorActionPreference = 'Stop'
$dir = $PSScriptRoot; $task = 'ComfyUI Background'
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\wscript.exe" -Argument "`"$dir\ComfyBackground.vbs`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
$prin = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Settings $set -Principal $prin -Force | Out-Null

$sf = Join-Path $env:APPDATA 'Comfy Desktop\settings.json'
if (Test-Path $sf) {
    $j = Get-Content $sf -Raw | ConvertFrom-Json
    if ($j.PSObject.Properties['autoLaunchOnStartup']) { $j.PSObject.Properties.Remove('autoLaunchOnStartup'); $j | ConvertTo-Json -Depth 20 | Set-Content $sf -Encoding utf8; 'Desktop Auto start turned off' }
}

$lnk = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Use ComfyUI Desktop.lnk'
$w = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
$w.TargetPath = "$env:SystemRoot\System32\wscript.exe"; $w.Arguments = "`"$dir\Comfy-Control.vbs`" UseDesktop"
$w.IconLocation = "$env:LOCALAPPDATA\Programs\Comfy Desktop\Comfy Desktop.exe,0"; $w.Description = 'Stop background ComfyUI, open ComfyUI Desktop; background copy returns when Desktop closes'
$w.Save()
"Installed task '$task' and shortcut '$lnk'"
