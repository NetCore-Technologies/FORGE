# FORGE CLI Reference

The CLI requires Node.js 20.11 or later and has no runtime dependencies.

## Installation

From a source checkout:

```bash
npm install
npm link
forge --help
```

The npm package is configured as `@netcore-technologies/forge`; it is not available from the public registry until the first publish has completed.

## Commands

### `forge init [directory] [--force]`

Creates `.forge/config.json`, `.forge/policy.json` and `.forge/events.jsonl`. Policy defaults to deny. Existing config or policy files are not replaced unless `--force` is specified.

### `forge doctor [--project DIR] [--json]`

Inspects Node.js compatibility, Git availability, known project manifests and local FORGE configuration. JSON output is intended for scripts. An unsupported Node version or invalid local config produces a non-zero exit code.

### `forge verify [directory] [--json]`

Reads `package.json` and runs the supported scripts that are present: `lint`, `typecheck`, `test` and `build`. Scripts run in that order using the detected package manager (npm, pnpm, Yarn or Bun). Dependencies are not installed automatically. This command executes project-defined code; inspect the scripts first.

A verification record is appended to `.forge/events.jsonl`. Raw command output is not included in the event record. The command returns `0` when every selected check passes, `1` when a check fails, and `2` for invalid usage or project configuration.

### `forge guard check --tool NAME [--project DIR] [--json]`

Evaluates a name against `.forge/policy.json`. An absent policy uses an implicit default-deny policy. An explicit deny takes precedence over an allow. This evaluates policy only; it does not enforce access inside another application or operating-system process.

### `forge guard allow NAME` / `forge guard deny NAME`

Adds a tool name to the allow or deny list and removes it from the opposite list. Names are limited to 128 characters from lowercase letters, digits, `.`, `_`, `:`, and `-`.

### `forge guard policy show`

Prints the active policy as JSON.

### `forge hooks verify FILE --secret-env NAME --signature sha256=HEX`

Verifies the HMAC-SHA256 of the exact bytes in `FILE`. The secret is read from the specified environment variable and must contain at least 16 bytes. Payloads are limited to 5 MiB. The command does not implement transport authentication, timestamp validation or replay protection; callers must apply those controls where required.

### `forge trace list [--limit N] [--json]`

Displays recent events from `.forge/events.jsonl`. The limit must be between 1 and 500. Event history is local, editable and not tamper-proof audit storage.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Command succeeded / all selected checks passed |
| `1` | A check failed or a policy/signature decision was deny/invalid |
| `2` | Invalid arguments, invalid configuration or unsupported project setup |
