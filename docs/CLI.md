# FORGE CLI reference

Requires Node.js 22.14 or later.

## Install from source

```bash
npm ci
npm link
forge --help
```

The npm package is not yet published. Do not rely on a global registry install until the first tagged release completes.

## Commands

| Command | Purpose |
| --- | --- |
| `forge --help` | Show help |
| `forge --version` | Show version |
| `forge update [--check] [--yes] [--json]` | Check or apply updates using the detected APT, npm, channel installer or source-checkout route |
| `forge init [directory]` | Initialise local configuration and event history |
| `forge doctor [--json]` | Inspect Node.js, Git, Python, Go, Rust, Docker and local FORGE configuration |
| `forge languages [directory] [--json]` | Report source-language percentages, file/byte totals and each supported verification adapter's available checks |
| `forge roadmap [--search TEXT] [--status all|complete|planned] [--domain 1..20] [--limit N] [--json]` | Search and filter the canonical 1,000-feature roadmap |
| `forge backends [directory] [--profile quick|standard|release] [--json]` | Show detected project backends and the exact checks each profile will execute |
| `forge profiles list [directory]` | List saved execution profiles for a workspace |
| `forge profiles save NAME [directory] [--profile ...] [--concurrency 1..8] [--only CHECK,...]` | Save a named pack of discovered checks with bounded timeout and retries |
| `forge profiles run NAME [directory]` | Revalidate and execute a saved check pack with a trace |
| `forge profiles delete NAME [directory]` | Delete a saved execution profile |
| `forge export plan [directory] [--profile ...] [--output FILE]` | Export the inferred plan as portable JSON |
| `forge export trace ID [directory] [--format json|csv|junit] [--output FILE]` | Export a redacted execution result for reports and CI tooling |
| `forge config show` / `forge config migrate` | Inspect or upgrade local FORGE configuration |
| `forge config set KEY VALUE` | Update an allow-listed verification, resource-budget or retention setting |
| `forge inspect [directory] [--deep] [--json]` | Audit repository readiness and optional workflow/container security posture without running project code |
| `forge files list [directory]` | Browse permitted project folders and file metadata |
| `forge files read PATH` | Read a bounded UTF-8 project text file |
| `forge files preview PATH --content-file FILE` | Preview a proposed file edit without changing the project |
| `forge files write PATH --content-file FILE --expected-sha HASH --apply` | Save a reviewed edit after a content hash check and explicit approval |
| `forge credentials list` | List local encrypted credential metadata after a hidden owner-password prompt |
| `forge credentials add LABEL` | Add an encrypted credential using hidden password and secret prompts |
| `forge credentials reveal ID` / `delete ID` | Reveal or remove one vault entry after re-authentication |
| `forge gui [directory] [--port N]` | Start the authenticated local multi-page Control Center |
| `forge ai infer --model MODEL --prompt TEXT [--system TEXT] [--timeout SECONDS] [--json]` | Run bounded inference through local Ollama and report generation telemetry |
| `forge ai evaluate --model MODEL --cases FILE [--minimum-score 0..100] [--concurrency 1..4] [--json]` | Evaluate a JSON benchmark dataset and return a quality-gate exit code |
| `forge ai plan --model MODEL --goal TEXT [--profile ...] [--json]` | Draft a verification plan from trusted discovered checks for human review |
| `forge verify [directory] [--profile quick|standard|release] [--concurrency 1..8] [--junit FILE] [--json]` | Run discovered language-aware project checks with a bounded worker pool |
| `forge engine plan [directory] [--concurrency 1..8]` / `forge engine run [directory] [--concurrency 1..8]` | Preview or run the traced quality-gate engine with a bounded worker pool |
| `forge guard check --tool NAME` | Evaluate exact names and wildcard rules against policy |
| `forge guard explain --tool NAME` | Explain the matching rule that determined the decision |
| `forge guard allow NAME` / `deny NAME` | Update policy rules |
| `forge guard policy show` | Show policy |
| `forge container verify IMAGE@DIGEST --identity URL` | Verify the official FORGE OCI digest with a pinned GitHub Actions identity using Cosign |
| `forge container manifest verify IMAGE@DIGEST --platforms OS/ARCH,...` | Verify the published OCI index contains every required platform |
| `forge hooks verify FILE --secret-env NAME --signature VALUE` | Verify webhook HMAC |
| `forge trace list [options]` | Filter local evidence and export table, JSON or CSV |
| `forge trace prune [--keep N]` | Safely retain the newest N event records |

See [Installation](INSTALLATION.md) for the Unix, Windows and Debian candidate workflows.

## Bun workspace verification

FORGE detects Bun workspaces declared in `package.json#workspaces` and selected by `packageManager` or a Bun lockfile. Root scripts run with `bun run <script>`; workspace scripts run sequentially with `bun run --sequential --workspaces --if-present <script>`. This preserves dependency-sensitive build order and skips packages that do not define a selected script. Windows uses `bun.exe` directly without shell wrapping.

