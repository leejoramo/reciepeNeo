# Phase B — Production Readiness & Deployment Plan

This document specifies the target host, production container, reverse proxy, secret management, backup, and Ansible deployment architecture for **recipeNeo** (login required for all content, OIDC SSO + break-glass local admin).

> [!TIP]
> **On-Prem 2-Node Deployment Runbook & Scripts Ready:** Ready-to-use configs (`Caddyfile`, `recipeneo.service`, `recipeneo.container`, `env.production.example`, `litestream.yml`, systemd timers) and failover/backup scripts (`sync-standby.sh`, `backup-offsite.sh`, `promote-standby.sh`) are already shipped in [`docs/deployment/README.md`](deployment/README.md).

---

## 0. Target Host, Sizing & Stack Decisions

| Component | Decision | Notes |
| :--- | :--- | :--- |
| **Host OS** | **Fedora Server Minimal** vs **AlmaLinux 9 Minimal** *(to be decided)* | Both share `dnf`, SELinux, `systemd`, and first-class Podman Quadlets; Fedora tracks latest packages while AlmaLinux 9 offers a 10-year low-maintenance lifecycle |
| **Container Runtime** | **Podman** | Rootless Podman Quadlets (`recipeneo.container`) managed by `systemd` |
| **Reverse Proxy & TLS** | **Caddy** | Automatic Let's Encrypt HTTPS provisioning & renewal with minimal `Caddyfile` config |
| **Minimum Sizing** *(≤ 8 concurrent mostly-read users, no Playwright)* | **1 vCPU · 1 GB RAM · 10–20 GB SSD** | Bun + ElysiaJS + in-process `bun:sqlite` idles at ~60–120 MB RAM; install with `bun install --production` (no Playwright/Chromium) |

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
| `CONTENT_DIR` | `/data/content` | Mounted persistent unified Git content repo volume (recipes, blog, policies, operating, maintenance) |
| `SQLITE_DB_PATH` | `/data/sqlite/recipeserver.sqlite` | Mounted persistent SQLite volume |
| `FEED_MAX_INACTIVE_DAYS` | `30` | Max days since last interactive login before Atom feeds pause with a re-auth notice (`0` disables) |
| `TRUST_PROXY` | `true` | Trust `X-Forwarded-For` from localhost Caddy for per-IP rate limiting & audit logs |

---

## 2. Reverse Proxy (`Caddyfile`)

- **Caddy** handles automatic Let's Encrypt TLS provisioning, renewal, and HTTP → HTTPS redirects out of the box, and forwards `X-Forwarded-For` / `X-Forwarded-Proto` / `Host` automatically for in-app rate limiting & audit logs:
  ```caddyfile
  recipes.example.com {
      request_body {
          max_size 20MB
      }
      reverse_proxy 127.0.0.1:5003
  }
  ```
- `max_size 20MB` aligns with `MAX_UPLOAD_BYTES=16777216`.
- **Important:** Do **not** serve `/recipes/*/images/*` or `/avatars/*` directly from disk via Caddy `file_server` — all images and avatars must pass through Elysia so session auth, Draft/Archived checks, and `Cache-Control: private` are enforced.

---

## 3. SQLite Online Backup (`rs_tools backup-db`) & Git Backups

### `app/src/scripts/cli/backup-db.ts` (`rs_tools backup-db`)
- Uses SQLite online backup (`VACUUM INTO ?` via `bun:sqlite`) so live WAL-mode databases are backed up atomically with zero lock downtime.
- Writes timestamped Mountain Time snapshots (e.g. `recipeserver-2026-12-07_0200.sqlite`) into `--out-dir` with configurable `--keep 14` rolling retention.
- Verifies backup integrity via `PRAGMA integrity_check` on the snapshot before reporting success.

### `content/` Git Backup
- Scheduled systemd timer running `git push --quiet` to a private bare Git remote (or encrypted `restic` snapshot via `docs/deployment/scripts/backup-offsite.sh`) after verifying `content/` is clean.

---

### Built-In Runtime Operations & Guards
- **Self-Monitoring & Alerting (`/admin/health`, `/admin/logs`):** Built-in disk/inode headroom (`statfsSync`), CPU/RAM, Linux PSI, 15m/60m HTTP traffic/bandwidth ring buffer, 6-hour throttled `system_alert` notifications to Super Users, and capped SQLite `app_logs` (`WARN`/`ERROR`) with automated 6-hour pruning + `PRAGMA incremental_vacuum`.
- **Application DoS Guards (`src/guards/dosGuards.ts`):** Trusted-proxy IP resolution (`TRUST_PROXY=true`), per-IP sliding-window rate limits (`/login`, `/feeds/notifications/*`, `/export-all`), and in-flight concurrency capping on `/export-all`.
- **Deferred Auth Option:** OIDC primary authentication and FastMail SMTP email-OTP fallback (short-TTL hashed single-use codes, strict rate limits, active-user-only) are currently set aside while OIDC strategy is finalized; local Argon2id sessions remain fully operational.

---

## 4. Ansible Deployment (`app/ansible/`)

- `inventory/hosts.yml` + SOPS/Vault-encrypted `group_vars/production/secrets.yml`.
- Playbook tasks:
  1. Provision `recipeneo` user, `/srv/recipeneo/{content,sqlite,backups}` directories, and SELinux/Podman volume labels (`:Z`).
  2. Deploy rootless Podman Quadlet (`recipeneo.container`) managed by `systemd` (`Restart=always`).
  3. Deploy Caddy (`Caddyfile`) with automatic HTTPS for the production hostname.
  4. Install daily systemd timers for `rs_tools backup-db` and `content/` Git remote push (or `docs/deployment/scripts/backup-offsite.sh`).
  5. Run post-deploy smoke test (`GET /heartbeat` → `200`, `GET /recipes` unauthenticated → `302 /login`).
