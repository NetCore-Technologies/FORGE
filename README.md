# FORGE

<p align="center">
  <img src="assets/forge-mark.svg" alt="FORGE" width="76" height="76">
</p>

<h3 align="center">A local-first platform for software verification and release integrity.</h3>

<p align="center">
  FORGE brings repository analysis, project verification, automation policy, webhook security,
  execution evidence and software delivery controls into one developer platform.
</p>

<div align="center">

[![Status](https://img.shields.io/badge/status-early--development-f59e0b?style=flat-square&labelColor=0f172a)](https://github.com/NetCore-Technologies/FORGE)
[![Version](https://img.shields.io/badge/version-no--release-f59e0b?style=flat-square&labelColor=0f172a)](https://github.com/NetCore-Technologies/FORGE/releases)
[![License](https://img.shields.io/badge/license-MIT-7c3aed?style=flat-square&labelColor=0f172a)](docs/LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22.14%2B-339933?style=flat-square&labelColor=0f172a&logo=node.js&logoColor=white)](https://nodejs.org/)
[![Local first](https://img.shields.io/badge/local--first-yes-22c55e?style=flat-square&labelColor=0f172a)](#security-model)

</div>
<p align="center">
  <a href="https://netcore-technologies.github.io/FORGE/">Website</a>
  · <a href="https://netcore-technologies.github.io/FORGE/platform.html">Platform</a>
  · <a href="https://netcore-technologies.github.io/FORGE/cli.html">CLI</a>
  · <a href="https://netcore-technologies.github.io/FORGE/install.html">Downloads</a>
  · <a href="https://netcore-technologies.github.io/FORGE/roadmap.html">Roadmap</a>
  · <a href="https://github.com/NetCore-Technologies/FORGE/issues">Issues</a>
</p>

---

## Overview

Software delivery depends on more than a successful build. Repository conventions, test coverage, tool permissions, automation policies, webhook authenticity, container provenance and release artifacts all affect whether a change is ready to ship. These concerns are often split across unrelated utilities and hosted services.

FORGE brings them together in a single local-first developer platform. It analyses repository structure and delivery configuration, coordinates project-native verification, makes automation-policy decisions inspectable, validates signed data and records structured evidence from local operations.

FORGE is designed to sit alongside a team's existing languages, build systems and CI provider. It does not require a hosted control plane or transfer repository contents to a FORGE service.

## Platform capabilities

| Capability | Platform role |
| --- | --- |
| **Repository intelligence** | Evaluates project structure, manifests, documentation, Git state, CI permissions, workflow action pinning, container configuration and delivery posture. |
| **Verification engine** | Detects project ecosystems and coordinates declared checks across JavaScript and TypeScript, Python, Go, Rust, and Java build systems. |
| **Automation policy** | Provides a default-deny policy evaluator with deterministic tool matching, explicit allow/deny decisions and deny-overrides semantics. |
| **Webhook integrity** | Validates HMAC-SHA256 signatures against the original payload bytes, with timestamp validation and replay protection in timestamped mode. |
| **Execution evidence** | Maintains structured local events with correlation identifiers, bounded retention, filtering and machine-readable exports. |
| **Local model inference and evaluation** | Connects to loopback Ollama with bounded requests and telemetry; evaluates user-owned benchmark datasets with per-case results, latency percentiles and thresholded quality gates. |
| **Control Center** | Provides an authenticated loopback workspace for project readiness, approved execution, traces, guarded editing, policy configuration and release preflight. |
| **Release integrity** | Validates release candidates, signed tags and artifact bundles; records provenance and supports controlled artifact mirroring and rollback evidence. |
| **Container trust** | Verifies immutable OCI image digests and multi-platform manifests, with Cosign identity checks tied to the official GitHub Actions publishing workflow. |

## Verification and language backends

The verification engine uses project-native tooling rather than replacing the build systems maintained by each ecosystem. It recognises common project manifests and build entry points across:

- **JavaScript and TypeScript** — package-manager scripts and local TypeScript compiler configuration.
- **Python** — source syntax validation, test discovery and project-configured static analysis.
- **Go** — package tests, vetting and race-enabled release checks.
- **Rust** — Cargo test targets, formatting validation and release linting.
- **Java** — Maven verification and Gradle checks, with project wrappers preferred when available.

Checks run with the permissions of the invoking user and use the tools already available in the project environment. FORGE does not silently install compilers, fetch dependencies or rewrite project configuration. The execution layer applies bounded timeouts, cancellation, output limits and structured result reporting.

## System design

FORGE is organised around a small local execution core:

- **Command interface** — the primary entry point for repository inspection, verification, policy evaluation, webhook validation and release operations.
- **Backend adapters** — language- and ecosystem-specific project detection and verification plans, separated from process execution.
- **Execution coordinator** — runs declared checks with consistent timeout, retry, cancellation and result semantics.
- **Policy evaluator** — resolves tool access requests into explicit decisions without claiming to enforce operating-system isolation.
- **Evidence journal** — stores bounded event metadata and verification outcomes without persisting secrets, webhook payloads or child-process output.
- **Control Center** — provides an authenticated multi-page local workspace for readiness inspection, project-script execution, verification runs, trace analysis, guarded file edits, credentials, policy configuration and deployment preflight.
- **Supply-chain controls** — validate release identities, signatures, checksums, attestations and immutable container digests before promotion.

The architecture favours small, auditable components and explicit trust boundaries. Local inspection remains separate from network-dependent operations such as registry and signature verification.

## Security model

FORGE is local-first by design. Repository analysis, project verification, policy evaluation, webhook validation and evidence storage operate on the developer's machine. The Control Center listens on loopback rather than exposing a hosted workspace.

FORGE is not a sandbox. Verification commands execute as the current operating-system user, and the policy evaluator reports decisions rather than intercepting external agent tools. The evidence journal is operational history, not tamper-proof proof of execution. These boundaries are part of the product's security model, not hidden implementation details.

## Distribution and project status

FORGE is in active pre-release development. Its CLI targets Node.js 22.14.0 or later. Linux, macOS and Windows are represented in the project's compatibility and installer work; platform support claims are tied to the validation evidence recorded in the repository.

The development OCI channel publishes Linux AMD64 and ARM64 images. Stable release assets, npm publication and the public APT repository remain governed by the project's release-authorization, signing and deployment gates. A configured package or candidate artifact is not treated as a published release.

The repository's compatibility record and release history are the source of truth for current platform and distribution availability.

## Project resources

| Resource | Description |
| --- | --- |
| [Project website](https://netcore-technologies.github.io/FORGE/) | Product overview and platform information |
| [CLI reference](docs/CLI.md) | Command surface and supported operations |
| [Control Center](docs/GUI.md) | Local interface and access model |
| [Installation and compatibility](docs/INSTALLATION.md) · [Compatibility](docs/COMPATIBILITY.md) · [Language backends](docs/BACKENDS.md) | Supported runtimes, platforms, distribution status and adapter architecture |
| [Security model](docs/SECURITY_MODEL.md) · [Security policy](docs/SECURITY.md) | Trust boundaries and vulnerability reporting |
| [Release process](docs/RELEASES.md) · [Rollback model](docs/ROLLBACK.md) | Release authorization, signing and recovery |
| [Roadmap](docs/ROADMAP.md) | Product scope and implementation status |
| [Contributing](docs/CONTRIBUTING.md) | Project contribution policy |

## Project

FORGE is an open-source project maintained by **NetCore Technologies** and distributed under the [MIT License](docs/LICENSE).

- Website: [netcore-technologies.github.io/FORGE](https://netcore-technologies.github.io/FORGE/)
- Source: [github.com/NetCore-Technologies/FORGE](https://github.com/NetCore-Technologies/FORGE)
- Security reports: [SECURITY.md](docs/SECURITY.md)
