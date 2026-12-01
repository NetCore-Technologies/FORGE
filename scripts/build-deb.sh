#!/usr/bin/env bash
set -Eeuo pipefail
OUTPUT_DIR="${1:-dist}"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
command -v dpkg-deb >/dev/null 2>&1 || { echo "dpkg-deb is required to build a Debian package." >&2; exit 1; }
command -v node >/dev/null 2>&1 || { echo "Node.js is required to build the FORGE package." >&2; exit 1; }
command -v npm >/dev/null 2>&1 || { echo "npm is required to build the FORGE Control Center." >&2; exit 1; }
(cd "$ROOT_DIR" && npm run build)
VERSION="$(cd "$ROOT_DIR" && node -p "require('./package.json').version" 2>/dev/null)"
if [[ ! "$VERSION" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$ ]]; then
  echo "package.json contains an invalid Debian-compatible semantic version." >&2
  exit 1
fi
ARCH="all"
mkdir -p "$OUTPUT_DIR"
OUTPUT_DIR="$(cd "$OUTPUT_DIR" && pwd)"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/forge-deb.XXXXXXXX")"
trap 'rm -rf -- "$WORK_DIR"' EXIT INT TERM
PACKAGE_ROOT="$WORK_DIR/package"
install -d "$PACKAGE_ROOT/DEBIAN" "$PACKAGE_ROOT/usr/lib/forge" "$PACKAGE_ROOT/usr/bin"
cp -R "$ROOT_DIR/bin" "$ROOT_DIR/src" "$ROOT_DIR/ui" "$ROOT_DIR/build" "$PACKAGE_ROOT/usr/lib/forge/"
install -m 0644 "$ROOT_DIR/package.json" "$PACKAGE_ROOT/usr/lib/forge/package.json"
install -m 0644 "$ROOT_DIR/README.md" "$PACKAGE_ROOT/usr/lib/forge/README.md"
install -m 0644 "$ROOT_DIR/docs/LICENSE" "$PACKAGE_ROOT/usr/lib/forge/LICENSE"
GIT_COMMIT="$(git -C "$ROOT_DIR" rev-parse HEAD 2>/dev/null || true)"
node "$ROOT_DIR/scripts/write-install-metadata.js" "$PACKAGE_ROOT/usr/lib/forge" apt stable "$GIT_COMMIT" /usr
cat > "$PACKAGE_ROOT/DEBIAN/control" <<CONTROL
Package: forge
Version: $VERSION
Section: devel
Priority: optional
Architecture: all
Depends: nodejs (>= 22.14.0)
Maintainer: NetCore Technologies
Description: Local-first developer workflow verification and automation workbench
 FORGE inspects repositories, runs declared quality checks, evaluates local
 policy decisions and records concise local execution evidence.
CONTROL
cat > "$PACKAGE_ROOT/usr/bin/forge" <<'LAUNCHER'
#!/bin/sh
set -eu
exec node /usr/lib/forge/bin/forge.js "$@"
LAUNCHER
chmod 0755 "$PACKAGE_ROOT/usr/bin/forge"
dpkg-deb --root-owner-group --build "$PACKAGE_ROOT" "$OUTPUT_DIR/forge_${VERSION}_${ARCH}.deb"
printf 'Built candidate package: %s\n' "$OUTPUT_DIR/forge_${VERSION}_${ARCH}.deb"
printf 'This package was built locally; no APT repository or release was published.\n'