~~~bash
forge backends . --profile standard
forge verify . --profile standard
~~~

Bun's lockfile is not parsed as an npm lockfile, and FORGE does not rewrite the workspace definition or lockfile.

## Yarn workspace verification

FORGE recognises Yarn workspace declarations in `package.json#workspaces`. Yarn Classic projects use `yarn workspaces run`; Yarn Berry projects use `yarn workspaces foreach --all run`. The major version comes from the `packageManager` field when provided, and a root package script is planned separately for Yarn Classic. Windows uses the Yarn command shim.

~~~bash
forge backends . --profile standard
forge verify . --profile standard
~~~

The workspace commands preserve each package's own scripts and dependency graph. FORGE does not rewrite Yarn lockfiles or install a different Yarn version.

## Installation-aware updates

`forge update --check` reports the version, detected installation source, channel and update target. `forge update` asks before applying an available update; `forge update --yes` applies it non-interactively. APT installations use APT, global npm installations preserve their recorded channel/ref and prefix, and official source checkouts are fast-forwarded only when clean.

~~~bash
forge update --check
forge update
forge update --yes --json
~~~

Updates never execute arbitrary shell text. Dirty source trees, untrusted Git remotes, unsupported install sources and invalid update refs are rejected. Restart the Control Center after updating.

## pnpm workspace verification

A root `pnpm-workspace.yaml` activates recursive pnpm verification. FORGE plans the selected profile checks as `pnpm --recursive --include-workspace-root --if-present run <script>`, so checks declared only in child packages are included while missing scripts are skipped safely. The workspace root is included, and a declared `packageManager` version is respected. Windows uses the pnpm command shim.

~~~bash
forge backends . --profile standard
forge verify . --profile standard
~~~

The pnpm lockfile remains owned by pnpm; FORGE does not parse it as an npm lockfile or silently rewrite workspace dependencies.

## JavaScript test and ESLint discovery

For Node.js workspaces, FORGE discovers Node's built-in test files when the package does not declare its own `test` script. When a flat, legacy, or `package.json` ESLint configuration is present, it adds a bounded `eslint --max-warnings 0 .` verification step. A project-local `node_modules/.bin/eslint` executable is preferred; otherwise the normal platform command lookup is used.

~~~bash
forge backends . --profile standard
forge verify . --profile standard
~~~

The discovery is configuration-driven: FORGE does not run ESLint in projects that have no ESLint configuration, and it does not replace a package's declared test script with a duplicate Node test invocation.

## JavaScript formatting discovery

For Node.js workspaces, FORGE detects Prettier configuration in `prettier.config.*`, `.prettierrc*`, and `package.json#prettier`. It adds a bounded `prettier --check .` step only when configuration is present, preferring the project-local executable and using the Windows command shim when required.

~~~bash
forge backends . --profile standard
forge verify . --profile standard
~~~

The check validates formatting without modifying project files. FORGE does not silently run Prettier or reformat user source when a project has not opted into it.

## Biome lint and formatting discovery

For JavaScript and TypeScript workspaces, FORGE detects root `biome.json` and `biome.jsonc` configuration files. It adds a read-only `biome check .` verification step, which combines Biome's enabled lint and formatting checks without applying changes. A project-local `node_modules/.bin/biome` executable is preferred; the Windows command shim is supported.

~~~bash
forge backends . --profile standard
forge verify . --profile standard
~~~

FORGE does not invoke Biome when a workspace has no Biome configuration, and it does not install tools or change source files automatically.

## Vitest project detection

When a workspace has a root `vitest.config.*` or `vitest.workspace.*` file, or declares Vitest in its dependencies, FORGE runs `vitest run` as the Node test adapter. It prefers the local executable and uses a bounded timeout. The generic Node built-in test scanner is suppressed for that workspace, preventing duplicate test execution. An explicit package `scripts.test` remains authoritative and is never replaced.

~~~bash
forge backends . --profile standard
forge verify . --profile standard
~~~

## Jest project detection

FORGE detects root `jest.config.*`, `package.json#jest`, or a declared Jest dependency. It runs `jest --runInBand` with a bounded timeout, preferring the project-local executable and supporting the Windows command shim. As with Vitest, the generic Node built-in test scanner is suppressed when a configured test framework is detected. An explicit `scripts.test` remains authoritative.

~~~bash
forge backends . --profile standard
forge verify . --profile standard
~~~

Projects that explicitly configure both Jest and Vitest receive separate framework checks; FORGE does not guess which runner should be removed.

## Playwright test discovery

FORGE detects root `playwright.config.*` files or a declared `@playwright/test` dependency. It runs the Playwright test runner with `playwright test`, using the project-local executable when available and the Windows command shim where required. A bounded timeout is applied, and generic Node built-in test discovery is suppressed to prevent duplicate test execution. An explicit `scripts.test` remains authoritative.

~~~bash
forge backends . --profile standard
forge verify . --profile standard
~~~

