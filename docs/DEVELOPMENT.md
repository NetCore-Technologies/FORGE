# Development Guide

## Requirements

- Node.js 20.11 or later
- npm
- Git

There are no runtime dependencies. The project uses Node's built-in test runner.

## Setup and checks

```bash
git clone https://github.com/NetCore-Technologies/FORGE.git
cd FORGE
npm install
npm run check
npm pack --dry-run
```

`npm run check` performs JavaScript syntax checks, website consistency/link checks and the CLI test suite. `prepack` runs these checks before an npm package is packed.

## Project layout

```text
bin/                 Executable entry point
src/                 CLI implementation
scripts/             Repository and website checks
test/                Node test-runner suites
docs/                Product, security and development documentation
Website/             Static GitHub Pages site
.github/workflows/   CI, Pages deployment and npm publishing
```

## Engineering expectations

- Use built-in Node APIs unless an external dependency has a clear maintenance and security benefit.
- Keep command output stable and support JSON where documented.
- Validate input paths, argument formats, configuration schemas and payload size limits.
- Do not record credentials, payload bodies or unbounded command output in the event log.
- Add success, failure and invalid-input tests for new command behaviour.
- Make security limitations explicit; do not claim policy evaluation is sandboxing or runtime enforcement.

## Release readiness

Before tagging a release, run `npm run check`, inspect `npm pack --dry-run`, verify the package contents and confirm the npm publishing identity and access to the package scope. The tag workflow requires a configured `NPM_TOKEN` repository secret. See [RELEASES.md](RELEASES.md).
