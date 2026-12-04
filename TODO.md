# recipeNeo — Project Task List & Roadmap

A living checklist of remaining migration parity items, security/auth work, UI polish, and future CMS modules for **recipeNeo**.

---

## 1. Repository & Dev Environment Hygiene
- [x] **Create initial Git commit in `recipeNeo/`**
  - Commit the scaffolded `app/`, `Containerfile.dev`, `start-dev.fish`, `nginx/recipeNeo.conf.example`, and `README.md` (`recipes/` remains its own nested Git repo and is already gitignored).
- [ ] **Build and verify the standalone Podman dev container on the host**
  - Run `podman build -f Containerfile.dev -t recipeneo:dev .` and `./start-dev.fish` to confirm Playwright Chromium, `git`, and port `5003` work cleanly inside `recipeneo-dev`.
- [x] **Optionally prune legacy test artifacts from `recipes/`**
  - Pruned legacy root test files (`test.md`, `recipe_rm_rf.md`, `junk/`, etc.) during the Named Page-Bundle migration.
- [x] **Consolidate legacy dual image folders in `recipes/`**
  - Standardized all recipes and images into `<category>/<slug>/<slug>.md` + co-located images via `rs_tools migrate-recipes-layout --apply` and removed all historic path fallbacks from `imageService.ts` and `storage.ts`.

---

## 2. Legacy RecipeServer Parity & Refinements
- [ ] **Render `_category.md` titles and descriptions**
  - All 8 recipe categories (`breakfast`, `brunch`, `dessert`, `dressing`, `main-dish`, `salad`, `side-dish`, `starter`) have a `_category.md` file with a heading and intro paragraph. Load and display these on the home page category cards and when filtering `/recipes?category=...`.
- [ ] **Bidirectional Portions ↔ Scale input sync on Recipe View**
  - Port the live servings/portions calculator from the legacy `scaling_controls.jinja` so changing "Target Portions" automatically computes the matching `scale` multiplier (and vice versa) before submitting.
- [ ] **Review inline measurement scaling edge cases**
  - Verify scaling behavior across all real recipes in `recipes/` (e.g. parenthetical inline measurements like `(+*4tbsp* if needed)` and `*2* minutes` in `blueberry-pancakes.md` so non-ingredient times aren't unexpectedly scaled).
- [ ] **Decide on SVG image handling**
  - `breakfast/blueberry-pancakes.DATA/images/blueberry-pancakes.svg` exists as a legacy vector graphic. Currently `.svg` is excluded from `allowedImageExtensions` for XSS safety; decide whether to keep it excluded or serve sanitized SVGs.
- [ ] **Flash notifications / toast feedback**
  - Add session/cookie-backed or query-backed accessible `aria-live="polite"` flash banners after recipe create, edit, move, delete, and image upload/delete actions.
- [ ] **Image reordering / featured image selection**
  - Legacy featured image selection relies on alphabetical filename prefixes (`001-*.jpg`). Add a simple "Set as Featured" or reorder control in `manage_images.pug`.

---

## 3. Authentication & Plone-Lite Scoped RBAC System
> Full design specification: [`docs/permissions_architecture.md`](docs/permissions_architecture.md)

- [ ] **Add `002_scoped_rbac_and_sessions.sql` migration (`bun:sqlite`)**
  - Add `role_grants (principal_type, principal_id, role_id, scope_path)` for Plone-style URL prefix inheritance (`'/'`, `'/recipes'`, `'/blog'`), seed the 5-role ladder (`Reader`, `Writer`, `Editor`, `Publisher`, `Super User`) mapped to generic powers (`content:*`, `admin:*`, `api:docs`), and add `sessions` for HTTP-only session tokens.
- [ ] **Implement path-scoped `AuthProvider` & dynamic `Owner` resolution in `src/guards/auth.ts`**
  - Resolve effective roles and powers for the current URL path (stripping `APP_PREFIX`) from direct user grants + group grants + dynamic `Owner` (`author` frontmatter / `created_by`), and bind CSRF token derivation to the authenticated session token.
- [ ] **Build `/login`, `/logout`, and initial admin bootstrap CLI (`rs_tools create-user`)**
  - Use `Bun.password.hash()` / `Bun.password.verify()` (Argon2id), rate-limit failed logins, and redirect unauthenticated browser requests on all pages to `/login` once `AUTH_ENABLED=true`.
- [ ] **Build Admin RBAC Management UI (`/admin/users`, `/admin/groups`, `/admin/roles`, `/admin/grants`)**
  - Allow `Super User` admins to manage users, groups, roles, and `scope_path` route grants.
- [ ] **Add E2E & integration tests with `AUTH_ENABLED=true`**
  - Verify `401`/`302` on unauthenticated page/API access, `scope_path` prefix inheritance (e.g. `Editor` on `/recipes` cannot edit `/blog`), dynamic `Owner` on `Draft`s, and full login/logout flow.

---

## 4. UI / UX & Accessibility Polish
- [ ] **Visual design pass on Blades CSS theme**
  - Refine typography, spacing, recipe card proportions, and mobile header ergonomics; add an explicit accessible Light / Dark / System theme toggle persisted in `localStorage`.
- [ ] **Expand `@axe-core/playwright` WCAG 2.1 AA test coverage**
  - Add automated accessibility scans for `/recipes/new`, `/recipes/:cat/:slug/edit`, `/recipes/:cat/:slug/images`, and open `<dialog>` states (mobile nav drawer, `Ctrl+K` command palette, photo lightbox) in both light and dark modes.
- [ ] **Print stylesheet polish**
  - Test print/PDF output of `view_recipe.pug` to ensure clean page breaks, readable scaled measurements, and hidden interactive controls.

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
