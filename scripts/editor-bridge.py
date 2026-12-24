#!/usr/bin/env python3
"""
Portable Host Editor Bridge Daemon (scripts/editor-bridge.py)

Connects to a Bun + ElysiaJS dev server over SSE (/api/dev/editor-bridge/stream) with
automatic reconnect and HTTP polling fallback (/api/dev/editor-bridge/poll).
When a developer clicks "Open .pug" or "Open schema.json" in the in-browser Inspector,
this daemon strictly validates that the path stays inside the repository root and launches
Zed GUI (default), Fresh CLI, VS Code, Cursor, Micro, Neovim, or a custom command template.

Zero external Python dependencies (stdlib only).
Supports:
  --from-env   Reads DEV_BRIDGE_TOKEN from app/.env or .env (recipeNeo default)
  --from-sops  Reads s_API_KEYS from SOPS-encrypted secrets.env (formMakerNeo support)
  --api-key    Explicit API key / token
"""

import argparse
import json
import os
import shlex
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path


def detect_repo_root() -> Path:
    return Path(__file__).resolve().parent.parent


def extract_token_from_env_files(repo_root: Path) -> str:
    """Reads DEV_BRIDGE_TOKEN from app/.env or .env if present."""
    for candidate in (repo_root / "app" / ".env", repo_root / ".env"):
        if not candidate.is_file():
            continue
        for line in candidate.read_text(encoding="utf-8").splitlines():
            stripped = line.strip()
            if not stripped or stripped.startswith("#"):
                continue
            if stripped.startswith("DEV_BRIDGE_TOKEN="):
                val = stripped.split("=", 1)[1].strip().strip('"').strip("'")
                if val:
                    return val
    return ""


def extract_api_key_from_sops(repo_root: Path) -> str:
    """Extracts the first non-cron API key from s_API_KEYS in SOPS-encrypted secrets.env."""
    secrets_file = repo_root / "secrets.env"
    if not secrets_file.is_file():
        raise RuntimeError(f"secrets.env not found at {secrets_file}")
    proc = subprocess.run(
        ["sops", "-d", str(secrets_file)],
        capture_output=True,
        text=True,
        check=True,
    )
    for line in proc.stdout.splitlines():
        line = line.strip()
        if line.startswith("s_API_KEYS="):
            raw_val = line.split("=", 1)[1].strip().strip('"').strip("'")
            if raw_val.startswith("{"):
                parsed = json.loads(raw_val)
                for k, v in parsed.items():
                    if k not in ("cron", "google") and isinstance(v, str) and v:
                        return f"{k}_{v}" if "_" not in v else v
                for k, v in parsed.items():
                    if isinstance(v, str) and v:
                        return f"{k}_{v}" if "_" not in v else v
            else:
                parts = [p.strip() for p in raw_val.split(",") if p.strip()]
                for p in parts:
                    if not p.startswith("cron_") and not p.startswith("google_"):
                        return p
                if parts:
                    return parts[0]
    raise RuntimeError("Could not find s_API_KEYS in decrypted secrets.env")


def resolve_safe_target(repo_root: Path, rel_file: str, line: int) -> tuple[Path, int]:
    """Strictly validates that rel_file stays inside repo_root (including symlinks) and exists."""
    cleaned = rel_file.strip().replace("\\", "/")
    if not cleaned or "\x00" in cleaned or cleaned.startswith("/") or ".." in cleaned.split("/"):
        raise ValueError(f"Rejected unsafe path: {rel_file!r}")
    root_resolved = repo_root.resolve()
    target = (root_resolved / cleaned).resolve()
    if not target.is_relative_to(root_resolved):
        raise ValueError(f"Path escapes repository root: {rel_file!r}")
    if not target.is_file():
        raise FileNotFoundError(f"File not found: {target}")
    safe_line = line if isinstance(line, int) and line > 0 else 1
    return target, safe_line


def build_editor_argv(
    editor: str,
    custom_cmd: str | None,
    abs_file: Path,
    line: int,
) -> list[str]:
    """Builds a safe argv list (no shell=True) for launching GUI or CLI editors."""
    file_str = str(abs_file)
    file_line = f"{file_str}:{line}"

    if custom_cmd:
        tokens = shlex.split(custom_cmd)
        return [t.replace("{file}", file_str).replace("{line}", str(line)) for t in tokens]

    if editor == "zed":
        return ["zed", file_line]

    if editor in ("code", "cursor"):
        return [editor, "-g", file_line]

    if editor == "fresh":
        if os.environ.get("TMUX") and shutil.which("tmux"):
            return ["tmux", "new-window", "fresh", file_line]
        if shutil.which("ghostty"):
            return ["ghostty", "-e", "fresh", file_line]
        return ["fresh", file_line]

    if editor in ("micro", "nvim"):
        if os.environ.get("TMUX") and shutil.which("tmux"):
            return ["tmux", "new-window", editor, f"+{line}", file_str]
        if shutil.which("ghostty"):
            return ["ghostty", "-e", editor, f"+{line}", file_str]
        return [editor, f"+{line}", file_str]

    return [editor, file_line]


