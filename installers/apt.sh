#!/usr/bin/env bash
set -Eeuo pipefail

readonly METADATA_URL="https://netcore-technologies.github.io/FORGE/apt/key-info.json"
readonly INSTALLER_URL="https://github.com/NetCore-Technologies/FORGE/releases/latest/download/forge-install-apt.sh"

for tool in curl node sha256sum sudo; do
  command -v "$tool" >/dev/null 2>&1 || {
    printf 'Required command not found: %s\n' "$tool" >&2
    exit 1
  }
done
if [[ "$EUID" -eq 0 ]]; then
  printf 'Run this bootstrapper as your normal user; it will request sudo only for APT changes.\n' >&2
  exit 1
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/forge-apt-installer.XXXXXXXX")"
trap 'rm -rf -- "$WORK_DIR"' EXIT INT TERM
curl --fail --silent --show-error --location --max-redirs 3 --proto '=https' --tlsv1.2 "$METADATA_URL" --output "$WORK_DIR/key-info.json"

readarray -t PINS < <(node --input-type=module - "$WORK_DIR/key-info.json" <<'NODE'
import { readFileSync } from 'node:fs';
const metadata = JSON.parse(readFileSync(process.argv[2], 'utf8'));
if (metadata.status !== 'active') {
  throw new Error(metadata.message || 'The signed FORGE APT archive is not active yet.');
}
if (!/^[a-f0-9]{64}$/i.test(metadata.keySha256 || '')) throw new Error('APT key SHA-256 pin is missing or invalid.');
if (!/^[a-f0-9]{40,64}$/i.test(metadata.keyFingerprint || '')) throw new Error('APT key fingerprint is missing or invalid.');
if (metadata.suite !== 'stable' || metadata.component !== 'main') throw new Error('Unexpected APT repository suite or component.');
if (metadata.keyUrl !== 'https://netcore-technologies.github.io/FORGE/apt/forge-archive-keyring.gpg') throw new Error('Unexpected APT keyring URL.');
console.log(metadata.keySha256);
console.log(metadata.keyFingerprint);
NODE
)
if [[ "${#PINS[@]}" -ne 2 ]]; then
  printf 'Could not obtain the official APT key pins.\n' >&2
  exit 1
fi
KEY_SHA256="${PINS[0]}"
KEY_FINGERPRINT="${PINS[1]}"

printf '\nFORGE APT INSTALLER\n'
printf 'Repository: https://netcore-technologies.github.io/FORGE/apt\n'
printf 'Archive fingerprint: %s\n' "$KEY_FINGERPRINT"
printf 'The official bootstrapper will re-check the downloaded key against both pins.\n'
if [[ -t 0 && "${FORGE_NONINTERACTIVE:-0}" != "1" ]]; then
  read -r -p 'Continue and install forge with APT? [y/N] ' confirmation
  case "$confirmation" in y|Y|yes|YES) ;; *) printf 'Installation cancelled.\n'; exit 0 ;; esac
fi

curl --fail --silent --show-error --location --max-redirs 3 --proto '=https' --tlsv1.2 "$INSTALLER_URL" --output "$WORK_DIR/forge-install-apt.sh"
printf '\nDownloaded the official APT bootstrapper.\n'
sudo env FORGE_APT_KEY_SHA256="$KEY_SHA256" FORGE_APT_KEY_FINGERPRINT="$KEY_FINGERPRINT" bash "$WORK_DIR/forge-install-apt.sh"
printf '\nFORGE APT install completed. Run: forge --version && forge gui\n'
