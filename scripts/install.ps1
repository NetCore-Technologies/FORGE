#Requires -Version 5.1
$ErrorActionPreference = 'Stop'
$installRef = if ($env:FORGE_INSTALL_REF) { $env:FORGE_INSTALL_REF } else { 'latest/development' }

if (-not $env:FORGE_INSTALL_REF -and -not $env:FORGE_NONINTERACTIVE) {
    Write-Host ''
    Write-Host 'FORGE INSTALLER' -ForegroundColor Cyan
    Write-Host '  1) Stable release (main)'
    Write-Host '  2) Beta channel (latest/beta)'
    Write-Host '  3) Nightly channel (latest/nightly)'
    Write-Host '  4) Development channel (latest/development)'
    Write-Host "  5) Keep the current pinned ref ($installRef)"
    Write-Host '  6) Enter an exact branch or version tag'
    $defaultSelection = if ($installRef -match '^v[0-9]+\.[0-9]+\.[0-9]+([+-].*)?$') { '5' } else { '4' }
    $selection = Read-Host "Selection [$defaultSelection]"
    if (-not $selection) { $selection = $defaultSelection }
    switch ($selection) {
        '1' { $installRef = 'main' }
        '2' { $installRef = 'latest/beta' }
        '3' { $installRef = 'latest/nightly' }
        '4' { $installRef = 'latest/development' }
        '5' { }
        '6' { $installRef = Read-Host 'Branch or version tag' }
        default { throw 'Invalid installer selection.' }
    }
    $confirmation = Read-Host "Install FORGE from $installRef? [y/N]"
    if ($confirmation -notin @('y', 'Y', 'yes', 'YES')) {
        Write-Host 'Installation cancelled.'
        return
    }
}
if ($installRef -notmatch '^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$' -or $installRef.Contains('..') -or $installRef.Contains('//') -or $installRef.EndsWith('/') -or $installRef.Contains('\')) {
    throw 'FORGE_INSTALL_REF must be a safe Git branch or tag name.'
}
foreach ($name in @('git', 'node', 'npm')) {
    if (-not (Get-Command $name -ErrorAction SilentlyContinue)) {
        throw "Required command not found: $name. Install Git, Node.js 22.14+ and npm first."
    }
}
$nodeVersion = [version](node -p "process.versions.node")
if ($nodeVersion -lt [version]'22.14.0') {
    throw "FORGE requires Node.js 22.14.0 or later; found $nodeVersion."
}
$prefix = if ($env:FORGE_INSTALL_PREFIX) { $env:FORGE_INSTALL_PREFIX } else { Join-Path $env:LOCALAPPDATA 'Programs\FORGE' }
if (-not [IO.Path]::IsPathRooted($prefix)) {
    throw 'FORGE_INSTALL_PREFIX must be an absolute path.'
}
$tempRoot = Join-Path $env:TEMP ("forge-install-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tempRoot | Out-Null
try {
    Write-Host "Fetching FORGE ref $installRef…"
    & git clone --depth 1 --single-branch --branch $installRef https://github.com/NetCore-Technologies/FORGE.git (Join-Path $tempRoot 'FORGE')
    if ($LASTEXITCODE -ne 0) { throw 'Git clone failed.' }
    $repository = Join-Path $tempRoot 'FORGE'
    Write-Host 'Building the FORGE Control Center…'
    & npm --prefix $repository run build
    if ($LASTEXITCODE -ne 0) { throw 'Control Center asset build failed.' }
    Write-Host "Installing FORGE under $prefix…"
    & npm install --global --prefix $prefix (Join-Path $tempRoot 'FORGE')
    if ($LASTEXITCODE -ne 0) { throw 'npm installation failed.' }
    $globalModules = (& npm root --global --prefix $prefix).Trim()
    if ($LASTEXITCODE -ne 0) { throw 'Could not locate the global npm installation directory.' }
    $gitCommit = (& git -C $repository rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0) { throw 'Could not identify the installed FORGE commit.' }
    & node (Join-Path $repository 'scripts/write-install-metadata.js') (Join-Path $globalModules '@netcore-technologies/forge') 'installer' $installRef $gitCommit $prefix
    if ($LASTEXITCODE -ne 0) { throw 'Could not record FORGE installation provenance.' }
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $pathEntries = @($userPath -split ';' | Where-Object { $_ })
    if ($pathEntries -notcontains $prefix) {
        [Environment]::SetEnvironmentVariable('Path', (($pathEntries + $prefix) -join ';'), 'User')
    }
    $env:Path = "$prefix;$env:Path"
    Write-Host ''
    Write-Host "FORGE installed from $installRef."
    if (Get-Command forge -ErrorAction SilentlyContinue) {
        & forge --version
    } else {
        Write-Host "Open a new terminal; the command is installed under $prefix."
    }
    Write-Host 'Open the Control Center with: forge gui'
} finally {
    Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
}
