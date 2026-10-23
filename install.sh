#!/usr/bin/env bash
# Install the pmm CLI by linking it into a bin directory.
# Usage:
#   ./install.sh                 # -> /usr/local/bin/pmm (may need sudo)
#   PREFIX=$HOME/.local ./install.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
PREFIX="${PREFIX:-/usr/local}"
BIN="$PREFIX/bin"

mkdir -p "$BIN"
ln -sf "$ROOT/bin/pmm" "$BIN/pmm"
chmod +x "$ROOT/bin/pmm"

echo "Installed: $BIN/pmm -> $ROOT/bin/pmm"
echo "Check:     PATH=\"$BIN:\$PATH\" pmm --version"
