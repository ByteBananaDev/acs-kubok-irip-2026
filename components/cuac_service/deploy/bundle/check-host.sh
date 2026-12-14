#!/bin/sh
# Read-only check of the controller host.  Changes nothing: it prints facts
# about the host and runs the self-test from this directory on the simulator
# (loopback ports only; the serial line and port 8888 are not touched).
HERE=$(cd "$(dirname "$0")" && pwd)
PY="$HERE/python/bin/python3"

echo "===== host ====="
uname -a
version 2>/dev/null
cat /etc/os-release 2>/dev/null
echo "--- cmdline"; cat /proc/cmdline 2>/dev/null
echo "--- filetool.lst"; cat /opt/.filetool.lst 2>/dev/null
echo "--- df"; df -h 2>/dev/null
echo "--- mount"; mount 2>/dev/null
echo "--- memory"; free -m 2>/dev/null || cat /proc/meminfo | head -5
echo "--- bootlocal.sh"; cat /opt/bootlocal.sh 2>/dev/null
echo "--- run.sh"; cat /home/tc/apps2/run.sh 2>/dev/null
echo "--- apps2"; ls -la /home/tc/apps2 /home/tc/apps2/bin /home/tc/apps2/etc 2>/dev/null
echo "--- cuac process"; ps 2>/dev/null | grep -i cuac | grep -v grep
echo "--- serial"; ls -la /dev/ttyS0 2>/dev/null
echo "--- listeners"; (netstat -ltn 2>/dev/null || ss -ltn 2>/dev/null) | head -20
echo "--- cuac sha256"; sha256sum /home/tc/apps2/bin/cuac 2>/dev/null

echo "===== bundled python ====="
if ! "$PY" -c 'import sys; print(sys.version)'; then
    echo "BUNDLED PYTHON DOES NOT START ON THIS HOST (exit $?)."
    echo "If /tmp is mounted noexec, unpack the bundle under /home/tc and run again."
    exit 1
fi

echo "===== self-test (simulator) ====="
PYTHONPATH="$HERE/components" PYTHONDONTWRITEBYTECODE=1 "$PY" -m cuac_service selftest
echo "self-test exit code: $?"