Browser binaries remain the project's responsibility; FORGE does not download browsers or modify the Playwright configuration automatically.

## Cypress test discovery

FORGE detects root `cypress.config.*` files or a declared Cypress dependency. It runs the non-interactive `cypress run` command, preferring the project-local executable and supporting the Windows command shim. A bounded timeout is applied and generic Node built-in test discovery is suppressed to avoid duplicate test execution. An explicit `scripts.test` remains authoritative.

~~~bash
forge backends . --profile standard
forge verify . --profile standard
~~~

Cypress browser/runtime installation remains managed by the project; FORGE does not download browser binaries or change the Cypress configuration.

## Local model inference and evaluation

FORGE connects to Ollama at `127.0.0.1:11434`; inference does not use a hosted model service. Requests have bounded timeouts, a bounded response size and validated generation options. The result includes duration and token telemetry when the local model provider reports it.

~~~bash
forge ai infer --model qwen2.5-coder:7b --prompt "Explain this failing test" --timeout 60
forge ai infer --model qwen2.5-coder:7b --system "Be concise" --prompt "Summarise this trace" --temperature 0.2 --max-tokens 512 --json
~~~

A benchmark dataset is a JSON array containing 1–50 cases. Each case has a unique short `id`, a `prompt`, an `expected` response, and an optional `match` mode (`exact`, `contains` or `starts-with`). Matching is case-insensitive by default; set `caseSensitive` to `true` when required.

~~~json
[
  {
    "id": "readiness-marker",
    "prompt": "Reply with exactly FORGE_READY.",
    "expected": "FORGE_READY",
    "match": "exact"
  },
  {
    "id": "structured-response",
    "prompt": "Return a JSON object containing ok=true.",
    "expected": "\"ok\":true",
    "match": "contains"
  }
]
~~~

Run the dataset against a locally installed model:

~~~bash
forge ai evaluate --model qwen2.5-coder:7b --cases ./benchmarks/smoke.json --minimum-score 90 --concurrency 2
forge ai evaluate --model qwen2.5-coder:7b --cases ./benchmarks/smoke.json --json
~~~

Evaluation reports per-case outcomes, score, average/P50/P95 latency and a thresholded quality gate. The command exits with status 0 when the gate passes and 1 when it fails. Evaluation inputs and outputs are not saved to the execution trace journal. The score measures only the cases and matching rules in the supplied dataset; it is not a general model-safety or factuality certification.

## Release smoke planning and health observation

The release pipeline provides operator tools for after-publication verification. Both scripts are read-only with respect to project artifacts and registries; the health observer writes only the requested report file.

~~~bash
node scripts/post-release-smoke-plan.js --directory ./downloaded-release/dist --repository NetCore-Technologies/FORGE --tag v1.2.3 --json
node scripts/observe-release-health.js --config support/release-health.example.json --report ./release-health.json
~~~

The smoke planner validates the downloaded bundle names and version, then emits ordered commands for artifact signatures, SLSA provenance, npm registry availability, isolated installation, CLI/GUI checks, multi-architecture container verification and APT status. The health observer accepts up to 16 HTTPS checks on approved release hosts and enforces a 60-second to six-hour observation window, bounded polling, HTTP status, latency and availability thresholds.

## Container manifest verification

The container publishing workflow builds an OCI index for `linux/amd64` and `linux/arm64`, then inspects the immutable digest before it is signed or promoted. The CLI can independently verify a published digest:

~~~bash
forge container manifest verify ghcr.io/netcore-technologies/forge@sha256:<64-hex-digest>
forge container manifest verify ghcr.io/netcore-technologies/forge@sha256:<64-hex-digest> --platforms linux/amd64,linux/arm64 --json
~~~

The verifier rejects mutable tags, malformed indexes, duplicate platform descriptors, unsupported media types and missing required architectures. Buildx attestation descriptors are counted separately and are not treated as runtime platforms.

## Product roadmap

The roadmap command reads the canonical `docs/ROADMAP.md` and validates its 20 domains, 50 features per domain and sequential feature IDs before returning results. It is read-only and does not execute project commands.

```bash
forge roadmap
forge roadmap --search F0136 --status complete
forge roadmap --status planned --domain 3 --limit 25
forge roadmap --search "Java Maven" --json
```

The output reports the total, implemented and planned counts, matching results and whether the requested result limit truncated the response. The authenticated Control Center and Python SDK use the same API and canonical source.

## Reusable execution profiles

Save a named pack of checks that FORGE has discovered in the current project. Omitting `--only` includes every discovered check in the chosen base profile:

~~~bash
forge profiles save pre-merge --profile quick --timeout 90 --retries 1 --concurrency 3 --only node:lint,node:test
forge profiles list
forge profiles run pre-merge
forge profiles delete pre-merge
~~~

Profiles are workspace-local, capped at 50 entries and persisted in `.forge/profiles.json`. A profile stores check identifiers and bounded options, including 1–8 parallel workers, never shell commands. The CLI and Control Center regenerate the trusted plan and reject checks that are no longer discovered when running the profile.

