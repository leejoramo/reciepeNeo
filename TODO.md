# recipeNeo — Project Task List & Roadmap

A living checklist of remaining migration parity items, security/auth work, UI polish, and future CMS modules for **recipeNeo**.

---

## 1. Repository & Dev Environment Hygiene
- [x] **Create initial Git commit in `recipeNeo/`**
  - Commit the scaffolded `app/`, `Containerfile.dev`, `start-dev.fish`, `nginx/recipeNeo.conf.example`, and `README.md` (`recipes/` remains its own nested Git repo and is already gitignored).
- [x] **Build and verify the standalone Podman dev container on the host**
  - Verified running inside `recipeneo:dev` (Bun 1.4.5, `git`, `America/Denver`, Playwright Chromium, port `5003`) and fixed empty-list `env_file_opt` handling in `start-dev.fish`.
- [x] **Optionally prune legacy test artifacts from `recipes/`**
  - Pruned legacy root test files (`test.md`, `recipe_rm_rf.md`, `junk/`, etc.) during the Named Page-Bundle migration.
- [x] **Consolidate legacy dual image folders in `recipes/`**
  - Standardized all recipes and images into `<category>/<slug>/<slug>.md` + co-located images via `rs_tools migrate-recipes-layout --apply` and removed all historic path fallbacks from `imageService.ts` and `storage.ts`.

---

## 2. Legacy RecipeServer Parity & Refinements
- [x] **Render `_category.md` titles and descriptions**
  - Loaded via `getCategoryMetadata()` in `storage.ts` and displayed on Home category links and `/recipes?category=...` intros.
- [x] **Bidirectional Portions ↔ Scale input sync on Recipe View**
  - Added synced `#target-portions-input` and `#custom-scale-input` in `view_recipe.pug` and `recipe-view.ts` (auto-updates without an Apply button).
- [x] **Review inline measurement scaling edge cases**
  - Updated `scalingRenderer.ts` so bare numbers followed by time/temperature units (e.g. `*2* minutes`) are not scaled, while inline measurements like `(+*4tbsp* if needed)` scale accurately.
- [x] **Decide on SVG image handling**
  - Decided to keep `.svg` permanently excluded from `allowedImageExtensions` for XSS safety (zero `.svg` files remain in `recipes/`; raster formats cover all photos).
- [x] **Attribute automated `recipes/` Git commits to authenticated users**
  - Added `resolveGitAuthor(user)` in `src/content/gitOperations.ts` (falling back to `GIT_USER_NAME` / `GIT_USER_EMAIL` from `.env` when `AUTH_ENABLED=false`).
- [x] **Flash notifications / toast feedback**
  - Added one-shot cookie-backed accessible `aria-live="polite"` flash banners (`src/utils/flash.ts`, `layout.pug`) for recipe create, save/transition, delete, and image upload/delete.
- [x] **Image reordering, captions, and featured cover selection**
  - Replaced the separate `manage_images.pug` page with the reusable schema-driven `image-gallery` Pug widget (`src/templates/fields/imageGallery.pug`) and `+imageGallery` display mixin (`src/templates/components/imageGallery.pug`), synced atomically with each document's `## Images` Markdown section (photo `#1` is automatically the cover image; includes `rs_tools sync-recipe-images`).
- [x] **Schema-driven Tiptap WYSIWYG Markdown editor**
  - Added multi-instance `widget: "tiptap"` (`src/client/tiptap-editor.ts`, `src/templates/fields/tiptapEditor.pug`) with `DualItalic` (`_italics_` vs `*scalable amounts*` via `Mod+Shift+M`), canonical toolbar ordering, and zero raw Markdown exposure.

---

## 3. Authentication & Plone-Lite Scoped RBAC System
> Full design specification: [`docs/permissions_architecture.md`](docs/permissions_architecture.md)

- [x] **Add `002_scoped_rbac_and_sessions.sql` migration (`bun:sqlite`)**
  - Added `role_grants (principal_type, principal_id, role_id, scope_path)`, `sessions`, generic powers (`content:*`, `admin:*`, `api:docs`), and the 5-role ladder (`Reader`, `Writer`, `Editor`, `Publisher`, `Super User`).
