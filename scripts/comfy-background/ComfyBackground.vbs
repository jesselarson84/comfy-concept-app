' Runs the ComfyUI supervisor with no window and waits, so the scheduled task stays "Running".
Set sh = CreateObject("WScript.Shell")
dir = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & dir & "\ComfyBackground.ps1""", 0, True
