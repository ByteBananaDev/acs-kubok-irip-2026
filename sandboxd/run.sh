#!/usr/bin/env bash
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
: "${ACS_SANDBOX_TOKEN:?ACS_SANDBOX_TOKEN is required}"
exec python3 "$DIR/acs_sandboxd.py"