def handle_open_event(
    payload: dict,
    repo_root: Path,
    editor: str,
    custom_cmd: str | None,
) -> None:
    rel_file = str(payload.get("file", ""))
    line = int(payload.get("line", 1) or 1)
    requested_by = str(payload.get("requestedBy", "unknown"))

    try:
        abs_file, safe_line = resolve_safe_target(repo_root, rel_file, line)
    except Exception as exc:
        print(f"[WARN] Ignored invalid open request ({rel_file}:{line}): {exc}", file=sys.stderr)
        return

    argv = build_editor_argv(editor, custom_cmd, abs_file, safe_line)
    ts = time.strftime("%H:%M:%S")
    print(f"[{ts}] Opening {rel_file}:{safe_line} (by {requested_by}) -> {' '.join(argv)}")
    try:
        subprocess.Popen(
            argv,
            cwd=str(repo_root),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
    except FileNotFoundError:
        print(f"[ERROR] Editor executable not found: {argv[0]}", file=sys.stderr)


def build_headers(api_key: str) -> dict[str, str]:
    headers = {"Accept": "text/event-stream, application/json"}
    if api_key:
        headers["x-api-key"] = api_key
    return headers


def run_poll_loop(base_url: str, api_key: str, repo_root: Path, editor: str, custom_cmd: str | None) -> None:
    print(f"[editor-bridge] Polling {base_url}/api/dev/editor-bridge/poll ...")
    since_id = 0
    while True:
        url = f"{base_url}/api/dev/editor-bridge/poll?since={since_id}"
        req = urllib.request.Request(url, headers=build_headers(api_key))
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                for item in data.get("requests", []):
                    handle_open_event(item, repo_root, editor, custom_cmd)
                latest = int(data.get("latestId", since_id) or since_id)
                if latest > since_id:
                    since_id = latest
        except urllib.error.HTTPError as exc:
            print(f"[WARN] Poll HTTP {exc.code}: {exc.reason}", file=sys.stderr)
            time.sleep(2.5)
        except Exception as exc:
            print(f"[WARN] Poll error: {exc}", file=sys.stderr)
            time.sleep(2.0)
        time.sleep(0.8)


def run_sse_loop(base_url: str, api_key: str, repo_root: Path, editor: str, custom_cmd: str | None) -> None:
    url = f"{base_url}/api/dev/editor-bridge/stream"
    print(f"[editor-bridge] Connecting SSE stream {url} ...")
    while True:
        req = urllib.request.Request(url, headers=build_headers(api_key))
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                print("[editor-bridge] Connected to dev server.")
                event_name = ""
                data_lines: list[str] = []
                for raw_line in resp:
                    line = raw_line.decode("utf-8", errors="replace").rstrip("\r\n")
                    if not line:
                        if event_name == "open" and data_lines:
                            try:
                                payload = json.loads("\n".join(data_lines))
                                handle_open_event(payload, repo_root, editor, custom_cmd)
                            except json.JSONDecodeError as exc:
                                print(f"[WARN] Malformed SSE JSON: {exc}", file=sys.stderr)
                        event_name = ""
                        data_lines = []
                    elif line.startswith(":"):
                        continue
                    elif line.startswith("event:"):
                        event_name = line.split(":", 1)[1].strip()
                    elif line.startswith("data:"):
                        data_lines.append(line.split(":", 1)[1].strip())
        except KeyboardInterrupt:
            raise
        except Exception as exc:
            print(f"[WARN] SSE disconnected ({exc}); reconnecting in 2s...", file=sys.stderr)
            time.sleep(2.0)


def main() -> None:
    parser = argparse.ArgumentParser(description="Host Editor Bridge Daemon for recipeNeo / formMakerNeo")
    parser.add_argument("--url", default="http://127.0.0.1:5003", help="Base URL of dev server")
    parser.add_argument("--editor", default="zed", help="Editor: zed, fresh, code, cursor, micro, nvim")
    parser.add_argument("--cmd", default=None, help="Custom command template using {file} and {line}")
    parser.add_argument("--api-key", default=None, help="Explicit API token / x-api-key")
    parser.add_argument("--from-env", action="store_true", help="Read DEV_BRIDGE_TOKEN from app/.env or .env")
    parser.add_argument("--from-sops", action="store_true", help="Read s_API_KEYS from SOPS secrets.env")
    parser.add_argument("--poll", action="store_true", help="Use HTTP polling instead of SSE")
    args = parser.parse_args()

    repo_root = detect_repo_root()
    base_url = args.url.rstrip("/")
    api_key = args.api_key or os.environ.get("DEV_BRIDGE_TOKEN", "")
    if not api_key and args.from_env:
        api_key = extract_token_from_env_files(repo_root)
    if not api_key and args.from_sops:
        api_key = extract_api_key_from_sops(repo_root)

    try:
        if args.poll:
            run_poll_loop(base_url, api_key, repo_root, args.editor, args.cmd)
        else:
            run_sse_loop(base_url, api_key, repo_root, args.editor, args.cmd)
    except KeyboardInterrupt:
        print("\n[editor-bridge] Stopped.")


if __name__ == "__main__":
    main()
