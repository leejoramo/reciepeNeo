# recipeNeo — Project Overview & Developer Onboarding Guide

Welcome to **recipeNeo**! This guide gives new developers a fast, accurate map of the codebase, architecture, security & accessibility standards, everyday CLI workflows, and our roadmap for future phases.

---

## 1. What Is recipeNeo?

**recipeNeo** is a standalone, mobile-first **RecipeMD CMS, Collaborative Commenting Hub, Kitchen Inventory System, and Staff Tasks & Checklists Tool** built for speed, human readability, and zero-lock-in data portability.

It uses a **hybrid storage architecture**:
- **Content lives in a unified Git-backed Markdown repo (`content/`, "Named Page-Bundles"):** Recipes (`content/recipes/<category>/<slug>/<slug>.md`), Blog entries (`content/blog/YYYY/MM/<slug>/<slug>.md`), Policies, Operating/Maintenance Procedures, and custom sections all live in `/content` alongside co-located photos, PDF/doc attachments, `_folder.json` configs, and optional `comments.md` files—with immutable UUIDv7 `guid`, `type`, `created`, and YAML frontmatter `description` (Dublin Core aligned).
- **Operational state lives in SQLite (`bun:sqlite`, Migrations `001–016`):** Users (`last_login_at`, 160×160 JPEG avatars), Argon2id sessions, OIDC identities & API tokens, Plone-Lite scoped RBAC grants (`content:*`, `inventory:*`, `tasks:*`, `admin:*`, `system:*`, `CMS Manager`), the Notification Hub (with permanent UUID event `guid`s and per-user content view tracking), private Atom feed tokens, persisted `WARN`/`ERROR` `app_logs` with automated retention & incremental vacuum, the unified Inventory & Storage Locations ledger (with unified Par levels and `#tags`), and the Tasks & Checklists engine live in SQLite for sub-millisecond indexed reads and atomic transactions.

---

## 2. High-Level Architecture

```mermaid
flowchart TB
    Browser["Browser / Mobile PWA\n(Blades CSS · Native ESM · Tiptap WYSIWYG)"]
    Elysia["ElysiaJS Server (app/src/server.ts)\nAuth/RBAC · CSRF Guard · Nonce CSP · Pug Engine"]
    Recipes["Unified Git Content Repo (content/)\nNamed Page-Bundles (.md · photos · attachments · comments.md)"]
    SQLite["SQLite (bun:sqlite)\nMigrations 001–016: RBAC · Notifications · Inventory · Tasks · Logs"]

    Browser -- "SSR HTML + JSON APIs (ApiClient + x-csrf-token)" --> Elysia
    Elysia -- "withRepoLock() + Git commits" --> Recipes
    Elysia -- "In-process indexed queries & atomic tx" --> SQLite
```

### Tech Stack at a Glance
| Layer | Technology | Notes |
| :--- | :--- | :--- |
| **Runtime** | Bun 1.4.5+ | Native `bun:sqlite`, `Bun.Image`, `Bun.markdown`, `Bun.password`, `bun check`, `bun fmt` |
| **Language** | TypeScript (strict ESM) | No optional semicolons; mandatory `{}` on blocks; JSDoc enforced via `rs_tools check-jsdoc` |
| **Server** | ElysiaJS | Optional `APP_PREFIX` (e.g. `/recipeNeo` behind Nginx in dev, `""` in prod) |
| **Templates** | PugJS | Reusable mixins in `app/src/templates/components/` with auto-registered `useScript()` |
| **CSS** | Blades CSS + `src/styles/*.css` | Concatenated into `public/css/recipeserver.css`; 7 themes (`Neo`, `Neo Dark`, `Neo2`, `Neo2 Dark`, `System`, `Light`, `Dark`) |
| **Frontend JS** | Native ESM (`bun build --splitting`) | Modular TypeScript in `app/src/client/`; zero inline `on*` handlers (strict nonce CSP) |
| **Testing** | `bun:test` + Playwright + `axe-core` | Unit, Integration, and E2E + unconditional WCAG 2.1 AA accessibility checks |

---

## 3. Repository & Directory Map

