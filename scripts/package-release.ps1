# Run on Windows x64 after pnpm run build. Include the CLI tarball in the release checksums.
$ErrorActionPreference = 'Stop'
# pnpm launched by PowerShell 7 also passes its module path to Windows PowerShell.
if ($PSVersionTable.PSEdition -eq 'Desktop') { $env:PSModulePath = "$PSHOME\Modules;$env:PSModulePath" }
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.IO.Compression
$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $root 'dist'
$output = Join-Path $dist 'release'
$version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
if ((Get-Item -LiteralPath "$dist\web\SessionTree.exe").VersionInfo.ProductVersion -ne $version) {
    throw 'Build SessionTree on Windows before packaging.'
}
[void][IO.Directory]::CreateDirectory($output)
$utf8 = New-Object Text.UTF8Encoding($false)

function New-SessionTreeArchive([string] $Path, [hashtable] $Files) {
    $stream = [IO.File]::Create($Path)
    try {
        $archive = New-Object IO.Compression.ZipArchive($stream, [IO.Compression.ZipArchiveMode]::Create)
        try {
            foreach ($name in ($Files.Keys | Sort-Object)) {
                $source = $Files[$name]
                if (![IO.Path]::IsPathRooted($source)) { $source = Join-Path $root $source }
                [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $source, $name)
            }
        } finally { $archive.Dispose() }
    } finally { $stream.Dispose() }
}

# Include the licenses for packages actually present in esbuild's bundles.
function Write-BundleNotices([string[]] $Bundles, [string] $Path) {
    $pattern = '^// ((?:.*/)?node_modules/(?:@[^/]+/)?[^/]+)/'
    $dependencies = foreach ($bundle in $Bundles) {
        Select-String -LiteralPath (Join-Path $root $bundle) -Pattern $pattern |
            ForEach-Object { $_.Matches[0].Groups[1].Value }
    }
    if (!$dependencies) { throw 'Missing bundle metadata for third-party licenses.' }
    $notices = foreach ($directory in ($dependencies | Sort-Object -Unique)) {
        $package = Join-Path $root $directory
        $metadata = Get-Content -LiteralPath "$package\package.json" -Raw -Encoding UTF8 | ConvertFrom-Json
        $metadata.name + ' ' + $metadata.version
        [IO.File]::ReadAllText("$package\LICENSE")
    }
    [IO.File]::WriteAllLines($Path, [string[]]$notices, $utf8)
}

$web = @('server.mjs', 'index.html', 'app.js', 'styles.css', 'shared.css', 'favicon.svg', 'icons.svg') |
    ForEach-Object { "dist/web/$_" }
$plugins = @(
    'LICENSE', 'scripts/install-antigravity-plugin.mjs', 'scripts/install-codex-plugin.mjs',
    'scripts/codex-mcp-config.mjs', 'dist/windows-codex-cli.mjs', 'plugins/.agents/plugins/marketplace.json',
    'plugins/antigravity/plugin.json', 'plugins/antigravity/hooks.json', 'plugins/antigravity/mcp_config.json',
    'plugins/antigravity/README.md', 'plugins/antigravity/rules/AGENTS.md',
    'plugins/codex/.codex-plugin/plugin.json', 'plugins/codex/hooks/hooks.json'
)
foreach ($agent in @('antigravity','codex')) {
    foreach ($file in @('dist/mcp-server.mjs','dist/hook-cli.mjs','assets/logo.svg',
                         'skills/tree/SKILL.md','skills/subq/SKILL.md','skills/back/SKILL.md')) {
        $plugins += "plugins/$agent/$file"
    }
}
foreach ($file in @('app.js','index.html','main.mjs','sidecar.json','styles.css','tree.html',
                     'tree.css','tree.js','shared.css','icons.svg')) {
    $plugins += "plugins/antigravity/sidecars/tree_panel/$file"
}
$kit = @{
    'README.txt' = 'scripts/release/README.txt'
    'THIRD-PARTY-NOTICES.txt' = "$dist\plugin-notices.txt"
}
foreach ($path in ($plugins + $web)) { $kit[$path] = $path }
foreach ($agent in @('Antigravity', 'Codex')) {
    $cmd = "Install-$agent.cmd"
    $lines = @(
        '@echo off', 'setlocal', 'pushd "%~dp0" || exit /b 1',
        'node -e "process.exit(Number(process.versions.node.split(''.'')[0]) >= 20 ? 0 : 1)" 2>nul',
        'if errorlevel 1 (', '  echo Install Node.js 20 or later from https://nodejs.org/ and try again.',
        '  pause', '  exit /b 1', ')',
        $(if ($agent -eq 'Antigravity') { 'node scripts/install-antigravity-plugin.mjs --no-workspace' }
          else { 'node scripts/install-codex-plugin.mjs' }),
        'set "status=%errorlevel%"', 'popd', 'pause', 'exit /b %status%'
    )
    [IO.File]::WriteAllLines("$dist\$cmd", $lines, [Text.Encoding]::ASCII)
    $kit[$cmd] = "$dist\$cmd"
}
Write-BundleNotices ($kit.Keys | Where-Object { $_ -like '*.mjs' }) "$dist\plugin-notices.txt"
New-SessionTreeArchive "$output\SessionTree-Plugins.zip" $kit

