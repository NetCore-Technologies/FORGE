# Contributing to FORGE

Thanks for helping improve FORGE. Contributions are welcome across code, tests, documentation, accessibility and reproducible bug reports.

## Before opening a change

1. Search existing issues and pull requests to avoid duplicate work.
2. For substantial changes, open an issue or discussion first so scope and interfaces can be agreed.
3. Keep pull requests focused. Explain the user problem, implementation choice, compatibility impact and remaining limitations.
4. Never include credentials, private customer data or exploitable vulnerability details in a public issue or test fixture.

## Development setup

- Node.js 20.11 or later
- npm (included with Node.js)
- Git

```bash
git clone https://github.com/NetCore-Technologies/FORGE.git
cd FORGE
npm install
npm run check
```

The package has no runtime dependencies. Do not add one without documenting the need, compatibility impact and maintenance cost.

## Change requirements

- Add or update automated tests for changed behaviour.
- Update `README.md` and the relevant file under `docs/` when command behaviour, configuration or security properties change.
- Keep CLI output and exit codes predictable; preserve `--json` output for automation.
- Treat user-provided paths, payloads and configuration as untrusted input.
- Avoid logging secrets, webhook bodies or raw command output into `.forge/events.jsonl`.
- Preserve accessibility, keyboard operation, responsive layouts and `prefers-reduced-motion` support on the website.
- Do not describe planned work as implemented or a local policy evaluation as process isolation/enforcement.

## Pull request checklist

- [ ] The change has a clear use case and bounded scope.
- [ ] `npm run check` passes locally.
- [ ] Tests cover success, failure and relevant edge cases.
- [ ] Documentation and examples match the implementation.
- [ ] No secrets, generated build outputs or unrelated formatting changes are included.
- [ ] Accessibility and reduced-motion behaviour were considered for UI changes.

By participating, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
