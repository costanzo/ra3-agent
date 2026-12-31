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
New-Item -ItemType Directory -Path $Output -Force | Out-Null
node (Join-Path $Desktop 'scripts/windows-runtime.mjs') $Stage
if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath (Join-Path $Stage 'RA3-Agent.exe') -PathType Leaf)) {
    throw 'Failed to prepare the Windows runtime.'
}
$ResourceApp = Join-Path $Stage 'resources/app'
$ResourceLauncher = Join-Path $Stage 'resources/launcher'
New-Item -ItemType Directory -Path $ResourceApp, $ResourceLauncher | Out-Null
# Local dist can also contain test profiles, screenshots and recordings.
$Dist = New-Item -ItemType Directory -Path (Join-Path $ResourceApp 'dist')
foreach ($Entry in 'icon.png', 'icon.ico', 'preload.cjs', 'renderer', 'kit', 'benchmarks') {
    Copy-Item -LiteralPath (Join-Path $Desktop "dist/$Entry") -Destination $Dist.FullName -Recurse
}
$Main = New-Item -ItemType Directory -Path (Join-Path $Dist.FullName 'main')
$Kit = Get-Content -Raw -LiteralPath (Join-Path $Desktop 'dist/kit/artifacts.json') | ConvertFrom-Json
$Entries = @('index.cjs', 'bot-worker.cjs', 'advisor-worker.cjs')
foreach ($Bot in $Kit.builtins) {
    if ($Bot -cnotmatch '^[a-z0-9][a-z0-9_-]*$' -or $Entries -contains "$Bot.cjs") { throw "Invalid bot ID $Bot" }
    $Entries += "$Bot.cjs"
    if ($Kit.standalone -contains $Bot) {
        Copy-Item -LiteralPath (Join-Path $Desktop "dist/main/$Bot.cjs") -Destination $Stage
    }
}
foreach ($Entry in $Entries) {
    Copy-Item -LiteralPath (Join-Path $Desktop "dist/main/$Entry") -Destination $Main.FullName
}
Get-Content -Raw -LiteralPath (Join-Path $Desktop 'package.json') | ConvertFrom-Json |
    Select-Object name, productName, version, main | ConvertTo-Json -Compress |
    Set-Content -LiteralPath (Join-Path $ResourceApp 'package.json') -Encoding utf8
Copy-Item -LiteralPath (Join-Path $Launcher 'ra3-agent-launcher.exe') -Destination $ResourceLauncher
Copy-Item -LiteralPath (Join-Path $Project 'LICENSE') -Destination (Join-Path $Stage 'RA3-Agent-LICENSE.txt')
node (Join-Path $PSScriptRoot 'distribution-docs.mjs') --windows $Stage
if ($LASTEXITCODE -ne 0) { throw 'Invalid package documentation.' }
@'
Run RA3-Agent.exe. The app connects automatically. To try it without the game, enable Demo Mode in Settings > Game.
Choose Settings > Appearance > Language to follow the system or switch between English and Simplified Chinese. New Battle Advisor responses use the selected language. Previous answers stay in their original language.
In the Battle Center, select a bot and prepare the match. Automatic control is on by default. Clear the checkbox to start in observation mode. End Demo switches back to the game.
Enable automatic recording before preparing the match to save bot decisions for each game. Open Match History to replay them.
For project builds and npm installs, install Node.js 22.12+ and npm on PATH.
Switching modes stops the bot and recording. For live play, use the supported Steam TUC 1.12 Windows build.
Keep this directory together. This is a portable CI test build.
'@ | Set-Content -LiteralPath (Join-Path $Stage 'README.txt') -Encoding utf8
git -C $Project rev-parse HEAD | Set-Content -LiteralPath (Join-Path $Stage 'revision.txt') -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw 'Unable to read the build revision.' }
Compress-Archive -LiteralPath $Stage -DestinationPath $Archive
$Digest = (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant()
"$Digest  RA3-Agent.zip" | Set-Content -LiteralPath "$Archive.sha256" -Encoding ascii
