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

## 5. Future CMS & Personal Hub Modules
- [ ] **Blog / Plain Content Pages (`src/modules/blog/`)**
  - Clean-slate implementation reusing `src/content/` (`frontmatter.ts`, `markdown.ts`, `imageService.ts`, `gitOperations.ts`) with optional draft/published status and date-based sorting.
- [ ] **Comments on Content (`src/modules/comments/`)**
  - Relational `comments` table in `bun:sqlite` linked to content type + slug + authenticated `user_id`, with lightweight HTMX or `ApiClient` partial updates.
- [ ] **Simple Inventory System (`src/modules/inventory/`)**
  - SQLite-backed pantry/household inventory with categories, quantities, low-stock thresholds, and quick +/- controls (ideal candidate for HTMX partial swaps).
- [ ] **Task Lists (`src/modules/tasks/`)**
  - SQLite-backed personal/shared checklists with due dates, assignments, and instant completion toggles.
- [ ] **Calendar (`src/modules/calendar/`)**
  - SQLite-backed events & meal-planning calendar with Mountain Time (`America/Denver`) rendering and optional iCal (`.ics`) feed export.

---

## 6. Production Readiness & Deployment (Deferred Until Servers Exist)
- [ ] **Create `Containerfile.prod` and `start-prod.fish`**
  - Minimal production Bun image (no Playwright browsers or dev tools), non-root user, healthcheck on `/heartbeat`, and SOPS/secret injection for `SESSION_SECRET`.
- [ ] **Create Ansible deployment playbooks (`app/ansible/`)**
  - Provision target host(s), systemd Podman service unit, Nginx TLS reverse proxy (with `APP_PREFIX=""` at root `/`), and automated SQLite + `recipes/` Git backups.
- [ ] **SQLite backup & performance review**
  - Add an `rs_tools backup-db` command (using SQLite online backup) and revisit indexing/caching if the recipe or CMS collection grows large.
