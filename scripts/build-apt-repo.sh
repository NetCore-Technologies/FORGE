#!/usr/bin/env bash
set -Eeuo pipefail
DEB_DIR="${1:-dist}"
REPOSITORY_ROOT="${2:-dist/apt}"
KEY_FINGERPRINT="${FORGE_APT_KEY_FINGERPRINT:-}"
KEY_ID="${FORGE_APT_SIGNING_KEY_ID:-}"
PASSPHRASE="${FORGE_APT_SIGNING_PASSPHRASE:-}"

for tool in dpkg-scanpackages apt-ftparchive gpg; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Required APT repository tool not found: $tool" >&2; exit 1; }
done
[[ "$KEY_FINGERPRINT" =~ ^([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$ ]] || {
  echo "Set FORGE_APT_KEY_FINGERPRINT to the signing key fingerprint." >&2; exit 1;
}
[[ "$KEY_ID" =~ ^[A-Fa-f0-9]{8,64}$ ]] || {
  echo "Set FORGE_APT_SIGNING_KEY_ID to a hexadecimal signing key ID." >&2; exit 1;
}
shopt -s nullglob
DEBIAN_PACKAGES=("$DEB_DIR"/forge_*.deb)
(("${#DEBIAN_PACKAGES[@]}" > 0)) || { echo "No forge_*.deb package candidate found in $DEB_DIR." >&2; exit 1; }

ACTUAL_FINGERPRINT="$(gpg --batch --with-colons --list-secret-keys "$KEY_ID" \
  | awk -F: '$1 == "fpr" { print toupper($10); exit }')"
[[ "$ACTUAL_FINGERPRINT" == "${KEY_FINGERPRINT^^}" ]] || {
  echo "Imported APT signing key fingerprint does not match the configured pin." >&2; exit 1;
}

mkdir -p "$REPOSITORY_ROOT/pool/main/f/forge" \
  "$REPOSITORY_ROOT/dists/stable/main/binary-amd64" \
  "$REPOSITORY_ROOT/dists/stable/main/binary-arm64" \
  "$REPOSITORY_ROOT/dists/stable/main/binary-all"
cp "${DEBIAN_PACKAGES[@]}" "$REPOSITORY_ROOT/pool/main/f/forge/"
(
  cd "$REPOSITORY_ROOT"
  for architecture in amd64 arm64 all; do
    dpkg-scanpackages --arch "$architecture" pool /dev/null \
      > "dists/stable/main/binary-$architecture/Packages"
    gzip -9 -c "dists/stable/main/binary-$architecture/Packages" \
      > "dists/stable/main/binary-$architecture/Packages.gz"
  done
  apt-ftparchive \
    -o APT::FTPArchive::Release::Origin="NetCore Technologies" \
    -o APT::FTPArchive::Release::Label="FORGE" \
    -o APT::FTPArchive::Release::Suite="stable" \
    -o APT::FTPArchive::Release::Codename="stable" \
    -o APT::FTPArchive::Release::Architectures="amd64 arm64 all" \
    -o APT::FTPArchive::Release::Components="main" \
    release dists/stable > dists/stable/Release
  if [[ -n "$PASSPHRASE" ]]; then
    printf '%s\n' "$PASSPHRASE" | gpg --batch --yes --pinentry-mode loopback --passphrase-fd 0 --local-user "$KEY_ID" --clearsign --output dists/stable/InRelease dists/stable/Release
    printf '%s\n' "$PASSPHRASE" | gpg --batch --yes --pinentry-mode loopback --passphrase-fd 0 --local-user "$KEY_ID" --detach-sign --armor --output dists/stable/Release.gpg dists/stable/Release
  else
    gpg --batch --yes --local-user "$KEY_ID" --clearsign --output dists/stable/InRelease dists/stable/Release
    gpg --batch --yes --local-user "$KEY_ID" --detach-sign --armor --output dists/stable/Release.gpg dists/stable/Release
  fi
  gpg --batch --verify dists/stable/Release.gpg dists/stable/Release
)
printf 'Built signed APT repository candidate in %s.\n' "$REPOSITORY_ROOT"
printf 'Validate the key and package metadata before deploying this directory to GitHub Pages.\n'
