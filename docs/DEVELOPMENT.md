# Development

## Requirements
Node.js 20.11+, npm and Git.

```bash
git clone https://github.com/NetCore-Technologies/FORGE.git
cd FORGE
npm ci
npm run check
npm pack --dry-run
```

## Layout
- `bin/`: executable entry point
- `src/`: CLI implementation
- `test/`: Node test suite
- `Website/`: static multi-page site
- `docs/`: user and maintainer documentation
- `.github/workflows/`: CI, deployment and security automation

Keep command parsing explicit, validate inputs before file access, bound untrusted input and test success and failure paths. Update the CLI reference and website when commands change.

For website edits, preserve shared navigation and test keyboard focus and reduced-motion behaviour. Run `npm run check` before opening a pull request.
