#!/usr/bin/env bash
set -Eeuo pipefail

readonly DEFAULT_REPOSITORY="https://netcore-technologies.github.io/FORGE/apt"
REPOSITORY="${FORGE_APT_BASE_URL:-$DEFAULT_REPOSITORY}"
KEY_URL="${FORGE_APT_KEY_URL:-https://netcore-technologies.github.io/FORGE/apt/forge-archive-keyring.asc}"
EXPECTED_SHA256="${FORGE_APT_KEY_SHA256:-}"
EXPECTED_FINGERPRINT="${FORGE_APT_KEY_FINGERPRINT:-}"

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "Run this installer with sudo after configuring the published key pins." >&2
  exit 1
fi
for tool in curl gpg sha256sum dpkg apt-get; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Required command not found: $tool" >&2; exit 1; }
done
[[ "$REPOSITORY" =~ ^https://[A-Za-z0-9.-]+(/[A-Za-z0-9._/-]*)?$ ]] || {
  echo "The APT repository URL must be a simple HTTPS URL." >&2; exit 1;
}
[[ "$KEY_URL" =~ ^https://[A-Za-z0-9.-]+(/[A-Za-z0-9._/-]*)?$ ]] || {
  echo "The APT key URL must be a simple HTTPS URL." >&2; exit 1;
}
[[ "$EXPECTED_SHA256" =~ ^[A-Fa-f0-9]{64}$ ]] || {
  echo "Set FORGE_APT_KEY_SHA256 to the published key's 64-character SHA-256 digest." >&2; exit 1;
}
[[ "$EXPECTED_FINGERPRINT" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]] || {
  echo "Set FORGE_APT_KEY_FINGERPRINT to the published OpenPGP fingerprint." >&2; exit 1;
}

ARCH="$(dpkg --print-architecture)"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/forge-apt.XXXXXXXX")"
trap 'rm -rf -- "$WORK_DIR"' EXIT INT TERM
curl --fail --silent --show-error --location --max-redirs 3 --proto '=https' --tlsv1.2 \
  "$KEY_URL" --output "$WORK_DIR/forge-archive-keyring.asc"

ACTUAL_SHA256="$(sha256sum "$WORK_DIR/forge-archive-keyring.asc" | awk '{print $1}')"
[[ "${ACTUAL_SHA256,,}" == "${EXPECTED_SHA256,,}" ]] || {
  echo "APT archive key checksum does not match the expected pin." >&2; exit 1;
}
ACTUAL_FINGERPRINT="$(gpg --batch --show-keys --with-colons "$WORK_DIR/forge-archive-keyring.asc" \
  | awk -F: '$1 == "fpr" { print toupper($10); exit }')"
[[ "$ACTUAL_FINGERPRINT" == "${EXPECTED_FINGERPRINT^^}" ]] || {
  echo "APT archive key fingerprint does not match the expected pin." >&2; exit 1;
}

gpg --batch --yes --dearmor --output "$WORK_DIR/forge-archive-keyring.gpg" "$WORK_DIR/forge-archive-keyring.asc"
install -o root -g root -m 0644 "$WORK_DIR/forge-archive-keyring.gpg" /usr/share/keyrings/forge-archive-keyring.gpg
printf 'deb [arch=%s signed-by=/usr/share/keyrings/forge-archive-keyring.gpg] %s stable main\n' \
  "$ARCH" "$REPOSITORY" > /etc/apt/sources.list.d/forge.list
chmod 0644 /etc/apt/sources.list.d/forge.list
apt-get update
apt-get install --yes forge
