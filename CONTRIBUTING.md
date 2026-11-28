# Contributing

Thanks for helping improve FORGE.

## Setup
Requires Node.js 20.11+ and npm.

```bash
git clone https://github.com/NetCore-Technologies/FORGE.git
cd FORGE
npm ci
npm run check
npm pack --dry-run
```

## Pull requests
- Keep changes focused and explain user impact.
- Add tests for behaviour changes and update documentation.
- Never commit credentials, tokens, private webhook payloads or local .forge data.
- Run `npm run check` before requesting review.
- State which checks could not be run; never claim unverified coverage.

## Security
Report vulnerabilities privately using GitHub Security Advisories, not public issues.
