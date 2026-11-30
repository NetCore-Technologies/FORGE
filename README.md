<div align="center">

<img src="assets/forge-mark.svg" alt="FORGE mark" width="112" />

# FORGE

**A forge for your developer workflow.**

A local-first developer workbench for project verification, automation guardrails, webhook signature validation and execution evidence.

[Website](https://netcore-technologies.github.io/FORGE/) · [Install FORGE](https://netcore-technologies.github.io/FORGE/install.html) · [CLI reference](docs/CLI.md) · [Security model](docs/SECURITY_MODEL.md) · [Roadmap](https://netcore-technologies.github.io/FORGE/roadmap.html) · [Community](https://github.com/NetCore-Technologies/FORGE/discussions)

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
| `forge doctor` | Checks Node.js, Git, Python, Go, Rust, Docker and FORGE config/policy validity. | Available in source |
| `forge config migrate` / `config set` | Migrates settings and configures verification profiles and evidence retention. | Available in source |
| `forge inspect . --deep` | Audits repository readiness, CI permissions, immutable action pins and container security posture without executing code or making network calls. | Available in source |
| `forge gui` | Starts the read-only local Control Center with readiness, Git state, searchable evidence, dry-run verification planning and a read-only policy playground. | Available in source |
| `forge verify . --profile standard` | Runs language-aware quality plans for Node.js, TypeScript, Python, Java/Maven, Java/Gradle, Go and Rust projects; optional CSS, HTML and shell linters can be bound through declared package scripts. | Available in source |
| `forge guard explain --tool NAME` | Explains the matching policy rule and decision without mutating policy. | Available in source |
| `forge guard check --tool NAME` | Evaluates a tool name against explicit allow/deny lists; deny takes precedence. | Available in source |
| `forge hooks verify FILE` | Verifies raw HMAC signatures or timestamped, replay-protected webhook deliveries. | Available in source |
| `forge trace list` / `trace prune` | Filters, exports and safely retains correlated local execution evidence. | Available in source |

The CLI is intentionally dependency-free at runtime. It requires Node.js 22.14 or later.

## Install and run

The package metadata and npm release workflow are configured. The public npm release is not yet published; use the repository source until a release is announced.

Use the source installers in [docs/INSTALLATION.md](docs/INSTALLATION.md) for development builds on Unix-like systems and Windows. The Debian package and signed APT metadata can be built as review candidates, but the public APT repository is not active until its key is published and pinned.

Maintainers can run the **Release candidate readiness (no publish)** workflow to validate the package manifest, lockfile and version-matched `CHANGELOG.md`, inspect the npm archive contents, run the dependency audit, and preserve an SBOM plus verified checksums as a review artifact. This workflow does not publish. An optional release tag is accepted only after verification as an annotated tag signed by the pinned release fingerprint. A separate manual **Signed APT repository candidate (no publish)** workflow also produces a review artifact only. Tag-based GitHub Release and npm publishing remain disabled unless the repository variable `FORGE_RELEASE_ENABLED` is explicitly set to `true` after approval. Formal releases require detached `.asc` signatures for the package, SBOM and checksum manifest; add the public key, pinned fingerprint, private-key and passphrase settings only when your real signing key is ready.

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
forge verify . --only node:lint,node:test --timeout 300 --junit .forge/reports/verification.xml
forge verify . --failed-only --dry-run
forge verify . --failed-only
forge verify . --stream-json
forge trace list --limit 10
```

`forge verify` creates a deterministic plan from the detected project manifests. Use `--only node:lint,node:test` to run only the named checks in the detected plan. Use `--failed-only --dry-run` to preview and `--failed-only` to rerun checks that failed or errored in the most recent verification; it refuses to guess when there is no failed run. Use `--retries 2` to recover from temporary OS process-launch resource errors (ordinary command failures and timeouts are not retried). Use `--timeout 300` to raise the default per-check timeout to five minutes (valid range: 1–1800 seconds). Supply `--junit .forge/reports/verification.xml` to emit a CI-compatible JUnit XML report; failures and process errors are distinguished, command output is excluded from the report, and symlink destinations are rejected. Node.js projects run declared profile scripts; Python projects receive a source syntax pass and, where tests exist, `pytest`; Go projects use `go test` and `go vet`; Rust projects use `cargo test`, format checks and release-profile `clippy`. Profiles are `quick`, `standard` (default) and `release`. FORGE does not install toolchains or dependencies. **Review every project command before running verification:** checks execute with the invoking user's privileges.

### Make tool access explicit

```bash
forge init
forge guard check --tool filesystem.read   # denied by default
forge guard allow filesystem.read
forge guard check --tool filesystem.read   # allowed
forge guard deny filesystem.read
forge guard check --tool filesystem.read   # denied; explicit deny wins
```

Policy version 2 supports exact names and `*` / `?` wildcards. More specific matches are reported by `forge guard explain`; an explicit deny always overrides any allow. The guard remains a policy decision evaluator: it does not intercept agent tool calls, sandbox processes or enforce operating-system permissions. Do not use it as a standalone security boundary.

### Validate a webhook signature

```bash
export FORGE_WEBHOOK_SECRET='replace-with-a-long-random-secret'
forge hooks verify ./event.json \
  --secret-env FORGE_WEBHOOK_SECRET \
  --signature 'sha256=<hex-digest>'
```

The verifier checks the exact bytes in the payload file. It limits payload size to 5 MiB, compares digests in constant time and never writes the payload or secret into the event log.

## Container image

The development branch and version tags are configured to publish multi-platform OCI images to GitHub Container Registry. After the publishing workflow completes, run the CLI against a mounted workspace:

```bash
docker pull ghcr.io/netcore-technologies/forge:latest-development
docker run --rm -v "$PWD:/workspace" -w /workspace ghcr.io/netcore-technologies/forge:latest-development inspect .
docker run --rm -v "$PWD:/workspace" -w /workspace ghcr.io/netcore-technologies/forge:latest-development verify . --profile standard
```

The container runs as the unprivileged `node` user. Project verification commands execute with the container user's permissions; do not mount Docker sockets, host credentials or sensitive paths into untrusted project containers.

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

The check suite validates JavaScript syntax, website page/link consistency and CLI behaviour. Pull requests should include tests and documentation for user-facing changes. See [installation instructions](docs/INSTALLATION.md), [CONTRIBUTING.md](CONTRIBUTING.md), [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) and the [FORGE growth playbook](docs/GROWTH_PLAYBOOK.md).

## Architecture and direction

The local Control Center is available with `forge gui`. It provides repository readiness, detected project toolchains, local Git branch/worktree metadata, policy status and searchable/filterable event history. It remains read-only: it does not run commands or change project files. Webhook listener/replay, enforceable agent execution boundaries, advanced adapters and team services remain planned work—not current features. See the [public roadmap](https://netcore-technologies.github.io/FORGE/roadmap.html).

## Security

Read [SECURITY.md](SECURITY.md) for private vulnerability reporting and [docs/SECURITY_MODEL.md](docs/SECURITY_MODEL.md) for the current feature boundaries. FORGE is early development and is not certified or represented as production security enforcement.

## Community

FORGE welcomes focused bug reports, feature proposals, documentation improvements and tested pull requests. When FORGE is useful to your work, a GitHub star helps other developers discover it; please only star projects you genuinely want to follow. Please read the [Code of Conduct](CODE_OF_CONDUCT.md) and [Accessibility statement](ACCESSIBILITY.md) before contributing.

## License

FORGE is released under the [MIT License](LICENSE).

Use `forge verify --retry-budget node:lint=2,node:test=1` for per-check transient spawn retry budgets.

Formal publishing also verifies the signed SLSA provenance of every archive, SBOM, checksum and detached signature against the repository, release tag and exact publishing workflow before it publishes.

Release checks enforce compressed/unpacked package size ceilings and compare two independent `npm pack --ignore-scripts` archives byte-for-byte before candidate or publishing workflows can pass.

Release-note fragments live in `changes/unreleased/`. Use `npm run release:notes -- --version 0.2.0 --date YYYY-MM-DD` to preview a versioned changelog entry; `--write` is explicit and required to modify `CHANGELOG.md`.

The release preflight also checks a bounded Actions-artifact retention policy (14 days for release candidates, 7 for packaging validation, and 14 for signed APT candidates).

For a manually reviewed candidate version, the release-readiness workflow can check npm registry availability using `npm run check:registry -- --version VERSION`; this is read-only and does not reserve or publish the version.


### Replicate verified release candidates

Create two pre-provisioned, empty or previously mirrored directories and run:

```bash
mkdir -p /mnt/forge-mirror-a /mnt/forge-mirror-b
npm run mirror:artifacts -- dist /mnt/forge-mirror-a /mnt/forge-mirror-b
npm run verify:mirror -- /mnt/forge-mirror-a
```

The command verifies the source bundle first, rejects nested or symlinked directories and unrelated destination files, refuses conflicting overwrites, verifies each replica, and rolls back files it created if any destination fails. Re-running an identical mirror is safe and idempotent. Signed bundles are signature-verified when `FORGE_REQUIRE_ARTIFACT_SIGNATURES=true` and the pinned fingerprint is provided. This currently mirrors to local mounted directories; S3 and other remote storage adapters are separate future work.

Each replica has a deterministic `MIRROR_DIRECTORY.forge-mirror.json` sidecar. Run `npm run verify:mirror -- MIRROR_DIRECTORY` to re-check package identity, the exact file set, sizes, digests and detached signer fingerprints against the live replica.

The npm release job validates its GitHub OIDC JWT signature, npm:registry.npmjs.org audience and exact tagged workflow identity before it requests publication.


### Verify release environment protection

The `npm` and `release` workflows validate reviewer/self-review protections and the `v*.*.*` deployment pattern with a read-only GitHub Actions API call before publishing. Configure both environments in repository Settings → Environments, then use the manual **Release environment audit** workflow to check them before any release tag is created. No repository settings are modified by this audit.

The gated npm and GitHub Release jobs also inspect the current workflow run's reviewer-approval history and require an approved reviewer distinct from the release-tag pusher before publication.

Release publication uses two separate protected GitHub Environment approvals and requires two different reviewer IDs before any package or GitHub Release artifact can be published.


## Compatibility

See the [platform and runtime compatibility matrix](docs/COMPATIBILITY.md) for verified Node.js versions, operating-system evidence, container architectures and current distribution availability. The matrix distinguishes automated runtime testing from documented-but-not-verified installer support and review-only package candidates.
