' Hidden wrapper: wscript Comfy-Control.vbs <Start|Stop|Restart|Status|UseDesktop>
Set sh = CreateObject("WScript.Shell")
dir = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
act = "Start": If WScript.Arguments.Count > 0 Then act = WScript.Arguments(0)
sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & dir & "\Comfy-Control.ps1"" -Action " & act, 0, False
