#!/usr/bin/env bash
# backup-offsite.sh — Encrypted 3-2-1 off-site backup for recipeNeo using restic (Backblaze B2 / S3).
# Expects /etc/recipeneo/restic.env containing:
#   RESTIC_REPOSITORY=s3:https://s3.us-west-004.backblazeb2.com/your-bucket/recipeneo
#   RESTIC_PASSWORD=...
#   AWS_ACCESS_KEY_ID=...
#   AWS_SECRET_ACCESS_KEY=...
#   HEALTHCHECK_URL=https://hc-ping.com/your-uuid   (optional dead-man's switch)

set -euo pipefail

ENV_FILE="${RESTIC_ENV_FILE:-/etc/recipeneo/restic.env}"
DATA_DIR="${DATA_DIR:-/var/lib/recipeneo}"
APP_ENV_FILE="${APP_ENV_FILE:-/opt/recipeneo/app/.env}"
STAGE_DIR="/var/backups/recipeneo/staging"

if [[ -f "${ENV_FILE}" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "${ENV_FILE}"
  set +a
fi

ping_hc() {
  local suffix="${1:-}"
  if [[ -n "${HEALTHCHECK_URL:-}" ]]; then
    curl -fsS -m 10 --retry 3 "${HEALTHCHECK_URL}${suffix}" >/dev/null || true
  fi
}

cleanup() {
  rm -rf "${STAGE_DIR}"
}
trap cleanup EXIT
trap 'ping_hc "/fail"' ERR

ping_hc "/start"
mkdir -p "${STAGE_DIR}"

# 1. Atomic online SQLite backup
sqlite3 "${DATA_DIR}/recipeneo.sqlite" ".timeout 5000" ".backup '${STAGE_DIR}/recipeneo.sqlite'"
INTEGRITY=$(sqlite3 "${STAGE_DIR}/recipeneo.sqlite" "PRAGMA integrity_check;")
if [[ "${INTEGRITY}" != "ok" ]]; then
  echo "[backup-offsite] SQLite integrity_check failed: ${INTEGRITY}" >&2
  exit 1
fi

# 2. Encrypted deduplicated snapshot of SQLite dump, content Git repo, avatars, and .env
BACKUP_PATHS=("${STAGE_DIR}/recipeneo.sqlite")
[[ -d "${DATA_DIR}/content" ]] && BACKUP_PATHS+=("${DATA_DIR}/content")
[[ -d "${DATA_DIR}/avatars" ]] && BACKUP_PATHS+=("${DATA_DIR}/avatars")
[[ -f "${APP_ENV_FILE}" ]] && BACKUP_PATHS+=("${APP_ENV_FILE}")

restic backup \
  --tag recipeneo \
  --exclude '.DS_Store' \
  "${BACKUP_PATHS[@]}"

# 3. Retention policy: 14 daily, 8 weekly, 12 monthly snapshots
restic forget \
  --tag recipeneo \
  --keep-daily 14 \
  --keep-weekly 8 \
  --keep-monthly 12 \
  --prune

ping_hc ""
echo "[backup-offsite] Completed encrypted backup at $(date -Iseconds)"
