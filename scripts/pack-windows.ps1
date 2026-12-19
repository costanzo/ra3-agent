param([string]$OutputDirectory)
$ErrorActionPreference = 'Stop'

$Project = Split-Path $PSScriptRoot
$Desktop = Join-Path $Project 'apps/desktop'
$Launcher = if ($env:CARGO_TARGET_DIR) { Join-Path $env:CARGO_TARGET_DIR 'release' } else { Join-Path $Project 'apps/launcher/target/release' }
$Output = if ($OutputDirectory) { $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory) } else { Join-Path $Project 'artifacts/windows' }
$Stage = Join-Path $Output 'RA3-Agent'
$Archive = "$Stage.zip"
if ((Test-Path $Stage) -or (Test-Path $Archive) -or (Test-Path "$Archive.sha256")) {
    throw 'The Windows package already exists. Move the previous artifact before building again.'
}
$Electron = Join-Path $Desktop 'node_modules/electron'
# Electron 45 installs its runtime on first use. A clean CI build only bundles the app.
node (Join-Path $Electron 'install.js')
if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath (Join-Path $Electron 'dist/electron.exe') -PathType Leaf)) {
    throw 'Failed to install the Windows Electron runtime.'
}
New-Item -ItemType Directory -Path $Output -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $Electron 'dist') -Destination $Stage -Recurse
Rename-Item -LiteralPath (Join-Path $Stage 'electron.exe') -NewName 'RA3-Agent.exe'
$ResourceApp = Join-Path $Stage 'resources/app'
$ResourceLauncher = Join-Path $Stage 'resources/launcher'
New-Item -ItemType Directory -Path $ResourceApp, $ResourceLauncher | Out-Null
# Local dist can also contain test profiles, screenshots and recordings.
$Dist = New-Item -ItemType Directory -Path (Join-Path $ResourceApp 'dist')
foreach ($Entry in 'icon.png', 'preload.cjs', 'renderer', 'kit', 'benchmarks') {
    Copy-Item -LiteralPath (Join-Path $Desktop "dist/$Entry") -Destination $Dist.FullName -Recurse
}
$Main = New-Item -ItemType Directory -Path (Join-Path $Dist.FullName 'main')
foreach ($Entry in 'index.cjs', 'bot-worker.cjs', 'advisor-worker.cjs', 'allied-baseline.cjs', 'allied-infantry-rush.cjs', 'hello-bot.cjs', 'strategy-worker.cjs') {
    Copy-Item -LiteralPath (Join-Path $Desktop "dist/main/$Entry") -Destination $Main.FullName
}
'{"name":"ra3-agent-desktop","productName":"RA3 Agent","main":"dist/main/index.cjs"}' |
    Set-Content -LiteralPath (Join-Path $ResourceApp 'package.json') -Encoding utf8
Copy-Item -LiteralPath (Join-Path $Launcher 'ra3-agent-launcher.exe'), (Join-Path $Launcher 'ra3_agent_bridge.dll') -Destination $ResourceLauncher
Copy-Item -LiteralPath (Join-Path $Project 'LICENSE') -Destination (Join-Path $Stage 'RA3-Agent-LICENSE.txt')
Copy-Item -LiteralPath (Join-Path $Desktop 'dist/main/allied-baseline.cjs') -Destination $Stage
Copy-Item -LiteralPath (Join-Path $Desktop 'dist/main/allied-infantry-rush.cjs') -Destination $Stage
node (Join-Path $PSScriptRoot 'distribution-docs.mjs') --windows $Stage
if ($LASTEXITCODE -ne 0) { throw 'Invalid package documentation.' }
@'
Run RA3-Agent.exe. On the Match page, select Demo and prepare the match to try without the game.
For project builds and npm installs, install Node.js 22.12+ and npm on PATH.
For native mode, start the supported Steam TUC 1.12 Windows build, then select native mode and prepare the match.
Keep this directory together. This is a portable CI test build.
'@ | Set-Content -LiteralPath (Join-Path $Stage 'README.txt') -Encoding utf8
git -C $Project rev-parse HEAD | Set-Content -LiteralPath (Join-Path $Stage 'revision.txt') -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw 'Unable to read the build revision.' }
Compress-Archive -LiteralPath $Stage -DestinationPath $Archive
$Digest = (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant()
"$Digest  RA3-Agent.zip" | Set-Content -LiteralPath "$Archive.sha256" -Encoding ascii
