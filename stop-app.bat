@echo off
REM Stops the background Comfy Concept app: the node.exe in THIS folder's runtime (batch 33: works from any
REM checkout, e.g. comfy-concept-app-live, not only a folder named comfy-concept-app).
set "RT=%~dp0runtime\node.exe"
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.ExecutablePath -and ($_.ExecutablePath -ieq $env:RT) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; 'Stopped PID ' + $_.ProcessId }"
pause
