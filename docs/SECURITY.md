# Security Policy

## Supported versions
Security fixes are developed on the default branch, `main`. FORGE is pre-1.0; older release lines are not guaranteed maintenance.

## Report a vulnerability
Use [GitHub's private vulnerability reporting](https://github.com/NetCore-Technologies/FORGE/security/advisories/new). Include impact, affected version/commit, reproduction steps and mitigations if known. Do not publish exploit details or include live credentials and private payloads.

## Security model
FORGE is a local-first developer platform with a loopback Control Center, not a sandbox or privileged enforcement daemon. Repository inspection is separate from explicit execution actions: project checks and scripts run with the invoking user's operating-system privileges after review and confirmation. The Control Center binds to 127.0.0.1, uses authenticated sessions and same-origin checks for mutations, and exposes allowlisted operations rather than arbitrary remote command execution. Policy evaluation reports decisions but does not replace operating-system isolation. Webhook timestamp/replay protections depend on the selected verification mode. See [the security model](SECURITY_MODEL.md).