- [x] **Implement path-scoped `AuthProvider` & dynamic `Owner` resolution in `src/guards/auth.ts`**
  - Resolves effective roles and powers from direct + group `role_grants` (stripping `APP_PREFIX`), computes dynamic `Owner` from `author` frontmatter, and binds CSRF tokens to authenticated sessions.
- [x] **Build `/login`, `/logout`, and initial admin bootstrap CLI (`rs_tools create-user`)**
  - Implemented Argon2id (`Bun.password`) authentication, failed-login rate limiting, `/login?next=...` redirects when `AUTH_ENABLED=true`, and `rs_tools create-user`.
- [x] **Build Admin RBAC Management UI (`/admin/users`)**
  - Built `/admin/users` for `Super User` admins to create users, create groups, manage group memberships, and grant/revoke `scope_path` role grants.
- [x] **Add unit & integration tests with `AUTH_ENABLED=true`**
  - Verified `302`/`401` on unauthenticated page/API access, `scope_path` prefix inheritance (`/recipes` vs `/blog`), dynamic `Owner` on `Draft`s, and `/admin/users` access control.

---

## 4. UI / UX & Accessibility Polish
- [x] **Visual design pass on Blades CSS theme**
  - Tuned light & dark mode WCAG AA contrast (`--rs-accent`, `--pico-primary*` >5.5:1), added an accessible Light / Dark / System theme toggle persisted in `localStorage` (`rs_theme`) in desktop and mobile navigation, and eliminated `<dialog>` fade-in contrast lag.
- [x] **Expand `@axe-core/playwright` WCAG 2.1 AA test coverage**
  - Added automated WCAG 2.1 AA scans across Dark mode (Home, Recipe View, Editor) and open `<dialog>` states (mobile nav drawer, `Ctrl+K` command palette, photo lightbox) on desktop and mobile viewports.
- [x] **Print stylesheet polish**
  - Polished `@media print` in `public/css/recipeserver.css` with forced light mode, clean 2-column recipe layout, underlined scaled measurements, hidden interactive controls/dialogs, and `break-inside: avoid` on sections & photo cards.

---

## 5. Phase A — Security, OIDC & Core Architecture Hardening (Review #1)
> Full audit & confirmed decisions: [`project_review_1.md`](project_review_1.md)

- [x] **A1. Fail-Closed Auth, Global Default-Deny & HTTP Hygiene (`S1`, `S5`, `S8`, `S11`, `S13`)**
  - Default `AUTH_ENABLED=true` everywhere (local dev opts out via `.env`); refuse startup in `APP_ENV=production` if `AUTH_ENABLED !== true`.
  - Add global default-deny `onBeforeHandle` with explicit public allow-list (`/login`, `/login/local`, `/auth/oidc/*`, `/heartbeat`, `/static/*`) + route-enumeration integration test.
  - Drop `_csrf` query-string acceptance; bind authenticated CSRF strictly to session token; add `(IP, identifier)` login rate limiter with eviction; consistent `Secure` cookies in prod; block `\` in `sanitizeNextUrl()`; generic `500` errors in prod + escaped fallback HTML.
- [x] **A2. Sanitizer & Upload Hardening (`S9`, `S12`)**
  - Replace regex `sanitizeHtml()` in `src/content/markdown.ts` with a strict allowlist sanitizer built on **Bun's native `HTMLRewriter`**.
  - Disallow `.gif` uploads (remove `'gif'` from `allowedImageExtensions` alongside `.svg`) so 100% of uploads go through native `Bun.Image`.
- [x] **A3. Built-in OIDC + Break-Glass Admin + API Tokens + Audit Logs (`Q2/Q2b`, `S3`, `S4`, `S7`)**
  - Migration `003`: add `oidc_identities`, `users.allow_local_password`, `api_tokens` (hashed, user-bound, revocable), `audit_logs`, and drop legacy migration-001 tables/roles/permissions (`user_roles`, `group_roles`, `viewer`/`editor`/`admin`, `recipes:*`).
  - Implement Authorization Code + PKCE OIDC flow (compatible with Google/Apple directly or Clerk Hosted OIDC) with strict pre-provisioned allow-list (`is_active = 1`, zero auto-signup, zero auto-role).
  - Enhance `/admin/users` with deactivate/reactivate user, remove-from-group, passwordless OIDC employee provisioning, and API token management.
- [x] **A4. Shared `ContentService`, Lossless `MarkdownDocumentStore`, Concurrency & WidgetManifest (`S2`, `S6`, `S7`, `S10`, `D1`–`D5`, `W1`–`W3`)**
  - Resolve Plone-Lite `scope_path` against logical content scopes (`scopeFor(module, category, slug)`) using unified `content:*` powers; filter `Draft`/`Archived` across `/`, `/recipes`, `/search`, `/api/search/index`, REST API, and images; enforce `workflow.md` + per-field `readonlyIf` on both Web and REST mutations.
  - Switch authenticated image GETs to `Cache-Control: private` and remove legacy standalone image POST/delete routes.
  - Build lossless `MarkdownDocumentStore` (preserving unknown YAML frontmatter & `##` sections; restricting Tiptap section headings to `H3+`), per-repo async Git mutex, and optimistic concurrency (`baseRevision`).
  - Add startup Zod/graph/role validation for `workflow.md` and `schema.json` (`visibleIf`/`readonlyIf`/`requiredIf`), unify widgets into `WidgetManifest` with `FieldDataType` coercion, memoize `getConfig()`, move `mainApp` behind `import.meta.main`, and add Git-HEAD/mtime index cache invalidation.
