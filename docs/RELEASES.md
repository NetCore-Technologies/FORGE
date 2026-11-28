# Release and trusted publishing

## npm package

The native package is `@netcore-technologies/forge`. The release workflow is `.github/workflows/npm-publish.yml` and publishes only when a matching `vX.Y.Z` tag is pushed.

### One-time npm setup

1. Create or join the npm organisation that owns the `@netcore-technologies` scope. A GitHub organisation does not automatically create an npm organisation.
2. Build and verify the package locally with `npm ci`, `npm run check` and `npm pack --dry-run`.
3. npm trusted publishers are configured on an existing package. For the initial package bootstrap, publish one reviewed version from an authorised maintainer account with 2FA; verify the package contents before publishing.
4. Open the package on [npmjs.com](https://www.npmjs.com/package/@netcore-technologies/forge) → **Settings** → **Trusted publishing** → **GitHub Actions**.
5. Add this exact publisher:
   - **Organization or user:** `NetCore-Technologies`
   - **Repository:** `FORGE`
   - **Workflow filename:** `npm-publish.yml` (filename only)
   - **Environment:** `npm`
   - Allow direct `npm publish` for the current workflow (or change the workflow to staged publishing if every release should require a separate human approval).
6. In GitHub repository settings, create the `npm` environment. Add required reviewers if release approval is desired. The workflow uses GitHub-hosted runners and `id-token: write`; it does not use an npm write token.
7. After a successful trusted publish, consider npm package settings → **Publishing access** → **Require two-factor authentication and disallow tokens**. Revoke old automation write tokens that are no longer needed.

The workflow pins the package version to the tag, runs CI checks, inspects `npm pack --dry-run`, and publishes with provenance. npm's current trusted publishing requirements include npm CLI 11.5.1+ and Node.js 22.14.0+; this workflow uses Node.js 24 and upgrades npm before publishing. Use a GitHub-hosted runner, not a self-hosted runner.

### Release a version

1. Update `version` in `package.json` and the matching version in `package-lock.json`.
2. Run `npm run check` and `npm pack --dry-run`.
3. Commit the version change.
4. Create and push the matching tag, for example `git tag v0.1.0 && git push origin v0.1.0`.
5. Verify the **Publish npm package** workflow and the published provenance on npm.

Do not push a tag until the package scope exists, its trusted publisher exactly matches this workflow and the initial package bootstrap has been completed.

## PyPI

FORGE currently contains a **Node.js CLI only**. It does not have a Python import package or `pyproject.toml`, so there is no truthful PyPI distribution to upload today. Do not upload a placeholder package or wrap the Node executable and describe it as a Python implementation.

To publish a genuine Python distribution in a future Python SDK/CLI project:

1. Add a maintained Python package, a `pyproject.toml`, version metadata, README, licence and tests. Build both wheel and source distribution with `python -m build`.
2. Add a release workflow that checks out the source, runs tests, builds into `dist/`, and publishes using `pypa/gh-action-pypi-publish@release/v1`.
3. Give that job `permissions: id-token: write` and a GitHub environment named `pypi`. Do not pass a PyPI API token.
4. On PyPI → project → **Publishing**, add a GitHub Actions trusted publisher with owner `NetCore-Technologies`, repository `FORGE`, the exact release workflow filename and environment `pypi`.
5. Protect the `pypi` GitHub environment with required reviewers. For a new project, register the pending publisher at [PyPI's publishing settings](https://pypi.org/manage/account/publishing/) so the first trusted upload can create the project.
6. Upload only from the trusted GitHub-hosted workflow and confirm the attestations on PyPI.

The PyPA publishing action exchanges the GitHub OIDC identity for a short-lived PyPI upload token. TestPyPI is a separate service and needs its own trusted-publisher registration and environment.

## Versioning

FORGE is pre-1.0. Use semantic versioning with `0.y.z`: increment `z` for compatible fixes and `y` for new functionality that may change the pre-1.0 API. Document breaking CLI or configuration changes in release notes.

## Official references

- [npm trusted publishers](https://docs.npmjs.com/trusted-publishers/)
- [PyPI trusted publishers](https://docs.pypi.org/trusted-publishers/)
- [Adding a PyPI trusted publisher](https://docs.pypi.org/trusted-publishers/adding-a-publisher/)
- [Publishing with a PyPI trusted publisher](https://docs.pypi.org/trusted-publishers/using-a-publisher/)
