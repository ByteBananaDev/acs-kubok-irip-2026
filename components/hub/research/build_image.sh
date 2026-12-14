#!/usr/bin/env bash
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
command -v docker >/dev/null 2>&1 || { echo 'docker is required' >&2; exit 2; }
docker build -t acs-sandbox-python:1.7.7.2 "$DIR/images/python"
echo 'ACS HUB Research Python image built: acs-sandbox-python:1.7.7.2'
