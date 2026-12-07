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
  - Add startup Zod/graph/role validation for `workflow.md`, unify widgets into `WidgetManifest` with `FieldDataType` coercion, memoize `getConfig()`, move `mainApp` behind `import.meta.main`, and add Git-HEAD/mtime index cache invalidation.
- [ ] **A5. CSS Semantic Tokens, Palette/Scheme Split & Unconditional WCAG AA (`C1`, `C2`, `C3`)**
  - Refactor `src/styles/themes.css` to a pure semantic token layer, split `data-palette` + `data-scheme` so Neo/Neo2 support Dark mode, and enforce WCAG 2.1 AA `color-contrast` on the default theme in E2E.

---

## 6. Phase B — Production Readiness & Deployment
- [ ] **Create `Containerfile.prod` and `start-prod.fish`**
  - Minimal production Bun image (no Playwright browsers or dev tools), non-root user, healthcheck on `/heartbeat`, and SOPS/secret injection for `SESSION_SECRET` and OIDC credentials.
- [ ] **Create Ansible deployment playbooks (`app/ansible/`)**
  - Provision target host(s), systemd Podman service unit, Nginx TLS reverse proxy (with `APP_PREFIX=""` at root `/` and `/login` rate-limiting), and automated SQLite + `recipes/` Git backups.
- [ ] **SQLite backup & performance review**
  - Add an `rs_tools backup-db` command (using SQLite online backup) and revisit indexing/caching if the recipe or CMS collection grows large.

---

## 7. Phase C — Future CMS & Personal Hub Modules
- [ ] **Blog / Plain Content Pages (`src/modules/blog/`)**
  - Built on the shared `MarkdownDocumentStore` + `ContentService` (`schema.json` + `workflow.md`) with date-based sorting.
- [ ] **Comments on Content (`src/modules/comments/`)**
  - Relational `comments` table in `bun:sqlite` linked to content type + slug + authenticated `user_id`, powered by native ESM + `ApiClient`.
- [ ] **Simple Inventory System (`src/modules/inventory/`)**
  - SQLite-backed pantry/household inventory with categories, quantities, low-stock thresholds, and quick +/- controls via native ESM + `ApiClient`.
- [ ] **Task Lists (`src/modules/tasks/`)**
  - SQLite-backed personal/shared checklists with due dates, assignments, and instant completion toggles via native ESM + `ApiClient`.
- [ ] **Calendar (`src/modules/calendar/`)**
  - SQLite-backed events & meal-planning calendar with Mountain Time (`America/Denver`) rendering and optional iCal (`.ics`) feed export.
