#!/usr/bin/env bash
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
docker build -t acs-sandbox-python:1.7.7.2 "$DIR/images/python"
docker build -t acs-sandbox-c:1.7.7.2 "$DIR/images/c"
echo "REMOTEWORKER1 sandbox images built."
