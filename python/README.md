# FORGE Python SDK

The Python SDK connects to the local FORGE Control Center over loopback. It uses only the Python standard library and reuses the same authenticated API, execution engine, trace store and deployment checks as the Node.js CLI and GUI.

## Install from the repository

~~~bash
python -m pip install -e ./python
~~~

## Connect

Start the FORGE Control Center in another terminal:

~~~bash
npm run dev
~~~

Then use the SDK:

~~~python
from forge_sdk import ForgeClient

client = ForgeClient()
client.login("forge-owner", "your-password")

plan = client.plan(profile="standard", concurrency=2)
print(plan["checks"])

run = client.run_verification(profile="standard", concurrency=2)
print(run["traceId"])

trace = client.trace(run["traceId"])
print(trace["evaluation"])

client.logout()
~~~

## Methods

- `setup(...)` creates the first local owner account when the Control Center has not yet been configured.
- `login(...)` and `logout()` manage the loopback session.
- `overview()`, `settings()` and `update_settings(...)` expose local workspace state, including the automatic morning/afternoon/evening theme schedule. `resource_budget()` reads the workspace execution caps and `update_resource_budget(maxConcurrency=..., maxCheckTimeoutSeconds=..., maxOutputBytes=..., maxChecksPerRun=...)` updates validated limits. `update_profile(...)` changes the owner display name and `change_password(...)` rotates the password, re-encrypts the vault and clears the revoked client session. `evaluate_policy(...)` and `update_policy_rule(...)` evaluate and update local allow/deny rules.
- `plan(...)`, `run_verification(...)`, `run_status(...)`, `wait_for_run(...)`, `cancel_run(...)`, `runs()`, `traces()`, `trace(...)` and `compare_traces(baseline, candidate)` expose the engine. `plan` and `run_verification` accept a profile, timeout, retry budget, a concurrency limit from 1 to 8, and a list of discovered check names; invalid limits, duplicate selections and malformed identifiers are rejected before a request is sent.  Trace comparisons report quality/runtime deltas and check-level regressions and improvements; pass `max_regressions`, `max_score_drop` and `max_runtime_increase_percent` to configure the gate budgets.
- `export_plan(...)` and `export_trace(trace_id, format='json')` return portable plan JSON and redacted JSON, CSV or JUnit XML results. The matching `forge-sdk export plan` and `forge-sdk export trace` commands write the export to standard output.
- `run_verification(..., approved=True)` and `run_execution_profile(..., approved=True)` explicitly acknowledge a workspace manual-approval checkpoint after the calling application has reviewed the current plan. The matching `forge-sdk run --approve` and `forge-sdk profiles run NAME --approve` options require an intentional opt-in; the authenticated server attributes the receipt to the local owner session.
- `execution_profiles()`, `save_execution_profile(...)`, `run_execution_profile(...)` and `delete_execution_profile(...)` manage the same saved check packs shown in the GUI and `forge profiles` CLI. Profiles contain discovered check IDs, bounded timeout/retry settings and a parallel worker limit (1–8); they are revalidated before execution.
- `scripts()` lists declared package scripts. `run_script(..., confirmed=True)` requires an explicit confirmation flag.
- `deployment_plan()` inspects protected release readiness without publishing.
- `release_candidate_plan()`, `release_candidates()`, `build_release_candidate(confirmed=True)` and `verify_release_candidate(candidate_id)` plan, list, build and verify unsigned local package candidates. Artifact hashes, CycloneDX SBOM and in-toto SLSA provenance are checked; explicit confirmation is required and no public release or APT publication occurs.
- `credentials(current_password)`, `save_credential(...)`, `reveal_credential(...)` and `delete_credential(...)` manage the encrypted local vault. Each operation re-authenticates with the owner password; revealed secrets are returned only on request.
- `ai_status()` and `ai_explain(...)` call only a local Ollama instance at 127.0.0.1. The Python CLI also exposes `forge-sdk ai-status` and `forge-sdk ai-explain`; both stay on loopback. `forge-sdk compare-traces` applies explicit regression budgets, while `candidate-plan`, `candidates`, `candidate-verify` and the confirmation-gated `candidate-build` operate on local unsigned candidates only. Policy mutations prompt for approval unless `--yes` is provided.

The SDK accepts only an HTTP loopback URL. It does not accept hosted endpoints or send project data to a remote service. Use password prompts or a secure secret manager; never put passwords in source files. The optional CLI cookie jar is written with user-only permissions.


The `recommendations()` method and `forge-sdk recommendations` command return context-aware next steps based on local check discovery, recent execution traces and deployment gates. Recommendations are advisory and never execute actions.

## Waiting for executions

The Python CLI waits for a verification run or approved package script to finish and prints its final checks and quality-gate result:

```bash
forge-sdk plan --profile standard --concurrency 3 --only node:test --only python:tests
forge-sdk run --profile standard --timeout 120 --retries 1 --concurrency 3 --only node:test --only python:tests --wait-timeout 3600
forge-sdk run-script test --timeout 600 --retries 0 --wait-timeout 3600
forge-sdk profiles save pre-merge --profile quick --concurrency 3 --only node:lint --only node:test
forge-sdk profiles list
forge-sdk profiles run pre-merge
forge-sdk export plan --profile release --concurrency 4
forge-sdk export trace TRACE_UUID --format junit
```

Use `--no-wait` to return immediately with the queued run ID. SDK callers can start work with `run_verification()` or `run_script()`, then use `wait_for_run(run_id, timeout_seconds=3600)` to poll the authenticated local Control Center until it reaches a terminal state. The SDK never accepts a non-loopback Control Center URL.

`forge-sdk resource-budget` displays the active caps. Add `--max-concurrency`, `--max-check-timeout-seconds`, `--max-output-bytes` or `--max-checks-per-run` to change one or more validated values. The Python client rejects invalid limits before making the local API request.

The Python CLI also exposes `forge-sdk cancel <run-uuid>` to request cancellation of an active run. Cancellation is cooperative: it signals the running task and returns its current state; poll with `run_status()` or `wait_for_run()` to observe the terminal result.

## Product roadmap

Read the canonical 1,000-feature roadmap from the authenticated local Control Center:

```bash
forge-sdk roadmap
forge-sdk roadmap --search F0136 --status complete
forge-sdk roadmap --domain 3 --limit 25
```

Python applications can call `ForgeClient.roadmap(query="F0136", status="complete", domain=3, limit=25)`. The API returns canonical feature IDs, domain groupings, implemented/planned totals, matching counts and truncation status. It is read-only metadata; retrieving roadmap items never runs a task or changes the project.
