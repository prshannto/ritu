#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${1:-4173}"

"$SCRIPT_DIR/update-images.sh"

echo ""
echo "Starting Animated ASCII Portrait at http://localhost:$PORT"
echo "Press Ctrl+C to stop."
echo ""

cd "$SCRIPT_DIR"
if command -v python3 >/dev/null 2>&1; then
  python3 -m http.server "$PORT"
elif command -v npx >/dev/null 2>&1; then
  npx --yes serve -l "$PORT" .
else
  echo "Error: Neither python3 nor npx was found to run a local server." >&2
  exit 1
fi

