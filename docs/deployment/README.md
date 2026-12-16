# On-Prem Production Deployment Guide (Small Business)

This guide covers running **`recipeNeo`** reliably and cheaply on-premises for a single small business using two modest nodes (refurbished Lenovo ThinkCentre Tiny / Dell OptiPlex Micro / old laptops) in a networking cupboard on a UPS—with **zero inbound ports opened to the internet**, real auto-renewing **HTTPS** for iOS/Android staff phones, **Active + Warm Standby** failover, and **3-2-1 encrypted off-site backups**.

---

## 1. Reference Architecture

```mermaid
flowchart LR
    Phones["Staff Phones (Store Wi-Fi)"] -->|"HTTPS (LAN DNS)"| Caddy
    Remote["Managers / Admin (Tailscale)"] -->|"HTTPS (Split DNS)"| Caddy

    subgraph Cupboard["Networking Cupboard (UPS + NUT)"]
      subgraph Primary["Primary Node (Active)"]
        Caddy["Caddy (DNS-01 TLS)"] --> App["recipeNeo (Bun / systemd)"]
        App --> DB[("SQLite WAL + content/ Git")]
      end
      subgraph Standby["Standby Node (Warm)"]
        StandbyData[("Synced SQLite + content/")]
        StandbyApp["recipeNeo (stopped until failover)"]
      end
      UPS["UPS Battery"] -.->|"USB (NUT clean shutdown)"| Primary
    end

    DB -->|"Every 5m (sync-standby.sh)"| StandbyData
    DB -->|"Continuous WAL (Litestream)"| B2["Backblaze B2 / S3"]
    DB -->|"Nightly restic (backup-offsite.sh)"| B2
    App -.->|"Dead-man ping"| HC["Healthchecks.io"]
```

### Why Active + Warm Standby (Not Active-Active)?
- `recipeNeo` uses **SQLite (WAL mode)** + a local **Git-backed Markdown `content/` directory**.
- Active-active clustering (Kubernetes, GlusterFS, distributed locks) introduces far more failure modes than it prevents for 5–40 staff.
- Active + Warm Standby gives you **< 5 minute RPO** (or **~1 second** with Litestream) and **~60 second scripted failover** with zero split-brain risk.

---

## 2. Files Included in This Directory

| File | Purpose |
|---|---|
| [`configs/env.production.example`](configs/env.production.example) | Production `.env` template (`APP_ENV=production`, `AUTH_ENABLED=true`, `TZ=America/Denver`) |
| [`configs/Caddyfile`](configs/Caddyfile) | Reverse proxy with automatic Let's Encrypt **DNS-01** HTTPS (zero open ports) |
| [`configs/recipeneo.service`](configs/recipeneo.service) | Hardened `systemd` unit for running Bun natively |
| [`configs/recipeneo.container`](configs/recipeneo.container) | Rootless **Podman Quadlet** alternative (`~/.config/containers/systemd/`) |
| [`configs/litestream.yml`](configs/litestream.yml) | Optional continuous SQLite WAL replication to Backblaze B2 / S3 |
| [`configs/recipeneo-sync.timer`](configs/recipeneo-sync.timer) | `systemd` timer running `sync-standby.sh` every 5 minutes |
| [`configs/recipeneo-backup.timer`](configs/recipeneo-backup.timer) | `systemd` timer running `backup-offsite.sh` nightly at 3:15 AM MT |
| [`scripts/sync-standby.sh`](scripts/sync-standby.sh) | Atomic `sqlite3 .backup` + `rsync` of DB, `content/`, avatars, and `.env` to Standby |
| [`scripts/backup-offsite.sh`](scripts/backup-offsite.sh) | Atomic SQLite backup + encrypted `restic` snapshot to Backblaze B2 + Healthchecks.io ping |
| [`scripts/promote-standby.sh`](scripts/promote-standby.sh) | Guided 60-second failover script to promote Standby to Primary |

---

## 3. Hardware, OS & UPS Preparation

