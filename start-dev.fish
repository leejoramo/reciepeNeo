#!/usr/bin/env fish

# 1. Stop and remove any previous dev container safely
podman stop recipeneo-dev 2>/dev/null
podman rm -f recipeneo-dev 2>/dev/null

# 2. Capture the repository root directory
set -l repo_path (pwd)

# 3. Optional local .env file (empty Fish list expands to 0 args when absent)
set -l env_file_opt
if test -f "$repo_path/app/.env"
    set env_file_opt "--env-file=$repo_path/app/.env"
end

# 4. Launch rootless Podman development container
podman run -d \
  --name recipeneo-dev \
  -p 0.0.0.0:5003:5003 \
  -v "$repo_path:/workspace:Z" \
  $env_file_opt \
  --userns=keep-id \
  --security-opt=no-new-privileges \
  --cap-drop=ALL \
  --init \
  --pids-limit 4096 \
  --ipc=host \
  -e HOST_HOSTNAME=$hostname \
  -e APP_ENV=development \
  -e NODE_ENV=development \
  -e TZ=America/Denver \
  -e EDITOR=micro \
  -e VISUAL=micro \
  -e TERM=$TERM \
  -e COLORTERM=$COLORTERM \
  recipeneo:dev
