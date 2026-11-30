# Development

## Requirements

- Node.js 22.14 or later
- npm
- Git

## Setup and checks

```bash
git clone https://github.com/NetCore-Technologies/FORGE.git
cd FORGE
npm ci
npm run check
npm pack --dry-run
```

`npm run check` runs JavaScript syntax/static checks, website page/link checks and the Node test suite. CI runs on Node 22 and 24.

## Layout

- `bin/`: executable entry point
- `src/`: CLI and local GUI implementation
- `src/gui/`: dashboard assets served by the loopback Control Center
- `test/`: Node test suite
- `Website/`: static multi-page site
- `docs/`: user and maintainer documentation
- `.github/workflows/`: CI, deployment, security and release automation

## CLI development

Keep argument parsing explicit, validate input before file access, bound untrusted input and test success and failure paths. Add tests and update `docs/CLI.md` whenever command behaviour changes. The repository inspector and Control Center must remain read-only. The GUI server must bind only to loopback, allow only fixed GET/HEAD routes and never execute project scripts.

## Website development

Edit the relevant page and shared `Website/styles.css` or `Website/app.js`. Run `npm run check:website`. Keep navigation consistent across all pages, use semantic landmarks and support keyboard operation and reduced motion.

## GitHub Pages deployment troubleshooting

The Pages workflow must use the GitHub Actions deployment source. Check **Repository Settings → Pages → Build and deployment → Source → GitHub Actions**. The workflow now uses the current Pages action family (configure-pages v6, upload-pages-artifact v5 and deploy-pages v5).

If the build and artifact upload succeed but GitHub reports `Deployment failed, try again later` after creating a deployment, verify the Pages source and environment permissions first. If the Pages deployment resource is stuck, an administrator may need to unpublish/disable Pages and re-enable GitHub Actions as the source, then rerun the workflow. That repository-level setting cannot be changed by a source commit.

## Pull request expectations

Keep a pull request focused and explain the user-facing impact. Include tests, docs and known limitations. Review CI, GitHub's CodeQL default setup and dependency review before merging. This repository uses CodeQL default setup; do not add a competing advanced CodeQL workflow unless default setup is first disabled in repository settings.
