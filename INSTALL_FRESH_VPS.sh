#!/usr/bin/env bash
set -Eeuo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
export ACS_INSTALL_ROOT="${ACS_INSTALL_ROOT:-/data/acs}"
export ACS_MCS_CODE_ROOT="${ACS_MCS_CODE_ROOT:-/data/acs/app}"
export ACS_DATA_DIR="${ACS_DATA_DIR:-/data/acs}"
export ACS_DB_PATH="${ACS_DB_PATH:-/data/acs/db/acs.db}"
export ACS_BACKUP_DIR="${ACS_BACKUP_DIR:-/data/acs/backups}"
export ACS_FRESH_DB=1

echo "ACS CLEANBASE1 fresh install"
echo "  code root : $ACS_MCS_CODE_ROOT"
echo "  data root : $ACS_DATA_DIR"
echo "  database  : $ACS_DB_PATH"
echo "  backups   : $ACS_BACKUP_DIR"
echo
echo "This mode recreates the ACS database. If an existing DB is present, it is backed up first."
echo "ACS must already be fully stopped."
echo

exec bash "$SRC/INSTALL_VPS_MCS.sh"