1. **Two identical cheap nodes** (e.g. two refurbished ThinkCentre Tiny / OptiPlex Micro / laptops).
   - Install **fresh TLC SSDs** in both (avoid worn-out drives).
   - Set BIOS/UEFI **"Restore on AC Power Loss" → `Power On`** so nodes boot automatically after power returns.
2. **OS:** Install **Debian 12/13** or **Fedora Server** (minimal, SSH only) on both nodes.
   - Assign static LAN IPs via router DHCP reservations (e.g., Primary `192.168.1.50`, Standby `192.168.1.51`).
   - Enable `smartd` (`smartmontools`) so failing SSDs trigger email alerts early.
   - Enable unattended security updates (`unattended-upgrades` on Debian or `dnf-automatic` on Fedora) with an optional reboot window around **4:30 AM MT** (right after the 4:00 AM kitchen business-day rollover).
3. **UPS + NUT (Network UPS Tools):**
   - Plug router/switch + both nodes into the UPS battery outlets.
   - Connect the UPS USB cable to the Primary node and install `nut`:
     ```bash
     sudo apt install nut   # or: sudo dnf install nut
     ```
   - Configure `/etc/nut/ups.conf`, `upsd.conf`, and `upsmon.conf` (`SHUTDOWNCMD "/sbin/shutdown -h now"`) so both nodes shut down cleanly at ~20% battery.
4. **Tailscale (Zero-Port Remote Admin & Off-Site Manager Access):**
   - Install Tailscale on both nodes (`curl -fsSL https://tailscale.com/install.sh | sh && sudo tailscale up --ssh`).
   - Do **not** port-forward SSH (22) or HTTP/HTTPS (80/443) on the store router.

---

## 4. Installing `recipeNeo` on Primary & Standby

Create a dedicated service user and directory layout on **both** nodes:

```bash
sudo useradd --system --create-home --shell /bin/bash recipeneo
sudo mkdir -p /opt/recipeneo /var/lib/recipeneo /var/backups/recipeneo
sudo chown -R recipeneo:recipeneo /opt/recipeneo /var/lib/recipeneo /var/backups/recipeneo
```

Install Bun as `recipeneo`, clone/deploy the app to `/opt/recipeneo`, and build client assets:

```bash
sudo -iu recipeneo
curl -fsSL https://bun.sh/install | bash
cd /opt/recipeneo/app
bun install --frozen-lockfile
bun run build:client
```

Copy [`configs/env.production.example`](configs/env.production.example) to `/opt/recipeneo/app/.env` (`chmod 600`), generate a strong `SESSION_SECRET` (`openssl rand -hex 32`), and verify `SQLITE_DB_PATH=/var/lib/recipeneo/recipeneo.sqlite` and `CONTENT_DIR=/var/lib/recipeneo/content`.

### Option A: Native `systemd` Service (Simplest & Lowest Overhead)
```bash
sudo cp /opt/recipeneo/docs/deployment/configs/recipeneo.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now recipeneo   # Primary only! Keep disabled on Standby.
```

### Option B: Rootless Podman Quadlet
Place [`configs/recipeneo.container`](configs/recipeneo.container) in `/home/recipeneo/.config/containers/systemd/recipeneo.container`, enable linger (`sudo loginctl enable-linger recipeneo`), and run `systemctl --user daemon-reload && systemctl --user enable --now recipeneo`.

---

## 5. Trusted HTTPS on LAN with Zero Open Ports (Caddy + DNS-01)

iOS PWAs and `Secure` session cookies require valid HTTPS. Use **Caddy** with the **Cloudflare DNS-01** plugin so Let's Encrypt issues a real certificate without exposing port 80 or 443 to the internet:

