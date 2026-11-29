# FORGE execution engine

The engine is the shared local execution path behind `forge engine` and the Control Center. It is deterministic project tooling, not a hosted inference service and not a sandbox for untrusted programs.

## Pipeline

1. **Discover** — inspect supported project manifests and toolchains.
2. **Infer** — build a named verification plan from the selected profile and project-native adapters.
3. **Execute** — run the approved checks as local operating-system processes with timeouts, cancellation and retry policy.
4. **Evaluate** — normalize check outcomes into a score, verdict and quality-gate decision. A run with no checks cannot pass the quality gate.
5. **Trace** — append ordered, timestamped events to `.forge/traces/<trace-id>.jsonl` and write one summary record to `.forge/events.jsonl`.
6. **Deploy preflight** — inspect package metadata, verification evidence, worktree state, release workflow, APT pipeline, published signing pins and approval requirements.

## CLI

Preview an inferred plan:

~~~bash
forge engine plan . --profile standard
~~~

Run the engine and record an execution trace:

~~~bash
forge engine run . --profile standard --timeout 120 --retries 1
~~~

Inspect a trace and its evaluation:

~~~bash
forge engine trace <trace-id>
forge engine evaluate <trace-id>
~~~

Check the release and APT deployment gates without publishing:

~~~bash
forge engine deploy . --dry-run
~~~

## API

When the local Control Center is running, the same engine exposes:

- `GET /api/engine/plan` — inferred stages and checks.
- `POST /api/verification-runs` — run selected checks with progress and cancellation.
- `GET /api/traces?limit=20` and `GET /api/traces/<trace-id>` — indexed and detailed traces.
- `GET /api/deployment/plan` — release and signed APT preflight.

The HTTP server binds to loopback only and applies same-origin checks to execution mutations.

## Deployment boundary

The engine does not push tags, publish npm packages, create releases, install signing keys or change APT sources. Publication is kept inside the protected GitHub Release and Pages environments, where the existing workflows verify the annotated release tag, signed manifests, package identity, archive key fingerprint, InRelease metadata and human approval gates. The engine reports readiness; a human-approved release workflow performs publication.
