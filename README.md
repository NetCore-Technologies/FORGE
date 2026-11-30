<div align="center">

<img src="assets/forge-mark.svg" alt="FORGE mark" width="112" />

# FORGE

**A forge for your developer workflow.**

A local-first developer workbench for project verification, automation guardrails, webhook signature validation and execution evidence.

[Website](https://netcore-technologies.github.io/FORGE/) · [CLI reference](docs/CLI.md) · [Security model](docs/SECURITY_MODEL.md) · [Roadmap](https://netcore-technologies.github.io/FORGE/roadmap.html) · [Community](https://github.com/NetCore-Technologies/FORGE/discussions)

[![CI](https://github.com/NetCore-Technologies/FORGE/actions/workflows/ci.yml/badge.svg)](https://github.com/NetCore-Technologies/FORGE/actions/workflows/ci.yml)
[![GitHub stars](https://img.shields.io/github/stars/NetCore-Technologies/FORGE?style=flat-square&color=ff9248)](https://github.com/NetCore-Technologies/FORGE/stargazers)
[![GitHub forks](https://img.shields.io/github/forks/NetCore-Technologies/FORGE?style=flat-square&color=75d8bd)](https://github.com/NetCore-Technologies/FORGE/forks)
[![License: MIT](https://img.shields.io/badge/license-MIT-8be0c0?style=flat-square)](LICENSE)
[![Node.js 22.14+](https://img.shields.io/badge/node-%3E%3D22.14-ff9a5a?style=flat-square)](https://nodejs.org/)

</div>

---

FORGE is a local-first developer workbench for small teams and maintainers who want dependable project checks, visible repository health and clearer automation boundaries without adopting another hosted control plane.

Start with a static repository inspection, then run real project checks. Keep access decisions explicit, validate webhook signatures and inspect the local evidence that the commands create.

> **Inspect the project. Verify the work. Keep the evidence.**

<div align="center">
  <img src="Website/assets/social-card.svg" alt="FORGE — local-first developer workbench" width="100%" />
</div>

## Current capabilities

| Command | What it does | Status |
| --- | --- | --- |
| `forge init` | Creates `.forge/config.json`, a default-deny policy and local JSONL event log. | Available in source |
| `forge doctor` | Checks Node.js, Git, project manifests and FORGE config/policy validity. | Available in source |
| `forge inspect .` | Audits open-source repository readiness without executing project scripts or making network calls. | Available in source |
| `forge gui` | Starts the read-only local Control Center on loopback with project health, policy metadata and local activity. | Available in source |
| `forge verify .` | Runs discovered `lint`, `typecheck`, `test` and `build` scripts in npm, pnpm, Yarn or Bun projects. | Available in source |
| `forge guard check --tool NAME` | Evaluates a tool name against explicit allow/deny lists; deny takes precedence. | Available in source |
| `forge hooks verify FILE` | Verifies a raw webhook payload using HMAC-SHA256 and an environment-provided secret. | Available in source |
| `forge trace list` | Displays recent local verification, guard and webhook events. | Available in source |

The CLI is intentionally dependency-free at runtime. It requires Node.js 22.14 or later.

## Install and run

The package metadata and npm release workflow are configured. The public npm release is not yet published; use the repository source until a release is announced.

```bash
git clone https://github.com/NetCore-Technologies/FORGE.git
cd FORGE
npm ci
npm link

forge --help
forge init
forge doctor
forge inspect .
forge gui
forge verify .
```

Once published, the intended install command is:

```bash
npm install --global @netcore-technologies/forge
```

## Example workflows

### Verify a Node.js project

```bash
forge verify .
forge trace list --limit 10
```

`forge verify` discovers only the supported scripts that exist in `package.json`, in the order `lint`, `typecheck`, `test`, `build`. It does not install dependencies. **Review a project's package scripts before running verification:** those scripts are executable code and are run because you explicitly invoked the command.

### Make tool access explicit

```bash
forge init
forge guard check --tool filesystem.read   # denied by default
forge guard allow filesystem.read
forge guard check --tool filesystem.read   # allowed
forge guard deny filesystem.read
forge guard check --tool filesystem.read   # denied; explicit deny wins
```

The guard command is a policy decision evaluator. It does not yet intercept agent tool calls, sandbox processes or enforce operating-system permissions. Do not use it as a standalone security boundary.

### Validate a webhook signature

```bash
export FORGE_WEBHOOK_SECRET='replace-with-a-long-random-secret'
forge hooks verify ./event.json \
  --secret-env FORGE_WEBHOOK_SECRET \
  --signature 'sha256=<hex-digest>'
```

The verifier checks the exact bytes in the payload file. It limits payload size to 5 MiB, compares digests in constant time and never writes the payload or secret into the event log.

## Local project data

`forge init` creates a `.forge/` directory:

```text
.forge/
├── config.json       # local project settings
├── policy.json       # default-deny tool policy
└── events.jsonl      # structured outcomes; no raw command output
```

Keep this directory under the same access controls as the project. It may contain project names, timestamps and tool identifiers. Decide whether it belongs in version control based on your team's needs; do not commit secrets.

## Development

```bash
npm install
npm run check
npm pack --dry-run
```

The check suite validates JavaScript syntax, website page/link consistency and CLI behaviour. Pull requests should include tests and documentation for user-facing changes. See [CONTRIBUTING.md](CONTRIBUTING.md), [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) and the [FORGE growth playbook](docs/GROWTH_PLAYBOOK.md).

## Architecture and direction

The local Control Center is available with `forge gui`. It currently provides a read-only view of repository readiness, local policy metadata and recorded activity. It does not run commands or change project files. Webhook listener/replay, enforceable agent execution boundaries, broader language adapters and team services remain planned work—not current features. See the [public roadmap](https://netcore-technologies.github.io/FORGE/roadmap.html).

## Security

Read [SECURITY.md](SECURITY.md) for private vulnerability reporting and [docs/SECURITY_MODEL.md](docs/SECURITY_MODEL.md) for the current feature boundaries. FORGE is early development and is not certified or represented as production security enforcement.

## Community

FORGE welcomes focused bug reports, feature proposals, documentation improvements and tested pull requests. When FORGE is useful to your work, a GitHub star helps other developers discover it; please only star projects you genuinely want to follow. Please read the [Code of Conduct](CODE_OF_CONDUCT.md) and [Accessibility statement](ACCESSIBILITY.md) before contributing.

## License

FORGE is released under the [MIT License](LICENSE).
