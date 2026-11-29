# Installing FORGE

FORGE is a local-first Node.js command-line workbench. It runs on Linux, macOS and Windows with **Node.js 22.14.0 or later**. The installer selects a Git branch or an exact version tag, so you can install a development build or reproduce a specific release.

## Choose a distribution

The npm package is configured but has not been published; the public APT repository is not active yet. Debian packages are signed CI candidates until the separately protected release and Pages deployment gates are enabled and complete.

| Platform | Recommended route | Runtime |
| --- | --- | --- |
| Debian / Ubuntu | Signed APT repository, when enabled; otherwise download the `.deb` release asset | Node.js 22.14+ |
| Other Linux | POSIX installer or npm package after publication | Node.js 22.14+ |
| macOS (Apple Silicon and Intel) | POSIX installer or npm package after publication | Node.js 22.14+ |
| Windows x64 | PowerShell installer or npm package after publication | Node.js 22.14+ |

FORGE is a Node.js CLI, not a native desktop application. It does not ship a macOS DMG, AppImage, ELF executable, Windows EXE or MSI. These formats would bundle or duplicate a Node runtime and are not produced by the verified release pipeline.

## Linux and macOS — install an exact release

Download and inspect the installer from the matching GitHub Release:

~~~bash
curl --fail --location --proto '=https' --tlsv1.2 \
  https://github.com/NetCore-Technologies/FORGE/releases/download/v0.0.1/forge-install.sh \
  --output forge-install.sh
less forge-install.sh
FORGE_INSTALL_REF=v0.0.1 bash forge-install.sh
forge --version
~~~

The installer requires Git, Node.js 22.14.0 or later, and npm. It installs into `~/.local` by default without root privileges. Add `~/.local/bin` to `PATH` if it is not already present. Set `FORGE_INSTALL_PREFIX` to choose another absolute npm prefix.

For the development branch, omit `FORGE_INSTALL_REF` or set it to `latest/development`. For a reproducible installation, use an exact published tag such as `v0.0.1`.

## Windows PowerShell

Download and inspect the installer before running it:

~~~powershell
Invoke-WebRequest -Uri 'https://github.com/NetCore-Technologies/FORGE/releases/download/v0.0.1/forge-install.ps1' -OutFile .\forge-install.ps1
Get-Content .\forge-install.ps1
$env:FORGE_INSTALL_REF = 'v0.0.1'
.\forge-install.ps1
~~~

The installer uses the current user's `%LOCALAPPDATA%\Programs\FORGE` directory by default and adds the command directory to the user's PATH. Open a new terminal after installation. It requires Git, Node.js 22.14.0 or later, and npm.

## Debian and Ubuntu

The release pipeline builds an `Architecture: all` package named `forge`, which depends on `nodejs (>= 22.14.0)`. When the signed public APT repository is enabled, use the official installer:

~~~bash
curl --fail --location --proto '=https' --tlsv1.2 \
  https://github.com/NetCore-Technologies/FORGE/releases/download/v0.0.1/forge-install-apt.sh \
  --output forge-install-apt.sh
less forge-install-apt.sh
sudo env \
  FORGE_APT_KEY_SHA256='<published-key-sha256>' \
  FORGE_APT_KEY_FINGERPRINT='<published-full-fingerprint>' \
  bash forge-install-apt.sh
~~~

The two key pins must be copied from the release and the published `apt/key-info.json`. The installer refuses to add an apt source unless the downloaded ASCII-armored archive key matches both the exact SHA-256 and full OpenPGP fingerprint. It converts the key to a repository-scoped keyring and uses `signed-by=`; it never relies on the deprecated global `apt-key` trust store.

When the public APT endpoint is unavailable, install the `.deb` asset directly after verifying `SHA256SUMS-extra.asc`, `SHA256SUMS-extra`, and the package's own detached GPG signature. Do not add a repository source using an unverified key.

## npm

After the package is published to the public npm registry, the package can be installed with:

~~~bash
npm install --global @netcore-technologies/forge@0.0.1
forge --version
~~~

The registry command is not usable before the matching npm publication has completed. The package's Node.js engine requirement is enforced by npm.

## Verify release downloads

Download the release's `SHA256SUMS` and `SHA256SUMS-extra` manifests, their detached signatures, and the public release-signing key. Import the public key only after independently checking its fingerprint against the fingerprint published by the project:

~~~bash
gpg --import forge-release-signing-public-key.asc
gpg --fingerprint
gpg --verify SHA256SUMS.asc SHA256SUMS
sha256sum --check SHA256SUMS
gpg --verify SHA256SUMS-extra.asc SHA256SUMS-extra
sha256sum --check SHA256SUMS-extra
~~~

The release also provides detached `.asc` signatures for the npm archive, SPDX SBOM, Debian package and installer scripts. Verify each detached signature against the exact original file. A valid signature is trusted only when its signing fingerprint matches the project's pinned release key.

## Development installation

For the current development branch, download and inspect the installer first:

~~~bash
curl --fail --location --proto '=https' --tlsv1.2 \
  https://raw.githubusercontent.com/NetCore-Technologies/FORGE/latest/development/installers/install.sh \
  --output forge-install.sh
less forge-install.sh
bash forge-install.sh
~~~

The interactive installer offers the stable, beta, nightly and development channels, plus an exact branch or version tag. It confirms the selected ref before installing into the user-local npm prefix and adds the command directory to the shell startup files.

PowerShell development install:

~~~powershell
Invoke-WebRequest -Uri 'https://raw.githubusercontent.com/NetCore-Technologies/FORGE/latest/development/installers/install.ps1' -OutFile .\forge-install.ps1
Get-Content .\forge-install.ps1
.\forge-install.ps1
~~~

## Trust boundaries

- Release assets are built from the exact tagged source and carry checksums, detached signatures and GitHub build provenance where configured.
- APT metadata is separately signed by the APT archive key; it is not the same trust mechanism as a package's GPG signature.
- The Debian package depends on the host's Node.js runtime; it does not bundle Node.js.
- FORGE verification commands execute with the current user's operating-system permissions. FORGE is not a sandbox for untrusted code.
