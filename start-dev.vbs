Set ws = CreateObject("Wscript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
projectDir = fso.GetParentFolderName(WScript.ScriptFullName)
port = "3000"
If WScript.Arguments.Count > 0 Then
  port = WScript.Arguments(0)
End If
ws.Run "cmd /c cd /d """ & projectDir & """ && set PORT=" & port & " && npm run dev", 0