## Configuration

New workspaces use configuration schema version 2. Version 1 files remain readable; use `forge config migrate` to add the standard verification profile and bounded event-retention defaults without discarding existing project metadata. Migration is idempotent. Inspect the current configuration with `forge config show`. Project resource budgets cap parallel workers (1–8), each check's timeout (1–1800 seconds), captured output (1 KiB–16 MiB) and checks per run (1–500). The same limits are editable from Control Center → Settings and the Python SDK. Attempts to exceed a project's configured limit are rejected before a process starts.

```bash
forge config show
forge config migrate --json
forge config set verification.resourceBudget.maxConcurrency 3
forge config set verification.resourceBudget.maxCheckTimeoutSeconds 300
forge config set verification.resourceBudget.maxOutputBytes 1048576
forge config set verification.resourceBudget.maxChecksPerRun 100
forge config show
forge doctor
```

## Verification process environment

FORGE does not pass the entire parent process environment to verification subprocesses. By default, it inherits only a small OS/tooling baseline needed to locate tools and run local checks: `PATH`, home and temporary-directory variables, the Windows command environment where applicable, locale/timezone, terminal colour settings and `CI`.

Add project-specific variable names to the version-2 workspace configuration. The CLI accepts a comma-separated list; use `none` to clear additional entries:

~~~bash
forge config set verification.environmentAllowlist DEPLOY_REGION,API_BASE_URL
forge config show
forge config set verification.environmentAllowlist none
~~~

Only variable names are stored in `.forge/config.json`. Values are copied from the FORGE process when a run starts and are never written to the workspace policy or environment snapshot. A project may explicitly allow a secret variable, but doing so gives every selected verification command access to that value. Keep the list minimal and review it before execution. Variables that can inject startup code or alter dynamic loading (including `NODE_OPTIONS`, `LD_PRELOAD`, `DYLD_*` and shell startup variables) are rejected even when explicitly requested.

The Control Center exposes the same workspace policy under **Settings → Environment variable allowlist**. CLI, GUI, hooks and the execution engine use the same filtered environment. Captured output also redacts values of explicitly inherited variables whose names identify them as credentials or secrets.

## Deterministic environment snapshots

Every inferred execution plan includes a deterministic runtime fingerprint covering the Node.js runtime, operating-system type and release, architecture, and a bounded inventory of environment-variable names. Execution traces record the same snapshot and expose its SHA-256 fingerprint in the run result and evidence record.

Environment values are never exported directly. Only a small explicit set of non-secret behavioural settings (such as `CI`, `NODE_ENV`, locale and terminal flags) receive SHA-256 value digests. Unknown variables, personal paths, user identifiers and credential-shaped names are represented by presence plus a redaction reason; secret-looking values are also redacted. The inventory is capped at 512 variables and individual digest inputs are capped at 4 KiB. This is a reproducibility fingerprint, not a dump of the process environment and not a sandbox.

Portable plan and trace JSON exports preserve the validated snapshot. The export layer reconstructs an allowlisted schema and verifies its fingerprint before including it:

~~~bash
forge export plan . --format json
forge export trace TRACE_UUID --format json
~~~

## Local Control Center

Run `forge gui` to start the local multi-page Control Center on `127.0.0.1`. The first boot creates a local owner account and selects a workspace, appearance and idle-session timeout. After sign-in, the GUI can plan and run checks, execute package scripts declared by the project after confirmation, edit local policy, browse and review project text-file edits, inspect traces and deployment gates, and optionally request advice from a local Ollama model. It does not expose a remote control plane or publish releases. Press Ctrl+C to stop it. See [GUI documentation](GUI.md) and [Control Center details](CONTROL_CENTER.md).

`forge doctor` probes optional Python, Go, Rust, Java JDK, TypeScript, Ruby, PHP, C/C++, Swift, Kotlin and Docker toolchains. It recognises Maven, Gradle, TypeScript, Composer, Swift Package Manager, CMake, Make and Zig project manifests. Missing optional toolchains are reported as `missing` but do not make a valid Node.js installation fail; use the JSON result to decide which adapters are available on the current machine.

## Encrypted credentials vault

The local credential vault is shared by the Control Center, CLI and Python SDK. It stores entry metadata and secret values in a single user-only encrypted file outside the project. Encryption uses AES-256-GCM with a random nonce and a key derived from the owner password using scrypt. Re-enter the owner password for each operation. Changing the owner password re-encrypts the vault.

CLI credential commands never accept a password or secret as an argument. They require an interactive terminal and mask typed characters. Use `--json` for metadata output, but note that `reveal` intentionally returns the secret when explicitly requested.

~~~bash
forge credentials list
forge credentials add "GitHub deployment token" --username release-bot
forge credentials reveal <credential-id>
forge credentials delete <credential-id>
~~~

The add command prompts separately for the owner password and secret. Delete requires typing `DELETE`. The CLI does not automatically inject stored secrets into project scripts or release workflows.

