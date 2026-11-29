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
    $defaultSelection = if ($installRef -match '^v[0-9]+\\.[0-9]+\\.[0-9]+([+-].*)?
    $confirmation = Read-Host "Install FORGE from $installRef? [y/N]"
    if ($confirmation -notin @('y', 'Y', 'yes', 'YES')) {
        Write-Host 'Installation cancelled.'
        return
    }
}
if ($installRef -notmatch '^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$' -or $installRef.Contains('..') -or $installRef.Contains('//') -or $installRef.EndsWith('/')) {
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
$tempRoot = Join-Path $env:TEMP ("forge-install-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tempRoot | Out-Null
try {
    Write-Host "Fetching FORGE ref $installRef…"
    git clone --depth 1 --single-branch --branch $installRef https://github.com/NetCore-Technologies/FORGE.git (Join-Path $tempRoot 'FORGE')
    if ($LASTEXITCODE -ne 0) { throw 'Git clone failed.' }
    Write-Host "Installing FORGE under $prefix…"
    npm install --global --prefix $prefix (Join-Path $tempRoot 'FORGE')
    if ($LASTEXITCODE -ne 0) { throw 'npm installation failed.' }
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $pathEntries = @($userPath -split ';' | Where-Object { $_ })
    if ($pathEntries -notcontains $prefix) {
        [Environment]::SetEnvironmentVariable('Path', (($pathEntries + $prefix) -join ';'), 'User')
    }
    $env:Path = "$prefix;$env:Path"
    Write-Host ''
    Write-Host "FORGE installed from $installRef."
    forge --version
    Write-Host 'Open the Control Center with: forge gui'
    Write-Host 'Open a new terminal if the forge command is not available in other sessions.'
} finally {
    Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
}
) { '5' } else { '4' }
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
if ($installRef -notmatch '^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$' -or $installRef.Contains('..') -or $installRef.Contains('//') -or $installRef.EndsWith('/')) {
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
$tempRoot = Join-Path $env:TEMP ("forge-install-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tempRoot | Out-Null
try {
    Write-Host "Fetching FORGE ref $installRef…"
    git clone --depth 1 --single-branch --branch $installRef https://github.com/NetCore-Technologies/FORGE.git (Join-Path $tempRoot 'FORGE')
    if ($LASTEXITCODE -ne 0) { throw 'Git clone failed.' }
    Write-Host "Installing FORGE under $prefix…"
    npm install --global --prefix $prefix (Join-Path $tempRoot 'FORGE')
    if ($LASTEXITCODE -ne 0) { throw 'npm installation failed.' }
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $pathEntries = @($userPath -split ';' | Where-Object { $_ })
    if ($pathEntries -notcontains $prefix) {
        [Environment]::SetEnvironmentVariable('Path', (($pathEntries + $prefix) -join ';'), 'User')
    }
    $env:Path = "$prefix;$env:Path"
    Write-Host ''
    Write-Host "FORGE installed from `$installRef."
    forge --version
    Write-Host 'Open the Control Center with: forge gui'
    Write-Host 'Open a new terminal if the forge command is not available in other sessions.'
} finally {
    Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
}
