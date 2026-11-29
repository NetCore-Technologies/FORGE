# Security Policy

## Supported versions
Security fixes are developed on the default branch, `main`. FORGE is pre-1.0; older release lines are not guaranteed maintenance.

## Report a vulnerability
Use [GitHub's private vulnerability reporting](https://github.com/NetCore-Technologies/FORGE/security/advisories/new). Include impact, affected version/commit, reproduction steps and mitigations if known. Do not publish exploit details or include live credentials and private payloads.

## Security model
FORGE is a local CLI with a read-only loopback dashboard, not a sandbox or privileged enforcement daemon. Project scripts run with the invoking user's privileges. Policy evaluation reports allow/deny decisions but does not intercept tool execution. The Control Center binds to 127.0.0.1 and exposes read-only GET/HEAD routes. Webhook HMAC verification does not currently provide replay protection or timestamp validation. See [docs/SECURITY_MODEL.md](docs/SECURITY_MODEL.md).