## Release candidates

Use `forge engine package` to inspect candidate build gates. After the latest quality-gate run passes and the worktree is clean, add `--confirm` to build an unsigned local npm archive and (on Linux) a Debian package. Use `forge engine candidates` to inspect the local candidate history. This does not sign or publish the artifacts.

## Execution trace comparison

Compare a known-good baseline with a newer run:

~~~bash
forge engine compare BASELINE_TRACE_ID CANDIDATE_TRACE_ID
forge engine compare BASELINE_TRACE_ID CANDIDATE_TRACE_ID --json
forge engine compare BASELINE_TRACE_ID CANDIDATE_TRACE_ID \
  --max-regressions 1 \
  --max-score-drop 5 \
  --max-runtime-increase-percent 150
~~~

The comparison reports quality-score and runtime deltas, per-check regressions and improvements, and checks added or removed from the plan. The default budget allows no check regressions or score drop and permits up to a 100% runtime increase. The three threshold flags let a project explicitly change those limits. Invalid values are rejected; a non-zero exit code means at least one configured budget was exceeded.

## Manual approval checkpoints

Set `forge.verification.requireApproval` to `true` in `package.json` to require an explicit sign-off for each verification run. Inspect the inferred plan first with `forge verify --dry-run` or `forge engine plan`, then pass `--approve` on the execution command:

~~~bash
forge verify --dry-run --profile release
forge verify --profile release --approve
forge engine run --profile release --approve
forge profiles run release-checks --approve
~~~

Without `--approve`, protected runs fail before spawning hooks or project checks. The approval receipt records the local OS user, CLI method and timestamp in evidence. This is an auditable workflow guard, not a process sandbox.



A project can declare pre- and post-verification hooks in `package.json` under `forge.hooks`. Each entry must reference an existing package-script name; arbitrary command strings are not accepted:

~~~json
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
~~~

`forge verify --dry-run` displays the discovered package scripts without executing them. A failed pre-hook blocks project checks, while post-hooks run for cleanup after failed checks. Cancellation skips post-hooks. Hooks have no retries and count against the workspace check budget. They run with the current OS user's permissions, so inspect scripts before enabling them. `forge engine run` and the Control Center use the same lifecycle.

## Portable execution exports

Export the deterministic plan for a workspace or export a stored execution trace for an external report system:

~~~bash
forge export plan . --profile release --concurrency 4 --output .forge/exports/plan.json
forge export trace TRACE_UUID --format json --output .forge/exports/result.json
forge export trace TRACE_UUID --format csv --output .forge/exports/result.csv
forge export trace TRACE_UUID --format junit --output .forge/exports/junit.xml
~~~

Omit --output (or pass --output -) to write the document to standard output. Plan exports include the inferred stages, discovered check identifiers, commands, arguments, timeout/retry budgets and worker/resource caps. Trace exports include summary, check status, durations, retry counts and quality-gate data. JSON, CSV and JUnit omit raw process output and environment variables; diagnostic fields are passed through the same redaction rules used by trace analysis. The authenticated Control Center exposes matching downloads from the Verify planner and Trace explorer. Python callers can use `ForgeClient.export_plan(...)` and `ForgeClient.export_trace(trace_id, format="junit")`; `forge-sdk export` writes the resulting content to standard output.

## Workspace file operations

The file explorer and the CLI use the same bounded local file services. The explorer hides environment files, token/credential/key names, Git metadata, dependency/build folders and symlinks. Only regular UTF-8 text files up to 512 KiB can be read or edited. Saving uses an atomic replacement and verifies that the original file still matches the supplied SHA-256.

Use the project root (or `--project DIR`) to select the workspace:

~~~bash
forge files list
forge files list src --json
forge files read README.md
forge files read package.json --json
~~~

To prepare an edit, write the proposed text to a separate file and ask FORGE for a diff:

~~~bash
forge files read README.md --json
forge files preview README.md --content-file ./proposed-README.md --json
~~~

Use the `originalSha256` value from the read/preview response. The write operation refuses to run without `--apply` and the original file hash:

~~~bash
forge files write README.md \
  --content-file ./proposed-README.md \
  --expected-sha '<original-sha256>' \
  --apply
~~~

The CLI does not accept arbitrary editor paths or silently overwrite a changed file. A stale hash is rejected; re-open the file and review a fresh diff before saving.

## Repository inspection

`forge backends` reports the project manifests that activate each adapter and lists each planned command without executing it. The output can be used to select checks for `forge verify --only`.\n\n`forge inspect` checks common open-source repository standards, package metadata, GitHub Actions, documentation, website pages and Git state. It never executes package scripts or makes network requests. Missing recommendations are warnings, while invalid package metadata is an error.

## Deep repository inspection

Use `forge inspect --deep` to extend the repository-readiness checklist with static checks for GitHub Actions permissions, immutable action references, Playwright/Python CI coverage, container non-root execution, Docker build-context hygiene and Dependabot configuration. The command reads bounded local files only; it does not contact GitHub, install dependencies or execute project code. Version-tagged GitHub Actions references are reported as recommendations because only full commit-SHA references are immutable.

