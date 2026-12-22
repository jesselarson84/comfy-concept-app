' Starts the Comfy Concept app with NO window. Double-click to start.
' Output goes to data\server.log. Stop it with stop-app.bat.
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir
If Not fso.FolderExists(dir & "\data") Then fso.CreateFolder(dir & "\data")
If fso.FileExists(dir & "\runtime\node.exe") Then
  nodeExe = """" & dir & "\runtime\node.exe"""
Else
  nodeExe = "node"
End If
' The log starts again at 5 MB; the one before is kept as server.log.1. A running copy has the file open: then it stays.
logFile = dir & "\data\server.log"
On Error Resume Next
If fso.FileExists(logFile) Then
  If fso.GetFile(logFile).Size > 5242880 Then
    If fso.FileExists(logFile & ".old") Then fso.DeleteFile logFile & ".old", True
    Err.Clear
    fso.MoveFile logFile, logFile & ".old"
    If Err.Number = 0 Then
      If fso.FileExists(logFile & ".1") Then fso.DeleteFile logFile & ".1", True
      fso.MoveFile logFile & ".old", logFile & ".1"
    End If
  End If
End If
On Error GoTo 0
' Window style 0 = hidden, False = do not wait.
sh.Run "cmd /c " & nodeExe & " server\index.js >> data\server.log 2>&1", 0, False
