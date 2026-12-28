# Install-BeforeSignIn.ps1 - the app and ComfyUI start with Windows, before anyone signs in (COMFY-630).
# Run it with start-with-windows.bat (Windows asks once for permission). Safe to run again. -Remove undoes it.
# The tasks run as you, without administrator rights and without a stored password (LogonType S4U).
param([string]$User = "$env:USERDOMAIN\$env:USERNAME", [switch]$Remove)
$ErrorActionPreference = 'Stop'
# These tasks can only be added with administrator rights: ask Windows once, for the same user.
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    $more = if ($Remove) { ' -Remove' } else { '' }
    try { Start-Process powershell.exe -Verb RunAs -ArgumentList "-NoProfile -NoExit -ExecutionPolicy Bypass -File `"$PSCommandPath`" -User `"$User`"$more" } catch { 'Nothing was changed: Windows was not given permission.' }
    return
}
$before = 'Comfy UI before sign-in'; $at = 'Comfy UI at sign-in'
if ($Remove) {
    foreach ($t in $before, $at) { if (Get-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName $t; Unregister-ScheduledTask -TaskName $t -Confirm:$false; "Removed: $t" } }
    return
}
function Action($file) { New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSScriptRoot\$file`"" }
$set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
# At start-up, and looked at every 5 minutes: "Fast startup" does not always count as a start.
$triggers = @((New-ScheduledTaskTrigger -AtStartup), (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)))
Register-ScheduledTask -TaskName $before -Action (Action 'BeforeSignIn.ps1') -Trigger $triggers -Settings $set -Force `
    -Principal (New-ScheduledTaskPrincipal -UserId $User -LogonType S4U -RunLevel Limited) | Out-Null
Register-ScheduledTask -TaskName $at -Action (Action 'AtSignIn.ps1') -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $User) -Settings $set -Force `
    -Principal (New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Limited) | Out-Null
Start-ScheduledTask -TaskName $before
Start-Sleep -Seconds 2
"Installed: $before ($((Get-ScheduledTask -TaskName $before).State)), $at"
if ((Get-Service Tailscale -ErrorAction SilentlyContinue).StartType -ne 'Automatic') { 'Note: the Tailscale service does not start with Windows. Turn that on in Services, or the phone cannot reach the PC before you sign in.' }
