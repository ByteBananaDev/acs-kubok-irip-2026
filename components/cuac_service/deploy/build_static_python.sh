#!/bin/sh
# Build the self-contained Python that is shipped to a controller host without
# Python: CPython 3.12, statically linked against musl, x86-64.  The result
# depends on no shared library and on no glibc version.
#
#   components/cuac_service/deploy/build_static_python.sh <work-dir> <output-dir>
#
# Needs: Ubuntu/Debian with deb-src enabled, gcc, make, musl-tools.
# Modules that need external libraries (zlib, ssl, ctypes, sqlite, bz2, lzma,
# readline, curses) are deliberately left out; the service uses none of them.
set -eu
WORK=${1:?work directory}
OUT=${2:?output directory (must not exist)}
test ! -e "$OUT"
mkdir -p "$WORK" && cd "$WORK"
apt-get source --download-only python3.12
tar xf python3.12_*.orig.tar.xz
SRC=$(ls -d Python-3.12.*)

# The musl-gcc wrapper reports the glibc multiarch triplet; configure insists
# that it matches the compiler.
cat > musl-cc <<'WRAP'
#!/bin/sh
for arg in "$@"; do
  case "$arg" in --print-multiarch|-print-multiarch) echo x86_64-linux-musl; exit 0;; esac
done
exec musl-gcc "$@"
WRAP
chmod +x musl-cc
# Kernel headers only (never the glibc ones) for the optional Linux features.
mkdir -p kh
ln -sf /usr/include/linux kh/linux
ln -sf /usr/include/asm-generic kh/asm-generic
ln -sf /usr/include/x86_64-linux-gnu/asm kh/asm

cd "$SRC"
PKG_CONFIG_LIBDIR=/nonexistent PKG_CONFIG_PATH= CC="$WORK/musl-cc" \
  CFLAGS="-O2 -idirafter $WORK/kh" LDFLAGS="-static" MODULE_BUILDTYPE=static LINKFORSHARED=" " \
  ./configure --prefix=/opt/acs-cuac/python --disable-shared --without-ensurepip \
              --disable-test-modules --disable-ipv6 ac_cv_file__dev_ptmx=yes ac_cv_file__dev_ptc=no
make -j"$(nproc)"

mkdir -p "$OUT/bin" "$OUT/lib"
cp python "$OUT/bin/python3.12" && strip "$OUT/bin/python3.12"
ln -s python3.12 "$OUT/bin/python3"
cp -a Lib "$OUT/lib/python3.12"
cp build/lib.*/_sysconfigdata*.py "$OUT/lib/python3.12/"
mkdir -p "$OUT/lib/python3.12/lib-dynload"
cp LICENSE "$OUT/LICENSE.python"
cd "$OUT/lib/python3.12"
# Not needed on the controller host.
for name in test idlelib tkinter turtledemo lib2to3 ensurepip pydoc_data venv sqlite3 curses dbm ctypes; do
  rm -rf "./$name"
done
find . -name __pycache__ -type d -prune -exec rm -rf {} +
"$OUT/bin/python3" -c 'import sys, socket, select, termios, fcntl, hashlib, json; print(sys.version)'
