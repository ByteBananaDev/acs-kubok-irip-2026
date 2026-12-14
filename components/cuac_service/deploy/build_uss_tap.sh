#!/bin/sh
# Build uss-tap as a static binary (no libc needed on the controller host).
#   ./build_uss_tap.sh [output-file]
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
OUT=${1:-uss-tap}
CC=${CC:-musl-gcc}
"$CC" -static -O2 -Wall -Wextra -Werror -o "$OUT" "$HERE/../tools/uss_tap.c"
strip "$OUT" 2>/dev/null || true
ls -l "$OUT"
