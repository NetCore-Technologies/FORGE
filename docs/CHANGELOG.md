# Changelog

All notable changes to FORGE are documented here. Entries remain marked as unreleased until a versioned GitHub Release and package publication have actually been approved and completed.

## [0.0.1] - Unreleased

### Added
- Machine-readable release compatibility matrix cross-checked against runtime manifests, CI, installers, Debian candidates and OCI publication.
- Per-release support-window registry, generated support-status page and signed-tag release gates for full maintenance and security-fix deadlines.
- Structured deprecation lifecycle registry with semantic-version/date validation, deterministic notice generation and a CI drift gate.
- Local-first Node.js CLI for repository inspection, environment diagnostics, configuration management, policy explanations and a loopback-only Control Center.
- Deterministic verification plans for Node.js, Python, Go and Rust projects, with dry-run previews and bounded per-check timeouts.
- Named-check selection, evidence-backed failed-check reruns, bounded retries for transient process-launch errors and JUnit XML reporting.
- Default-deny policy evaluation with wildcard allow/deny rules, explicit explanations and a read-only policy playground.
- GitHub Actions OIDC JWT signature, audience and exact npm release-workflow identity validation before registry publication.
- Read-only auditing of protected npm and GitHub Release environments before publishing.
- Verification of current workflow-run reviewer approval evidence before publishing.
- Two-person independent release authorization across the npm and release environments.
- Timestamped webhook signature validation, replay protection and bounded local execution evidence.
- A 1,000-item roadmap with stable feature identifiers and an automated 20-domain integrity check.
- Non-publishing release-candidate preflight with package inspection, SPDX SBOM generation, SHA-256 checksums and independent offline artifact-bundle verification.
- GPG detached ASCII-armored signatures for package, SBOM and checksum artifacts, with a pinned-fingerprint verifier and ephemeral-key CI validation.

### Changed
- The Control Center now supports reviewed verification plans, confirmed project execution, cancellation, local traces and deployment preflight; it also previews the equivalent CLI command before execution.
- Verification results include correlation identifiers, check statuses, attempt counts and retry metadata.

### Security
- Formal release tags must be strictly newer than every prior semantic version tag merged into stable `main`.
- Signed release tags are rejected unless their target commit is already merged into the stable `main` branch.
- Tag-based npm and GitHub Release publishing are disabled unless the explicit repository variable FORGE_RELEASE_ENABLED is set to true.
- Package archive preflight rejects traversal paths, development-only files and common secret-file extensions.
- Release workflows use scoped permissions, a protected npm environment and OIDC trusted publishing rather than a stored npm write token.

- SLSA build provenance is independently verified for each signed release subject against its source tag and publishing workflow.
- Package size regression budgets and independent byte-for-byte npm archive reproducibility checks.
- Structured release-note fragments, deterministic changelog aggregation and migration requirements for declared breaking changes.

- Bounded release-artifact retention policy with fail-closed workflow validation.

- Read-only npm registry version-availability preflight with bounded retries and fail-closed unknown states.