```text
recipeNeo/
├── README.md                              # Quickstart & CLI cheat sheet
├── TODO.md                                # Living roadmap & remaining tasks
├── docs/                                  # Living architectural documentation
│   ├── project_overview.md                # <-- You are here
│   ├── components_and_schemas.md          # Pug mixins, schema widgets, CSS pipeline
│   ├── permissions_architecture.md        # Plone-Lite scoped RBAC model
│   ├── expanded_content_types_architecture.md # Unified /content CMS & Barceloneta UI
│   ├── inventory_system_framework.md      # Unified Inventory architecture & roadmap
│   ├── tasks_and_checklists_guide.md      # Mobile-first /tasks checklists & Par checks
│   ├── phase_b_production_deployment.md   # Production deployment specification
│   ├── phase_c_cms_modules.md             # CMS module roadmap & status
│   └── deployment/                        # On-prem 2-node runbook, Caddy/systemd/Quadlet configs & scripts
├── content/                               # Unified nested Git content repo (recipes, blog, policies, operating, maintenance, leadership)
└── app/
    ├── schemas/                           # Generated JSON Schema (`content-definition.schema.json`) for module IntelliSense
    ├── src/
    │   ├── server.ts                      # Elysia app factory (`createApp()`), dynamic `/manifest.webmanifest`, telemetry & timers
    │   ├── config.ts                      # Env config (`CONTENT_DIR`, `FEED_MAX_INACTIVE_DAYS`), idempotent `buildAppUrl()`
    │   ├── database/migrations/           # Numbered SQLite migrations (001–016)
    │   ├── auth/                          # RBAC service, Argon2id sessions, OIDC, JPEG avatars, security audit log
    │   ├── guards/                        # `auth.ts` (scoped RBAC), `csrf.ts`, `dosGuards.ts` (rate limits & concurrency caps)
    │   ├── middleware/                    # Nonce CSP, security headers, error handler
    │   ├── rendering/                     # `pugEngine.ts` (`renderPug`, `useScript`, `currentPath`, MT helpers)
    │   ├── schemaEngine/                  # Declarative `schema.json` + `workflow.md` engine
    │   ├── content/                       # Generic BundleStorage, SectionRegistry, auto-discovering TypeRegistry, ViewRegistry, Attachments
    │   ├── services/                      # `logStore.ts` (capped SQLite WARN/ERROR logs) & `healthMonitor.ts` (disk/PSI/traffic/alerts)
    │   ├── utils/                         # Mountain Time (`timeZone.ts`), kitchen business days (`businessDay.ts`), flash, path safety
    │   ├── modules/
    │   │   ├── recipes/                   # RecipeMD parser, scaler, prep_time, Git storage
    │   │   ├── blog-entry/                # Date-based journal content type (`schema.json` + `workflow.md`)
    │   │   ├── page/                      # Policy / handbook page content type
    │   │   ├── procedure/                 # SOP & maintenance procedure content type
    │   │   ├── comments/                  # `comments.md` parser, Confirmations registry, atomic store, service
    │   │   ├── notifications/             # Notification Hub, @mention acks, Atom 1.0 feeds with login freshness & UUIDs
    │   │   ├── inventory/                 # Units engine, 4-bucket extractor, unified Par levels, `#tags`, Location Manager, production loop
    │   │   └── tasks/                     # Mobile-first checklists, multi-axis Dynamic Par checks, prep queue, work reasons
    │   ├── routes/
    │   │   ├── web/                       # SSR HTML pages (`/recipes`, `/:section/*`, `/inventory`, `/tasks`, `/notifications`, `/confirmations`, `/admin/*`, `/profile`)
    │   │   └── api/                       # JSON REST APIs + Markdown `/api/docs` sources
    │   ├── templates/components/          # Shared Pug mixins (`+editorialBar`, `+breadcrumbs`, `+entryHeader`, `+userPill`, `+stockAdjuster`, `+commentCard`, etc.)
    │   ├── views/                         # Top-level Pug page templates (including `tasks/` and `admin_navigation.pug`)
    │   ├── client/                        # Browser TypeScript entrypoints (`core.ts`, `client-validation.ts`, `comments.ts`, `inventory.ts`, `tasks.ts`, etc.)
    │   ├── styles/                        # Modular CSS (`themes`, `layout`, `components`, `editors`, `print`, `tasks`)
    │   └── scripts/                       # `rs_tools` CLI front-end & maintenance scripts (`backfill-metadata`, `check-jsdoc`, etc.)
    └── tests/
        ├── unit/                          # Pure logic & SQLite unit tests
        ├── integration/                   # Full Elysia `app.handle()` route & RBAC tests
        └── e2e/                           # Playwright E2E + strict `axe-core` WCAG 2.1 AA
