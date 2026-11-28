# FORGE Security Model — Current CLI

This document describes the implementation in the current source tree. It is not a certification or a claim that FORGE is a security enforcement platform.

## Trust boundaries

- The user's project directory and its configuration are treated as untrusted input.
- Project package scripts are executable code and run only when a user invokes `forge verify`.
- The local `.forge` directory is writable by the current user and is not tamper-proof.
- Webhook payload files and signature strings are untrusted input.
- HMAC secrets enter through environment variables and are not written to disk by FORGE.

## Tool policy evaluator

The default policy is `{"version":1,"default":"deny","allow":[],"deny":[]}`. Tool identifiers are restricted to a conservative character set and length. Explicit deny entries override explicit allow entries. The evaluator records its decision and reason.

This is a standalone decision function. It does not hook into MCP, agent runtimes, shell execution, filesystem permissions or OS security controls. An application must call the evaluator and independently enforce its result for it to have an effect.

## Webhook signature validation

`forge hooks verify` reads a payload file as raw bytes, computes HMAC-SHA256 with the environment-provided key, validates the hex digest format and uses constant-time digest comparison. Payload size is capped at 5 MiB.

The command does not implement timestamp verification, nonce tracking, replay prevention, HTTP request parsing, TLS or sender identity checks. Those remain responsibilities of the receiving service.

## Evidence

Events are written as JSON Lines under `.forge/events.jsonl`. Records contain timestamps, platform/runtime metadata and concise outcomes. Raw command output, webhook bodies and HMAC secrets are excluded. The log can be modified by the local user and must not be treated as an immutable audit source.

## Reporting

Report vulnerabilities through [GitHub private vulnerability reporting](https://github.com/NetCore-Technologies/FORGE/security/advisories/new). See the root [SECURITY.md](../SECURITY.md) policy for scope and handling.
