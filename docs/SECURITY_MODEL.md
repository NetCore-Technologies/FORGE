# FORGE security model

FORGE is a local developer-workbench CLI and read-only loopback Control Center, not a sandbox, remote control plane or privileged daemon.

## Trust boundaries
- Project scripts execute as the invoking operating-system user.
- The policy file is evaluated by the CLI; it does not intercept or enforce tool execution.
- Webhook payloads and signatures are untrusted input.
- Local event history is user-editable metadata, not tamper-proof evidence.
- The GUI binds to 127.0.0.1 only, serves fixed read-only routes and rejects non-local Host/Origin requests.

## Controls
- Policy evaluation defaults to deny; explicit deny rules take precedence.
- Inputs are validated by command modules and bounded where applicable.
- Initialisation uses exclusive file creation instead of a check-then-write sequence.
- Webhook payloads are opened once, checked with the resulting file descriptor and read through that same descriptor; final-component symbolic links are rejected on platforms exposing `O_NOFOLLOW`.
- Wildcard policy matching is constrained to tool identifier characters, anchored and deterministic; explicit deny rules always win.
- Evidence readers and writers use bounded, descriptor-based operations, an exclusive writer lock and atomic replacement when retention pruning is required.
- Webhook HMAC-SHA256 verification operates on exact payload bytes and uses constant-time digest comparison.
- Secrets are read from environment variables and are not stored in event records.
- CI, CodeQL, dependency review and scheduled dependency audits complement manual review.

## Code scanning configuration

This repository uses GitHub CodeQL **default setup**. Do not run a separate advanced CodeQL init/analyze workflow alongside it: GitHub rejects SARIF analyses from advanced configurations while default setup is enabled. Keep the built-in setup active and use its security overview for results.

## Limitations
Webhook timestamp validation and replay protection are not implemented. Policy evaluation is not process isolation. Do not treat event history as cryptographic proof of execution.
