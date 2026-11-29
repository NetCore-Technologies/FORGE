# FORGE Control Center

The Control Center is the local web application served by the FORGE CLI. It is a multi-page application backed by the same project discovery, verification runner, policy engine, evidence store and deployment preflight as the command line.

## Start it

From a FORGE checkout:

~~~bash
npm install
npm run dev
~~~

Open the loopback URL printed by the server (default: http://127.0.0.1:4820). The installed CLI starts the same application with:

~~~bash
forge gui
~~~

The Control Center binds to 127.0.0.1 only. It checks the request Host and Origin, rejects cross-origin mutations and requires a local authenticated session for project APIs.

## First boot and account security

On first boot, create the local owner account. Setup asks for:

- Display name and username.
- The project workspace directory.
- A password and confirmation.
- Morning/afternoon/evening appearance preference and local switch times.
- Session idle timeout.

The password is derived with Node.js scrypt using a random per-account salt. The password is never written as plaintext. Account and preference JSON files are stored outside the project in the platform's user configuration directory:

- Linux/macOS: ~/.config/forge/control-center/
- Windows: %APPDATA%/forge/control-center/

Set FORGE_DATA_DIR to select an alternate private directory (for example, a dedicated test directory). The account store uses restrictive directory/file permissions on POSIX systems and atomic updates. It refuses a symbolic-link account storage directory or target.

The browser receives a random, HttpOnly, SameSite=Strict session cookie. Session tokens are stored as SHA-256 digests in the running FORGE process; passwords and raw tokens are not stored in the project. Sessions expire after the configured idle timeout and have a 24-hour absolute lifetime. Restarting the server invalidates all sessions. Password changes revoke every existing session.

This is a local single-owner account, not a multi-user identity provider or a cloud account. The local account protects accidental access to the loopback Control Center; it does not replace the operating-system account or disk encryption.

## Pages

- **Overview** summarizes the selected workspace, readiness, recent executions and deployment gates.
- **Readiness** inspects required project files, toolchains and Git state without running scripts.
- **Product roadmap** searches the canonical 1,000-feature catalogue with implemented/planned and domain filters; it uses the same authenticated API as `forge roadmap` and `forge-sdk roadmap`.
- **Verify planner** infers project-native checks from manifests and lets the owner review and select checks.
- **Execution profiles** saves named reusable check packs with bounded timeouts, retries and parallel worker limits; the same stored profiles can be run through the GUI, Node CLI or Python SDK.
- **Execution engine** starts verification, reports progress, supports cancellation and displays the quality-gate evaluation.
- **Traces & evidence** lists correlated JSONL traces, inspects ordered event records and exports redacted JSON, CSV and JUnit reports. The Verify planner can export the inferred plan as portable JSON.
- **Deployments** displays release and APT preflight gates and can build unsigned local candidates with package hashes, CycloneDX SBOM and in-toto SLSA provenance. The candidate verifier re-hashes artifacts; public preflight never publishes a release.
- **Credentials** provides the owner-password-protected encrypted vault shared with the CLI and Python SDK.
- **Workspace files** browses permitted project text files, previews diffs and saves only after confirmation and a SHA-256 version check.
- **Project scripts** lists only package scripts present in the selected package.json. Starting a script displays the exact package-manager command and requires browser confirmation.
- **Guardrails** edits the local allow/deny policy and evaluates a tool decision. An explicit deny takes precedence over allow.
- **Activity** shows local evidence and event history.
- **Local inference and evaluation** connects only to Ollama at 127.0.0.1:11434. Bounded inference reports model timing and token telemetry. The dedicated Model Evaluation route runs up to 50 schema-validated user test cases, compares expected responses, reports pass score and latency percentiles, and enforces a configurable quality threshold. The assistant and evaluation workflows are separate navigation pages. Evaluation prompts and model responses are not persisted to execution traces. The assistant can also draft a verification selection using only check names and adapter types FORGE already discovered; the response is validated against that catalog and handed to the Planner for human review.
- **CLI commands** provides a live allowlisted runner backed by FORGE's own CLI entry point. It invokes structured arguments without a browser-supplied shell string; engine execution requires explicit confirmation.
- **Python SDK** documents the standard-library Python client.
- **Installations** presents user-level installers and the current signed APT archive state.
- **Settings** controls the workspace path, theme schedule, session timeout and local password.

## Release candidates

The Deployments page can build unsigned local packages after the latest engine quality gate passes and the Git worktree is clean. Candidate output includes an npm archive, an optional Debian package, a CycloneDX 1.5 dependency SBOM and an in-toto SLSA provenance statement tied to the source commit. Every artifact has a SHA-256 entry in candidate.json. The candidate history UI and `forge engine verify-candidate ID` re-hash each file and validate SBOM/provenance identity. Local candidates remain unsigned and unpublished; public release and APT publication still require the protected signing and approval workflows.

## Credentials vault

The local Credentials page and `forge credentials` CLI share an encrypted vault in the private FORGE state directory. AES-256-GCM protects all entry fields; a scrypt-derived key uses the owner password and a fresh random salt. Every operation verifies the owner password again. Reveal is explicit, and CLI secret input is masked. Python SDK methods use the same authenticated API. Secrets are not included in FORGE activity traces or automatically passed to project tools.

## Workspace browsing

The folder picker returns directory names only. During first boot it can browse inside the user's home directory and the directory FORGE was launched against. After sign-in it can browse existing directories on the local machine. Symbolic-link directory targets are rejected. Changing the selected workspace takes effect for subsequent requests in the current server process.

The workspace path is user-selected local state. The file explorer hides environment files, credentials, Git internals, generated/dependency directories, private keys and symlinks; text previews are limited to 512 KiB. Saving requires a reviewed diff, an explicit confirmation and an unchanged original SHA-256. When local Ollama is online, the editor can also send the selected safe text file to the first detected local model for advisory review; it never applies model output. FORGE does not upload project contents.

## Theme schedule

The auto theme follows three configurable phases using the browser's local time: morning, afternoon and evening. The default transitions are 07:00, 13:00 and 18:00. Each phase can be pinned manually, and the header appearance control cycles through all three palettes. The settings are persisted in the local owner profile; an older settings file without an afternoon time automatically receives the 13:00 default.

## Project execution and approval

The script runner executes only a declared package script using the detected package manager, with the project directory as its working directory. It does not accept arbitrary browser-supplied shell strings. The owner must confirm the command. A script can still modify project files or access the network according to the current user's operating-system permissions.

Verification executes checks inferred by the existing adapters. Review the inferred plan before execution. The engine persists traces under `.forge/traces/` and summary events under `.forge/events.jsonl`. Command output is not included in the browser's public run summary.

When `package.json` declares `forge.hooks.preVerification` or `forge.hooks.postVerification`, the Planner displays those package-script names and commands before execution. The engine runs pre-hooks sequentially, runs checks only when the pre-hooks pass, and runs post-hooks for cleanup unless the run is cancelled. Hook outcomes appear in the execution list, lifecycle stages, quality gate and trace. One-off package-script runs deliberately do not trigger verification hooks.

When `forge.verification.requireApproval` is enabled in `package.json`, the Planner shows a manual approval checkpoint. Starting a run asks the signed-in local owner to confirm the reviewed checks and hooks. The server creates the receipt from the authenticated owner session—not from a browser-supplied username—and stores the actor, method and timestamp in the run trace and evidence.

Named execution profiles are stored in `.forge/profiles.json` with owner-only file permissions. They contain a base profile, check identifiers discovered for the workspace, a timeout, retry budget and parallel worker limit—not arbitrary commands. FORGE re-discovers and validates the selected check names when a profile is saved and again each time it is run, so a stale profile fails rather than executing a command that is no longer part of the project plan. Up to 50 profiles can be stored per workspace.

The local policy page evaluates policy rules; it is not an operating-system sandbox and does not intercept arbitrary third-party processes.

## Local AI

The assistant probes http://127.0.0.1:11434/api/tags and sends generation requests to http://127.0.0.1:11434/api/generate. It does not use hosted model providers. The plan drafter sends only the user's goal and a bounded catalog of FORGE-discovered check names/adapters—not source files, credentials, environment variables or executable command strings. The server rejects invalid JSON, unknown or duplicate check names and malformed risk notes, then maps accepted names back to trusted commands discovered by FORGE. The draft remains unexecuted and requires a human to review it in the Planner and separately start selected checks.

## Python SDK

Install from the repository root:

~~~bash
python -m pip install -e ./python
~~~

Use ForgeClient from forge_sdk or the forge-sdk command. `ai_plan_draft(model, goal, profile='standard')` and `forge-sdk ai-plan --model MODEL --goal 'Run focused tests'` request a local draft; they never execute it. The SDK restricts its endpoint to http://127.0.0.1:<port> and uses the same session-protected HTTP API as the GUI.

## Current limitations

The Control Center is local-first and single-owner. It is not a remote team console, hosted authentication provider, cloud CI runner or general-purpose container sandbox. Deployment actions can produce local unsigned package candidates, but public releases and APT publication remain protected; actual release and APT publication remain in protected GitHub Actions environments.


## Context-aware recommendations

The Overview page and `/api/assistant/recommendations` endpoint produce ranked next steps from the detected verification checks, recent execution traces and the local deployment preflight. The same read-only result is available through `forge recommend --json` and `ForgeClient.recommendations()` / `forge-sdk recommendations`. Recommendations contain a stable identifier, priority, rationale and a Control Center route. They are advisory: they do not execute scripts, modify files, retry failed checks or change deployment settings. An inactive APT repository remains gated until protected signing credentials and a successful signed Pages deployment are verified.