```

---

## 4. Core Subsystems

### A. Plone-Lite Multi-Content CMS & Recipes (`src/content/`, `src/modules/{recipes,blog-entry,page,procedure}/`)
- **Single Source of Truth (`schema.json`):** Every content type under `src/modules/<type>/schema.json` declares its own metadata (`contentTypeId`, `label`, `pluralLabel`, `defaultView`, `allowedViews`, `editorTemplate`), fields, and workflow conditions, auto-discovered by `typeRegistry.ts` and validated by `app/schemas/content-definition.schema.json`.
- **Dublin Core Frontmatter Standard:** All content files persist immutable UUIDv7 `guid` (`dc:identifier`), explicit `type` (`dc:type`), `created` (`dc:created`), YAML frontmatter `description` (`dc:description`), `author`, `tags`, `status`, and optional `source` (`dc:source`).
- **DualItalic Scaling & Editor Compliance Banner:** Recipes preserve `*200g*` scalable quantities (keeping decimals as decimals and fractions as fractions) vs `_melted_` italics, and show an editor-only `+complianceBanner` when validation issues exist.
- **Navigation & iOS PWA:** Two-row desktop header (utility links upper-right with circular Profile avatar dropdown; content section tabs + Search box below), sticky opaque mobile bottom bar (`Menu | Notifications | Search`) with bottom-anchored Menu & Search sheets + 2-tap mobile logout confirmation, and iOS "Add to Home Screen" standalone icons + dynamic `/manifest.webmanifest`.

### B. Scoped RBAC & User Profiles (`src/auth/`, `src/guards/auth.ts`)
- **Plone-Lite Scoped Grants:** Users and Groups receive Role grants (`Reader`, `Writer`, `Editor`, `Publisher`, `CMS Manager`, `Super User`) scoped to URL prefixes (e.g., `/`, `/recipes`, `/inventory`, `/tasks`), plus dynamic `Owner` rights on self-authored items.
- **Granular Powers:** `content:*` (including `content:manage`), `inventory:read|write|manage`, `tasks:read|work|assign|manage`, `admin:*`, `api:docs`, and root-only `system:health|logs|tokens`.
- **Profiles, Navigation & Avatars:** Users manage Full Names and 160×160 JPEG avatars at `/profile` (served via `/avatars/:id?v=N`); admins manage users, groups, and grants at `/admin/users` and configure sections, navigation order, and area permissions at `/admin/navigation`.
- See [permissions_architecture.md](permissions_architecture.md).

### C. Comments & Notification Hub (`src/modules/comments/`, `src/modules/notifications/`)
- **GitHub Discussions UX:** 2-level threading (top-level comments + flat 1-level replies) stored in co-located `comments.md` files with atomic `withRepoLock()` mutations, plus **Publish with Confirmation** read-acknowledgment tracking (`/confirmations`).
- **Rich Engagement:** Inline `{avatar} username` `@mention` pills with `✓ Seen by` receipts, 4-emoji single-choice reactions (`👍`, `❤️`, `🎉`, `👀`), `Author` badge, `⋯` overflow menu (`Copy link`, `Edit`, `Delete` with cascade), reply collapsing (>4 replies), and 7-day inline `Resolve`/`Reopen`.
- **Notification Hub & Atom Feeds:** `/notifications` tracks unread activity with hybrid watermarks + explicit `@mention` acknowledgments, per-user content view tracking (`user_content_views`), per-item thread muting (`POST /api/notifications/mute`), header bell badge, and private revocable Atom 1.0 RSS feeds (`/feeds/notifications/:token.atom`).

### D. Unified Inventory System & Storage Locations (`src/modules/inventory/`)
- **SQLite Core (`006`–`008`, `014`–`016`):** `inventory_items` (`ingredient`, `prepared`, `consumable`, `tool`), unified `inventory_par_levels` (default + Sun–Sat day-of-week overrides), `inventory_item_tags` (`#tags`), ordered hierarchical `inventory_locations` (`room › unit › shelf › bin` with `sort_order`), `inventory_aliases`, `inventory_unit_conversions`, immutable `inventory_transactions` ledger (including `produce` and `spot_count`), `recipe_ingredient_links`, and `inventory_ignored_lines`.
- **4-Bucket Ingredient Extractor (`extractor.ts`):** Scans `Published` recipes, strips `(...)` parenthetical text consistently, normalizes modifiers & singular/plural forms, splits `A or B` alternatives (default = first option), tags optional add-ons (default = NONE), and surfaces malformed lines / typos / unknown items in the **Unmatched Review Inbox** (1-click **Create**, **Link Alias**, **Fix in Recipe**, **Ignore via ()**, **Ignore Always** + **Restore**).
- **Reusable `+stockAdjuster`, Item Settings & Location Manager:** Quick Update radio-button `[ + | − | = ] [ qty ] [ unit ▾ ] [ ✓ ]` widget, mode-specific Item Settings (Purchased vs. Prepared vs. Tool) with `Needs Setup` filter, custom multi-line Pack Conversions, **Default Receive (+) Amount** with auto-learn, Bulk Update Mode (`/inventory?mode=bulk`), Bulk Merge, and Visual Tree + Markdown Outline Storage Location Manager (`/inventory?tab=locations`) with physical walk-order sorting.
- **Recipe ↔ Prepared Production Loop (< 1 ms per view):** Single indexed SQLite `JOIN` decorates known ingredients with subtle dotted underlines, an inline circle-slash icon for out-of-stock items, click-to-inspect/adjust popovers, and a 1-click scale-aware **"Made This"** dialog that deducts ingredients and optionally increments linked `prepared` item stock (`tx_type = 'produce'`).
- See [inventory_system_framework.md](inventory_system_framework.md).

