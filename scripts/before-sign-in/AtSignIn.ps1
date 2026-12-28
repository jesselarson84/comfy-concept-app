# AtSignIn.ps1 - you signed in: the copy of the app that ran before (it has no Google Drive) stops and the normal one
# starts. Run by the task "Comfy UI at sign-in". ComfyUI keeps running, so a picture being made is not lost.
param([int]$FromSession = 0, [switch]$NoStart)
$repo = Split-Path (Split-Path $PSScriptRoot)
$node = Join-Path $repo 'runtime\node.exe'
$old = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
    $_.SessionId -eq $FromSession -and $_.CommandLine -match 'server\\index\.js' -and ($_.ExecutablePath -ieq $node -or $_.CommandLine -like "*$node*") })
foreach ($p in $old) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
for ($i = 0; $old -and $i -lt 40 -and (Get-Process -Id $old.ProcessId -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 250 }
if ($old) { Start-Sleep -Seconds 1 } # its log file is free again
"stopped $($old.Count)"
# A second start next to a running copy stops by itself (server/index.js), so this is safe with the tray too.
if (-not $NoStart) { Start-Process -FilePath "$env:SystemRoot\System32\wscript.exe" -ArgumentList ('"' + (Join-Path $repo 'start-background.vbs') + '"') }