- [x] **A5. CSS Semantic Tokens, Palette/Scheme Split & Unconditional WCAG AA (`C1`, `C2`, `C3`)**
  - Refactor `src/styles/themes.css` to a pure semantic token layer, split `data-palette` + `data-scheme` so both `Neo` (`Neo` / `Neo Dark`) and `Neo2` (`Neo2` / `Neo2 Dark`) support Dark mode, and enforce unconditional WCAG 2.1 AA `color-contrast` across all themes in E2E.

---

## 6. Phase B — Production Readiness & Deployment
> Full deployment specification: [`docs/phase_b_production_deployment.md`](docs/phase_b_production_deployment.md) · On-prem 2-node runbook & scripts: [`docs/deployment/README.md`](docs/deployment/README.md)

- [x] **B0. On-Prem 2-Node Runbook, Systemd/Quadlet, Caddy & Failover/Backup Scripts**
  - Shipped in `docs/deployment/`: `Caddyfile` (DNS-01 HTTPS), `recipeneo.service`, `recipeneo.container` (rootless Podman Quadlet), `env.production.example`, `litestream.yml`, `recipeneo-sync.timer`, `recipeneo-backup.timer`, `sync-standby.sh`, `backup-offsite.sh` (`restic` + Healthchecks.io), and `promote-standby.sh`.
- [ ] **B1. Production Container (`Containerfile.prod` & `start-prod.fish`)**
  - Multi-stage minimal Bun image (no Playwright/dev tools), non-root user, `TZ=America/Denver`, `/heartbeat` healthcheck, and fail-closed `APP_ENV=production` / `AUTH_ENABLED=true` / `SESSION_SECRET` / OIDC env injection.
- [ ] **B2. Optional Nginx Production Config (`nginx/recipeNeo.prod.conf`)**
  - On-prem Caddy config shipped in `docs/deployment/configs/Caddyfile`; Nginx production config (`nginx/recipeNeo.prod.conf`) still pending if deploying behind Nginx.
- [ ] **B3. Online SQLite & Git Backup CLI (`rs_tools backup-db`)**
  - Implement `VACUUM INTO` online SQLite backup CLI with Mountain Time filenames, `PRAGMA integrity_check`, rolling retention, and scheduled `content/` Git backup push (complements `docs/deployment/scripts/backup-offsite.sh`).
- [ ] **B4. Ansible Deployment Playbooks (`app/ansible/`)**
  - Provision host directories, rootless Podman Quadlet (`systemd`), reverse proxy TLS config, daily backup timers, and post-deploy smoke test (optional alongside `docs/deployment/scripts/`).

---

## 7. Phase C — CMS & Operations Hub Modules
> Full module specifications: [`docs/phase_c_cms_modules.md`](docs/phase_c_cms_modules.md)