### E. Mobile-First Tasks & Checklists (`src/modules/tasks/`)
- **SQLite Core (`014`–`015`):** `checklist_templates`, `checklist_template_items`, `checklist_runs`, unified `work_items` (`step`, `par_check`, `task`, `prep`), and editable `work_reasons`.
- **Operational Workflows:** Opening/Mid-Shift/Closing checklists, multi-axis **Dynamic Par Checks** (filtered by Item Types + Location tree + `#tags` + Recipe Categories, sorted in physical walk order with room dividers and live cross-checklist `✓ Checked Xm ago` overlap badges), 1-tap `Good` / `+ Prep` / `+ Restock` actions using recipe `defaultScales`, calm carryover (`Keep / Drop`), business-day rollover (`America/Denver`, default 4am), History audit view (`/tasks/history`), Homepage "My Tasks" strip, and mobile bottom bar.
- See [tasks_and_checklists_guide.md](tasks_and_checklists_guide.md).

### F. Operations, Telemetry & DoS Protection (`src/services/`, `src/guards/dosGuards.ts`)
- **Persisted Error Logs & DB Size Management (`/admin/logs`):** `logger.ts` forwards `WARN`/`ERROR` events into SQLite `app_logs` with automated 30-day / 10,000-row pruning (180-day / 25,000-row for `security_audit_log`), `PRAGMA auto_vacuum = INCREMENTAL`, and 6-hour `PRAGMA incremental_vacuum` runs.
- **Self-Monitoring Health Dashboard (`/admin/health`):** Tracks disk/inode headroom (`statfsSync`), CPU load, host/process RAM, Linux PSI, SQLite size, and 15m/60m in-memory HTTP traffic/bandwidth ring buffers, emitting 6-hour throttled `system_alert` notifications to `Super User` accounts on low disk (<15%) or sustained memory pressure.
- **DoS Guards:** Trusted-proxy IP resolution, sliding-window per-IP rate limiting on `/feeds/notifications/*` and `/export-all`, and in-flight concurrency capping on `/export-all`.

---

## 5. Engineering Standards & Guardrails

