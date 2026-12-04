Option Explicit

Dim shell, files, appData, runtime, script, command, code
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
appData = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\Stillroom"
runtime = appData & "\runtime\node.exe"
script = files.BuildPath(files.GetParentFolderName(WScript.ScriptFullName), "launch.mjs")

If Not files.FileExists(runtime) Or Not files.FileExists(script) Then
    MsgBox "Stillroom's launcher files are missing.", vbExclamation, "Stillroom"
    WScript.Quit 1
End If

command = Chr(34) & runtime & Chr(34) & " " & Chr(34) & script & Chr(34)
If WScript.Arguments.Count = 1 Then
    If WScript.Arguments(0) = "--verify-existing" Then command = command & " --verify-existing"
End If
code = shell.Run(command, 0, True)
If code <> 0 Then
    MsgBox "Stillroom could not complete startup. Check:" & vbCrLf & appData & "\launch-logs\launcher.log", vbExclamation, "Stillroom"
End If
WScript.Quit code
