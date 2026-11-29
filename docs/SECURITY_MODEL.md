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
- Container image signing uses GitHub Actions OIDC keyless certificates; verification pins the exact publishing workflow identity and issuer, then checks the signed payload against the requested GHCR repository and immutable digest.
- Downloaded release provenance is verified per artifact with GitHub CLI against the exact repository, release tag, signer workflow, SLSA v1 predicate, OIDC issuer and the SHA-256 digest of the downloaded bytes.
- Secrets are read from environment variables and are not stored in event records.
- Timestamped webhook deliveries use a persistent, descriptor-checked replay cache with an exclusive lock, bounded size and atomic replacement.
- CI, CodeQL, dependency review and scheduled dependency audits complement manual review.

## Release artifact inspection

The protected release workflow checks the generated SPDX SBOM against the dependency audit report, enforces a reviewed SPDX licence allowlist/denylist and scans package archives, Debian assets and installers with ClamAV before signing. Missing or malformed audit evidence, undeclared or unapproved licences, malware findings, scanner failures and timeouts block the release. The vulnerability and licence gates validate package metadata and declared policy; they do not establish that every dependency is safe. The malware scan is an additional signal, not a substitute for dependency review, code scanning, signatures or provenance verification.

## Post-release health monitoring

Release smoke plans are generated as non-executing command lists. The health observer accepts only HTTPS checks for the approved public GitHub, npm, GHCR and FORGE website hosts, rejects redirects, bounds the polling window/sample count/request timeouts and reports failures without executing remediation. Health observations are advisory evidence; they do not modify packages, change release settings or perform automatic rollback.

## Code scanning configuration

This repository uses GitHub CodeQL **default setup**. Do not run a separate advanced CodeQL init/analyze workflow alongside it: GitHub rejects SARIF analyses from advanced configurations while default setup is enabled. Keep the built-in setup active and use its security overview for results.

## Limitations
Legacy raw-payload webhook HMAC mode has no freshness or replay protection. Timestamped mode signs the timestamp and payload together, checks bounded clock drift and uses a local locked replay cache; it is not a distributed replay service. Policy evaluation is not process isolation. A verified container signature establishes that the immutable image digest was signed by the pinned workflow identity; it does not prove the image is vulnerability-free or safe to run. Do not treat event history as cryptographic proof of execution.


## Local credential storage

The optional credential vault stores metadata and secret values in one JSON envelope in the private Control Center state directory. The envelope uses AES-256-GCM authenticated encryption and an scrypt-derived key, with random salt and nonce values on each write. The owner password is re-entered before list, save, reveal or delete. The vault plaintext is not written to the repository or application logs. Password changes re-encrypt the vault before the old sessions are invalidated. The local GUI exposes explicit reveal only; the CLI masks password and secret input and refuses non-interactive prompting. The Python SDK sends the owner password only to the loopback API over local HTTP.

