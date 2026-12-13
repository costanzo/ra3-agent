$ErrorActionPreference = 'Stop'

$Project = Split-Path $PSScriptRoot
$Desktop = Join-Path $Project 'apps/desktop'
$Launcher = Join-Path $Project 'apps/launcher/target/release'
$Output = Join-Path $Project 'artifacts/windows'
$Stage = Join-Path $Output 'RA3-Agent'
$Archive = "$Stage.zip"
if ((Test-Path $Stage) -or (Test-Path $Archive) -or (Test-Path "$Archive.sha256")) {
    throw 'The Windows package already exists. Move the previous artifact before building again.'
}
New-Item -ItemType Directory -Path $Output -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $Desktop 'node_modules/electron/dist') -Destination $Stage -Recurse
Rename-Item -LiteralPath (Join-Path $Stage 'electron.exe') -NewName 'RA3-Agent.exe'
$ResourceApp = Join-Path $Stage 'resources/app'
$ResourceLauncher = Join-Path $Stage 'resources/launcher'
New-Item -ItemType Directory -Path $ResourceApp, $ResourceLauncher | Out-Null
Copy-Item -LiteralPath (Join-Path $Desktop 'dist') -Destination $ResourceApp -Recurse
'{"name":"ra3-agent-desktop","productName":"RA3 Agent","main":"dist/main/index.cjs"}' |
    Set-Content -LiteralPath (Join-Path $ResourceApp 'package.json') -Encoding utf8
Copy-Item -LiteralPath (Join-Path $Launcher 'ra3-agent-launcher.exe'), (Join-Path $Launcher 'ra3_agent_bridge.dll') -Destination $ResourceLauncher
Copy-Item -LiteralPath (Join-Path $Project 'LICENSE') -Destination (Join-Path $Stage 'RA3-Agent-LICENSE.txt')
@'
Run RA3-Agent.exe. Open the Bot workspace and start Demo to try without the game.
For project builds and npm installs, install Node.js 22.12+ and npm on PATH.
For native mode, start the supported Steam TUC 1.12 Windows build, then choose Connect native.
Keep this directory together. This is a portable CI test build.
'@ | Set-Content -LiteralPath (Join-Path $Stage 'README.txt') -Encoding utf8
git -C $Project rev-parse HEAD | Set-Content -LiteralPath (Join-Path $Stage 'revision.txt') -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw 'Unable to read the build revision.' }
Compress-Archive -LiteralPath $Stage -DestinationPath $Archive
$Digest = (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant()
"$Digest  RA3-Agent.zip" | Set-Content -LiteralPath "$Archive.sha256" -Encoding ascii
