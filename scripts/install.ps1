#Requires -Version 5.1
$ErrorActionPreference = 'Stop'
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
    git clone --depth 1 --single-branch --branch latest/development https://github.com/NetCore-Technologies/FORGE.git (Join-Path $tempRoot 'FORGE')
    if ($LASTEXITCODE -ne 0) { throw 'Git clone failed.' }
    npm install --global --prefix $prefix (Join-Path $tempRoot 'FORGE')
    if ($LASTEXITCODE -ne 0) { throw 'npm installation failed.' }
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $pathEntries = @($userPath -split ';' | Where-Object { $_ })
    if ($pathEntries -notcontains $prefix) {
        [Environment]::SetEnvironmentVariable('Path', (($pathEntries + $prefix) -join ';'), 'User')
    }
    Write-Host "FORGE installed from latest/development under $prefix"
    Write-Host 'Open a new terminal and run: forge --help'
    Write-Host 'This is a development-channel source install, not a stable release.'
} finally {
    Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
}