```bash
forge inspect . --deep
forge inspect . --deep --json
```

## Project verification

`forge verify` creates a deterministic plan from project manifests. Use `--only node:lint,node:test` to execute only checks named in that generated plan; unknown or empty names are rejected rather than silently ignored. Use `--failed-only --dry-run` to preview only the failed or errored checks from the latest verification evidence, then rerun them with `--failed-only`. The rerun refuses missing, stale or incompatible check names and cannot be combined with `--only`. Node.js projects run declared scripts for the selected profile; Python projects receive an AST syntax pass and, when tests are present, `pytest`; TypeScript projects use an already-installed local `tsc --noEmit` when `tsconfig.json` is present; Java Maven projects use `mvnw verify` (or `mvn verify`) and Gradle projects use `gradlew check` (or `gradle check`); Go projects use `go test` and `go vet`; Rust projects use `cargo test`, `cargo fmt --check` and release-profile `clippy`. CSS, HTML and shell linters are included only when their `lint:css`, `lint:html` or `lint:shell` package scripts are explicitly declared. FORGE does not download compilers or install project dependencies. Profiles are `quick`, `standard` (default) and `release`. Every command has a 120-second default timeout; set `--timeout 1` through `--timeout 1800` to choose a bounded per-step limit in seconds. The selected limit is included in dry-run plans. `--retries 0` (default) through `--retries 3` sets the default bounded retry count, while `--retry-budget node:lint=2,node:test=1` overrides individual named checks. `--concurrency 1` (default) through `--concurrency 8` limits how many independent checks may run at the same time; the scheduler preserves discovered result order and does not start more work after a fail-fast failure is observed. Retries apply only to transient process-start errors such as `EAGAIN` or `EMFILE`; ordinary non-zero exits and timeouts are never retried. FORGE does not install toolchains or dependencies. Commands run with the invoking user's privileges, so inspect them first. Use `--stream-json` to emit JSON Lines events for each check start, transient retry and completion, followed by a correlated verification summary. It cannot be combined with `--json` or `--dry-run` and does not emit child-process output. Use `--junit path/to/report.xml` to write an atomic JUnit XML report for CI test-report ingestion. Failed checks are represented as `<failure>` elements, process errors as `<error>` elements, and captured command output is intentionally excluded to avoid leaking sensitive output. The report destination must not be a symbolic link.

```bash
forge verify . --profile release --junit .forge/reports/verification.xml
forge verify . --profile standard --concurrency 4 --timeout 180
forge verify . --failed-only --dry-run
forge verify . --failed-only
```


## Execution evidence

Every event has a unique event ID and a correlation ID. A verification invocation returns the same correlation ID as its evidence record, allowing reports and logs from that run to be joined.

Use `forge trace list` with `--type`, `--status`, `--since ISO`, `--correlation-id ID` and `--limit N` to narrow the event history. Choose `--format table`, `--format json` or `--format csv` for scripts and spreadsheets. JSON is also selected with `--json`. Filtering happens before the result limit is applied.

Examples:

```bash
forge trace list --type verification --status passed
forge trace list --since 2026-01-01T00:00:00Z --format csv
forge verify . --json
forge trace list --correlation-id <id-from-verification> --format json
```

## Evidence retention

Event history is stored as JSON Lines in `.forge/events.jsonl`. Appends and pruning use a lock file, opened file descriptors and an atomic replacement file. Symbolic-link event files are rejected where the operating system provides `O_NOFOLLOW`. Reads are bounded to 10 MiB; the default retention is 5,000 events and can be configured up to 50,000.

```bash
forge config set retention.maxEvents 10000
forge trace prune
forge trace prune --keep 1000 --json
```

When automatic retention is exceeded, FORGE keeps the newest configured records. A concurrent writer receives a retryable error instead of rewriting another process's history.

## Policy behaviour

The policy evaluator accepts version 1 exact-match files and normalises them in memory to version 2. Version 2 supports constrained `*` and `?` wildcard rules; matching is anchored to the entire tool identifier, and any matching deny rule overrides allow rules. `forge guard explain --tool NAME` reports the winning rule. Policy evaluation reports a decision but does not intercept tools or enforce process isolation.

## Multi-architecture manifest verification

Use the manifest command to inspect the actual registry index by immutable digest and require the expected operating-system and CPU architecture descriptors:

~~~bash
forge container manifest verify \
  'ghcr.io/netcore-technologies/forge@sha256:<64-lowercase-hex-characters>' \
  --platforms linux/amd64,linux/arm64
~~~

The command runs Docker Buildx with raw manifest output, validates the OCI image index or Docker manifest-list structure, rejects malformed and duplicate platform descriptors, and fails when any requested platform is missing. Buildx provenance/SBOM attestation descriptors are counted separately and are not mistaken for runnable architectures. The default platform set is linux/amd64 and linux/arm64.

