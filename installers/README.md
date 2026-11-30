# FORGE installers

- `install.sh` is the interactive Linux/macOS installer. It offers stable, beta, nightly, development or an exact ref, confirms the target and installs into a user-owned npm prefix.
- `install.ps1` provides the equivalent Windows PowerShell flow.
- `apt.sh` reads the official signed-repository status and published key pins. It exits without changing APT sources while the repository status is not active.

Inspect scripts before running them. The release installer is pinned to its tagged source ref by the release pipeline. The APT route is intentionally fail-closed until the protected signing key and signed repository deployment are configured.
