#!/bin/sh
# Fetch the exact ACS HUB B121 release package that the integration tests run
# against, verify its checksum and unpack it.
#
#   components/cuac_service/deploy/fetch_b121_hub.sh [target-dir]
#
# The package is a GitHub release asset of this repository, not part of the
# source tree.  Needs the GitHub CLI (`gh`) with read access to the repository.
set -eu

REPO="${ACS_REPO:-ByteBananaDev/ACS}"
TAG="acs-hub-v1.7.10.57-azcontrol2-b121-stable"
ZIP="ACS_HUB_1.7.10.57_AZCONTROL2_B121.zip"
SHA256="3d078a96bdaac2266b17411ccb26741b0839934f26059f82a81683fe4c43ad77"
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
TARGET="${1:-$ROOT/.b121_hub}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

gh release download "$TAG" --repo "$REPO" --dir "$WORK" --pattern "$ZIP"
echo "$SHA256  $WORK/$ZIP" | sha256sum -c -
rm -rf "$TARGET"
mkdir -p "$TARGET"
unzip -q "$WORK/$ZIP" -d "$TARGET"
test -f "$TARGET/acs_mover/protocols/pun9.py"
echo "B121 HUB package unpacked to $TARGET"
echo "run the tests with:  ACS_B121_HUB_ROOT=$TARGET"