Every contribution must follow these project-wide rules:
1. **Strict Nonce CSP (Zero Inline Handlers):** Never write `onclick`, `onsubmit`, or other inline `on*` attributes in `.pug` templates or dynamically created HTML. Use `data-action` event delegation in `app/src/client/*.ts` and call `bun run build:client`.
2. **Unified Server + Client Zod Validation (Mandatory):** All content-type editors and schema-driven forms MUST wire `getSchemaWidgetScripts(schema, context)` + `<script id="form-schema-data" type="application/json">` + `data-schema-form="true"` so both browser and server execute the exact same jitless Zod v4 schema (`src/shared/schema-builder.ts`) with zero duplicated validation code.
3. **CSRF Protection:** All browser state-changing requests (`POST`, `PUT`, `DELETE`) use `apiClient` (`src/client/apiClient.ts`) or `layout.pug`'s automatic `_csrf` injection.
4. **Mountain Time (`America/Denver`):** Never call raw `new Date().toLocaleString()` without a timezone—always use helpers from `src/utils/timeZone.ts`.
5. **JSDoc & Formatting:** All exported symbols under `app/src/` require JSDoc with `@param`/`@returns` tags (`bun run rs_tools check-jsdoc`). No optional semicolons; always use `{}` on blocks.
6. **Accessibility:** All pages and dialogs must pass strict `@axe-core/playwright` WCAG 2.1 AA (including `color-contrast` and `label-content-name-mismatch`) across themes.
7. **Online API Docs:** When adding or modifying `/api/*` routes, update the corresponding Markdown file in `app/src/routes/api/docs/` so `/api/docs` stays 100% synchronized.

---

## 6. Day-1 Developer Workflow (`cd app`)

```bash
bun install                    # Install dependencies
bun run dev                    # Hot-reloading dev server + auto-rebuilding client TS & CSS
bun run rs_tools help --all    # Discover all CLI maintenance scripts
bun run rs_tools check-jsdoc   # Audit JSDoc coverage across all src/ TypeScript files
bun run test                   # Full suite: client build -> typecheck -> JSDoc audit -> unit -> integration -> Playwright E2E + WCAG AA
```

Interactive API documentation is always available in the running app at **`/api/docs`** (covers Recipes CRUD, RecipeMD Parser/Validator, Global Search Index, Comments & Reactions, Notifications & Atom Feeds, Inventory & Production, and Tasks & Checklists).

---

## 7. Future Directions & Roadmap

The codebase is intentionally structured so each upcoming phase plugs cleanly into existing abstractions (see [TODO.md](../TODO.md) for the live checklist):

### Production Operations ([phase_b_production_deployment.md](phase_b_production_deployment.md) · [deployment/README.md](deployment/README.md))
- **On-Prem 2-Node Stack (Drafted):** Caddy DNS-01 HTTPS, `systemd` / rootless Podman Quadlets, Litestream WAL replication, 5-minute Warm Standby sync, encrypted `restic` off-site backups, and 60-second failover scripts are ready in `docs/deployment/`.
- **Remaining Tooling:** Multi-stage `Containerfile.prod`, online `rs_tools backup-db` CLI (`VACUUM INTO` + integrity check), and optional Nginx prod config / Ansible playbooks.

### Remaining CMS Module ([phase_c_cms_modules.md](phase_c_cms_modules.md))
- **Calendar (`src/modules/calendar/`):** SQLite migration `017_calendar.sql`, `/calendar` scope, Mountain Time monthly/agenda views, optional recipe meal/production links, and authenticated iCal (`.ics`) export.

### Ongoing UX, Module Polish & Test Coverage
- **Inventory Enhancements:** Separate Reorder Point & vendor ordering workflows, dedicated Consumables/Tools UX polish, Recipe Editor ingredient autocomplete, and optional built-in kitchen density presets (`cup ↔ g`).
- **Tasks & Checklists Enhancements:** Shared kitchen tablet mode ("Who did this?" quick-pick), Maintenance & Training presets/photo proof, interval ("every N days") schedules, and live sync/refresh for active Dynamic Par runs.
- **Expanded Compliance Audit:** Extend `/validate-all` and `+complianceBanner` from Recipes to `blog-entry`, `page`, and `procedure`.
- **Expanded E2E + WCAG AA Coverage:** Add Playwright E2E + `axe-core` specs for Inventory, Tasks, Comments/Notifications, and Multi-Content CMS alongside existing Auth and Recipes specs.
