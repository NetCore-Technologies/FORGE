# Platform and runtime compatibility

> Generated from `support/compatibility.json`. Edit the JSON contract, not this page.

- Compatibility data last reviewed: 2026-11-29
- Minimum Node.js runtime: `22.14.0`
- Package engine requirement: `>=22.14.0`
- CI-tested Node.js majors: `22`, `24`

## Runtime compatibility

FORGE is a Node.js CLI. The supported package engine range is `>=22.14.0`. CI explicitly tests Node.js 22 and Node.js 24 on `ubuntu-latest`. The container image uses Node.js 24.

The minimum version is enforced by `package.json` and both source installers. The CI-tested major versions are an explicit test matrix, not a claim that every Node patch release has been individually tested.

## Operating systems and packages

| Platform | Evidence level | Architecture | CI runner | Runtime tested | Installation or evidence | Notes |
| --- | --- | --- | --- | --- | --- |
| Linux x86_64 | **ci-tested** | x86_64 | ubuntu-latest | Yes | POSIX source installer (scripts/install.sh); Debian candidate build is separately verified | The full CLI quality suite is run on Node.js 22 and 24. POSIX installer scripts pass Bash syntax validation and ShellCheck on Ubuntu. |
| macOS | **static-ci-verified** | arm64 and x86_64 | macos-latest | No | POSIX source installer (scripts/install.sh) | macOS CI validates JavaScript syntax, documentation, website assets, CLI entry points, npm package contents and POSIX installer syntax. This is static and CLI smoke coverage, not a native macOS application build. |
| Windows x86_64 | **installer-syntax-verified** | x86_64 | windows-latest | No | PowerShell source installer (scripts/install.ps1) | Windows CI parses the PowerShell installer with the native PowerShell parser; it does not currently install FORGE or run the CLI on Windows. |
| Debian package | **candidate-verified** | all | ubuntu-latest | No | Architecture: all .deb package and locally signed APT repository candidate | CI builds the Architecture: all package, creates and verifies signed APT Release/InRelease metadata, and inspects the local APT candidate index. It does not activate a public APT repository. |

### Interpreting the evidence levels

- **ci-tested** — the runtime and CLI quality suite runs on the listed CI runner and Node.js versions.
- **static-ci-verified** — macOS CI validates source syntax, documentation, website assets, CLI entry points, package contents and POSIX installer syntax. It is not a native application or full runtime certification.
- **installer-syntax-verified** — Windows CI parses the PowerShell installer; a full Windows install/runtime smoke test is not yet part of the matrix.
- **candidate-verified** — the Debian package and signed local APT metadata are built and inspected in CI. This does not mean a public APT repository is available or that the package is installed on every Debian release.

## OCI container compatibility

- Base image: `node:24-alpine`
- Runtime Node.js major: 24
- Published development-image architectures: `linux/amd64`, `linux/arm64`
- Development channel image publication: enabled for `latest/development`
- Stable version-tag publication: requires the explicit release gate

Both registered OCI architectures are built by the multi-platform workflow. Stable version-tag publication remains separately gated; development image publication does not constitute a stable FORGE release.

## Registry availability

| Distribution | Current state |
| --- | --- |
| npm package | configured-not-published |
| Debian package | signed-candidate-only |
| Public APT repository | not-active |
| OCI container | development-images-published |

The npm package is configured but not yet published. Signed Debian/APT outputs are review candidates only, and the public APT repository has not been activated. Development-channel OCI images are published independently of the gated stable release process.

## Release tooling

- Minimum npm version for trusted publishing: `11.5.1`
- Minimum npm version for staged publishing: `11.15.0`
- Publisher workflow Node.js major: 24

The publishing workflow installs the current npm CLI before staging. These values describe registry/publisher tooling, not a runtime dependency of the FORGE CLI.

## Compatibility change control

Update `support/compatibility.json` whenever the minimum runtime, CI matrix, installer coverage, package format, container base or published architectures change. Run `npm run compatibility:matrix` to preview, `npm run compatibility:matrix -- --write` to regenerate, and `npm run check:compatibility` to validate the contract and documentation drift. The normal `npm run check` gate enforces the same evidence checks.
