#!/usr/bin/env bash
set -euo pipefail
SRC="$(cd "$(dirname "$0")" && pwd)"
VERSION="$(python3 - "$SRC/VERSION.json" <<'PYVER'
import json,sys
with open(sys.argv[1],encoding="utf-8") as f: print(json.load(f)["version"])
PYVER
)"
ROOT="${ACS_MCS_CODE_ROOT:-}"
[[ -n "$ROOT" ]] || { echo 'Set ACS_MCS_CODE_ROOT to the ACS code directory, e.g. /data/acs/app' >&2; exit 2; }
ROOT="$(realpath -m "$ROOT")"
BASE="${ACS_INSTALL_ROOT:-$(dirname "$ROOT")}"
DATA_ROOT="${ACS_DATA_DIR:-$(dirname "$ROOT")}"
DB_PATH="${ACS_DB_PATH:-$DATA_ROOT/db/acs.db}"
BACKUP_ROOT="${ACS_BACKUP_DIR:-$DATA_ROOT/backups}"
FRESH_DB="${ACS_FRESH_DB:-0}"
REL="$ROOT/releases/$VERSION"
OLD_CURRENT="$(readlink -f "$ROOT/current" 2>/dev/null || true)"
mkdir -p "$ROOT/releases" "$ROOT/launcher"
rm -rf "$REL"; mkdir -p "$REL"
# Code only. Never copy runtime DB/data or a remote worker into the VPS release.
rsync -a --exclude='.git' --exclude='.github' --exclude='data' --exclude='worker' --exclude='node_modules' --exclude='*.db' --exclude='*.db-wal' --exclude='*.db-shm' "$SRC/" "$REL/"

# Dependency-safe install: never switch current to a release that cannot start.
# Reuse the previous isolated node_modules when the declared production
# dependency set is identical; otherwise resolve the new lockfile before cutover.
DEPS_REUSED=0
if [[ -n "$OLD_CURRENT" && -d "$OLD_CURRENT/node_modules" && -f "$OLD_CURRENT/package.json" ]]; then
  if python3 - "$OLD_CURRENT/package.json" "$REL/package.json" <<'PYDEPS'
import json,sys
with open(sys.argv[1],encoding='utf-8') as f:a=json.load(f).get('dependencies',{})
with open(sys.argv[2],encoding='utf-8') as f:b=json.load(f).get('dependencies',{})
raise SystemExit(0 if a==b else 1)
PYDEPS
  then
    cp -a "$OLD_CURRENT/node_modules" "$REL/node_modules"
    DEPS_REUSED=1
    echo "Reused production dependencies from: $OLD_CURRENT"
  fi
fi
if [[ "$DEPS_REUSED" != 1 ]]; then
  command -v npm >/dev/null 2>&1 || { echo 'npm is required because release dependencies changed' >&2; rm -rf "$REL"; exit 3; }
  (cd "$REL" && npm ci --omit=dev) || { echo 'Dependency installation failed; current release was NOT changed.' >&2; rm -rf "$REL"; exit 4; }
fi
(cd "$REL" && node - <<'NODEDEPS'
const deps=Object.keys(require('./package.json').dependencies||{});
for(const name of deps) require(name);
console.log(`Verified production dependencies: ${deps.join(', ')}`);
NODEDEPS
) >/dev/null

# Seed the approved MIREA background into persistent branding only when missing.
BRANDING_ROOT="${ACS_BRANDING_DIR:-$DATA_ROOT/branding}"
if [[ -f "$REL/branding-default/mirea-campus.jpg" ]]; then
  mkdir -p "$BRANDING_ROOT"
  if [[ ! -f "$BRANDING_ROOT/mirea-campus.jpg" ]]; then
    cp "$REL/branding-default/mirea-campus.jpg" "$BRANDING_ROOT/mirea-campus.jpg"
    echo "Seeded branding: $BRANDING_ROOT/mirea-campus.jpg"
  fi
fi

# Persistent launcher lives OUTSIDE versioned releases. MCS points here once
# and never needs to know which ACS release is current.
PERSIST_LAUNCHER="${ACS_LAUNCHER_ROOT:-$BASE/launcher}"
mkdir -p "$PERSIST_LAUNCHER" "$BASE/update"
cp "$REL/launcher/acs_launcher.py" "$PERSIST_LAUNCHER/acs_launcher.py"
cp "$REL/launcher/start.sh" "$PERSIST_LAUNCHER/start.sh"
chmod 755 "$PERSIST_LAUNCHER/start.sh" "$PERSIST_LAUNCHER/acs_launcher.py"

# CLEANBASE1: explicit opt-in fresh database installation.
# Default upgrades never touch the persistent DB. A fresh install is destructive,
# so it first verifies that the application port is free and creates a SQLite
# backup of any existing DB before removing db/wal/shm.
if [[ "$FRESH_DB" == "1" || "$FRESH_DB" == "true" || "$FRESH_DB" == "yes" ]]; then
  PORT="${ACS_PORT:-39999}"
  echo "CLEANBASE1 fresh DB requested: $DB_PATH"
  python3 - "$PORT" <<'PYPORT'