# Only redistribute an official Windows x64 Node binary and its matching license.
$node = (Get-Command node.exe).Source
$runtime = & $node -p 'process.version'
$hash = (Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash
$signature = Get-AuthenticodeSignature -LiteralPath $node
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notlike '*CN=OpenJS Foundation,*') {
    throw 'Expected an official signed Node.js distribution.'
}
$checks = Invoke-RestMethod "https://nodejs.org/dist/$runtime/SHASUMS256.txt" -TimeoutSec 45
if ($checks -notmatch "(?im)^$hash\s+win-x64/node\.exe\s*$") { throw 'Node.js SHA-256 mismatch.' }
Invoke-WebRequest -UseBasicParsing -Uri "https://raw.githubusercontent.com/nodejs/node/$runtime/LICENSE" -TimeoutSec 45 -OutFile "$dist\NODE-LICENSE.txt"
if ([IO.File]::ReadAllText("$dist\NODE-LICENSE.txt") -notmatch 'Node.js') { throw 'Missing Node.js license.' }

$tray = @{
    'scripts/install-windows-tray.mjs' = 'scripts/install-windows-tray.mjs'
    'dist/agent-doctor.mjs' = 'dist/agent-doctor.mjs'
    'dist/web/SessionTree.exe' = 'dist/web/SessionTree.exe'
    'dist/web/node.exe' = $node
    'dist/web/NODE-LICENSE.txt' = "$dist\NODE-LICENSE.txt"
    'dist/web/LICENSE' = 'LICENSE'
    'dist/web/THIRD-PARTY-NOTICES.txt' = "$dist\web-notices.txt"
}
foreach ($path in $web) { $tray[$path] = $path }
foreach ($path in $plugins) {
    if ($path -like 'plugins/*') {
        $tray["dist/web/$path"] = $path
    }
}
Write-BundleNotices ($tray.Keys | Where-Object { $_ -like '*.mjs' }) "$dist\web-notices.txt"
New-SessionTreeArchive "$dist\payload.zip" $tray
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
$setup = "$output\SessionTree-Setup-x64.exe"
& $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll "/win32icon:$PSScriptRoot\windows\session-tree.ico" "/resource:$dist\payload.zip,payload.zip" "/out:$setup" "$dist\SessionTree.AssemblyInfo.cs" "$PSScriptRoot\windows\Setup.cs"
if ($LASTEXITCODE) { throw 'Failed to build Windows setup.' }

# The public registry name is taken. Ship a versioned npx target with this release.
$cliName = "session-tree-$version.tgz"
$cli = Join-Path $output $cliName
Push-Location -LiteralPath (Join-Path $root 'packages\cli')
try {
    $packed = & npm.cmd pack --pack-destination $output --silent
    if ($LASTEXITCODE -or ($packed | Select-Object -Last 1) -ne $cliName -or !(Test-Path -LiteralPath $cli)) {
        throw 'Failed to pack the versioned SessionTree CLI.'
    }
} finally { Pop-Location }

$sums = foreach ($asset in @($setup, "$output\SessionTree-Plugins.zip", $cli)) {
    (Get-FileHash -LiteralPath $asset -Algorithm SHA256).Hash.ToLowerInvariant() + '  ' + [IO.Path]::GetFileName($asset)
}
[IO.File]::WriteAllLines("$output\SHA256SUMS.txt", [string[]]$sums, $utf8)
Write-Output "SessionTree $version with Node.js $runtime in $output"
Write-Output $sums
