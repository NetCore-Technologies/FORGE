<div align="center">

<img src="assets/forge-mark.svg" alt="FORGE" width="108" />

# FORGE

**A local-first developer platform for verification, automation guardrails, and release evidence.**

Inspect your repository. Run the checks that matter. Make access decisions visible. Verify the artifacts you ship.

[Quick start](#quick-start) · [Capabilities](#capabilities) · [Control Center](#control-center) · [CLI](docs/CLI.md) · [Roadmap](ROADMAP.md) · [Security](docs/SECURITY_MODEL.md)


[![Status](https://img.shields.io/badge/status-early--development-f59e0b?style=flat-square&labelColor=0f172a)](https://github.com/manit6752025/AXIOM-AI)
[![Version](https://img.shields.io/badge/version-No--Release-f59e0b?style=flat-square&labelColor=0f172a)](https://github.com/manit6752025/AXIOM-AI/releases)
[![License](https://img.shields.io/badge/license-MIT-7c3aed?style=flat-square&labelColor=0f172a)](LICENSE)
[![Python](https://img.shields.io/badge/python-3.11%2B-3776AB?style=flat-square&labelColor=0f172a&logo=python&logoColor=white)](https://www.python.org/)
[![Local first](https://img.shields.io/badge/local--first-yes-22c55e?style=flat-square&labelColor=0f172a)](#privacy-and-safety)
[![MCP server](https://img.shields.io/badge/MCP-server-7c3aed?style=flat-square&labelColor=0f172a)](#mcp-server-for-ai-agents)


<img src="Website/assets/social-card.svg" alt="FORGE — local-first developer platform" width="100%" />

</div>

---

## Why FORGE

The work between writing code and shipping a change is scattered across terminals, CI providers, policy files, webhook tools, and release checklists. FORGE brings those workflows into one local-first command line and a lightweight browser Control Center.

It is built for developers and maintainers who want useful checks without handing their repositories to another hosted control plane. FORGE starts with inspection, makes execution explicit, and keeps a searchable record of the outcomes.

> **Inspect the project. Verify the work. Keep the evidence.**

## Capabilities

| Area | What FORGE does |
| --- | --- |
| **Repository readiness** | Inspect repository conventions, package metadata, documentation, Git state, CI permissions, immutable action references, and container posture. |
| **Verification engine** | Build project-aware check plans and run declared Node.js scripts, TypeScript checks, Python syntax/tests, Go tests/vet, Rust tests/formatting, and Maven/Gradle verification. |
| **Automation guardrails** | Evaluate tool identifiers against a default-deny policy with deterministic wildcard matching and deny-overrides behaviour. |
| **Webhook security** | Verify exact payload bytes with HMAC-SHA256; timestamped mode adds bounded clock-drift checks and a persistent replay cache. |
| **Execution evidence** | Record structured local events with correlation IDs, bounded retention, filtering, and JSON/CSV export. |
| **Control Center** | View repository readiness, local Git state, policy posture, runtime information, and recent evidence in a read-only loopback UI. |
| **Release integrity** | Prepare non-publishing release candidates, verify signed release tags and artifacts, mirror artifacts, and promote OCI aliases from verified immutable digests. |
| **Container signatures** | Sign published FORGE image digests with GitHub OIDC and verify the exact workflow identity with Cosign before release-tag promotion. |

FORGE is in active development. Its policy evaluator explains decisions but does not intercept tools or sandbox processes; project checks run with the invoking user's operating-system permissions.

## Quick start

**Requirements:** Node.js 22.14 or later and Git. FORGE has no runtime npm dependencies.

Clone the development branch and install the CLI from source:

~~~bash
git clone --branch latest/development --single-branch https://github.com/NetCore-Technologies/FORGE.git
cd FORGE
npm ci
npm link

forge --help
forge --version
~~~

Use FORGE in a project:

~~~bash
cd /path/to/your-project
forge init
forge doctor
forge inspect . --deep
forge verify . --profile standard
forge gui
~~~

The npm package is not yet publicly released. Until a tagged release is announced, use the source installation documented in [Installation](docs/INSTALLATION.md).

## Everyday workflows

### Inspect before changing a repository

~~~bash
forge inspect .
forge inspect . --deep --json
forge doctor
~~~

Inspection is static: it reads repository files and Git metadata, does not execute project scripts, and does not make network requests. Deep inspection adds checks for workflow permissions, action pinning, browser/Python CI coverage, Dockerfile runtime users, build-context exclusions, and Dependabot configuration.

### Verify a project

~~~bash
forge verify . --profile quick
forge verify . --profile standard --junit .forge/reports/verification.xml
forge verify . --failed-only --dry-run
forge verify . --failed-only
forge trace list --limit 20
~~~

Profiles are **quick**, **standard** (default), and **release**. FORGE discovers checks from project manifests and declared package scripts. It does not install compilers, dependencies, or test tools. Review project commands before execution: they run as your current user.

### Make policy decisions explicit

~~~bash
forge init
forge guard check --tool filesystem.read
forge guard allow filesystem.read
forge guard explain --tool filesystem.read
forge guard deny filesystem.read
~~~

The default policy denies tools until explicitly allowed. A matching deny always wins. The evaluator reports a decision; it is not an operating-system security boundary and does not intercept agent tool calls.

### Validate a webhook delivery

~~~bash
export FORGE_WEBHOOK_SECRET='replace-with-a-long-random-secret'
forge hooks verify ./event.json \
  --secret-env FORGE_WEBHOOK_SECRET \
  --signature 'sha256=<hex-digest>' \
  --timestamp '<unix-seconds>'
~~~

Timestamped mode signs the timestamp and original payload bytes together, rejects stale deliveries, and prevents a repeated delivery from being accepted again by the same local workspace. Legacy raw-payload HMAC mode does not provide replay protection.

### Verify the FORGE container image

Install [Cosign](https://github.com/sigstore/cosign), then verify an immutable image digest against the expected GitHub Actions workflow identity:

~~~bash
forge container verify \
  'ghcr.io/netcore-technologies/forge@sha256:<64-lowercase-hex-characters>' \
  --identity 'https://github.com/NetCore-Technologies/FORGE/.github/workflows/container-publish.yml@refs/heads/latest/development'
~~~

The verifier requires the official FORGE GHCR image, a SHA-256 digest, the GitHub Actions OIDC issuer, and the exact container-publishing workflow identity. It fails closed on missing signatures, malformed Cosign output, or a payload for a different image or digest. Verification contacts the registry and Sigstore services and records the result in local evidence.

Check the published multi-architecture index as well:

~~~bash
forge container manifest verify \
  'ghcr.io/netcore-technologies/forge@sha256:<64-lowercase-hex-characters>' \
  --platforms linux/amd64,linux/arm64
~~~

This confirms the registry index actually exposes both required architectures before signing.

## Control Center

Start the local browser interface:

~~~bash
forge gui
~~~

The Control Center binds to **127.0.0.1** and provides a read-only view of repository readiness, detected toolchains, Git state, policy status, and searchable execution evidence. FORGE prints the local URL; open that address in your browser. Choose a port with **--port N** or use **--port 0** to select a free port. Press **Ctrl-C** to stop the server.

See the [GUI guide](docs/GUI.md) for the dashboard and its security boundaries.

## How it fits together

~~~mermaid
flowchart LR
  CLI[forge CLI] --> CORE[Local FORGE modules]
  GUI[Control Center] --> API[Loopback read-only server]
  API --> CORE
  CORE --> VERIFY[Project check adapters]
  CORE --> POLICY[Policy evaluator]
  CORE --> HOOKS[Webhook verifier]
  CORE --> EVENTS[(Local evidence journal)]
  VERIFY --> EVENTS
  POLICY --> EVENTS
  HOOKS --> EVENTS
~~~

The local evidence journal stores structured outcomes and correlation IDs—not raw command output, webhook bodies, or secret values. It is useful operational history, not tamper-proof proof of execution.

## Containers

The development workflow publishes multi-platform images to GitHub Container Registry. Development images are frequently updated and are not stable releases.

~~~bash
docker pull ghcr.io/netcore-technologies/forge:latest-development
docker run --rm -v "$PWD:/workspace" -w /workspace \
  ghcr.io/netcore-technologies/forge:latest-development inspect .
docker run --rm -v "$PWD:/workspace" -w /workspace \
  ghcr.io/netcore-technologies/forge:latest-development verify . --profile standard
~~~

The image runs as an unprivileged user. Do not mount Docker sockets, host credentials, or sensitive host paths into containers that verify untrusted projects.

## Privacy and safety

- **Local by default.** Repository inspection, project checks, policy evaluation, webhook validation, and evidence storage run on your machine.
- **Network access is explicit.** Container signature verification contacts GHCR and Sigstore; local repository inspection does not.
- **Loopback only.** The Control Center binds to **127.0.0.1** and exposes fixed read-only routes.
- **No implied sandbox.** Verification commands execute with the permissions of the user who started FORGE. The guard evaluator does not enforce operating-system permissions.
- **Bounded evidence.** Event history uses size and record limits, exclusive writer locks, and atomic pruning. Secrets, webhook payloads, and child-process output are not stored.
- **Release publishing stays gated.** Candidate workflows validate artifacts without publishing. Formal npm/GitHub releases require the explicit repository release switch and configured protections.

Read the [security model](docs/SECURITY_MODEL.md) and [SECURITY.md](SECURITY.md) before using FORGE in sensitive environments. FORGE is an early-stage developer tool, not a certified security product.

## Documentation

| Guide | Description |
| --- | --- |
| [CLI reference](docs/CLI.md) | Commands, options, profiles, event history, policies, hooks, and container verification. |
| [GUI guide](docs/GUI.md) | Control Center startup, routes, and local access model. |
| [Installation](docs/INSTALLATION.md) | Source installation, platform installers, and Debian package candidates. |
| [Compatibility](docs/COMPATIBILITY.md) | Runtime, operating-system, architecture, and distribution support evidence. |
| [Security model](docs/SECURITY_MODEL.md) | Trust boundaries, controls, and limitations. |
| [Release process](docs/RELEASES.md) | Candidate validation, approval gates, signatures, and promotion. |
| [Roadmap](ROADMAP.md) | The 1,000-feature implementation backlog and completion criteria. |
| [Contributing](CONTRIBUTING.md) | Development setup and pull-request expectations. |
| [Support](docs/SUPPORT.md) | Diagnostics and support guidance. |

## Development

~~~bash
npm ci
npm run check
npx --yes eslint@9.39.1 bin src scripts test
npm pack --dry-run
~~~

The checks cover CLI behaviour, unit tests, website and documentation integrity, roadmap consistency, release artifacts, compatibility metadata, and reproducible packaging. CI additionally exercises Node.js 22 and 24, shell installers, Python and native-language adapters, Playwright browser flows, and cross-platform package archives.

Pull requests should include tests and documentation for user-facing changes. Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md) before contributing. Report vulnerabilities privately using [SECURITY.md](SECURITY.md).

## Community

- [Report a bug](https://github.com/NetCore-Technologies/FORGE/issues/new?template=bug_report.yml)
- [Request a feature](https://github.com/NetCore-Technologies/FORGE/issues/new?template=feature_request.yml)
- [Join discussions](https://github.com/NetCore-Technologies/FORGE/discussions)

## License

FORGE is released under the [MIT License](LICENSE).

<div align="center">

<sub>Built with care by <a href="https://github.com/NetCore-Technologies">NetCore Technologies</a>. If FORGE helps your workflow, consider giving the project a star.</sub>

</div>
