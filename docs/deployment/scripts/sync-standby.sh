#!/usr/bin/env bash
# sync-standby.sh — Primary -> Warm Standby replication for recipeNeo.
# Takes an atomic SQLite `.backup` snapshot (safe under live WAL traffic), then rsyncs
# the snapshot, `content/` Git repo, avatars, and `.env` to the Standby node.
#
# Run on Primary via systemd timer every 5 minutes as user `recipeneo`.

set -euo pipefail

STANDBY_HOST="${STANDBY_HOST:-recipeneo@192.168.1.51}"
DATA_DIR="${DATA_DIR:-/var/lib/recipeneo}"
APP_ENV_FILE="${APP_ENV_FILE:-/opt/recipeneo/app/.env}"
STAGE_DIR="/tmp/recipeneo-sync-stage"
SQLITE_SRC="${DATA_DIR}/recipeneo.sqlite"
SQLITE_SNAP="${STAGE_DIR}/recipeneo.sqlite"

mkdir -p "${STAGE_DIR}"
trap 'rm -rf "${STAGE_DIR}"' EXIT

if [[ ! -f "${SQLITE_SRC}" ]]; then
  echo "[sync-standby] SQLite database not found at ${SQLITE_SRC}" >&2
  exit 1
fi

# 1. Atomic online SQLite backup (WAL-safe, never copies a half-written DB)
sqlite3 "${SQLITE_SRC}" ".timeout 5000" ".backup '${SQLITE_SNAP}'"

# 2. Verify snapshot integrity before overwriting Standby
INTEGRITY=$(sqlite3 "${SQLITE_SNAP}" "PRAGMA quick_check;")
if [[ "${INTEGRITY}" != "ok" ]]; then
  echo "[sync-standby] Snapshot failed quick_check: ${INTEGRITY}" >&2
  exit 1
fi

# 3. Sync DB snapshot (atomic rename on destination via --delay-updates)
rsync -az --delay-updates \
  "${SQLITE_SNAP}" \
  "${STANDBY_HOST}:${DATA_DIR}/recipeneo.sqlite"

# 4. Sync content Git repo and avatars
if [[ -d "${DATA_DIR}/content" ]]; then
  rsync -az --delete "${DATA_DIR}/content/" "${STANDBY_HOST}:${DATA_DIR}/content/"
fi
if [[ -d "${DATA_DIR}/avatars" ]]; then
  rsync -az --delete "${DATA_DIR}/avatars/" "${STANDBY_HOST}:${DATA_DIR}/avatars/"
fi

# 5. Keep production .env mirrored so failover has identical secrets
if [[ -f "${APP_ENV_FILE}" ]]; then
  rsync -az --chmod=600 "${APP_ENV_FILE}" "${STANDBY_HOST}:${APP_ENV_FILE}"
fi

echo "[sync-standby] Synced SQLite + content to ${STANDBY_HOST} at $(date -Iseconds)"
