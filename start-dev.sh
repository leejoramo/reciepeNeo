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

# 1. Stop and remove any previous dev container safely
podman stop recipeneo-dev >/dev/null 2>&1 || true
podman rm -f recipeneo-dev >/dev/null 2>&1 || true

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
