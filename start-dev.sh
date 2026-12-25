#!/usr/bin/env bash
set -euo pipefail

# Cross-platform Podman development launcher for Linux (Fedora/AlmaLinux/Debian)
# and macOS (Apple Silicon M1+ / Intel).

OS_NAME="$(uname -s)"
REPO_PATH="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST_NAME="$(hostname -s 2>/dev/null || hostname)"

if ! command -v podman >/dev/null 2>&1; then
  echo "Error: podman is not installed. See docs/development_setup.md for native Bun or Podman setup." >&2
  exit 1
fi

# 1. Stop and remove any previous dev container and scoped editor bridge safely
podman stop recipeneo-dev >/dev/null 2>&1 || true
podman rm -f recipeneo-dev >/dev/null 2>&1 || true
pkill -f "${REPO_PATH}/scripts/editor-bridge.py" >/dev/null 2>&1 || true

# 2. Build OS-specific Podman volume & user-namespace flags
PODMAN_ARGS=(
  run -d
  --name recipeneo-dev
  -p 0.0.0.0:5003:5003
)

if [[ "$OS_NAME" == "Darwin" ]]; then
  # macOS Podman VM (virtiofs): no SELinux :Z label and no Linux --userns=keep-id
  PODMAN_ARGS+=(-v "${REPO_PATH}:/workspace")
else
  # Linux rootless Podman (Fedora SELinux compatible)
  PODMAN_ARGS+=(
    -v "${REPO_PATH}:/workspace:Z"
    --userns=keep-id
  )
fi

# 3. Optional local .env file
if [[ -f "${REPO_PATH}/app/.env" ]]; then
  PODMAN_ARGS+=("--env-file=${REPO_PATH}/app/.env")
fi

# 4. Security hardening, runtime defaults, and image
PODMAN_ARGS+=(
  --security-opt=no-new-privileges
  --cap-drop=ALL
  --init
  --pids-limit 4096
  --ipc=host
  -e "HOST_HOSTNAME=${HOST_NAME}"
  -e "APP_ENV=development"
  -e "NODE_ENV=development"
  -e "TZ=America/Denver"
  -e "EDITOR=micro"
  -e "VISUAL=micro"
  -e "TERM=${TERM:-xterm-256color}"
  -e "COLORTERM=${COLORTERM:-truecolor}"
  recipeneo:dev
)

podman "${PODMAN_ARGS[@]}"
echo "recipeNeo dev container started (${OS_NAME}) -> http://localhost:5003"

# 5. Start Host Editor Bridge daemon in the background (connects browser Dev/A11y Inspector -> Zed/Fresh/VS Code)
if [[ -x "${REPO_PATH}/scripts/editor-bridge.py" ]]; then
  BRIDGE_EDITOR="${RECIPENEO_EDITOR:-zed}"
  BRIDGE_PREFIX=""
  if [[ -f "${REPO_PATH}/app/.env" ]]; then
    RAW_PREFIX="$(grep -E '^APP_PREFIX=' "${REPO_PATH}/app/.env" | tail -n 1 | cut -d'=' -f2- | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/^["'\'']//' -e 's/["'\'']$//' -e 's|/*$||' || true)"
    if [[ -n "$RAW_PREFIX" && "$RAW_PREFIX" != "/" ]]; then
      [[ "$RAW_PREFIX" == /* ]] || RAW_PREFIX="/${RAW_PREFIX}"
      BRIDGE_PREFIX="$RAW_PREFIX"
    fi
  fi
  BRIDGE_URL="http://127.0.0.1:5003${BRIDGE_PREFIX}"
  BRIDGE_LOG="/tmp/recipeneo-editor-bridge.log"
  nohup "${REPO_PATH}/scripts/editor-bridge.py" --from-env --url "$BRIDGE_URL" --editor "$BRIDGE_EDITOR" >"$BRIDGE_LOG" 2>&1 &
  BRIDGE_PID=$!
  disown "$BRIDGE_PID" 2>/dev/null || true
  echo ""
  echo "Host Editor Bridge running in background (PID: ${BRIDGE_PID}, editor: ${BRIDGE_EDITOR}, url: ${BRIDGE_URL})"
  echo "  Logs : tail -f ${BRIDGE_LOG}"
  echo "  Stop : pkill -f ${REPO_PATH}/scripts/editor-bridge.py"
  echo "  Tip  : Set RECIPENEO_EDITOR=fresh ./start-dev.sh to use Fresh CLI"
fi
