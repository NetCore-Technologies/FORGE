#Requires -Version 5.1
$ErrorActionPreference = 'Stop'
$installRef = if ($env:FORGE_INSTALL_REF) { $env:FORGE_INSTALL_REF } else { 'latest/development' }
if ($installRef -notmatch '^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$' -or $installRef.Contains('..') -or $installRef.Contains('//') -or $installRef.EndsWith('/')) {
    throw 'FORGE_INSTALL_REF must be a safe Git branch or tag name.'
}
foreach ($name in @('git', 'node', 'npm')) {
    if (-not (Get-Command $name -ErrorAction SilentlyContinue)) {
        throw "FORGE installer: required command not found: $name"
    }
}
$nodeVersion = [version](node -p "process.versions.node")
if ($nodeVersion -lt [version]'22.14.0') {
    throw "FORGE requires Node.js 22.14.0 or later; found $nodeVersion."
}
$prefix = if ($env:FORGE_INSTALL_PREFIX) {
    $env:FORGE_INSTALL_PREFIX
} else {
    Join-Path $env:LOCALAPPDATA 'Programs\FORGE'
}
$tempRoot = Join-Path $env:TEMP ("forge-install-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tempRoot | Out-Null
try {
    git clone --depth 1 --single-branch --branch $installRef https://github.com/NetCore-Technologies/FORGE.git (Join-Path $tempRoot 'FORGE')
    if ($LASTEXITCODE -ne 0) { throw 'Git clone failed.' }
    npm install --global --prefix $prefix (Join-Path $tempRoot 'FORGE')
    if ($LASTEXITCODE -ne 0) { throw 'npm installation failed.' }
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $pathEntries = @($userPath -split ';' | Where-Object { $_ })
    if ($pathEntries -notcontains $prefix) {
        [Environment]::SetEnvironmentVariable('Path', (($pathEntries + $prefix) -join ';'), 'User')
    }
    Write-Host "FORGE installed from $installRef under $prefix"
    Write-Host 'Open a new terminal and run: forge --help'
} finally {
    Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
}
