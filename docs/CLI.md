# FORGE CLI

Requires Node.js 20.11+.

## Install from source
```bash
npm ci
npm link
forge --help
```

The npm package is not yet published; check the npm registry before relying on a global install.

## Commands
| Command | Purpose |
| --- | --- |
| `forge --help` | Show help |
| `forge --version` | Show version |
| `forge init [directory]` | Initialise local configuration and event history |
| `forge doctor [--json]` | Inspect runtime and project |
| `forge verify [directory] [--json]` | Run supported project checks that exist |
| `forge guard check --tool NAME` | Evaluate a tool against policy |
| `forge guard allow NAME` / `deny NAME` | Update policy rules |
| `forge guard policy show` | Show policy |
| `forge hooks verify FILE --secret-env NAME --signature VALUE` | Verify webhook HMAC |
| `forge trace list [--limit N] [--json]` | List bounded local event history |

Project scripts run with the current user's privileges. Inspect them before running `forge verify`.