import socket,sys
p=int(sys.argv[1]); s=socket.socket()
try:
    s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)
    s.bind(("0.0.0.0",p))
except OSError as e:
    raise SystemExit(f"ACS must be fully stopped before fresh install: port {p} is busy: {e}")
finally:
    s.close()
PYPORT

  mkdir -p "$(dirname "$DB_PATH")" "$BACKUP_ROOT" "$DATA_ROOT/bootstrap"
  STAMP="$(date +%Y%m%d-%H%M%S)"
  if [[ -f "$DB_PATH" ]]; then
    BK="$BACKUP_ROOT/pre-cleanbase1-$STAMP.db"
    python3 - "$DB_PATH" "$BK" <<'PYBACKUP'
import sqlite3,sys
src,dst=sys.argv[1],sys.argv[2]
s=sqlite3.connect(f"file:{src}?mode=ro",uri=True)
d=sqlite3.connect(dst)
try:
    s.backup(d)
finally:
    d.close(); s.close()
c=sqlite3.connect(dst)
ok=c.execute("PRAGMA integrity_check").fetchone()[0]
c.close()
if ok!="ok":
    raise SystemExit(f"backup integrity_check failed: {ok}")
print(dst)
PYBACKUP
    sha256sum "$BK" > "$BK.sha256"
    echo "Existing DB backed up: $BK"
  fi
  if [[ -f "$DATA_ROOT/bootstrap/initial-admin.txt" ]]; then
    mv "$DATA_ROOT/bootstrap/initial-admin.txt" "$BACKUP_ROOT/initial-admin-$STAMP.txt"
  fi
  rm -f "$DB_PATH" "$DB_PATH-wal" "$DB_PATH-shm"
  (
    cd "$REL"
    ACS_DATA_DIR="$DATA_ROOT" ACS_DB_PATH="$DB_PATH" ACS_BACKUP_DIR="$BACKUP_ROOT" node --no-warnings src/db/migrate.js
    ACS_DATA_DIR="$DATA_ROOT" ACS_DB_PATH="$DB_PATH" ACS_BACKUP_DIR="$BACKUP_ROOT" node --no-warnings tools/db_contract_check.js --fresh
  )
  chmod 640 "$DB_PATH" 2>/dev/null || true
  echo "CLEANBASE1 fresh DB created and verified."
fi

# Atomic cutover only after code, dependencies and optional fresh DB are ready.
TMP_CURRENT="$ROOT/.current-install-$"
rm -f "$TMP_CURRENT"
ln -s "$REL" "$TMP_CURRENT"
mv -Tf "$TMP_CURRENT" "$ROOT/current"

# Persist the installer's selected release outside the versioned tree. The
# persistent launcher repairs an accidentally downgraded current symlink from
# this last-known-good record on the next MCS restart.
mkdir -p "$BASE/update"
python3 - "$REL" "$BASE/update/last-known-good.json" <<'PYLKG'
import json,os,sys,time
from pathlib import Path
rel=Path(sys.argv[1]).resolve()
dest=Path(sys.argv[2])
meta=json.loads((rel/'VERSION.json').read_text(encoding='utf-8'))
data={
    'version': str(meta.get('version') or ''),
    'update_code': str(meta.get('update_code') or ''),
    'target': str(rel),
    'reason': 'installer-cutover',
    'recorded_at': int(time.time()),
}
tmp=dest.with_suffix(dest.suffix+'.tmp')
tmp.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
os.chmod(tmp,0o640)
os.replace(tmp,dest)
PYLKG

# Backward-compatible app-local entrypoint; new MCS instances should use the
# persistent launcher above.
cat > "$ROOT/launcher/start.sh" <<SH
#!/usr/bin/env bash
set -euo pipefail
exec bash "$PERSIST_LAUNCHER/start.sh"
SH
chmod +x "$ROOT/launcher/start.sh"
if [[ ${EUID:-$(id -u)} -eq 0 && -f "$REL/tools/stream/INSTALL_STREAM_BUS.sh" ]]; then
  if ! bash "$REL/tools/stream/INSTALL_STREAM_BUS.sh"; then
    echo "[WARN] ACS Stream Bus install failed; ACS core installation remains valid." >&2
  fi
fi
echo "ACS VPS code installed: $REL"
echo "Current: $ROOT/current"
echo "Persistent MCS entrypoint: $PERSIST_LAUNCHER/start.sh"
echo "Legacy-compatible entrypoint: $ROOT/launcher/start.sh"
if [[ "$FRESH_DB" == "1" || "$FRESH_DB" == "true" || "$FRESH_DB" == "yes" ]]; then
  echo "Fresh DB: $DB_PATH"
  echo "Bootstrap credentials: $DATA_ROOT/bootstrap/initial-admin.txt (unless supplied explicitly by environment)"
else
  echo 'Persistent ACS_DB_PATH / datasets / artifacts are not touched.'
fi
