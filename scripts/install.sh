#!/usr/bin/env bash
set -Eeuo pipefail
readonly REPOSITORY="https://github.com/NetCore-Technologies/FORGE.git"
INSTALL_REF="${FORGE_INSTALL_REF:-latest/development}"
PREFIX="${FORGE_INSTALL_PREFIX:-$HOME/.local}"
if [[ ! "$INSTALL_REF" =~ ^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$ || "$INSTALL_REF" == *..* || "$INSTALL_REF" == *//* || "$INSTALL_REF" == */ || "$INSTALL_REF" == *\\ ]]; then
  printf 'FORGE_INSTALL_REF must be a safe Git branch or tag name.\n' >&2
  exit 1
fi
for tool in git node npm; do
  command -v "$tool" >/dev/null 2>&1 || { printf 'FORGE installer: required command not found: %s\n' "$tool" >&2; exit 1; }
done
if ! node -e 'const p=process.versions.node.split(".").map(Number); process.exit((p[0] > 22 || (p[0] === 22 && p[1] >= 14)) ? 0 : 1)'; then
  printf 'FORGE requires Node.js 22.14.0 or later. Install a supported Node.js release first.\n' >&2
  exit 1
fi
case "$PREFIX" in /*) ;; *) printf 'FORGE_INSTALL_PREFIX must be an absolute path.\n' >&2; exit 1 ;; esac
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/forge-install.XXXXXXXX")"
cleanup() { rm -rf -- "$WORK_DIR"; }
trap cleanup EXIT INT TERM
printf 'Cloning FORGE ref %s into a temporary workspace…\n' "$INSTALL_REF"
git clone --depth 1 --single-branch --branch "$INSTALL_REF" "$REPOSITORY" "$WORK_DIR/FORGE"
printf 'Installing FORGE %s under %s…\n' "$INSTALL_REF" "$PREFIX"
npm install --global --prefix "$PREFIX" "$WORK_DIR/FORGE"
printf '\nFORGE was installed from %s.\n' "$INSTALL_REF"
printf 'Ensure %s/bin is on PATH, then run: forge --help\n' "$PREFIX"
