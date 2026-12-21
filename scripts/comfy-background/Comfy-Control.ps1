# Comfy-Control.ps1 - one place to start, stop, restart and check the background ComfyUI.
#   Start | Stop | Restart | Status | UseDesktop
# UseDesktop: stops the background copy, opens ComfyUI Desktop, and when Desktop closes the
# background copy comes back.
param([Parameter(Mandatory)][ValidateSet('Start','Stop','Restart','Status','UseDesktop')][string]$Action,
      [string]$TaskName = 'ComfyUI Background', [int]$Port = 8188)
$ErrorActionPreference = 'Continue'

function Kill-Comfy {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    # the supervisor and the ComfyUI python it started (never anything else)
    Get-CimInstance Win32_Process | Where-Object {
        ($_.Name -match '^(powershell|wscript)\.exe$' -and $_.CommandLine -match 'ComfyBackground\.(ps1|vbs)') -or
        ($_.Name -eq 'python.exe' -and $_.CommandLine -match 'ComfyUI\\main\.py' -and $_.CommandLine -match "--port $Port")
    } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    for ($i = 0; $i -lt 30 -and (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Seconds 1 }
}
function Up { try { (Invoke-WebRequest "http://127.0.0.1:$Port/system_stats" -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch { $false } }

switch ($Action) {
    'Start'   { if (-not (Up)) { Start-ScheduledTask -TaskName $TaskName } }
    'Stop'    { Kill-Comfy }
    'Restart' { Kill-Comfy; Start-ScheduledTask -TaskName $TaskName }
    'Status'  { "ComfyUI answering on $Port : $(Up)"; "Task: $((Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue).State)" }
    'UseDesktop' {
        Kill-Comfy
        $exe = Join-Path $env:LOCALAPPDATA 'Programs\Comfy Desktop\Comfy Desktop.exe'
        Start-Process -FilePath $exe -WorkingDirectory (Split-Path $exe)
        Start-Sleep -Seconds 20
        while (Get-Process -Name 'Comfy Desktop' -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 5 }
        Start-Sleep -Seconds 5
        Start-ScheduledTask -TaskName $TaskName
    }
}
