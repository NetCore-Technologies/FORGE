# Release and trusted publishing

## Default-safe release controls

Formal publishing is **disabled by default**. Both tag-triggered publishing workflows require the repository variable `FORGE_RELEASE_ENABLED` to equal the exact string `true`:

- **Build and publish GitHub release assets** creates a GitHub Release only when the switch is enabled.
- **Publish npm package** publishes to npm only when the switch is enabled and the protected `npm` environment and npm trusted publisher allow it.

When the variable is absent or any other value, the tag workflow records a clear skipped job and performs no release creation or registry publishing. Do not enable this variable until the package, trusted publisher, release notes, version, checksums and approval requirements have been reviewed.

The repository also runs CI, dedicated documentation validation, dependency review, scheduled dependency audits, nightly verification, GitHub Pages deployment and OpenSSF Scorecard.

## Non-publishing release candidate preflight

Run the **Release candidate readiness (no publish)** GitHub Actions workflow from the Actions tab, optionally supplying the exact candidate version. It runs the full project checks, validates package, lockfile and version-matched changelog metadata, inspects the npm archive allowlist and runtime files, audits dependencies, builds the archive and SPDX SBOM, verifies SHA-256 checksums and stores the outputs as a short-lived workflow artifact.

This workflow has read-only repository permissions. It does not push a tag, create a GitHub Release, publish to npm or change the package version. It runs automatically on every push to `latest/development`.

Run the same checks locally:

```bash
npm ci
npm run check
npm run check:release
npm pack --ignore-scripts --dry-run
mkdir -p dist
npm pack --ignore-scripts --pack-destination dist
npm sbom --sbom-format spdx > dist/forge.spdx.json
(cd dist && sha256sum *.tgz *.spdx.json > SHA256SUMS && sha256sum --check SHA256SUMS)
npm run verify:artifacts -- dist
```

## One-time npm setup

1. Create or join the npm organisation that owns the `@netcore-technologies` scope. A GitHub organisation does not automatically create an npm organisation.
2. The initial package must exist before the trusted publisher can be configured. Bootstrap one reviewed version using an authorised maintainer account with 2FA.
3. Open the package on npmjs.com → Settings → Trusted publishing → GitHub Actions.
4. Configure owner `NetCore-Technologies`, repository `FORGE`, workflow filename `npm-publish.yml`, and environment `npm`. Allow direct `npm publish`.
5. Create the GitHub `npm` environment. Add required reviewers if releases need approval.
6. The workflow uses Node.js 24, current npm, `id-token: write`, GitHub-hosted runners and no long-lived npm write token.

npm trusted publishing requires npm CLI 11.5.1+ and Node.js 22.14.0+. See [npm's trusted publisher documentation](https://docs.npmjs.com/trusted-publishers/).

## Create a release (only after explicit approval)

1. Run the non-publishing release-candidate preflight and inspect its archive, SBOM and checksums.
2. Update `version` in `package.json` and `package-lock.json`, and add a matching `## [VERSION]` entry to `CHANGELOG.md` with at least two populated sections and three substantive bullets. Run `npm ci`, `npm run check` and `npm pack --ignore-scripts --dry-run`.
3. Commit the version change and merge it to the approved release branch.
4. Obtain the required maintainer approvals, then set the repository variable `FORGE_RELEASE_ENABLED=true`.
5. Create and push the exact matching tag, for example: `git tag v0.1.1 && git push origin v0.1.1`.
6. Confirm **Build and publish GitHub release assets** and **Publish npm package** both pass.
7. Check that the GitHub Release contains the tarball, SPDX SBOM and `SHA256SUMS`; verify npm provenance after publish.
8. Disable the release switch again after the approved release window if continuous release automation is not intended.

Do not tag a version until the npm scope and trusted publisher match the workflow. GitHub Release assets receive a GitHub build-provenance attestation only after the independent archive/SBOM/checksum verifier passes. The job requests OIDC and artifact-attestation permissions only within the gated release job. GitHub Release assets are created independently of npm authentication; fix an npm publish failure before announcing registry availability.

## PyPI

FORGE currently contains a **Node.js CLI only**. It does not have a Python import package or `pyproject.toml`, so there is no truthful PyPI distribution to upload today. Do not upload a placeholder package or wrap the Node executable and describe it as a Python implementation.

A future real Python SDK would need a maintained package, `pyproject.toml`, wheel/sdist build, tests and a separate trusted publisher using `pypa/gh-action-pypi-publish@release/v1`, `id-token: write` and a protected GitHub environment named `pypi`. See [PyPI trusted publishers](https://docs.pypi.org/trusted-publishers/).

## Versioning

FORGE is pre-1.0. Use semantic versioning with `0.y.z`: increment `z` for compatible fixes and `y` for new functionality that may change the pre-1.0 API. Document breaking CLI, GUI or configuration changes in release notes.
