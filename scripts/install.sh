#!/usr/bin/env bash
set -Eeuo pipefail

readonly REPOSITORY="https://github.com/NetCore-Technologies/FORGE.git"
INSTALL_REF="${FORGE_INSTALL_REF:-latest/development}"
PREFIX="${FORGE_INSTALL_PREFIX:-$HOME/.local}"

if [[ -t 0 && "${FORGE_NONINTERACTIVE:-0}" != "1" && -z "${FORGE_INSTALL_REF:-}" ]]; then
  printf '\n  FORGE INSTALLER\n'
  printf '  Choose the build you want to install:\n\n'
  printf '  1) Stable release (main)\n'
  printf '  2) Beta channel (latest/beta)\n'
  printf '  3) Nightly channel (latest/nightly)\n'
  printf '  4) Development channel (latest/development)\n'
  printf '  5) Keep the current pinned ref (%s)\n' "$INSTALL_REF"
  printf '  6) Enter an exact branch or version tag\n\n'
  default_selection=4
  if [[ "$INSTALL_REF" =~ ^v[0-9]+\.[0-9]+\.[0-9]+([+-].*)?$ ]]; then default_selection=5; fi
  read -r -p "Selection [$default_selection]: " selection
  case "${selection:-$default_selection}" in
    1) INSTALL_REF="main" ;;
    2) INSTALL_REF="latest/beta" ;;
    3) INSTALL_REF="latest/nightly" ;;
    4) INSTALL_REF="latest/development" ;;
    5) : ;;
    6)
      read -r -p "Branch or version tag: " INSTALL_REF
      ;;
    *) printf 'Invalid selection.\n' >&2; exit 2 ;;
  esac
  printf '\nSelected ref: %s\n' "$INSTALL_REF"
  read -r -p "Install FORGE under $PREFIX? [y/N] " confirmation
  case "$confirmation" in
    y|Y|yes|YES) ;;
    *) printf 'Installation cancelled.\n'; exit 0 ;;
  esac
fi

if [[ ! "$INSTALL_REF" =~ ^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$ || "$INSTALL_REF" == *..* || "$INSTALL_REF" == *//* || "$INSTALL_REF" == */ || "$INSTALL_REF" == *\\* ]]; then
  printf 'FORGE_INSTALL_REF must be a safe Git branch or tag name.\n' >&2
  exit 1
fi
case "$PREFIX" in /*) ;; *) printf 'FORGE_INSTALL_PREFIX must be an absolute path.\n' >&2; exit 1 ;; esac

for tool in git node npm; do
  command -v "$tool" >/dev/null 2>&1 || {
    printf 'Required command not found: %s\nInstall Git, Node.js 22.14+ and npm first.\n' "$tool" >&2
    exit 1
  }
done
if ! node -e 'const v=process.versions.node.split(".").map(Number);process.exit(v[0]>22||(v[0]===22&&v[1]>=14)?0:1)'; then
  printf 'FORGE requires Node.js 22.14.0 or later; found %s.\n' "$(node --version)" >&2
  exit 1
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/forge-install.XXXXXXXX")"
cleanup() { rm -rf -- "$WORK_DIR"; }
trap cleanup EXIT INT TERM

printf '\nFetching FORGE ref %s…\n' "$INSTALL_REF"
git clone --depth 1 --single-branch --branch "$INSTALL_REF" "$REPOSITORY" "$WORK_DIR/FORGE"
printf '\nBuilding the FORGE Control Center…\n'
(cd "$WORK_DIR/FORGE" && npm run build)

printf '\nInstalling FORGE under %s…\n' "$PREFIX"
npm install --global --prefix "$PREFIX" "$WORK_DIR/FORGE"
GLOBAL_MODULES="$(npm root --global --prefix "$PREFIX")"
GIT_COMMIT="$(git -C "$WORK_DIR/FORGE" rev-parse HEAD)"
node "$WORK_DIR/FORGE/scripts/write-install-metadata.js" \
  "$GLOBAL_MODULES/@netcore-technologies/forge" installer "$INSTALL_REF" "$GIT_COMMIT" "$PREFIX"

BIN_DIR="$PREFIX/bin"
export PATH="$BIN_DIR:$PATH"
mkdir -p "$BIN_DIR"
for startup_file in "$HOME/.profile" "$HOME/.bashrc"; do
  touch "$startup_file"
  # shellcheck disable=SC2016
  if ! grep -Fqx 'export PATH="$HOME/.local/bin:$PATH"' "$startup_file"; then
    if [[ "$PREFIX" == "$HOME/.local" ]]; then
      printf '\n# FORGE user-local command\nexport PATH="$HOME/.local/bin:$PATH"\n' >> "$startup_file"
    elif ! grep -Fq "$BIN_DIR" "$startup_file"; then
      printf '\n# FORGE user-local command\nexport PATH="%s:$PATH"\n' "$BIN_DIR" >> "$startup_file"
    fi
  fi
done

hash -r
printf '\nFORGE installation finished.\n'
if command -v forge >/dev/null 2>&1; then
  forge --version
  printf 'Open the Control Center with: forge gui\n'
else
  # shellcheck disable=SC2016
  printf 'Open a new terminal or run: export PATH="%s:$PATH"\n' "$BIN_DIR"
  printf 'Then run: forge --version && forge gui\n'
fi
printf 'Installed channel/ref: %s\n' "$INSTALL_REF"