1. Build or install Caddy with `github.com/caddy-dns/cloudflare` (via `xcaddy build --with github.com/caddy-dns/cloudflare` or Caddy's official download page).
2. Create a scoped Cloudflare API token (**Zone → DNS → Edit** for your domain only) and store it in `/etc/caddy/cloudflare.env`:
   ```bash
   CLOUDFLARE_API_TOKEN=your_scoped_token_here
   ```
   (`chmod 600 /etc/caddy/cloudflare.env`, referenced via `EnvironmentFile=/etc/caddy/cloudflare.env` in `caddy.service` override).
3. Copy [`configs/Caddyfile`](configs/Caddyfile) to `/etc/caddy/Caddyfile`, replace `kitchen.example.com` with your domain, and reload Caddy.
4. **Split-Horizon DNS:**
   - **Store LAN:** Add a local DNS host override on your store router (or Pi-hole/AdGuard) pointing `kitchen.example.com → 192.168.1.50`.
   - **Tailscale (Remote):** In Tailscale Admin → **DNS → Nameservers**, configure Split DNS (or point `kitchen.example.com` in public DNS to the Primary's **Tailscale IP** `100.x.y.z` while store router overrides it to `192.168.1.50`). Nobody outside your LAN or Tailnet can connect to either IP!

---

## 6. Warm Standby Sync, Litestream & 3-2-1 Off-Site Backups

### A. 5-Minute Standby Sync (Local Replica)
1. Generate an SSH key for `recipeneo` on Primary and authorize it on Standby (`ssh-copy-id recipeneo@192.168.1.51`).
2. Copy [`scripts/sync-standby.sh`](scripts/sync-standby.sh) to `/usr/local/bin/recipeneo-sync-standby.sh` (`chmod 750`).
3. Install [`configs/recipeneo-sync.timer`](configs/recipeneo-sync.timer) + matching oneshot service and enable on Primary.

### B. Nightly Encrypted Off-Site Backups (`restic` → Backblaze B2)
1. Install `restic` and `sqlite3`, create a Backblaze B2 bucket + application key, and store credentials in `/etc/recipeneo/restic.env` (`chmod 600`).
2. Initialize the repo once:
   ```bash
   set -a; source /etc/recipeneo/restic.env; set +a
   restic init
   ```
3. Copy [`scripts/backup-offsite.sh`](scripts/backup-offsite.sh) to `/usr/local/bin/recipeneo-backup-offsite.sh` (`chmod 750`).
4. Add a free **Healthchecks.io** check URL as `HEALTHCHECK_URL` in `/etc/recipeneo/restic.env` so you are alerted immediately if a nightly backup ever fails or stops running.
5. Enable [`configs/recipeneo-backup.timer`](configs/recipeneo-backup.timer).

### C. Optional: Continuous 1-Second SQLite Replication (`Litestream`)
If you want near-zero data loss on SQLite writes between 5-minute syncs, install `litestream` and deploy [`configs/litestream.yml`](configs/litestream.yml) pointing at your Backblaze B2 bucket.

---

## 7. Failover & Monthly DR Drill

### Failing Over to Standby (~60 seconds)
If Primary fails during a shift:
1. SSH into Standby (`ssh recipeneo@192.168.1.51` or via Tailscale).
2. Run [`scripts/promote-standby.sh`](scripts/promote-standby.sh):
   - Confirms Primary `/heartbeat` is unreachable (prevents split-brain).
   - Verifies SQLite integrity (`PRAGMA integrity_check`).
   - Starts `recipeneo` and `caddy` on Standby.
3. Update the store router's local DNS override `kitchen.example.com → 192.168.1.51` (and Tailscale IP if applicable). Staff refresh their phones and keep working.

### Monthly 5-Minute Verification Checklist
- [ ] Check `/admin/health` on Primary (disk headroom, RAM, PSI, error rate).
- [ ] Verify Healthchecks.io shows green nightly backups.
- [ ] Test-restore the latest `restic` snapshot into `/tmp/dr-test` and run `sqlite3 ... "PRAGMA integrity_check;"`.
- [ ] Confirm `smartctl -H /dev/sda` (or `nvme0`) reports `PASSED` on both nodes.
