# FORGE execution engine

The engine is the shared local execution path behind `forge engine` and the Control Center. It is deterministic project tooling, not a hosted inference service and not a sandbox for untrusted programs.

## Pipeline

1. **Discover** — inspect supported project manifests and toolchains.
2. **Infer** — build a named verification plan from the selected profile and project-native adapters.
3. **Execute** — run the approved checks as local operating-system processes with bounded captured output, timeouts, process-tree cancellation, transient spawn-error retries and structured step events.
4. **Evaluate** — normalize check outcomes into a score, verdict and quality-gate decision. A run with no checks cannot pass the quality gate.
5. **Trace** — append ordered, timestamped events to `.forge/traces/<trace-id>.jsonl` and write one summary record to `.forge/events.jsonl`.
6. **Deploy preflight** — inspect package metadata, verification evidence, worktree state, release workflow, APT pipeline, published signing pins and approval requirements.

## Lockfile integrity preflight

For npm workspaces, FORGE inspects an existing `npm-shrinkwrap.json` or `package-lock.json` while constructing the verification plan. It compares the root package name, version and dependency declarations, validates package paths and dependency resolution, and requires strong SRI digests for remote HTTPS tarballs. A failed preflight stops planning before the execution scheduler can spawn checks or lifecycle hooks. Inspection is local, bounded and does not install packages or contact a registry.

The release deployment plan also includes lockfile integrity as a required gate for npm, Debian, OCI and APT targets. Public publication remains a separate protected, human-approved operation.

## Manual approval checkpoints

A workspace may require an explicit owner decision before any verification check or lifecycle hook starts. Set the policy in `package.json`:

```json
{
  "forge": {
    "verification": {
      "requireApproval": true
    }
  }
}
```

When enabled, FORGE refuses to start verification without an approval receipt. `forge verify --dry-run` and `forge engine plan` remain available so the owner can inspect the exact plan first. Then use `forge verify --approve`, `forge engine run --approve` or `forge profiles run NAME --approve`. The Control Center prompts the signed-in local owner after the plan has been reviewed. The Python SDK uses `run_verification(approved=True)` or `run_execution_profile(name, approved=True)` after the caller's own approval decision.

Every accepted receipt records the local approver identifier, approval method, scope and timestamp in the execution trace and evidence record. JSON, CSV and JUnit trace exports retain that attribution. Approval is a human workflow checkpoint, not an operating-system security sandbox; approved scripts still execute with the current user's permissions.



A workspace may declare pre- and post-verification hooks in `package.json`. Hooks reference existing package-script names only; they do not accept shell commands, executable paths or argument arrays from the configuration:

```json
{
  "scripts": {
    "prepare:verification": "node scripts/prepare-verification.js",
    "cleanup:verification": "node scripts/cleanup-verification.js"
  },
  "forge": {
    "hooks": {
      "preVerification": ["prepare:verification"],
      "postVerification": ["cleanup:verification"]
    }
  }
}
```

FORGE resolves the package manager from the manifest and lockfiles, validates each referenced script, and includes the exact hook names and commands in the inferred plan and plan export. A maximum of eight hooks per phase is supported. Hooks have no retry budget and execute sequentially with the configured check timeout. A failed pre-verification hook prevents project checks from starting, but post-verification cleanup hooks still run. Post hooks are skipped when the run is cancelled. Hooks count against the workspace's `maxChecksPerRun` resource budget and their results are included in the quality gate and trace.

Hook scripts execute with the current operating-system user's permissions, just like normal package scripts. Inspect their contents before enabling them. A dry-run previews discovered hooks without executing any project scripts:

```bash
forge verify . --profile quick --dry-run
forge engine plan . --profile standard
```

Running a one-off project script through the Control Center is not a verification run and does not trigger these lifecycle hooks.

## Runtime controls

- Cancellation aborts the active child and its process group on POSIX. Windows uses the direct child termination path and escalates to taskkill /T /F after the configured grace period.
- Captured stdout/stderr has a 2 MiB default byte ceiling. Exceeding the configured limit terminates the command with EOUTPUTLIMIT; successful captures retain only a bounded 4 KiB output tail for the result.
- Exit outcomes are normalized to passed, failed, error, cancelled or skipped. Non-zero exit codes are failures; spawn, timeout and output-limit errors are errors.
- Retries apply only to transient process-spawn failures (EAGAIN, EMFILE, ENFILE, ENOMEM, EINTR). Ordinary non-zero exits and timeouts are never retried. Global and per-step budgets are bounded to five retries, and the retry delay grows exponentially with bounded jitter.
- Global concurrency is bounded to 1–8 workers. The default is 1 (sequential); increasing the limit starts independent discovered checks concurrently. Returned results retain discovery order, while trace records remain chronological so the actual start, retry and completion sequence is auditable. With `failFast`, already-running work is allowed to finish, but no new checks are scheduled after a failure is observed.
- Workspaces can persist resource budgets in `.forge/config.json`: `maxConcurrency` (1–8), `maxCheckTimeoutSeconds` (1–1800), `maxOutputBytes` (1 KiB–16 MiB) and `maxChecksPerRun` (1–500). The engine enforces the values for every run, while the GUI exposes them in Settings and the CLI/Python SDK can read or update them. Legacy schema-v1 workspaces receive safe defaults; migrate to schema v2 before editing budgets.
- Structured events report check start, retry, completion, cancellation and skip reasons with timestamps and a correlation ID. The GUI consumes these events to update all active workers in live execution state while the trace writer persists the same run history.

