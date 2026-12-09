# recipeNeo — Project Overview & Developer Onboarding Guide

Welcome to **recipeNeo**! This guide gives new developers a fast, accurate map of the codebase, architecture, security & accessibility standards, everyday CLI workflows, and our roadmap for future phases.

---

## 1. What Is recipeNeo?

**recipeNeo** is a standalone, mobile-first **RecipeMD CMS, Collaborative Commenting Hub, and Kitchen Inventory System** built for speed, human readability, and zero-lock-in data portability.

It uses a **hybrid storage architecture**:
- **Content lives in Git-backed Markdown ("Named Page-Bundles"):** Each recipe lives in `recipes/<category>/<slug>/<slug>.md` alongside its co-located photos and optional `comments.md` file—fully portable, diffable, and versioned via Git.
- **Operational state lives in SQLite (`bun:sqlite`):** Users, Argon2id sessions, 160×160 JPEG avatars, Plone-Lite scoped RBAC grants, the Notification Hub, private Atom feed tokens, and the unified Inventory ledger live in SQLite for sub-millisecond indexed reads and atomic transactions.

---

## 2. High-Level Architecture

```mermaid
flowchart TB
    Browser["Browser / Mobile PWA\n(Blades CSS · Native ESM · Tiptap WYSIWYG)"]
    Elysia["ElysiaJS Server (app/src/server.ts)\nAuth/RBAC · CSRF Guard · Nonce CSP · Pug Engine"]
    Recipes["Git Content Repo (recipes/)\nNamed Page-Bundles (.md · photos · comments.md)"]
    SQLite["SQLite (bun:sqlite)\nMigrations 001–008: RBAC · Avatars · Notifications · Inventory"]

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
├── docs/                                  # Living architectural documentation
│   ├── project_overview.md                # <-- You are here
│   ├── components_and_schemas.md          # Pug mixins, schema widgets, CSS pipeline
│   ├── permissions_architecture.md        # Plone-Lite scoped RBAC model
│   ├── inventory_system_framework.md      # Unified Inventory architecture & Phases 1–4
│   ├── phase_b_production_deployment.md   # Production deployment & Nginx guide
│   └── phase_c_cms_modules.md             # CMS module roadmap & status
├── recipes/                               # Nested Git content repo (Named Page-Bundles)
└── app/
    ├── src/
    │   ├── server.ts                      # Elysia app factory (`createApp()`) & entrypoint
    │   ├── config.ts                      # Env config + `buildAppUrl()` prefix helper
    │   ├── database/migrations/           # Numbered SQLite migrations (001–008)
    │   ├── auth/                          # RBAC service, Argon2id sessions, JPEG avatars
    │   ├── guards/                        # `auth.ts` (scoped RBAC) & `csrf.ts`
    │   ├── middleware/                    # Nonce CSP, security headers, error handler
    │   ├── rendering/                     # `pugEngine.ts` (`renderPug`, `useScript`, MT helpers)
    │   ├── schemaEngine/                  # Declarative `schema.json` + `workflow.md` engine
    │   ├── content/                       # Generic Markdown/Git store, images, frontmatter
    │   ├── modules/
    │   │   ├── recipes/                   # RecipeMD parser, scaler, prep_time, Git storage
    │   │   ├── comments/                  # `comments.md` parser, atomic store, service
    │   │   ├── notifications/             # Notification Hub, @mention acks, Atom 1.0 feeds
    │   │   └── inventory/                 # Units engine, 4-bucket extractor, service, highlights
    │   ├── routes/
    │   │   ├── web/                       # SSR HTML pages (`/recipes`, `/inventory`, `/notifications`, `/admin/*`, `/profile`)
    │   │   └── api/                       # JSON REST APIs + Markdown `/api/docs` sources
    │   ├── templates/components/          # Shared Pug mixins (`+stockAdjuster`, `+commentCard`, `+userAvatar`, etc.)
    │   ├── views/                         # Top-level Pug page templates
    │   ├── client/                        # Browser TypeScript entrypoints (`comments.ts`, `inventory.ts`, `stock-adjuster.ts`, etc.)
    │   ├── styles/                        # Modular CSS (`themes`, `layout`, `components`, `editors`, `print`)
    │   └── scripts/                       # `rs_tools` CLI front-end & maintenance scripts
    └── tests/
        ├── unit/                          # Pure logic & SQLite unit tests
        ├── integration/                   # Full Elysia `app.handle()` route & RBAC tests
        └── e2e/                           # Playwright E2E + strict `axe-core` WCAG 2.1 AA
```

---

## 4. Core Subsystems

### A. Recipes & Named Page-Bundles (`src/modules/recipes/`)
- **RecipeMD Format:** YAML frontmatter (`status`, `author`, `tags`, `servings`, `scale`, `prep_time`) + `# Title` + `## Description`, `## Ingredients`, `## Instructions`, `## Images`.
- **DualItalic Scaling:** `*200g*` wraps scalable quantities (rendered & scaled dynamically by `?scale=2`), while `_melted_` renders standard italic text—preserved cleanly by the Tiptap WYSIWYG editor (`src/client/tiptap-editor.ts`).
- **Workflow:** Declarative 3-state lifecycle (`Draft` → `Published` → `Archived`) governed by `workflow.md` and `schema.json`.

### B. Scoped RBAC & User Profiles (`src/auth/`, `src/guards/auth.ts`)
- **Plone-Lite Scoped Grants:** Users and Groups receive Role grants (`Reader`, `Writer`, `Editor`, `Publisher`, `Super User`) scoped to URL prefixes (e.g., `/`, `/recipes`), plus dynamic `Owner` rights on self-authored items.
- **Granular Powers:** `content:*`, `inventory:read|write|manage`, `admin:*`, `api:docs`.
- **Profiles & Avatars:** Users manage Full Names and 160×160 JPEG avatars at `/profile` (served via `/avatars/:id?v=N`); admins manage users, groups, and grants at `/admin/users`.
- See [permissions_architecture.md](permissions_architecture.md).

### C. Comments & Notification Hub (`src/modules/comments/`, `src/modules/notifications/`)
- **GitHub Discussions UX:** 2-level threading (top-level comments + flat 1-level replies) stored in co-located `comments.md` files with atomic `withRepoLock()` mutations.
- **Rich Engagement:** Inline `{avatar} username` `@mention` pills, 4-emoji single-choice reactions (`👍`, `❤️`, `🎉`, `👀`), `Author` badge, `⋯` overflow menu (`Copy link`, `Edit`, `Delete` with cascade), reply collapsing (>4 replies), and 7-day inline `Resolve`/`Reopen`.
- **Notification Hub & Atom Feeds:** `/notifications` tracks unread activity with hybrid watermarks + explicit `@mention` acknowledgments, per-item thread muting (`POST /api/notifications/mute`), header bell badge, and private revocable Atom 1.0 RSS feeds (`/feeds/notifications/:token.atom`).

### D. Unified Inventory System — Phase 1 Live (`src/modules/inventory/`)
- **SQLite Core (`006`–`008`):** `inventory_items` (`item_type`: `ingredient` | future `prepared` | `consumable` | `tool`), hierarchical `inventory_locations` (`room › unit › shelf › bin`), `inventory_aliases`, `inventory_unit_conversions`, immutable `inventory_transactions` ledger, `recipe_ingredient_links`, and `inventory_ignored_lines`.
- **4-Bucket Ingredient Extractor (`extractor.ts`):** Scans `Published` recipes, strips `(...)` parenthetical text consistently (including whole-line ignores like `- (Or you can use jam!)`), normalizes modifiers & singular/plural forms, splits `A or B` alternatives (default = first option), tags optional add-ons (default = NONE), and surfaces malformed lines / typos / unknown items in the **Unmatched Review Inbox** (1-click **Create**, **Link Alias**, **Fix in Recipe**, **Ignore via ()**, **Ignore Always** + **Restore**).
- **Reusable `+stockAdjuster` & Bulk Update Mode:** Segmented `[ + | − | = ] [ qty ] [ unit ▾ ] [ ✓ ]` widget supporting custom multi-line Pack Conversions (`bag, 50 lbs`, `case, 32`, `case, 6, 1 gal`), **Default Receive (+) Amount** with auto-learn on first receive + 1-tap `+...` pills, toggleable **Bulk Update Mode** (`/inventory?mode=bulk`) with live projected balances and atomic `POST /api/inventory/bulk-adjust` + Undo, and toggleable **Bulk Merge**.
- **Recipe Integration (< 1 ms per view):** Single indexed SQLite `JOIN` decorates known ingredients with subtle dotted underlines, an inline circle-slash icon for out-of-stock items, click-to-inspect/adjust popovers, and a 1-click scale-aware **"Made This"** deduction dialog with Undo.
- See [inventory_system_framework.md](inventory_system_framework.md).

---

## 5. Engineering Standards & Guardrails

Every contribution must follow these project-wide rules:
1. **Strict Nonce CSP (Zero Inline Handlers):** Never write `onclick`, `onsubmit`, or other inline `on*` attributes in `.pug` templates or dynamically created HTML. Use `data-action` event delegation in `app/src/client/*.ts` and call `bun run build:client`.
2. **CSRF Protection:** All browser state-changing requests (`POST`, `PUT`, `DELETE`) use `apiClient` (`src/client/apiClient.ts`) or `layout.pug`'s automatic `_csrf` injection.
3. **Mountain Time (`America/Denver`):** Never call raw `new Date().toLocaleString()` without a timezone—always use helpers from `src/utils/timeZone.ts`.
4. **JSDoc & Formatting:** All exported symbols under `app/src/` require JSDoc with `@param`/`@returns` tags (`bun run rs_tools check-jsdoc`). No optional semicolons; always use `{}` on blocks.
5. **Accessibility:** All pages and dialogs must pass strict `@axe-core/playwright` WCAG 2.1 AA (including `color-contrast` and `label-content-name-mismatch`) across themes.
6. **Online API Docs:** When adding or modifying `/api/*` routes, update the corresponding Markdown file in `app/src/routes/api/docs/` so `/api/docs` stays 100% synchronized.

---

## 6. Day-1 Developer Workflow (`cd app`)

```bash
bun install                    # Install dependencies
bun run dev                    # Hot-reloading dev server + auto-rebuilding client TS & CSS
bun run rs_tools help --all    # Discover all CLI maintenance scripts
bun run rs_tools check-jsdoc   # Audit JSDoc coverage across all src/ TypeScript files
bun run test                   # Full suite: client build -> typecheck -> unit -> integration -> Playwright E2E + WCAG AA
```

Interactive API documentation is always available in the running app at **`/api/docs`** (covers Recipes CRUD, RecipeMD Parser/Validator, Global Search Index, Comments & Reactions, Notifications & Atom Feeds, and Inventory & Production).

---

## 7. Future Directions & Roadmap

The codebase is intentionally structured so each upcoming phase plugs cleanly into existing abstractions:

### Near-Term: Inventory Expansion ([inventory_system_framework.md](inventory_system_framework.md))
- **Phase 2 — Produced Recipes (`item_type = 'prepared'`):** Track finished batches (e.g., 12 Crème Brûlée ramekins, 2 batches of Butterscotch Sauce) so logging a recipe run deducts ingredients *and* optionally increments prepared stock with batch dates / shelf-life notes.
- **Phase 3 — Non-Recipe Consumables (`item_type = 'consumable'`):** Track paper cups, parchment sheets, boxes, and labels with pack sizes and low-stock par alerts routed into the existing `/notifications` hub & Atom feed.
- **Phase 4 — Tools, Equipment & Location Management (`item_type = 'tool'`):** Build a dedicated UI for the existing hierarchical `inventory_locations` table (`room › unit › shelf › bin`), enabling location tracking, transfers, and check-out history across ingredients and kitchen tools.

### Medium-Term: Additional CMS Modules ([phase_c_cms_modules.md](phase_c_cms_modules.md))
- **Blog / Plain Content Pages (`src/modules/blog/`):** Reuse `MarkdownDocumentStore`, `ContentService`, `+commentsSection`, and the 3-state workflow for announcements, kitchen guides, and SOPs.
- **Task Lists (`src/modules/tasks/`):** Scoped prep lists & checklists with assignees, due dates, and Notification Hub integration.
- **Calendar (`src/modules/calendar/`):** Meal/production planning calendar linked to recipes with authenticated iCal (`.ics`) export.

### Ongoing UX & Operational Enhancements
- **Recipe Editor Ingredient Autocomplete:** Suggest canonical inventory ingredient names while typing in `## Ingredients` so new recipes stay standardized from Day 1.
- **Built-In Kitchen Density Presets:** Optional 1-click `cup ↔ g` starter table (~25 baking staples like flour, sugar, butter, milk, cocoa).
- **Production Operations:** Automated backups, systemd/Podman Quadlet deployment, and multi-user OIDC/SSO hooks (see [phase_b_production_deployment.md](phase_b_production_deployment.md)).