- [x] **C1. Blog / Plain Content Pages & Procedures (`src/modules/{blog-entry,page,procedure}/`)**
  - Built on unified `/content` Git repository (`BundleStorage`, `SectionRegistry`, `TypeRegistry`, `ViewRegistry`, Dublin Core `guid`/`type`/`created`, co-located attachments, and unified Zod v4 validation) with `/admin/navigation`, `CMS Manager` role, and unified RBAC scopes.
- [x] **C2. Comments on Content & Multi-Type Notification Hub (`src/modules/comments/`, `src/modules/notifications/`)**
  - Co-located Git-committed `comments.md` per content bundle (`## YYYY-MM-DD HH:MM:SS · @author · id:c_<hex>`), inline-only Tiptap `comment` preset + `@mention` autocomplete, strict Bun native `HTMLRewriter` sanitization, `Archived` read-only lock, Publish-with-Confirmation tracking, and O(1) incremental `commentCount` cache updates.
  - Extensible SQLite migrations `004` + `010` + `013` (`notification_events`, `user_notification_receipts`, `user_notification_watermarks`, `user_muted_targets`, `user_feed_tokens`, `user_content_views`), `/notifications` hub (Needs Action / All tabs, inline acknowledgment with `✓ Seen by` receipts, confirmation tracking, per-item thread mute with `@mention` break-through), private per-user revocable Atom 1.0 RSS feeds (`/feeds/notifications/:token.atom`) with login-freshness checks, installable PWA (`manifest.webmanifest` + `sw.js`), and header Bell badge.
- [x] **C3. Unified Inventory System & Storage Locations (`src/modules/inventory/`)**
  - SQLite migrations `006`–`008` + `014`–`016` (`inventory_items`, `inventory_par_levels`, `inventory_transactions`, `inventory_locations`, `inventory_item_tags`), `/inventory` scope, Purchased/Prepared/Consumable/Tool item types, Recipe ↔ Prepared Inventory linkage & "Made This" production stock loop, Quick Update radio-button `+`/`−`/`=` adjuster, `#tags`, `Needs Setup` filter, and Visual Tree + Markdown Outline Storage Location Manager (`/inventory?tab=locations`) with physical walk-order sorting.
- [x] **C4. Mobile-First Tasks & Checklists Tool (`src/modules/tasks/`)**
  - SQLite migrations `014`–`015` (`checklist_templates`, `checklist_template_items`, `checklist_runs`, `work_items`, `work_reasons`), `/tasks` RBAC (`tasks:read|work|assign|manage`), Opening/Mid-Shift/Closing & multi-axis Dynamic Par Checklists (Item Types + Location tree + `#tags` + Recipe Categories), cross-checklist overlap badges, unified Par Levels with Sun–Sat overrides, 1-tap `+ Prep`/`+ Restock` work items, and mobile bottom bar.
- [ ] **C5. Calendar (`src/modules/calendar/`)**
  - SQLite migration `017_calendar.sql`, `/calendar` scope, Mountain Time monthly/agenda views, optional recipe meal-planning links, and authenticated `.ics` feed export.

---

## 8. Backlog — Deferred Enhancements & Expanded Test Coverage
- [ ] **Inventory Enhancements**
  - Separate Reorder Point & vendor ordering workflows, dedicated Consumables/Tools UX polish, Recipe editor ingredient autocomplete, and optional built-in kitchen density presets (`cup ↔ g` for common baking staples).
- [ ] **Tasks & Checklists Enhancements**
  - Shared kitchen tablet mode ("Who did this?" quick-pick), Maintenance & Training checklist presets/photo proof, interval ("every N days") schedules, and live sync/refresh for already-spawned Dynamic Par runs.
- [ ] **Expanded CMS Compliance Audit**
  - Extend `/validate-all` and `+complianceBanner` from Recipes to `blog-entry`, `page`, and `procedure`.
- [ ] **Expanded Playwright E2E + WCAG AA Coverage**
  - Add Playwright E2E & `axe-core` specs for **Inventory**, **Tasks & Checklists**, **Comments/Notifications**, and **Multi-Content CMS** (currently `tests/e2e/` covers Auth and Recipes while newer modules have unit & integration coverage).
