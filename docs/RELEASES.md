# Release and npm Publishing

## Package configuration

The npm package is configured as `@netcore-technologies/forge`. Verify that the NetCore Technologies npm organisation/scope exists and that the intended publisher has publish access before the first release. A GitHub organisation name does not automatically grant npm scope ownership.

## Pre-release checklist

1. Update `version` in `package.json` and commit the matching lockfile change.
2. Run `npm run check` and `npm pack --dry-run`.
3. Inspect the packed file list; only `bin/`, `src/`, README and LICENSE are shipped.
4. Confirm `npm whoami` and `npm access ls-packages` from the authorised release account.
5. Confirm the GitHub repository secret `NPM_TOKEN` is present and has least-privilege publish access.
6. Push a matching `vX.Y.Z` tag to trigger `.github/workflows/npm-publish.yml`.
7. Verify the registry version, provenance and GitHub release notes after the workflow succeeds.

The workflow publishes only on a version tag and runs the test/check suite before `npm publish`. Publishing cannot succeed until a valid `NPM_TOKEN` is configured and the npm package scope is controlled by the publisher.

## Versioning

FORGE is pre-1.0. Use semantic versioning with `0.y.z`: increment `z` for compatible fixes and `y` for new functionality that may change the pre-1.0 API. Document breaking CLI or configuration changes in release notes.
