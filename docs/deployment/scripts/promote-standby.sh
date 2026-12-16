#!/usr/bin/env bash
# promote-standby.sh — Guided 60-second failover to promote the Warm Standby node to Active Primary.
# Run on the STANDBY node with sudo when the Primary node is down.

set -euo pipefail

PRIMARY_HEARTBEAT_URL="${PRIMARY_HEARTBEAT_URL:-http://192.168.1.50:5000/heartbeat}"
DATA_DIR="${DATA_DIR:-/var/lib/recipeneo}"
SQLITE_DB="${DATA_DIR}/recipeneo.sqlite"

echo "=== recipeNeo Warm Standby Promotion ==="

# 1. Split-brain guard: verify Primary is genuinely unreachable before starting Standby
if curl -fsS -m 3 "${PRIMARY_HEARTBEAT_URL}" >/dev/null 2>&1; then
  echo "ABORT: Primary still responds at ${PRIMARY_HEARTBEAT_URL}!" >&2
  echo "Stop Primary first to avoid SQLite split-brain." >&2
  exit 1
fi
echo "[1/4] Confirmed Primary is unreachable."

# 2. Verify local synced SQLite database integrity
if [[ ! -f "${SQLITE_DB}" ]]; then
  echo "ABORT: Synced database not found at ${SQLITE_DB}" >&2
  exit 1
fi
INTEGRITY=$(sqlite3 "${SQLITE_DB}" "PRAGMA integrity_check;")
if [[ "${INTEGRITY}" != "ok" ]]; then
  echo "ABORT: Local SQLite integrity_check failed: ${INTEGRITY}" >&2
  echo "Restore from restic or Litestream before promoting." >&2
  exit 1
fi
echo "[2/4] Local SQLite integrity_check passed (ok)."

# 3. Start recipeNeo and Caddy on Standby
sudo systemctl enable --now recipeneo
sudo systemctl reload-or-restart caddy
sleep 2

# 4. Verify local heartbeat
if curl -fsS -m 5 http://127.0.0.1:5000/heartbeat >/dev/null; then
  echo "[3/4] recipeNeo is live on Standby!"
else
  echo "ERROR: Local heartbeat failed. Inspect: journalctl -u recipeneo -n 50" >&2
  exit 1
fi

echo "[4/4] Next steps to complete cutover:"
echo "  1. Update your store router local DNS record (kitchen.example.com) to this node's LAN IP."
echo "  2. If using Tailscale Split DNS, update it to this node's Tailscale IP."
echo "  3. Enable nightly backups on this node: sudo systemctl enable --now recipeneo-backup.timer"
echo "  4. Once the old Primary is repaired, keep its recipeneo.service DISABLED and sync from this node first."
