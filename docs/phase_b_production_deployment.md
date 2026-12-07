# Phase B — Production Readiness & Deployment Plan

This document specifies the production container, reverse proxy, secret management, backup, and Ansible deployment architecture for **recipeNeo** (public internet, login required for all content, OIDC SSO + break-glass local admin).

---

## 1. Production Container (`Containerfile.prod` & `start-prod.fish`)

### Design Goals
- Minimal multi-stage **Bun 1.4.5+** runtime image (no Playwright browsers, no dev dependencies, no test fixtures).
- Non-root runtime user (`recipeneo`, UID/GID `10001`).
- Explicit timezone `TZ=America/Denver` (Mountain Time).
- Built client bundles (`public/js/`, `public/css/recipeserver.css`, `public/vendor/css/blades.min.css`) compiled during image build via `bun run build:client`.
- Native container `HEALTHCHECK` against `http://127.0.0.1:5003/heartbeat`.

### Required Environment Variables (Production Fail-Closed)
| Variable | Requirement | Notes |
| :--- | :--- | :--- |
| `APP_ENV` | `production` | Activates `Secure` cookies, HSTS, masked `500` errors, and strict startup assertions |
| `AUTH_ENABLED` | `true` | **Mandatory** — server throws on boot if `false` in production |
| `SESSION_SECRET` | ≥32 random bytes | **Mandatory** — server throws on boot if left at dev default |
| `APP_PREFIX` | `""` | Root `/` in production |
| `OIDC_PROVIDER_NAME` | e.g. `Clerk` / `Google` | Display label on `/login` |
| `OIDC_ISSUER_URL` | Provider issuer URL | e.g. `https://<instance>.clerk.accounts.dev` or `https://accounts.google.com` |
| `OIDC_CLIENT_ID` | OAuth2 Client ID | Enables built-in Authorization Code + PKCE flow automatically |
| `OIDC_CLIENT_SECRET` | OAuth2 Client Secret | Stored encrypted via SOPS/Ansible Vault |
| `OIDC_REDIRECT_URI` | `https://<host>/auth/oidc/callback` | Explicit callback URI registered with IdP |
| `RECIPES_DIR` | `/data/recipes` | Mounted persistent Git repo volume |
| `SQLITE_DB_PATH` | `/data/sqlite/recipeserver.sqlite` | Mounted persistent SQLite volume |

---

## 2. Reverse Proxy (`nginx/recipeNeo.prod.conf`)

- TLS termination (Let's Encrypt / Certbot or internal CA) with HTTP → HTTPS `301` redirect.
- Forward real client IP for in-app rate limiting & audit logs:
  ```nginx
  proxy_set_header Host $host;
  proxy_set_header X-Real-IP $remote_addr;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
  ```
- Dedicated Nginx `limit_req_zone` (`5r/m`, burst `10`) on `/login` and `/login/local` as defense-in-depth in front of the app's `(IP, identifier)` rate limiter.
- `client_max_body_size 20m;` (aligned with `MAX_UPLOAD_BYTES=16777216`).
- **Important:** Do **not** serve `/recipes/*/images/*` directly via Nginx `try_files` — all images must pass through Elysia so session auth, Draft/Archived checks, and `Cache-Control: private` are enforced.

---

## 3. SQLite Online Backup (`rs_tools backup-db`) & Git Backups

### `app/src/scripts/cli/backup-db.ts` (`rs_tools backup-db`)
- Uses SQLite online backup (`VACUUM INTO ?` via `bun:sqlite`) so live WAL-mode databases are backed up atomically with zero lock downtime.
- Writes timestamped Mountain Time snapshots (e.g. `recipeserver-2026-12-07_0200.sqlite`) into `--out-dir` with configurable `--keep 14` rolling retention.
- Verifies backup integrity via `PRAGMA integrity_check` on the snapshot before reporting success.

### `recipes/` Git Backup
- Scheduled systemd timer running `git push --quiet` to a private bare Git remote (or encrypted rsync snapshot) after verifying `recipes/` is clean.

---

## 4. Ansible Deployment (`app/ansible/`)

- `inventory/hosts.yml` + SOPS/Vault-encrypted `group_vars/production/secrets.yml`.
- Playbook tasks:
  1. Provision `recipeneo` user, `/srv/recipeneo/{recipes,sqlite,backups}` directories, and SELinux/Podman volume labels (`:Z`).
  2. Deploy rootless Podman Quadlet (`recipeneo.container`) managed by `systemd` (`Restart=always`).
  3. Deploy Nginx site config + TLS certificate renewal hook.
  4. Install daily systemd timers for `rs_tools backup-db` and `recipes/` Git remote push.
  5. Run post-deploy smoke test (`GET /heartbeat` → `200`, `GET /recipes` unauthenticated → `302 /login`).
