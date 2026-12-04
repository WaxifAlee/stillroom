$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (!(Test-Path -LiteralPath (Join-Path $root 'dist\index.html'))) {
    throw 'Run pnpm build from the Stillroom folder first.'
}

$node = (Get-Command node.exe -ErrorAction Stop).Source
$major = [int]((& $node --version).TrimStart('v').Split('.')[0])
if ($major -lt 24) { throw 'The Stillroom shortcut requires Node.js 24 or newer.' }

$runtimeDirectory = Join-Path $env:LOCALAPPDATA 'Stillroom\runtime'
New-Item -Path $runtimeDirectory -ItemType Directory -Force | Out-Null
$runtime = Join-Path $runtimeDirectory 'node.exe'
if (!(Test-Path -LiteralPath $runtime)) { Copy-Item -LiteralPath $node -Destination $runtime }

$shell = New-Object -ComObject WScript.Shell
$destination = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Stillroom.lnk'
$script = Join-Path $PSScriptRoot 'Stillroom.vbs'
$hostPath = Join-Path $env:WINDIR 'System32\wscript.exe'
$arguments = '//NoLogo "' + $script + '"'
$link = $shell.CreateShortcut($destination)
if ((Test-Path -LiteralPath $destination) -and ($link.TargetPath -ne $hostPath -or $link.Arguments -ne $arguments)) {
    throw 'A different shortcut already uses the name Stillroom.'
}
$link.TargetPath = $hostPath
$link.Arguments = $arguments
$link.WorkingDirectory = $root
$link.IconLocation = (Join-Path $root 'public\assets\stillroom.ico') + ',0'
$link.Description = 'Start the local model and open the Stillroom desktop app.'
$link.Save()
Write-Output $destination