Docker with Buildx and registry-read access are required. Verification reads the registry manifest; it does not pull layers or execute the image. The same validation runs in the publishing workflow before the immutable digest is signed.

## Container signature verification

FORGE signs the immutable OCI digest produced by its container publishing workflow using Sigstore keyless signing. The workflow obtains its signing identity through GitHub Actions OIDC, then verifies the signature before any release tag is promoted.

Install [Cosign](https://github.com/sigstore/cosign) on the machine performing verification. Use the image digest, not a mutable tag, and specify the expected certificate identity exactly:

~~~bash
forge container verify \
  'ghcr.io/netcore-technologies/forge@sha256:<64-lowercase-hex-characters>' \
  --identity 'https://github.com/NetCore-Technologies/FORGE/.github/workflows/container-publish.yml@refs/heads/latest/development'
~~~

For a versioned release, replace the final identity ref with the exact signed release tag, for example **@refs/tags/v0.2.0-beta.3**. The verifier accepts only the official FORGE GHCR image, the **latest/development** publishing workflow or a semantic-version release tag from that same workflow, and GitHub's OIDC issuer (**https://token.actions.githubusercontent.com**).

Verification is performed by Cosign with an exact certificate identity and OIDC issuer. FORGE additionally checks the returned JSON payloads for the expected repository and exact image digest. It fails closed when Cosign exits unsuccessfully, returns no signatures, emits malformed output, or reports a different image/digest. The result is recorded in local **.forge/events.jsonl** evidence. The command contacts GHCR and Sigstore services; it does not pull or run the container.

## Webhook verification

The verifier checks exact payload bytes using HMAC-SHA256 and an environment-provided secret. The payload limit is 5 MiB, and digest comparisons are constant-time.

The compatible legacy mode signs the raw payload bytes and does not provide timestamp freshness or replay protection. For replay protection, supply a Unix timestamp in seconds. Timestamped mode signs the exact byte sequence `<timestamp>.<raw-payload>`, validates it against the allowed clock drift (300 seconds by default, maximum 86,400), and records an accepted delivery in `.forge/webhook-replays.json`. A repeated timestamp/signature pair is rejected. The cache is local to the project workspace; it is not a distributed replay service.

```bash
forge hooks verify ./event.json \
  --secret-env FORGE_WEBHOOK_SECRET \
  --signature "sha256=$SIGNATURE" \
  --timestamp "$TIMESTAMP" \
  --tolerance-seconds 300
```

Generate the signature over the timestamp prefix and unmodified payload bytes. For example, a sender can compute it with Python:

```python
import hashlib, hmac
payload = open("event.json", "rb").read()
message = timestamp.encode("ascii") + b"." + payload
signature = hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()
```

Keep the replay cache with the project state and protect it from manual modification. Legacy raw-payload mode remains useful for providers that do not supply signed timestamps, but it cannot detect a replay.

## Local state

`forge init` creates `.forge/config.json`, `.forge/policy.json` and `.forge/events.jsonl`. Event records intentionally omit raw command output, webhook bodies and secrets. Protect this directory as project metadata.


Verification runs asynchronously so SIGINT, SIGTERM, caller abort signals and per-step timeouts terminate the active child process tree. Checks not started after cancellation are recorded as skipped. Captured child output is bounded; exceeding the limit terminates the step with an explicit execution error.

## Lockfile integrity preflight

Before FORGE returns an npm verification plan, it checks an existing `npm-shrinkwrap.json` or `package-lock.json` without installing packages or contacting a registry. The preflight validates lockfile v3 metadata, root package identity and dependency declarations, bounded package paths, dependency graph resolution, HTTPS tarball sources and canonical SHA-256-or-stronger Subresource Integrity digests. A malformed or inconsistent npm lockfile blocks planning before any project command starts.

Run the repository-level check directly:

~~~bash
npm run check:lockfile
node scripts/check-lockfile.js
~~~

This preflight does not replace `npm ci`: npm still verifies downloaded tarball bytes against the lockfile integrity values during installation. pnpm, Yarn and Bun remain under their package-manager-specific frozen-install checks.

## Manifest-driven verification checks

Projects can extend automatic check discovery in **package.json** without defining raw executable commands. FORGE resolves each declared check to an existing package script and requires the selected profile to explicitly allow that script.

```json
{
  "scripts": {
    "docs:lint": "node scripts/check-docs.js",
    "docs:build": "node scripts/build-docs.js"
  },
  "forge": {
    "verification": {
      "commandAllowlist": {
        "quick": ["docs:lint"],
        "standard": ["docs:lint", "docs:build"],
        "release": ["docs:lint", "docs:build"]
      },
      "checks": [
        {
          "id": "docs-lint",
          "script": "docs:lint",
          "profiles": ["quick", "standard", "release"],
          "when": { "exists": "docs" }
        },
        {
          "id": "docs-build",
          "script": "docs:build",
          "profiles": ["standard", "release"],
          "dependsOn": ["manifest:docs-lint"]
        }
      ]
    }
  }
}
```

Check IDs become stable names such as `manifest:docs-lint`. A check may depend on another manifest check or an automatically discovered check such as `node:build`; FORGE validates the graph, rejects unknown dependencies and cycles, and schedules a dependent only after all prerequisites pass. A failed, skipped or cancelled prerequisite prevents its dependants from running.

The `when` object supports `exists`, `allExists`, `anyExists` and `platforms`. Paths must be relative, cannot traverse parent directories and are not followed through symbolic links. A condition that does not match is recorded as a skipped check, so the execution trace explains why it did not run. Checks omitted from the selected profile are not added to that plan.

`commandAllowlist` is profile-specific and contains exact package-script names, not shell commands or glob patterns. Every manifest check selected for a profile must reference a real non-empty script and appear in that profile's allowlist. The execution-plan JSON export preserves dependency edges and condition metadata for review and CI integration.


## Workspace verification manifest

An optional \`.forge/verification-manifest.json\` overlays automatic discovery with a reviewed subset, explicit order, dependency edges and outcome branches. It refers only to checks already discovered by FORGE; it cannot supply commands, arguments or shell snippets.

\`\`\`json
{
  "schemaVersion": 1,
  "checks": [
    { "name": "node:lint" },
    { "name": "node:test", "dependsOn": ["node:lint"] },
    {
      "name": "node:release-smoke",
      "dependsOn": ["node:test"],
      "runWhen": { "check": "node:test", "status": "failed" }
    }
  ]
}
\`\`\`

Each entry may set \`enabled\`, \`dependsOn\` and \`runWhen\`. A normal dependent runs only when all of its prerequisites pass. \`runWhen\` deliberately branches on one prerequisite's terminal result (\`passed\`, \`failed\`, \`error\`, \`skipped\` or \`cancelled\)); any other prerequisite must still pass. This permits a declared fallback or diagnostic check to handle a failure without silently ignoring other failed prerequisites. Explicit outcome branches are honored even when the global fail-fast option is enabled.

The manifest is bounded, must be a regular non-symlink file, rejects unknown or duplicate checks, disabled dependencies, malformed fields and cycles, and is validated before any check starts. Commands and arguments always come from the detected package/toolchain adapter or the existing allowlisted \`package.json forge.verification\` manifest.

Use \`forge engine plan\` or \`forge verify --dry-run\` to inspect the resolved plan. Selecting a dependent check with \`--only\` automatically includes its prerequisite chain. The Control Center displays overlay status, dependency edges, branch conditions and automatically included prerequisites. When the overlay is absent, normal automatic discovery and package-level check manifests continue unchanged.


## GitHub deployment status

The Control Center can query read-only deployment history for an HTTPS/SSH/SCP origin on `github.com`. This action is explicit and requests at most ten deployment records plus each deployment's latest status. The adapter only calls `api.github.com`; it rejects custom remote hosts, credential-bearing remotes and arbitrary URLs. If the FORGE process has `GITHUB_TOKEN`, `GH_TOKEN` or `FORGE_GITHUB_TOKEN`, that token is sent only to GitHub and is never persisted or returned. No workflows are dispatched and no remote deployment state is changed. Recent Actions workflow runs are read separately; missing Actions read permission leaves deployment status available and reports the CI-history limitation.

## Target-specific deployment preflight

\`forge engine deploy --dry-run\` reports separate npm, Debian, OCI and signed APT readiness summaries. Every target lists the gates it requires, blockers and pending configuration or human approval. The JSON result exposes these under \`targets\`. This command remains strictly preflight-only: it does not log in to registries, create tags, upload artifacts, sign packages or publish anything. Continue only through the reviewed protected publication workflow.


## Language composition and native verification adapters

Use `forge languages` to inspect the source footprint of a workspace. Percentages are calculated from the bytes of recognised source files (not dependency directories, generated output or binary files). The scan is bounded and never follows symbolic links.

~~~bash
forge languages
forge languages . --json
~~~

Python and Rust are first-class verification adapters. A Python project receives bounded AST syntax validation and detected pytest/unittest checks; standard and release profiles enable Ruff when `ruff.toml`, `.ruff.toml` or `[tool.ruff]` configuration is present, and standard/release profiles enable mypy when `[tool.mypy]`, `mypy.ini`, `.mypy.ini` or `[mypy]` in `setup.cfg` is configured. Standard/release profiles also enable Pyright when `pyrightconfig.json` or `[tool.pyright]` is present; the project manages the Pyright executable. Standard/release profiles also run Pylint when `.pylintrc`, `pylintrc`, `[tool.pylint]` or `[pylint]` in `setup.cfg` is present. A Rust project receives `cargo test --all-targets`, `cargo fmt --all -- --check`, and (for release profiles) strict Clippy checks. The language report shows the actual adapter check set next to the percentage, and keeps Python/Rust rows visible even in a workspace that currently contains zero files for one of them.
