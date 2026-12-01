#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PORT="${1:-4173}"

"$SCRIPT_DIR/update-images.sh"

echo ""
echo "Starting protected server at http://localhost:$PORT"
echo "Make sure .env contains AUTH_SECRET, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and ALLOWED_EMAIL."
echo ""

cd "$SCRIPT_DIR"
exec node "$SCRIPT_DIR/server.mjs"
