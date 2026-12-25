#!/usr/bin/env fish

# 1. Stop and remove any previous dev container and scoped editor bridge safely
set -l repo_path (pwd)
podman stop recipeneo-dev 2>/dev/null
podman rm -f recipeneo-dev 2>/dev/null
pkill -f "$repo_path/scripts/editor-bridge.py" 2>/dev/null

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

# 5. Start Host Editor Bridge daemon in the background (connects browser Dev/A11y Inspector -> Zed/Fresh/VS Code)
if test -x "$repo_path/scripts/editor-bridge.py"
    set -l bridge_editor "zed"
    if set -q RECIPENEO_EDITOR; and test -n "$RECIPENEO_EDITOR"
        set bridge_editor $RECIPENEO_EDITOR
    end
    set -l bridge_prefix ""
    if test -f "$repo_path/app/.env"
        set -l raw_prefix (string match -r '^APP_PREFIX=(.*)$' < "$repo_path/app/.env" | tail -n 1 | string trim | string trim -c '"\'')
        if test -n "$raw_prefix"; and test "$raw_prefix" != "/"
            set raw_prefix (string trim -r -c '/' -- "$raw_prefix")
            if not string match -q '/*' -- "$raw_prefix"
                set raw_prefix "/$raw_prefix"
            end
            set bridge_prefix "$raw_prefix"
        end
    end
    set -l bridge_url "http://127.0.0.1:5003$bridge_prefix"
    set -l bridge_log "/tmp/recipeneo-editor-bridge.log"
    nohup "$repo_path/scripts/editor-bridge.py" --from-env --url "$bridge_url" --editor "$bridge_editor" > "$bridge_log" 2>&1 &
    set -l bridge_pid $last_pid
    disown $bridge_pid 2>/dev/null
    echo ""
    echo "Host Editor Bridge running in background (PID: $bridge_pid, editor: $bridge_editor, url: $bridge_url)"
    echo "  Logs : tail -f $bridge_log"
    echo "  Stop : pkill -f $repo_path/scripts/editor-bridge.py"
    echo "  Tip  : Set RECIPENEO_EDITOR=fresh ./start-dev.fish to use Fresh CLI"
end
