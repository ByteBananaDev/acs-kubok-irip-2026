#!/usr/bin/env bash
set -euo pipefail
: "${ACS_MULTIHOST_SECRET:?Set ACS_MULTIHOST_SECRET (at least 16 characters)}"
exec python3 tools/multihost_agent.py --node-id "${ACS_MULTIHOST_NODE_ID:-staging-vps}" --role vps --bind "${ACS_MULTIHOST_BIND:-127.0.0.1}" --port "${ACS_MULTIHOST_PORT:-39081}"
