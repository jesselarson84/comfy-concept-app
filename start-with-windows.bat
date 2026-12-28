@echo off
REM The app and ComfyUI start with Windows, before anyone signs in. Windows asks once for permission.
REM Undo with:  start-with-windows.bat remove
set "MORE="
if /i "%~1"=="remove" set "MORE=-Remove"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\before-sign-in\Install-BeforeSignIn.ps1" %MORE%
