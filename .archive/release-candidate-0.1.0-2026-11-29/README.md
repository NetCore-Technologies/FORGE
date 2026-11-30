# Archived FORGE release-candidate material

Archived from the tracked `dist/` directory on 2026-11-29.

This is historical candidate material for the old `0.1.0` package version, **not** a published release and not the `v0.0.1` release bundle.

Contents include an SPDX SBOM, its detached signature, a checksum manifest and its detached signature, and a detached signature named for the old npm tarball. The original `netcore-technologies-forge-0.1.0.tgz` is not present in the repository, so its detached signature and checksum cannot be independently verified from this archive. Do not use these files to install FORGE or to establish a trusted release.

The public signing key has been moved to `support/keys/forge-release-signing-public-key.asc` so it is not mixed into generated build output. The key is public data; no private signing key or passphrase is stored here.

Fresh release workflows must build a clean `dist/` directory and generate all release materials from the exact tagged source revision.
