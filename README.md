<p align="center">
  <img src="assets/forge-banner.svg" alt="FORGE: Verify it. Prove it. Ship it." width="100%">
</p>

<div align="center">

<<<<<<< HEAD
[![Status](https://img.shields.io/badge/status-beta-f59e0b?style=flat-square&labelColor=0f172a)](https://github.com/NetCore-Technologies/FORGE)
[![Version](https://img.shields.io/badge/version-v0.0.1-beta-1-f59e0b?style=flat-square&labelColor=0f172a)](https://github.com/NetCore-Technologies/FORGE/releases)
[![License](https://img.shields.io/badge/license-MIT-7c3aed?style=flat-square&labelColor=0f172a)](docs/LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22.14%2B-339933?style=flat-square&labelColor=0f172a&logo=node.js&logoColor=white)](https://nodejs.org/)
[![Local first](https://img.shields.io/badge/local--first-yes-22c55e?style=flat-square&labelColor=0f172a)](#security-model)
=======
[![Status](https://img.shields.io/badge/status-early--development-f59e0b?style=for-the-badge&labelColor=0f172a)](https://github.com/NetCore-Technologies/FORGE)
[![Node.js](https://img.shields.io/badge/Node.js-22.14%2B-339933?style=for-the-badge&labelColor=0f172a&logo=node.js&logoColor=white)](https://nodejs.org/)
[![License](https://img.shields.io/badge/license-MIT-7c3aed?style=for-the-badge&labelColor=0f172a)](docs/LICENSE)
[![Local first](https://img.shields.io/badge/local--first-yes-22c55e?style=for-the-badge&labelColor=0f172a)](#security-model)

**[Website](https://netcore-technologies.github.io/FORGE/)** ·
**[Platform](https://netcore-technologies.github.io/FORGE/platform.html)** ·
**[CLI](https://netcore-technologies.github.io/FORGE/cli.html)** ·
**[Downloads](https://netcore-technologies.github.io/FORGE/install.html)** ·
**[Roadmap](https://netcore-technologies.github.io/FORGE/roadmap.html)**
>>>>>>> edeadd0 (Refine Docs)

</div>

<p align="center">
  <b>If FORGE looks useful, a ⭐ on the repo helps more people find it.</b>
</p>

---

## Why FORGE?

A green build doesn't mean a change is ready to ship. Test coverage, tool permissions, automation policy, webhook authenticity, container provenance and release artifacts all matter, and today they live in separate tools and hosted services.

**FORGE puts them in one place, on your machine.** It checks your repo, runs your project's own verification, makes automation decisions inspectable, validates signed data and records what happened. It works next to your current languages, build systems and CI. No hosted control plane, and your code never leaves your laptop.

<p align="center">
  <img src="assets/forge-capabilities.svg" alt="FORGE capabilities" width="100%">
</p>

## Highlights

- **Local-first.** Analysis, verification, policy, webhook checks and evidence all run on your machine.
- **Works with your stack.** Uses project-native tooling for JavaScript and TypeScript, Python, Go, Rust and Java. It never silently installs compilers or rewrites your config.
- **Default-deny policy.** Every tool decision is explicit and explainable, and deny always overrides allow.
- **Evidence, not vibes.** Structured events with correlation IDs, bounded retention and machine-readable export. No secrets or child-process output are stored.
- **Release integrity built in.** Signed tags, artifact bundles, provenance, immutable container digests and rollback evidence.
- **Honest by design.** FORGE documents what it does not do, including that it is not a sandbox.

## Quick start

FORGE is pre-release and not yet published to npm, so run it from source. You need **Node.js 22.14 or later**.

```bash
git clone https://github.com/NetCore-Technologies/FORGE.git
cd FORGE
npm start
```

`npm start` launches the Control Center, an authenticated workspace that listens on loopback only.

Prefer the command line? Plan and run verification for the current project:

```bash
node bin/forge.js engine plan
node bin/forge.js engine run
```

Run the full project check suite:

```bash
npm run check
```

## How it works

<p align="center">
  <img src="assets/forge-architecture.svg" alt="FORGE architecture diagram" width="100%">
</p>

| Component | Job |
| --- | --- |
| **Command interface** | Entry point for inspection, verification, policy, webhooks and releases. |
| **Backend adapters** | Detect each ecosystem and build a verification plan, separate from process execution. |
| **Execution coordinator** | Runs checks with consistent timeouts, retries, cancellation and result reporting. |
| **Policy evaluator** | Turns tool access requests into explicit allow or deny decisions. |
| **Evidence journal** | Stores bounded event metadata and outcomes. |
| **Control Center** | Local workspace for readiness, approved execution, traces, guarded edits, policy and release preflight. |
| **Supply-chain controls** | Check identities, signatures, checksums, attestations and container digests before promotion. |

## Supported ecosystems

| Ecosystem | What FORGE coordinates |
| --- | --- |
| **JavaScript and TypeScript** | Package-manager scripts and local TypeScript compiler config |
| **Python** | Syntax validation, test discovery and configured static analysis |
| **Go** | Package tests, vetting and race-enabled release checks |
| **Rust** | Cargo tests, formatting validation and release linting |
| **Java** | Maven verification and Gradle checks, wrappers preferred |

Checks run with your user's permissions using tools already in your environment.

## Security model

FORGE is local-first by design, and its limits are part of the product:

| FORGE does | FORGE does not |
| --- | --- |
| Run analysis, verification and evidence storage on your machine | Send repository contents to a FORGE service |
| Keep the Control Center on loopback | Expose a hosted workspace |
| Report policy decisions | Intercept external agent tools |
| Record operational history | Claim tamper-proof proof of execution |
| Run checks as the current OS user | Act as a sandbox |

Read the full [security model](docs/SECURITY_MODEL.md). To report a vulnerability, see [SECURITY.md](docs/SECURITY.md).

## Project status

FORGE is in **active pre-release development**. Stable release assets, npm publication and the public APT repository are held behind release-authorization, signing and deployment gates, and a configured package is never treated as a published release.

The development container channel publishes Linux AMD64 and ARM64 images. The [compatibility record](docs/COMPATIBILITY.md) and release history are the source of truth for platform and distribution status. See the [roadmap](docs/ROADMAP.md) for what's next.

## Documentation

| Guide | What's inside |
| --- | --- |
| [CLI reference](docs/CLI.md) | Commands and supported operations |
| [Control Center](docs/GUI.md) | Local interface and access model |
| [Installation](docs/INSTALLATION.md) | Runtimes, platforms and distribution |
| [Compatibility](docs/COMPATIBILITY.md) | Platform validation evidence |
| [Language backends](docs/BACKENDS.md) | Adapter architecture |
| [Releases](docs/RELEASES.md) and [Rollback](docs/ROLLBACK.md) | Authorization, signing and recovery |
| [Roadmap](docs/ROADMAP.md) | Scope and implementation status |

## Contributing

Contributions are welcome. Read the [contribution policy](docs/CONTRIBUTING.md) first, then open an issue or pull request. Before you push, run:

```bash
npm run check
```

## License

FORGE is open source under the [MIT License](docs/LICENSE), maintained by **[NetCore Technologies](https://github.com/NetCore-Technologies)**.

<p align="center">
  <img src="assets/forge-logo.svg" alt="FORGE" width="56" height="56"><br>
  <sub>Verify it. Prove it. Ship it.</sub>
</p>
