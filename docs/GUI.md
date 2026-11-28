# FORGE Control Center

Start the local dashboard with `forge gui`.

## Current scope

The first GUI release displays:
- project name, version, root directory and Node.js runtime;
- repository-readiness file checks;
- local policy default and explicit allow/deny counts;
- recent metadata from `.forge/events.jsonl`;
- detected Node.js, Python, Go, Rust, Java and Ruby manifests;
- local Git branch and working-tree state;
- searchable activity history with event-type filtering;
- quick, standard and release verification-plan previews, including copyable commands;
- copyable CLI examples.

The GUI is read-only. It does not execute project scripts, edit project files, change policy, manage credentials, intercept tools or claim to sandbox processes.

## Network and security boundary

The HTTP server binds only to IPv4 loopback `127.0.0.1`. There is no public-bind option. It accepts only GET and HEAD, checks the Host and Origin headers, serves a fixed asset/API route allowlist and sets no-store, nosniff, no-referrer, same-origin resource and restrictive Content Security Policy headers.

The overview response is generated locally and does not make external HTTP requests. Event history is treated as user-editable metadata. Raw command output, secrets and webhook bodies are not loaded into the dashboard. Stop the server with Ctrl+C.

## Run

```bash
forge gui
forge gui . --port 4820
forge gui . --port 0
```

The default port is 4820. Port 0 asks the operating system for an available port; the selected URL is printed in the terminal.

## Implementation

- `src/gui.js`: loopback HTTP server, read-only overview API and fixed static routes.
- `src/gui/index.html`: semantic dashboard structure.
- `src/gui/dashboard.css`: responsive FORGE ember/teal visual system and reduced-motion support.
- `src/gui/dashboard.js`: same-origin refresh, text-only DOM rendering, activity filters, verification plan preview and clipboard helpers.
