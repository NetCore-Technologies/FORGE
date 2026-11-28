# FORGE security model

FORGE is a local developer-workbench CLI, not a sandbox, remote control plane or privileged daemon.

## Trust boundaries
- Project scripts execute as the invoking operating-system user.
- The policy file is evaluated by the CLI; it does not intercept or enforce tool execution.
- Webhook payloads and signatures are untrusted input.
- Local event history is user-editable metadata, not tamper-proof evidence.

## Controls
- Policy evaluation defaults to deny; explicit deny rules take precedence.
- Inputs are validated by command modules and bounded where applicable.
- Webhook HMAC-SHA256 verification operates on exact payload bytes and uses constant-time digest comparison.
- Secrets are read from environment variables and are not stored in event records.
- CI, CodeQL, dependency review and scheduled dependency audits complement manual review.

## Limitations
Webhook timestamp validation and replay protection are not implemented. Policy evaluation is not process isolation. Do not treat event history as cryptographic proof of execution.
