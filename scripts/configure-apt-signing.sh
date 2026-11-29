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

TEMP_DIR="$(mktemp -d "\${TMPDIR:-/tmp}/forge-apt-key.XXXXXXXX")"
chmod 700 "$TEMP_DIR"
PRIVATE_EXPORT="$TEMP_DIR/apt-signing-private.asc"
cleanup() {
  unset PASSPHRASE
  if [[ -n "\${TEMP_DIR:-}" && -d "$TEMP_DIR" ]]; then
    rm -f -- "$PRIVATE_EXPORT"
    rmdir -- "$TEMP_DIR" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

# The private key export remains in a mode-0700 temporary directory and is
# streamed to GitHub Secrets. It is never printed or written into the repo.
printf '%s' "$PASSPHRASE" \
  | gpg --batch --yes --pinentry-mode loopback --passphrase-fd 0 \
      --armor --export-secret-keys "$KEY_FINGERPRINT" > "$PRIVATE_EXPORT"
[[ -s "$PRIVATE_EXPORT" ]] || {
  echo "GPG did not export the selected private key." >&2
  exit 1
}
chmod 600 "$PRIVATE_EXPORT"

# Verify the exported secret can be parsed and identifies the same key.
VERIFY_HOME="$TEMP_DIR/verify-gnupg"
mkdir -m 700 "$VERIFY_HOME"
GNUPGHOME="$VERIFY_HOME" gpg --batch --import "$PRIVATE_EXPORT" >/dev/null 2>&1
EXPORTED_FINGERPRINT="$(
  GNUPGHOME="$VERIFY_HOME" gpg --batch --with-colons --list-secret-keys \
    | awk -F: '$1 == "fpr" { print toupper($10); exit }'
)"
[[ "$EXPORTED_FINGERPRINT" == "$KEY_FINGERPRINT" ]] || {
  echo "The exported private key fingerprint does not match the requested pin." >&2
  exit 1
}

printf '%s' "$PASSPHRASE" \
  | gh secret set FORGE_APT_SIGNING_PASSPHRASE --repo "$REPOSITORY"
gh secret set FORGE_APT_SIGNING_PRIVATE_KEY --repo "$REPOSITORY" < "$PRIVATE_EXPORT"
gh variable set FORGE_APT_SIGNING_KEY_ID --body "$KEY_FINGERPRINT" --repo "$REPOSITORY"
gh variable set FORGE_APT_KEY_FINGERPRINT --body "$KEY_FINGERPRINT" --repo "$REPOSITORY"

unset PASSPHRASE
rm -f -- "$PRIVATE_EXPORT"
rmdir -- "$TEMP_DIR/verify-gnupg" 2>/dev/null || true
rmdir -- "$TEMP_DIR" 2>/dev/null || true
TEMP_DIR=""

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
