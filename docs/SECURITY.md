# Security Policy

FORGE is early-stage software. Please do not rely on it as a production security boundary unless a specific capability is documented, tested and released for that purpose.

## Supported versions

Security fixes are currently developed against the latest code on the `main` branch. Once stable releases are published, this policy will be updated with a supported-version window.

## Reporting a vulnerability

**Please do not report exploitable vulnerabilities in public GitHub issues or discussions.** Use [GitHub's private vulnerability reporting](https://github.com/NetCore-Technologies/FORGE/security/advisories/new) for this repository.

Include, where safe:

- A concise description of the affected component and impact.
- The affected commit, release or environment.
- Reproduction steps or a minimal proof of concept.
- Any suggested mitigation.

Do not attach live credentials, customer data or unrelated personal information. If private vulnerability reporting is unavailable, contact the repository maintainers through an established private channel listed on the organisation profile.

## Response

Maintainers will acknowledge reports as soon as reasonably practicable, investigate the issue, coordinate a fix and publish an advisory when disclosure is appropriate. No fixed response-time guarantee is made while the project is in early development.

## Security scope and limitations

- The current `forge guard` command evaluates local policy decisions; it does not intercept calls, sandbox processes or enforce OS permissions.
- `forge verify` executes scripts defined by the project's `package.json`; inspect those scripts before invoking it.
- Webhook signature verification accepts raw payload bytes and an environment-provided HMAC secret; callers remain responsible for authenticating the transport and applying replay protection.
- Local event records are not tamper-proof audit storage.

Please report security issues responsibly and allow maintainers a reasonable opportunity to investigate before public disclosure.
