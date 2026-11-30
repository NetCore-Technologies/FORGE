# Release and trusted publishing

## Automated release jobs

Pushing a tag matching `vX.Y.Z` triggers two independent jobs:

1. **Build and publish GitHub release assets** (`.github/workflows/release-assets.yml`) checks out the tag, runs the full quality suite, verifies the version, builds the npm tarball, generates an SPDX SBOM and SHA-256 checksums, and creates GitHub release notes/assets.
2. **Publish npm package** (`.github/workflows/npm-publish.yml`) repeats release checks and publishes with npm trusted publishing and provenance using GitHub OIDC.

The repository also runs CI, dedicated documentation validation, dependency review, scheduled dependency audits, nightly verification, GitHub Pages deployment and OpenSSF Scorecard.

## One-time npm setup

1. Create or join the npm organisation that owns the `@netcore-technologies` scope. A GitHub organisation does not automatically create an npm organisation.
2. The initial package must exist before the trusted publisher can be configured. Bootstrap one reviewed version using an authorised maintainer account with 2FA.
3. Open the package on npmjs.com → Settings → Trusted publishing → GitHub Actions.
4. Configure owner `NetCore-Technologies`, repository `FORGE`, workflow filename `npm-publish.yml`, and environment `npm`. Allow direct `npm publish`.
5. Create the GitHub `npm` environment. Add required reviewers if releases need approval.
6. The workflow uses Node.js 24, current npm, `id-token: write`, GitHub-hosted runners and no long-lived npm write token.

npm trusted publishing requires npm CLI 11.5.1+ and Node.js 22.14.0+. See [npm's trusted publisher documentation](https://docs.npmjs.com/trusted-publishers/).

## Create a release

1. Update `version` in `package.json` and `package-lock.json`.
2. Run `npm ci`, `npm run check` and `npm pack --dry-run`.
3. Commit the version change and merge it to the release branch.
4. Create and push the exact matching tag: `git tag v0.1.1 && git push origin v0.1.1`.
5. Confirm **Build and publish GitHub release assets** and **Publish npm package** both pass.
6. Check that the GitHub Release contains the tarball, SPDX SBOM and `SHA256SUMS`; verify npm provenance after publish.

Do not tag a version until the npm scope and trusted publisher match the workflow. GitHub Release assets are created independently of npm authentication; fix an npm publish failure before announcing registry availability.

## PyPI

FORGE currently contains a **Node.js CLI only**. It does not have a Python import package or `pyproject.toml`, so there is no truthful PyPI distribution to upload today. Do not upload a placeholder package or wrap the Node executable and describe it as a Python implementation.

A future real Python SDK would need a maintained package, `pyproject.toml`, wheel/sdist build, tests and a separate trusted publisher using `pypa/gh-action-pypi-publish@release/v1`, `id-token: write` and a protected GitHub environment named `pypi`. See [PyPI trusted publishers](https://docs.pypi.org/trusted-publishers/).

## Versioning

FORGE is pre-1.0. Use semantic versioning with `0.y.z`: increment `z` for compatible fixes and `y` for new functionality that may change the pre-1.0 API. Document breaking CLI, GUI or configuration changes in release notes.
