#!/usr/bin/env bash
# Install Noctis 0.1: get the source, build the compiler, put `noctis` on PATH.
#
# Usage:
#   ./scripts/install.sh [SOURCE]
#   curl -fsSL <install.sh-url> | bash -s -- [SOURCE]
#
# SOURCE is a git URL or a local folder that holds the Noctis checkout.
# Without SOURCE, the script copies the checkout it lives in, or clones
# $NOCTIS_REPO_URL when the script is piped. The public repository URL is not
# set yet, so today pass a local folder or a git URL as SOURCE.
#
# Environment:
#   NOCTIS_HOME     install folder (default: $HOME/.noctis)
#   NOCTIS_BIN_DIR  folder for the `noctis` command (default: $HOME/.local/bin)
#   NOCTIS_REPO_URL repository URL used when piped and no SOURCE is given
set -euo pipefail

fail() {
  printf 'install: %s\n' "$1" >&2
  exit 1
}

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || fail "missing $1. $2"
}

need_cmd node "Install Node 20 or newer: https://nodejs.org/"
need_cmd npm "npm comes with Node. Install Node 20 or newer: https://nodejs.org/"
need_cmd gcc "Install gcc, for example: sudo apt-get install build-essential"
need_cmd git "Install git, for example: sudo apt-get install git"
need_cmd tar "Install tar"

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 20 ] || fail "Node 20 or newer is needed (found $(node --version))."

NOCTIS_HOME="${NOCTIS_HOME:-$HOME/.noctis}"
BIN_DIR="${NOCTIS_BIN_DIR:-$HOME/.local/bin}"
SRC_DIR="$NOCTIS_HOME/src"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || true)"

SOURCE="${1:-${NOCTIS_REPO_URL:-}}"
if [ -z "$SOURCE" ]; then
  if [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/../package.json" ] && grep -q '"name": "noctis"' "$SCRIPT_DIR/../package.json" 2>/dev/null; then
    SOURCE="$(cd "$SCRIPT_DIR/.." && pwd)"
  else
    fail "no source given. Pass a git URL or folder: install.sh <source>, or set NOCTIS_REPO_URL."
  fi
fi

mkdir -p "$NOCTIS_HOME" "$BIN_DIR"
rm -rf "$SRC_DIR"

if [ -d "$SOURCE" ]; then
  [ -f "$SOURCE/package.json" ] || fail "folder has no package.json: $SOURCE"
  echo "Copying source from $SOURCE"
  mkdir -p "$SRC_DIR"
  (cd "$SOURCE" && tar \
    --exclude=./node_modules --exclude=./site/node_modules \
    --exclude=./.git --exclude=./site/dist --exclude=./compiler/dist \
    --exclude=./.noctis --exclude=./site/test-results \
    --exclude=./benchmarks/build -cf - .) | (cd "$SRC_DIR" && tar -xf -)
else
  echo "Cloning $SOURCE"
  git clone --depth 1 "$SOURCE" "$SRC_DIR" || fail "git clone failed for $SOURCE"
fi

[ -f "$SRC_DIR/package.json" ] || fail "source has no package.json: $SOURCE"

cd "$SRC_DIR"
echo "Installing build tools with npm install"
npm install --no-audit --no-fund --loglevel=error || fail "npm install failed"
echo "Building the compiler"
npm run build:compiler --silent || fail "compiler build failed"

WRAPPER="$BIN_DIR/noctis"
cat > "$WRAPPER" <<EOF
#!/bin/sh
exec node "$SRC_DIR/compiler/dist/noctis.mjs" "\$@"
EOF
chmod +x "$WRAPPER"

case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *)
    if [ ! -f "$HOME/.profile" ]; then
      printf 'export PATH="%s:$PATH"\n' "$BIN_DIR" > "$HOME/.profile"
    elif ! grep -Fq "$BIN_DIR" "$HOME/.profile" 2>/dev/null; then
      printf '\nexport PATH="%s:$PATH"\n' "$BIN_DIR" >> "$HOME/.profile"
    fi
    if [ -f "$HOME/.bashrc" ] && ! grep -Fq "$BIN_DIR" "$HOME/.bashrc" 2>/dev/null; then
      printf '\nexport PATH="%s:$PATH"\n' "$BIN_DIR" >> "$HOME/.bashrc"
    fi
    ;;
esac

echo "Installed noctis at $WRAPPER"
"$WRAPPER" --version
case ":$PATH:" in
  *":$BIN_DIR:"*) echo "The noctis command is ready: noctis run examples/hello.noct" ;;
  *) echo "Open a new shell, or run now: export PATH=\"$BIN_DIR:\$PATH\"" ;;
esac
