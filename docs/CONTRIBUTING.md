# Contributing

Thanks for helping improve FORGE.

## Setup

Requirements: Node.js 22.14 or later, npm and Git.

```bash
git clone https://github.com/NetCore-Technologies/FORGE.git
cd FORGE
npm ci
npm run check
npm pack --dry-run
```

## Pull requests

- Keep changes focused and explain user impact.
- Add tests for behaviour changes and update docs.
- Never commit credentials, tokens, private webhook payloads or local `.forge` data.
- Run `npm run check` before requesting review.
- State which checks could not be run; do not claim unverified coverage.

## Engineering expectations

Use the existing Node.js ESM style and built-in APIs where practical. Validate inputs, bound untrusted data and avoid unnecessary runtime dependencies. Keep `forge inspect` read-only; `forge verify` intentionally executes the project's configured scripts.

## Security

Report vulnerabilities privately using GitHub Security Advisories, not public issues.
