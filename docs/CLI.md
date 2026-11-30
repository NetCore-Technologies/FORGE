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
| `forge init [directory]` | Initialise local configuration and event history |
| `forge doctor [--json]` | Inspect Node.js, Git and local FORGE configuration |
| `forge inspect [directory] [--json]` | Audit repository readiness without executing project code |
| `forge gui [directory] [--port N]` | Start the local read-only Control Center |
| `forge verify [directory] [--json]` | Run supported project checks that exist |
| `forge guard check --tool NAME` | Evaluate a tool against policy |
| `forge guard allow NAME` / `deny NAME` | Update policy rules |
| `forge guard policy show` | Show policy |
| `forge hooks verify FILE --secret-env NAME --signature VALUE` | Verify webhook HMAC |
| `forge trace list [--limit N] [--json]` | List bounded local event history |

## Local Control Center

Run `forge gui` to start the dashboard on `127.0.0.1`. It shows repository checks, package/runtime metadata, local policy counts and recent event records. It serves only fixed GET/HEAD routes and does not execute scripts, mutate files or expose a remote control plane. Press Ctrl+C to stop it. See [GUI documentation](GUI.md).

## Repository inspection

`forge inspect` checks common open-source repository standards, package metadata, GitHub Actions, documentation, website pages and Git state. It never executes package scripts or makes network requests. Missing recommendations are warnings, while invalid package metadata is an error.

## Project verification

`forge verify` discovers the project's package manager and runs supported scripts in this order: `lint`, `typecheck`, `test`, `build`. It does not install dependencies or invent missing checks. Project scripts run with the invoking user's privileges; inspect them first.

## Policy behaviour

The policy evaluator defaults to deny. Explicit deny rules take precedence over allow rules. It reports a decision but does not intercept tools or enforce process isolation.

## Webhook verification

The verifier checks exact payload bytes using HMAC-SHA256 and an environment-provided secret. The current payload limit is 5 MiB. It compares signatures in constant time. Timestamp validation and replay protection are not implemented.

## Local state

`forge init` creates `.forge/config.json`, `.forge/policy.json` and `.forge/events.jsonl`. Event records intentionally omit raw command output, webhook bodies and secrets. Protect this directory as project metadata.
