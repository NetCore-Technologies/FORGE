# Installing FORGE

FORGE currently supports development-source installation on Unix-like systems and Windows. These installers clone the latest/development branch and install the current development build; they do not install a stable or versioned release. Node.js 22.14.0 or later is required. See the [platform and runtime compatibility matrix](COMPATIBILITY.md) for tested versions, installer evidence and currently available distributions.

## Linux and macOS

Download the installer as a file and inspect it before running it. It clones the repository into a temporary directory and installs FORGE under ~/.local by default; it does not require root access.

~~~bash
curl --fail --location --proto '=https' --tlsv1.2 https://raw.githubusercontent.com/NetCore-Technologies/FORGE/latest/development/scripts/install.sh --output forge-install.sh
less forge-install.sh
bash forge-install.sh
~~~

Set FORGE_INSTALL_PREFIX to use another absolute npm prefix. Ensure its bin directory is on PATH.

## Windows PowerShell

Download and inspect the script before execution:

~~~powershell
Invoke-WebRequest -Uri https://raw.githubusercontent.com/NetCore-Technologies/FORGE/latest/development/scripts/install.ps1 -OutFile .\forge-install.ps1
Get-Content .\forge-install.ps1
.\forge-install.ps1
~~~

The script installs under %LOCALAPPDATA%\Programs\FORGE by default and adds that directory to the current user's PATH. Open a new terminal after installation.

## Debian package candidate

The repository contains scripts/build-deb.sh to build a .deb candidate. The package depends on nodejs (>= 22.14.0) and installs the forge command under /usr/bin. The manual **Signed APT repository candidate (no publish)** workflow builds a Debian package and signed InRelease metadata as a review artifact. It does not deploy the repository to GitHub Pages.

The public APT repository is not active yet. No archive key has been published and pinned, and no apt source should be added at this stage. The installer scripts/install-apt.sh fails closed unless both the published key SHA-256 and full OpenPGP fingerprint are supplied. After the repository is deliberately enabled and the public key is published, the intended usage will be:

~~~bash
sudo env FORGE_APT_KEY_SHA256='<published-key-sha256>' FORGE_APT_KEY_FINGERPRINT='<published-openpgp-fingerprint>' bash scripts/install-apt.sh
~~~

The installer downloads the key only over HTTPS, checks its exact SHA-256 and fingerprint, installs it under /usr/share/keyrings, and configures the source with signed-by=. It does not use the deprecated global apt-key trust store.

To build a candidate locally on Debian or Ubuntu:

~~~bash
sudo apt-get install --yes dpkg-dev apt-utils gnupg
bash scripts/build-deb.sh dist
~~~

To generate a signed repository tree, first import the dedicated repository signing key into a controlled GPG keyring, then set FORGE_APT_SIGNING_KEY_ID and FORGE_APT_KEY_FINGERPRINT and run:

~~~bash
bash scripts/build-apt-repo.sh dist dist/apt
~~~

Keep the private signing key in a protected secret or offline signing environment. Never commit it to the repository or Pages artifact.

## npm

The npm package is configured but has not been published. Do not use a global npm registry install until a separately approved release is announced.

## Release and trust boundaries

- Development installers intentionally target latest/development.
- Candidate workflows only upload short-lived review artifacts.
- The APT repository candidate workflow does not deploy to Pages or create releases.
- Tag-based npm and GitHub Release jobs remain disabled unless the explicit release gate is enabled, and they now require an annotated tag signed by the pinned release key.
- Do not treat the local verification engine or its installers as a sandbox for untrusted project code.