The public CLI and Python SDK accept a narrower retry budget (0–3) and timeout ceiling (1–1800 seconds). The Python CLI supports repeated --only CHECK flags for planning and execution; check names must come from the discovered trusted catalog.

## CLI

Preview an inferred plan:

~~~bash
forge engine plan . --profile standard
~~~

Run the engine and record an execution trace:

~~~bash
forge engine run . --profile standard --timeout 120 --retries 1 --concurrency 4
~~~

Inspect a trace and its evaluation:

~~~bash
forge engine trace <trace-id>
forge engine evaluate <trace-id>
forge engine compare <baseline-trace-id> <candidate-trace-id> --json
forge engine compare BASELINE CANDIDATE --max-regressions 1 --max-score-drop 5 --max-runtime-increase-percent 150
~~~

The comparison reports score/runtime deltas, per-check regressions and improvements, and newly added or removed checks. Regression budgets default to zero regressions, zero score drop and a 100% maximum runtime increase; use the three threshold flags to override those limits. Each violation is reported, and the command exits non-zero when an explicit budget is exceeded.



Check the release and APT publication gates without publishing:

~~~bash
forge engine deploy . --dry-run
~~~

Build a verified local candidate only after the latest engine run passes and the source tree is clean:

~~~bash
forge engine package .                  # inspect local candidate gates
forge engine package . --confirm        # build unsigned npm + Debian artifacts where supported
forge engine candidates                 # list candidate manifests and checksums
forge engine verify-candidate CANDIDATE_ID # re-hash candidate, SBOM and provenance
~~~

The candidate builder runs `npm pack --ignore-scripts`, optionally creates a Debian package on Linux, writes `candidate.json`, a CycloneDX 1.5 dependency SBOM and an in-toto SLSA provenance statement under `dist/candidates/`, and appends a local evidence record. Use `forge engine verify-candidate ID` to re-hash every artifact and validate the SBOM and provenance against the source commit. Candidate output is unsigned and unpublished. It never creates a tag, pushes source, uploads an artifact or changes APT metadata.

## Release SBOM vulnerability gate

The protected release-readiness workflow compares the npm audit report with the exact SPDX package inventory generated for the candidate. It fails closed when the report is malformed, summary counts do not reconcile, an audited vulnerable package is missing from the SBOM, or a high/critical finding exceeds the release policy. The default policy blocks high and critical findings; use `--block-at critical` only when a project explicitly chooses to allow high findings.

Run the gate locally after producing both JSON inputs:

~~~bash
npm audit --json > npm-audit.json || true
node scripts/check-sbom-vulnerabilities.js \
  --sbom dist/forge.spdx.json \
  --audit npm-audit.json \
  --report forge-sbom-vulnerability-gate.json \
  --block-at high
~~~

The command writes an exclusive, bounded JSON report containing the SPDX identity, audited package counts, severities, advisory summaries and threshold decision. A blocked report is still written before the command exits non-zero. In release CI the report is preserved as a separate review artifact outside `dist/`; it is not added to the package/SBOM/checksum/signature bundle.

## API

When the local Control Center is running, the same engine exposes:

- `GET /api/engine/plan?concurrency=2` — inferred stages, checks and validated worker limit (1–8).
- `POST /api/verification-runs` — run selected checks with progress, cancellation and an optional `concurrency` value (1–8; default 1).
- `GET /api/traces?limit=20` and `GET /api/traces/<trace-id>` — indexed and detailed traces.
- `GET /api/traces/compare?baseline=ID&candidate=ID&maxRegressions=0&maxScoreDrop=0&maxRuntimeIncreasePercent=100` — baseline-to-candidate score, runtime and per-check comparison with validated regression budgets.
- `GET /api/deployment/plan` — public release and signed APT preflight.
- `GET /api/deployment/candidate-plan` and `GET /api/deployment/candidates` — local package gates and validated candidate history.
- `POST /api/deployment/build` — build a local candidate after explicit confirmation.
- `POST /api/deployment/verify-candidate` — re-hash candidate artifacts and validate CycloneDX and SLSA provenance.

The HTTP server binds to loopback only and applies same-origin checks to execution mutations.

## Deployment boundary

The engine can build unsigned local package candidates for review, but it does not push tags, publish npm packages, create GitHub releases, install signing keys or change APT sources. Publication is kept inside the protected GitHub Release and Pages environments, where the existing workflows verify the annotated release tag, signed manifests, package identity, archive key fingerprint, InRelease metadata and human approval gates. The engine reports readiness; a human-approved release workflow performs publication.
