#!/usr/bin/env bash
set -Eeuo pipefail

REPOSITORY="\${FORGE_GITHUB_REPOSITORY:-NetCore-Technologies/FORGE}"
if [[ $# -gt 1 ]]; then
  echo "Usage: bash scripts/configure-apt-signing.sh [owner/repository]" >&2
  exit 2
fi
if [[ $# -eq 1 ]]; then REPOSITORY="$1"; fi

[[ "$REPOSITORY" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || {
  echo "Repository must be in owner/name form." >&2
  exit 2
}

for tool in gh gpg awk; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "Required tool not found: $tool" >&2
    exit 1
  }
done

gh auth status --hostname github.com >/dev/null || {
  echo "Authenticate GitHub CLI with a maintainer account first: gh auth login" >&2
  exit 1
}

printf 'FORGE APT signing setup\nRepository: %s\n\n' "$REPOSITORY"
echo "Use a dedicated APT archive signing key, separate from the FORGE release-signing key."
read -r -p "Full OpenPGP fingerprint of the APT signing key: " KEY_FINGERPRINT
KEY_FINGERPRINT="\${KEY_FINGERPRINT//[[:space:]]/}"
KEY_FINGERPRINT="\${KEY_FINGERPRINT^^}"
[[ "$KEY_FINGERPRINT" =~ ^([A-F0-9]{40}|[A-F0-9]{64})$ ]] || {
  echo "A full 40- or 64-character hexadecimal fingerprint is required." >&2
  exit 2
}

ACTUAL_FINGERPRINT="$(
  gpg --batch --with-colons --list-secret-keys "$KEY_FINGERPRINT" \
    | awk -F: '$1 == "fpr" { print toupper($10); exit }'
)"
[[ "$ACTUAL_FINGERPRINT" == "$KEY_FINGERPRINT" ]] || {
  echo "No matching private signing key was found in this GPG keyring." >&2
  exit 1
}

read -r -s -p "Passphrase for the APT signing key: " PASSPHRASE
printf '\n'
[[ -n "$PASSPHRASE" ]] || {
  echo "The signing key must have a non-empty passphrase." >&2
  exit 2
}

# Export the passphrase-protected private key directly into GitHub Secrets.
# No private key file is created on disk, printed or added to the repository.
printf '%s' "$PASSPHRASE" \
  | gpg --batch --yes --pinentry-mode loopback --passphrase-fd 0 \
      --armor --export-secret-keys "$KEY_FINGERPRINT" \
  | gh secret set FORGE_APT_SIGNING_PRIVATE_KEY --repo "$REPOSITORY"

printf '%s' "$PASSPHRASE" \
  | gh secret set FORGE_APT_SIGNING_PASSPHRASE --repo "$REPOSITORY"

gh variable set FORGE_APT_SIGNING_KEY_ID --body "$KEY_FINGERPRINT" --repo "$REPOSITORY"
gh variable set FORGE_APT_KEY_FINGERPRINT --body "$KEY_FINGERPRINT" --repo "$REPOSITORY"

unset PASSPHRASE

cat <<EOF

APT signing credentials have been provisioned for $REPOSITORY.
Pinned key fingerprint: $KEY_FINGERPRINT

This script deliberately did NOT enable:
  FORGE_APT_REPOSITORY_ENABLED
  FORGE_RELEASE_ENABLED

Before publication, configure and verify the separate release-signing credentials,
protect the github-pages environment with required reviewers, and review the
release candidate. Then enable the two repository variables and publish a signed,
approved version tag through the existing release workflow. The Pages workflow
must complete successfully before key-info.json can report status "active".
EOF
