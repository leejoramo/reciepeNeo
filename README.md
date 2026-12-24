# recipeNeo

A standalone, mobile-first **RecipeMD CMS, Kitchen Inventory, and Staff Operations Hub** built on **Bun + TypeScript + ElysiaJS + PugJS + Blades CSS + `bun:sqlite`**.

## Quickstart (Podman Development)

```bash
# 1. Build the local development container
podman build -f Containerfile.dev -t recipeneo:dev .

# 1.1 Start or restart the container
./start-dev.sh

# 1.2 Check current version of `agy`
podman exec recipeneo-dev agy --version

# 1.3 Open a shell inside the container
podman exec -it recipeneo-dev /bin/bash

# 2. (Optional) Configure local environment (e.g. APP_PREFIX=/recipeNeo, AUTH_ENABLED=false)
cp app/.env.example app/.env

# 3. Start the container (exposes port 5003; auto-detects macOS vs. Linux)
./start-dev.sh   # or ./start-dev.fish
```

## Quickstart (Direct Bun CLI — Recommended on macOS Apple Silicon)

```bash
cd app
bun install
bun run build:client
bun run dev
```

## Useful Commands (`cd app`)

- `bun run dev` — Start dev server with auto-rebuild for client TS (`src/client/`) and CSS (`src/styles/`)
- `bun run build:client` — Compile client TypeScript (`src/client/*.ts`) to ESM chunks (`public/js/`) and bundle `src/styles/*.css` into `public/css/recipeserver.css`
- `bun run rs_tools help --all` — List all discovered CLI maintenance scripts
- `bun run rs_tools check-jsdoc` — Verify JSDoc coverage across all exported symbols in `src/`
- `bun run test` — Run full verification suite (client build, typecheck, JSDoc audit, unit, integration, Playwright E2E + `axe-core`)
- `bun run test:unit` — Run unit tests
- `bun run test:integration` — Run API & web route integration tests
- `bun run test:e2e` — Run Playwright E2E + `axe-core` WCAG AA accessibility tests
- `bun run typecheck` — TypeScript check via `bun check`
- `bun run fmt` / `bun run fmt:check` — Code formatting via `bun fmt`

## Documentation

- [Project Overview & Developer Onboarding](docs/project_overview.md) — Start here: architecture, directory map, core subsystems, engineering guardrails, and future roadmap.
- [Project Task List & Roadmap](TODO.md) — Completed phases, remaining production deployment tasks, and planned modules/enhancements.
- [Cross-Platform Development Setup (macOS & Linux)](docs/development_setup.md) — Native Bun (Apple Silicon M1+) and Podman setup (`./start-dev.sh`), transferring local data, and verification commands.
- [Components, Schema Widgets & Styles Guide](docs/components_and_schemas.md) — Reference for Pug components (`+stockAdjuster`, `+commentsSection`, `+userAvatar`, `+userPill`, etc.), `useScript()`, schema widgets, and `src/styles/`.
- [Permissions & Authorization Architecture](docs/permissions_architecture.md) — Plone-Lite scoped RBAC (`content:*`, `inventory:*`, `tasks:*`, `admin:*`, `system:*`, `CMS Manager`, dynamic `Owner`).
- [Expanded Content Types & Plone-Lite CMS Architecture](docs/expanded_content_types_architecture.md) — Unified `/content` Git repo, `_folder.json`, `ViewRegistry`, canonical Dublin Core field contract, and Barceloneta 3-zone UI.
- [Inventory System Framework](docs/inventory_system_framework.md) — Unified SQLite inventory model, Phases 1–2 + Locations & `#tags`, and remaining enhancements.
- [Tasks, Checklists & Par-Driven Production Guide](docs/tasks_and_checklists_guide.md) — Mobile-first `/tasks` checklists, multi-axis Dynamic Par Checks, prep queues, and RBAC ladder.
- [Phase C CMS Modules](docs/phase_c_cms_modules.md) — Status of shipped modules (Blog/Pages/Procedures, Comments, Inventory, Tasks) and planned Calendar module.
- [Production Deployment Plan](docs/phase_b_production_deployment.md) & [On-Prem 2-Node Deployment Runbook](docs/deployment/README.md) — Target host sizing, Podman Quadlets/systemd, Caddy DNS-01 HTTPS, Warm Standby failover, and encrypted off-site backups.
- **Interactive API Docs:** Available in-app at `/api/docs` (sources in `app/src/routes/api/docs/`).
