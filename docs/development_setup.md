# Cross-Platform Development Setup (macOS & Linux)

**recipeNeo** has zero native C++ addons—everything runs on Bun built-ins (`bun:sqlite`, `Bun.Image`, `Bun.markdown`, `HTMLRewriter`, `Bun.password`) and pure TypeScript packages. Both **macOS (Apple Silicon M1/M2/M3/M4)** and **Linux (Fedora, AlmaLinux, Debian/Ubuntu)** are first-class development environments.

---

## macOS (Apple Silicon M1+)

### Option A: Native Bun *(Recommended on macOS)*

Running Bun natively on Apple Silicon gives instant startup, native `fs.watch()` hot-reloading, zero VM overhead, and native ARM64 Playwright Chromium.

1. **Install prerequisites:**
   ```bash
   xcode-select --install                    # provides git
   brew install oven-sh/bun/bun              # or: curl -fsSL https://bun.sh/install | bash
   ```
2. **Clone & install dependencies:**
   ```bash
   git clone <repo-url> recipeNeo
   cd recipeNeo/app
   cp .env.example .env                      # optional: customize APP_PREFIX, PORT, etc.
   bun install
   ```
3. **Optional — install Playwright Chromium for E2E & WCAG tests:**
   ```bash
   bun x playwright install chromium
   ```
4. **Start the dev server:**
   ```bash
   bun run dev
   ```
   Open `http://localhost:5003` (auto-rebuilds `src/client/*.ts` and `src/styles/*.css` on save).

> [!NOTE]
> **Transferring Existing Local Dev Data from Fedora:**
> If you want to bring your local users, sessions, notifications, inventory/tasks database, and content over from a Fedora workstation, copy:
> - `app/.env`
> - `app/data/recipeserver.sqlite` (stop the server first so WAL flushes cleanly)
> - `content/` (the unified nested Git content repository: recipes, blog, policies, operating, maintenance, etc.)

> [!TIP]
> **macOS APFS Case-Insensitivity:**
> macOS APFS is case-insensitive by default (`Foo.md` == `foo.md`), whereas Linux filesystems are case-sensitive. Always keep category, folder, and file slugs strictly lowercase (`kebab-case`) to match Linux production hosts.

---

### Option B: Podman Dev Container on macOS

`Containerfile.dev` uses multi-arch `docker.io/oven/bun:1.4.5` (`linux/arm64` on Apple Silicon) and builds cleanly inside Podman on macOS:

```bash
brew install podman
podman machine init --cpus 4 --memory 4096
podman machine start

cd recipeNeo
podman build -f Containerfile.dev -t recipeneo:dev .
./start-dev.sh
```

`start-dev.sh` automatically detects `Darwin` and omits Linux-only flags (`:Z` SELinux relabeling and `--userns=keep-id`).

---

## Linux (Fedora / AlmaLinux / Debian / Ubuntu)

### Option A: Rootless Podman Dev Container

```bash
cd recipeNeo
podman build -f Containerfile.dev -t recipeneo:dev .
cp app/.env.example app/.env   # optional
./start-dev.sh                 # bash/zsh (or ./start-dev.fish for Fish shell)
```

On Linux, `start-dev.sh` automatically enables `-v "$PWD:/workspace:Z"` (SELinux label) and `--userns=keep-id`.

### Option B: Native Bun on Linux

```bash
curl -fsSL https://bun.sh/install | bash
cd recipeNeo/app
bun install
bun x playwright install chromium   # optional, for E2E tests
bun run dev
```

---

## Verification Checklist

Run the primary full verification suite from `recipeNeo/app` (client build → typecheck → JSDoc audit → unit → integration → Playwright E2E + strict `axe-core` WCAG 2.1 AA):

```bash
bun run test
```

Individual steps can also be run separately when iterating:

```bash
bun run build:client          # Compile client ESM + CSS bundle
bun run typecheck             # TypeScript check (bun check)
bun run rs_tools check-jsdoc  # Verify 100% JSDoc coverage on exported symbols
bun run test:unit             # Fast unit tests
bun run test:integration      # Full API & web route integration tests
bun run test:e2e              # Playwright E2E + strict axe-core WCAG 2.1 AA
```
