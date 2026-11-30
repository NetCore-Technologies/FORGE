# FORGE Control Center

Start the local dashboard with `forge gui`.

## Current scope

The first GUI release displays:
- project name, version, root directory and Node.js runtime;
- repository-readiness file checks;
- local policy default and explicit allow/deny counts;
- recent metadata from `.forge/events.jsonl`;
- detected Node.js, Python, Go, Rust, Java/Maven, Java/Gradle, Ruby and PHP manifests plus a bounded inventory of source file types;
- local Git branch and working-tree state;
- searchable activity history with event-type filtering;
- language-inventory search and category filters for compiled/JVM, scripting, web/markup, data/query and other source types;
- quick, standard and release verification-plan previews, including individual and whole-plan command copying;
- latest verification status, run profile, passed-check totals and correlation-aware activity;
- visible allow/deny policy rules, copyable rule patterns and configured retention/profile settings;
- a read-only policy playground that evaluates a tool identifier and shows the matching rule and decision;
- active section navigation, responsive mobile navigation, live refresh status and reduced-motion support;
- copyable CLI examples.

The language inventory walks at most 3,000 directory entries and five directory levels, skips dependency/build/cache directories and does not follow symbolic links. It recognises TypeScript, JavaScript, Python, Java, Rust, Go, C/C++, C#/.NET, PHP, Ruby, Swift, Kotlin, Scala, SQL, CSS, HTML and shell scripts; unfamiliar source extensions are grouped as Other.

The Control Center can execute an explicitly selected verification profile using the same planner and async process coordinator as `forge verify`. A run requires a deliberate click, displays per-check progress and exit status, supports cancellation, and writes one correlated summary to `.forge/events.jsonl`. The UI does not display or persist child-process stdout/stderr. Policy evaluation and policy configuration remain read-only; the Control Center does not edit project files, manage credentials, intercept tools or claim to sandbox processes. The policy playground calls the same local policy evaluator as the CLI and never mutates policy or writes an event. The verification planner also lets you preview a custom timeout (1–1800 seconds) and an optional comma-separated selection of named checks. Invalid timeouts and names are rejected by the local read-only API; the generated terminal command mirrors the chosen profile, timeout and selection.

## Network and security boundary

The HTTP server binds only to IPv4 loopback `127.0.0.1`. There is no public-bind option. It accepts GET/HEAD plus a narrowly scoped same-origin JSON POST API for starting and cancelling verification, requires the exact loopback Host and Origin for every action, limits run requests to 4 KiB, allows only one active run and serves a fixed asset/API route allowlist and sets no-store, nosniff, no-referrer, same-origin resource and restrictive Content Security Policy headers.

The overview and policy-evaluation responses are generated locally and do not make external HTTP requests. Event history is treated as user-editable metadata. The dashboard reads only bounded metadata: the most recent event fields, up to 20 policy rules per side, and the latest verification check summary. Raw command output, secrets and webhook bodies are not loaded into the dashboard. Periodic refresh pauses while the browser tab is hidden. Stop the server with Ctrl+C.

## Run

```bash
forge gui
forge gui . --port 4820
forge gui . --port 0
```

The default port is 4820. Port 0 asks the operating system for an available port; the selected URL is printed in the terminal.

## Implementation

- `src/gui.js`: loopback HTTP server, bounded verification-run API, cancellation, correlated evidence and fixed static routes.
- `src/gui/index.html`: semantic dashboard structure.
- `src/gui/dashboard.css`: responsive FORGE ember/teal visual system and reduced-motion support.
- `src/gui/dashboard.js`: same-origin refresh, text-only DOM rendering, live section navigation, searchable/filterable evidence, copyable policy rules, read-only policy evaluation, verification planning and execution, progress polling, cancellation and clipboard helpers.
- `e2e/gui.playwright.mjs`: Chromium coverage for project state, backend-aware planning, a successful local verification run, activity filtering and responsive navigation.


The verification planner exposes bounded timeout and retry settings as well as optional named-check selection; its generated command mirrors each selected option without running it in the browser.


The verification planner exposes a bounded default retry count as well as per-check timeout and optional named-check selection; its generated command mirrors each chosen option without running it in the browser.
