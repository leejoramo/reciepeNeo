# recipeNeo — Senior Developer Project Review #1

- **Date:** 2026-12-07
- **Reviewed commit:** `48d02e0` (`master`)
- **Scope:** Security (with auth/RBAC still in progress), long-term design & maintainability, major design choices (CSS, schema engine, widgets, storage), and gaps against stated goals in `TODO.md` / `docs/permissions_architecture.md`.
- **Method:** Code reading of `app/src/**`, migrations, schema/workflow definitions, and docs; plus an interactive `/grill-me` session with the project owner (decisions are recorded in §6).

> Severity legend: 🔴 **Critical** (fix before any non-local deployment) · 🟠 **High** (fix before multi-user use) · 🟡 **Medium** (fix before adding the next module) · 🟢 **Low** (polish / hygiene)

---

## 1. Executive Summary

recipeNeo is in good shape for a single-developer, local-only tool. The code is consistently typed and documented, it has a real test pyramid (unit, integration, E2E with `axe-core`), and it is careful about CSP nonces, CSRF, path traversal, and accessibility. The weak spots are **architectural**. They will hurt once the project moves from "my recipe app" to the "multi-module, multi-user personal CMS" described in the roadmap:

1. **Authorization keys off URL strings, not content.** Scoped RBAC grants match the request URL. API routes (`/api/recipes/...`), the create route (`/recipes/new`), and category moves all fall outside the `/recipes/<category>` scope model. Scoped grants are therefore unreliable as a security boundary today.
2. **Insecure defaults.** `AUTH_ENABLED` defaults to `false`, which gives every visitor a synthetic **Super User**. Production startup does not refuse this configuration.
3. **The schema is declarative in name only.** `schema.json` declares `storage` roles (`frontmatter`, `section`, `title`, …), but parsing, serialization, types, form values, and the editor view are all hand-written per module. Adding a field touches about 6 files, and adding a module (Blog) means re-implementing the whole stack.
4. **The Markdown round-trip loses data.** Saving through the UI silently drops any frontmatter keys or `##` sections the parser doesn't know about, including content hand-edited in Git.
5. **No concurrency control.** There are no edit version checks (last write wins) and no serialization of Git commits.

---

## 2. Security Findings

> Context: the owner has stated authentication/permissions are **not yet fully implemented**. Findings below are framed as "must be resolved before the auth system is considered done," not as indictments of in-progress work.

### 🔴 S1. Insecure-by-default `AUTH_ENABLED=false` → anonymous Super User
- [`config.ts`](app/src/config.ts) defaults `AUTH_ENABLED` to `'false'`; [`guards/auth.ts`](app/src/guards/auth.ts) then returns `DEV_PASSTHROUGH_USER` (all roles, all permissions) for **every** request, and `requirePermission()` short-circuits.
- `getConfig()` already refuses to boot in production with the default `SESSION_SECRET`, but there is **no equivalent guard for `authEnabled === false` in production**. One forgotten env var turns the deployment into an open admin panel with Git write access.
- **Decision (Confirmed):** Fail closed — default `AUTH_ENABLED=true` everywhere (local dev opts out via `AUTH_ENABLED=false` in `.env`), and throw on startup in `APP_ENV=production` if `AUTH_ENABLED !== true`.

### 🔴 S2. Path-scoped RBAC is URL-string based and does not cover APIs, create, or moves
- `resolveScopedAccess(userId, logicalPath)` matches grants against the **request URL** (`getLogicalRequestPath(request.url)`), not against the content item being acted on.
- Consequences:
  - **API routes bypass scopes entirely.** `/api/recipes/salad/x` never matches a grant on `/recipes` or `/recipes/salad`. Only `/`-scoped grants work for the API, so a user scoped to `/recipes/breakfast` is either locked out of the API or (if granted `/`) can write everything.
  - **Create is unscoped:** `POST /recipes/new` resolves against `/recipes/new`, so a Writer granted on `/recipes/breakfast` cannot create breakfast recipes. A Writer granted on `/recipes` can create in *any* category.
  - **Moves escape scope:** an Editor scoped to `/recipes/breakfast` can edit a breakfast recipe and change its category to `dinner`. Authorization ran against the *source* path, and the *destination* is never checked.
  - **Admin/utility routes** (`/stats`, `/export-all`, `/validate-all`, `/admin/users`) only respect `/`-scoped grants, which is probably intended but is implicit.
- **Decision (Confirmed):** Implement service-layer `ContentService` content-scoped authorization (`scopeFor(module, category, slug)`, loaded once per request, checking source+destination on moves and filtering lists/search), and keep `/api/recipes/...` for REST APIs (alongside existing `.json`/`.md` on content paths).

### 🟠 S3. Two competing permission vocabularies (`content:*` vs `recipes:*`)
- [`docs/permissions_architecture.md`](docs/permissions_architecture.md) states the goal of "a small, generic set of atomic capabilities — **not** duplicated per module" (`content:read|create|edit|publish|delete`).
- The routes actually enforce **`recipes:read|write|delete`** (e.g. `requirePermission('recipes:write')` in [`routes/web/editor.ts`](app/src/routes/web/editor.ts)). Migration 002 seeds both vocabularies onto the same roles, and `Permission` in `guards/auth.ts` lists both.
- Effects: `content:publish` is seeded but never enforced (publishing is enforced only by `workflow.md` role names). Writer holds `recipes:write`, so they can open the edit form for *any* recipe, and only the workflow table blocks the save. `recipes:delete` is checked with no ownership or workflow-state consideration.
- Legacy migration-001 roles (`viewer`, `editor`, `admin`) and the dead tables `user_roles` / `group_roles` still exist, and `userHasPermission()` still special-cases the legacy `'admin'` role name.
- **Decision (Confirmed):** Drop the legacy migration-001 system (`viewer`/`editor`/`admin` roles, `recipes:*` permissions, `user_roles`/`group_roles` tables, and the `'admin'` special-case) in Migration `003`, and standardize 100% on the documented `content:*` + `admin:*` + `api:docs` specification.

### 🟠 S4. Shared API key = anonymous Super User
- A valid `x-api-key` maps to `API_KEY_USER` with `roles: ['Super User']` and **all permissions**. It also bypasses CSRF. There is no per-key identity, scope, or revocation other than editing `.env`, and Git commits get attributed to `api-client`.
- **Decision (Confirmed):** Replace `.env` `API_KEYS` with SQLite hashed, user-bound, revocable `api_tokens` (inheriting the owning user's grants, proper Git author attribution, optional expiry, and `last_used_at` tracking, managed in `/admin/users`).

### 🟠 S5. CSRF token accepted from the query string
- [`guards/csrf.ts`](app/src/guards/csrf.ts) accepts `_csrf` from `query`. Tokens in URLs leak through logs, browser history, and `Referer` headers.
- The guest-seed token remains valid for authenticated users (`validTokens` includes both), so a pre-login token stays valid after login.
- **Decision (Confirmed):** Accept CSRF tokens only from body `_csrf` and `x-csrf-token` header (drop query param), and accept only the session-derived CSRF token once authenticated.

### 🟡 S6. Workflow role names are unvalidated strings
- `workflow.md` and `schema.json` (`visibleIf` / `readonlyIf` / `requiredIf`) reference role names as free text. A typo (`Publsher`) silently denies the action, and nothing cross-checks these names against the `roles` table or the documented ladder.
- **Recommendation:** Validate workflow and schema role references against a known role list at registry load (fail fast in dev/test).

### 🟠 S7. Route-level leaks: `Cache-Control: public` on private images, legacy image mutations, & offboarding gaps
- **Private image caching ([routes/web/images.ts:45,73,136](app/src/routes/web/images.ts#L45-L136)):** `GET /recipes/:cat/:slug/image`, `/image/:index`, and `/images/:filename` set `Cache-Control: public, max-age=3600`. Because all content requires login (**Q1**), this must be `Cache-Control: private, max-age=3600` (and must enforce parent recipe Draft/Archived visibility).
- **Legacy image POST routes bypass workflow ([routes/web/images.ts:87-171](app/src/routes/web/images.ts#L87-L171)):** `POST /recipes/:cat/:slug/images` and `POST /recipes/:cat/:slug/images/:filename/delete` check only `recipes:write` — they do not enforce `workflow.md` (allowing photo edits/deletes on `Archived` or another author's recipes) and omit `resolveGitAuthor(user)`.
- **Admin RBAC offboarding gaps ([routes/web/adminRbac.ts](app/src/routes/web/adminRbac.ts)):** `/admin/users` supports creating users/groups and granting/revoking roles, but lacks UI/routes to deactivate users (`is_active = 0`), remove users from groups, or pre-provision passwordless OIDC-only employees (`password.length >= 8` is currently mandatory).
- **Decision (Confirmed):** Remove the legacy standalone image POST/delete endpoints (all photo mutations now go through the atomic `image-gallery` widget on save), switch authenticated image GETs to `Cache-Control: private` with Draft/Archived visibility checks, and add deactivate / remove-from-group / passwordless OIDC-only employee provisioning to `/admin/users`.

### 2.1 Detailed Route, XSS, Upload & Auth Hardening Audit

#### 🟠 S9. Regex-based HTML sanitizer is bypassable (`src/content/markdown.ts`)
- `sanitizeHtml()` ([markdown.ts:12-25](app/src/content/markdown.ts#L12-L25)) uses regexes to strip dangerous tags/attributes from `Bun.markdown.html()`.
- Bypass vectors:
  - Line 22 requires leading whitespace (`\s+on[a-z]+=`), so `<img/onerror=...>` bypasses attribute stripping.
  - Line 24 misses HTML-entity-encoded `&#x6a;avascript:` and `data:image/svg+xml`.
  - Tags like `<form>`, `<input>`, `<svg>`, `<details>` are not stripped, allowing HTML injection / phishing inside Markdown content.
- *Mitigation already present:* strict CSP (`script-src 'self' 'nonce-...'`) blocks inline JS execution in modern browsers, which lowers impact from Critical to High.
- **Decision (Confirmed):** Replace regex `sanitizeHtml()` with a strict allowlist HTML sanitizer built on **Bun's native `HTMLRewriter`** (zero third-party dependencies, real HTML parser, strict tag/attribute/URL-protocol allowlist).

#### 🔴 S10. Draft & Archived recipes leak to `Reader` users; REST API bypasses workflow & ownership
- [routes/web/main.ts](app/src/routes/web/main.ts) (`/` and `/search`), [routes/web/recipes.ts](app/src/routes/web/recipes.ts), [routes/web/images.ts](app/src/routes/web/images.ts), [routes/api/searchApi.ts](app/src/routes/api/searchApi.ts) (`/api/search/index`), and [routes/api/recipesApi.ts](app/src/routes/api/recipesApi.ts) all return **all** recipes from `listRecipeSummaries()` and `getStoredRecipe()` regardless of `status`. A `Reader` can list, search, view, download `.md`/`.json`, and fetch photos of unpublished `Draft` and `Archived` recipes.
- In [routes/api/recipesApi.ts:102-247](app/src/routes/api/recipesApi.ts#L102-L247):
  - `POST /api/recipes` and `PUT /api/recipes/*` **do not enforce `workflow.md`** — any `Writer` with `recipes:write` can `PUT` raw Markdown with `status: published`, edit `Archived` recipes, or overwrite another user's `Draft`.
  - `PUT /api/recipes/*` with structured JSON silently drops `status`, `author`, `defaultScales`, and `images` (resetting status to `Draft` and wiping the `## Images` section) and omits `resolveGitAuthor(user)`.
- **Recommendation:** Filter `Draft`/`Archived` items at a shared **Content Service** layer based on caller roles/ownership, and route both Web and REST mutations through the same workflow-enforcing service.

#### 🟡 S11. Login rate limiter is identifier-only & unbounded; minor cookie/redirect nits (`src/routes/web/auth.ts`)
- [routes/web/auth.ts:16-40](app/src/routes/web/auth.ts#L16-L40): rate limiting keys only on `identifier.toLowerCase()` (no IP dimension). An attacker on the public internet can lock out an admin account every 5 minutes (10 bad tries) or password-spray across accounts unthrottled, and the in-memory `Map` never evicts expired keys.
- `sanitizeNextUrl()` ([auth.ts:45-51](app/src/routes/web/auth.ts#L45-L51)) blocks `//` but should also reject `\` (backslash) and control characters.
- `rs_flash` and logout `clearCookie` omit `Secure` in production ([auth.ts:117-143](app/src/routes/web/auth.ts#L117-L143)).
- **Decision (Confirmed):** Key login rate limiting on `(IP, identifier)` + per-IP cap with periodic eviction, reject `\` in `sanitizeNextUrl()`, and centralize cookie helpers with `Secure` in production.

#### 🟡 S12. `.gif` uploads bypass image validation (`src/content/imageService.ts`)
- [imageService.ts:154-157](app/src/content/imageService.ts#L154-L157) writes `.gif` bytes directly to disk without checking `GIF87a`/`GIF89a` magic bytes (whereas JPEG/PNG/WebP are decoded & re-encoded via `Bun.Image`, which is strong).
- **Decision (Confirmed):** **Disallow `.gif` uploads** (remove `'gif'` from `allowedImageExtensions` alongside `.svg`), so 100% of uploaded images (`png`, `jpg`, `jpeg`, `webp`) are decoded and re-encoded via native `Bun.Image`.

#### 🟡 S13. Production `500` error responses leak raw `Error.message` (`src/middleware/securityHeaders.ts`)
- [securityHeaders.ts:59,76,85,88](app/src/middleware/securityHeaders.ts#L59-L88) returns `errObj.message` directly to clients on `500` errors (can leak SQLite schema or paths), and the fallback HTML template on line 88 interpolates `${message}` unescaped.
- **Decision (Confirmed):** In `APP_ENV=production`, return a generic `500` error message (log full details server-side) and HTML-escape the fallback error page.

#### 🟢 Good Security Practices Verified
- [gitOperations.ts](app/src/content/gitOperations.ts) invokes `git` via `Bun.spawn(['git', ...args])` with `--` path separators — **zero shell-injection surface**.
- [pathSafety.ts](app/src/utils/pathSafety.ts) uses `resolveSafeContentPath()` + `sanitizePathSegment()` consistently across storage, static serving, and image handling.
- [securityHeaders.ts](app/src/middleware/securityHeaders.ts) sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, HSTS (prod), and per-request CSP nonces.

---

## 3. Design & Maintainability Findings

### 🔴 D1. `schema.json` storage roles are decorative; every module re-implements the stack
- `schema.json` declares `storage: "title" | "category" | "frontmatter" | "section" | "attachment"` with `frontmatterKey` / `sectionHeading`, but:
  - [`parser.ts`](app/src/modules/recipes/parser.ts) hard-codes `data.servings ?? data.yields ?? data.yield`, `sections.get('instructions') ?? 'directions' ?? …`
  - [`writer.ts`](app/src/modules/recipes/writer.ts) hard-codes which frontmatter keys and sections are written, and in what order.
  - [`routes/web/editor.ts`](app/src/routes/web/editor.ts) hand-maps `recipeToFormValues()`, and [`types.ts`](app/src/modules/recipes/types.ts) hand-declares the `Recipe` shape.
- Adding one field means editing `schema.json`, `types.ts`, `parser.ts`, `writer.ts`, `editor.ts`, and `editor.pug`. Adding the **Blog** module means re-writing a storage service, parser, writer, routes, and views, because only rendering and validation are generic.
- **Recommendation:** Build a generic **`MarkdownDocumentStore`** driven by `storage` declarations. Its `read(definition, raw) → values` and `write(definition, values, original) → raw` would handle frontmatter, sections, title, and attachments generically. Recipe-specific logic (ingredient parsing, yields, scaling) would move into **field-type plugins** or post-parse "enrichers" rather than the core read/write path.

### 🔴 D2. Lossy Markdown round-trip (silent data loss)
- `parseRecipeMarkdown()` captures all `##` sections into a map, but only `description`, `ingredients`, `instructions|directions|steps|method`, and `images` are surfaced. `serializeRecipeFromForm()` rebuilds the file from scratch with a fixed set of frontmatter keys (`status`, `author`, `tags`, `scale`, `servings`).
- Any `## Notes`, `## Equipment`, `## Source` section, or any extra frontmatter key (`source:`, `created:`, `prep_time:` …) added by hand in Git **is deleted on the next UI save**. That undercuts the main benefit of plain-Markdown-in-Git storage.
- A user adding an `H2` heading inside Instructions via Tiptap would also corrupt section boundaries on re-parse.
- **Recommendation:** Preserve unknown frontmatter keys and unknown sections verbatim (in original order) through write. Constrain Tiptap heading levels inside section fields to `H3+`. Add a round-trip property test (`parse → write → parse` is identity on unknown content).

### 🟠 D3. No concurrency control (lost updates, Git lock races)
- Edit forms carry no version/ETag/mtime token, so two editors saving the same recipe means the last write silently wins.
- File writes plus `git add/commit` are not serialized across concurrent requests. Two simultaneous saves can race on `.git/index.lock`, or one commit can sweep in the other's partially written files.
- **Recommendation:** Add an optimistic-concurrency hidden field (`baseRevision` = Git blob SHA or file mtime+hash) and reject stale saves with a merge/compare screen. Serialize all content writes + commits through a single in-process async mutex/queue per repo.

### 🟡 D4. Workflow defined in a Markdown table (fragile parser)
- [`workflowEngine.ts`](app/src/schemaEngine/workflowEngine.ts) skips any row containing `---` anywhere, accepts any cell text as a state, and encodes button variant and condition inside the action label (`Save Draft [outline] {condition}`).
- It is human-readable, but there is no schema validation (unknown states, orphan states, unreachable states, duplicate action IDs, invalid roles).
- **Decision (Confirmed):** Keep `workflow.md` as the human-readable source of truth, and add strict Zod + graph + role-name validation at registry load time (`workflowEngine.ts`).

### 🟡 D5. Process-wide side effects & per-call config parsing
- `getConfig()` re-parses `process.env` through Zod on **every call** (dozens per request: auth, CSRF, rendering, registry, storage).
- `export const mainApp = createApp()` in [`server.ts`](app/src/server.ts) runs migrations at **import time**, so any test or script that imports `server.ts` mutates the DB.
- The in-memory recipe index (`storage.ts`) is never invalidated by external Git changes (`git pull`, hand edits), so it stays stale until restart.
- **Decision (Confirmed):** Memoize `getConfig()` (with `resetConfigForTests()`), move `mainApp` creation behind `import.meta.main`, and add Git-HEAD/mtime cache invalidation for `listRecipeSummaries()`.

---

## 4. Major Design Choices

### 4.1 CSS system (Blades CSS + modular `src/styles/`)
- ✅ Light-DOM, classless-first Blades + a thin app layer is a good fit for server-rendered Pug and long-term low maintenance. The new `src/styles/` split is a clear improvement.
- 🟠 **C1. Themes override components directly.** `themes.css` contains `[data-theme='neo'] .status-draft`, `[data-theme='neo2'] .image-gallery-badge.is-cover`, etc. Every new component needs N theme overrides, and every new theme must know every component. This is an N×M maintenance matrix.
  - **Recommendation:** Introduce a **semantic token layer** (`--rs-status-draft-bg`, `--rs-badge-cover-bg`, `--rs-danger`, `--rs-header-bg`, …) defined per theme. Components consume only tokens, so themes contain *only* variable assignments.
- 🟡 **C2. Two orthogonal axes conflated.** Palette (`Neo` / `Neo2` / default) and color scheme (`Light` / `Dark` / `System`) share one `data-theme` attribute. Neo and Neo2 are light-only, so choosing Neo means losing dark mode.
  - **Recommendation:** Split into `data-palette="neo2"` and `data-scheme="dark"`, with per-palette dark tokens.
- 🟡 **C3. The default theme (`Neo2`) intentionally fails WCAG `color-contrast`**, and E2E disables that rule on the default theme. Shipping a non-AA default conflicts with the project's stated accessibility bar.
- 🟢 **C4.** Bundling is plain concatenation with no minification, no `@import` resolution, and no unused-CSS detection. That is fine at the current size, but worth noting.

### 4.2 Schema engine & widgets
- ✅ Single-source `schema.json` → server render + jitless Zod on both server and client, state/role-scoped `visibleIf` / `readonlyIf` / `requiredIf`, and widget-script auto-registration together form a strong, coherent core.
- 🟡 **W1 (Confirmed for Phase A).** Unify widget registration into a `WidgetManifest` (`{ template, script, normalize, serialize }`) so each widget owns its template, script, and value coercion in one place.
- 🟡 **W2 (Confirmed for Phase A).** Enforce declared `FieldDataType` (e.g. `type: "string[]"` for `tags`) via `WidgetManifest` normalization/serialization.
- 🟢 **W3 (Confirmed for Phase A).** Enforce per-field `readonlyIf` on server POST inside `ContentService` (removing the hard-coded `isReadonlyState = currentState === 'archived'` check in `editor.ts`).

---

## 5. Gaps vs. Stated Goals (`TODO.md` & `docs/permissions_architecture.md`)

1. **`TODO.md` marks Section 3 (Auth & RBAC) as `[x]` complete, but critical public-internet gates are missing.**
   - No global default-deny middleware (**S8**); no production fail-closed check on `AUTH_ENABLED=false` (**S1**); no OIDC login for employees (**Q2/Q2b**); no `Draft`/`Archived` filtering for `Reader`s (**S10**); REST API bypasses workflow & ownership (**S10**); scoped grants match raw URLs rather than content scopes (**S2**); `recipes:*` vs `content:*` split (**S3**); shared Super-User API keys (**S4**).
2. **Missing Security Audit Trail.**
   - For an employee-facing app on the public internet, there is no persistent SQLite `audit_logs` table recording logins, failed logins, OIDC bindings, RBAC grant changes, user deactivations, or content deletions. Currently these only go to stdout logs.
3. **Multi-module reuse gap before Blog / SQLite modules.**
   - `schema.json` declares `storage` roles that are ignored at runtime (**D1**), `writer.ts` drops unknown frontmatter/sections (**D2**), and `editor.ts` hard-codes `isReadonlyState = currentState === 'archived'` instead of enforcing per-field `readonlyIf` on POST (**W3**).
   - `workflow.md` is not validated at startup for typos in role names, orphan states, or unreachable transitions (**S6**, **D4**).
4. **Frontend pattern drift in `TODO.md`.**
   - `TODO.md` suggests HTMX for Comments/Inventory/Tasks, whereas the entire codebase uses zero-dependency native ESM + `ApiClient` with strict nonce CSP. Resolved in **Q6**: stay 100% native ESM + `ApiClient`.
5. **Operational & Concurrency gaps for multi-user deployment.**
   - No per-repo Git commit mutex and no optimistic-concurrency edit revision check (**D3**).
   - No `rs_tools backup-db` online SQLite backup yet (already tracked in `TODO.md` §6), and `listRecipeSummaries()` cache never detects external Git changes (**D5**).
   - `Neo2` default theme disables WCAG `color-contrast` in E2E (**C3**), conflicting with the project's WCAG 2.1 AA commitment.

---

## 6. Grill-Me Decisions Log

### Q1. Threat model / deployment target
- **Decision:** Public internet, but **all access (including reading) requires login**.
- **Implications:**
  - Authorization must be **default-deny globally**: every route except `/login`, `/heartbeat`, and `/static/*` requires an authenticated session. Today guards are opt-in per route (`beforeHandle: requirePermission(...)`), so any route that forgets a guard is public. → New finding **S8**.
  - S1 (anonymous Super User default) is upgraded from "bad default" to **launch blocker**.
  - Image routes (`/recipes/:cat/:slug/images/:file`) and any JSON/search index must also sit behind the session, which rules out a naive Nginx `try_files` static shortcut for recipe photos.
  - Login hardening becomes primary attack surface: rate limiting, account lockout, session rotation, `Secure`/`HttpOnly`/`SameSite` cookies, and ideally 2FA/WebAuthn or SSO (e.g. Google OIDC) for a public-facing login form.

### 🔴 S8. Opt-in route guards (no global default-deny)
- Currently every existing web and API route attaches `beforeHandle: requirePermission(...)` individually, which works today, **but** relies on opt-in discipline: any future route or module that omits `beforeHandle` becomes publicly readable by default.
- **Recommendation:** Add a global `onBeforeHandle` that rejects unauthenticated requests unless the route is explicitly marked public (allow-list: `/login`, `/login/local`, `/auth/oidc/*`, `/heartbeat`, `/static/*`). Then layer per-route permission checks on top. Add an integration test that enumerates **all registered routes** and asserts that unauthenticated requests get `302`/`401` except for the allow-list.

### Q2 & Q2b. Authentication method & provider architecture
- **Decision:** Implement **built-in standard OIDC (Authorization Code + PKCE)** in recipeNeo (`~150 LOC`), capable of talking to Google/Apple directly OR Clerk Hosted OIDC (or Authentik later) via `.env` OIDC discovery URL + client credentials — zero third-party browser JS, strict CSP intact, zero vendor lock-in. Local Argon2id passwords are kept strictly as break-glass admin access.
- **Concrete schema additions needed in Migration `003`:**
  - Add `oidc_identities (id, user_id, issuer, subject, email, created_at)` (unique on `(issuer, subject)`) so one pre-provisioned employee can sign in via Google/Apple/Clerk without relying on mutable email alone.
  - Add `allow_local_password INTEGER NOT NULL DEFAULT 0` on `users` so only designated break-glass admin accounts can use `/login/local`.
  - Pre-provision employees in `/admin/users` by email with `is_active = 1`; first OIDC login binds `(issuer, sub)` to the pre-provisioned `users` row (never auto-creates unknown accounts).
- **Critical Architectural & Security Implications:**
  - **Strict invite-only / pre-provisioned allow-list:** Because employees use personal `@gmail.com` / `@icloud.com` accounts, anyone on the internet could authenticate via Clerk if self-signup is open. Enforce **both** Clerk's Invitation-Only/Restricted mode **and** a defense-in-depth check in recipeNeo: never auto-grant `Reader` to unknown users; require a pre-provisioned `users` row (`is_active = 1`) matched by immutable Clerk `sub` (`external_id` column, linked on first invite/login), returning `403 "Account not authorized"` otherwise.
  - **OIDC / Hosted Account Portal vs. Embedded Clerk JS:** Embedding Clerk's `<SignIn>` JS widget conflicts with recipeNeo's strict nonce-based CSP (`script-src 'self' 'nonce-...'`) and introduces vendor lock-in. Using **Clerk's Hosted Account Portal via standard OAuth2/OIDC Authorization Code + PKCE** keeps recipeNeo's CSP 100% strict (zero third-party JS) and lets you swap Clerk for Authentik/Keycloak/Google OIDC later with zero route changes.
  - **Clean separation of break-glass local auth:** Keep `password_hash = ''` for Clerk-only employees so they cannot accidentally fall back to password login; restrict local password login to explicitly flagged break-glass admin accounts (e.g. `/login/local`) with IP+identifier rate limiting and audit logging.
  - **Employee offboarding:** Toggling `is_active = 0` in `/admin/users` immediately kills active SQLite sessions (`getUserBySessionToken` checks `is_active = 1`), and should also be paired with revoking the user in Clerk (or a Clerk webhook).

### Q3. Authorization granularity (S2, S3, S10)
- **Decision:** Keep **hierarchical content scopes** (`'/'`, `'/recipes'`, `'/recipes/breakfast'`, `'/blog'`), resolved in a shared **Content Service** layer against logical content paths (not raw HTTP URLs), and unify exclusively on `content:*` + `admin:*` powers (deprecating `recipes:*`, legacy `viewer`/`editor`/`admin` roles, and dead `user_roles`/`group_roles` tables in Migration `003`).
- **Implications:**
  - Fixes `/api/recipes/*` scope bypass, `/recipes/new` create scoping, category-move dual-scope checks (source + destination), and `Draft`/`Archived` visibility leaks across Web, Search, and REST API in one shared choke point.

### Q4. Schema Engine & Multi-Module Architecture (D1, D2, D3)
- **Decision:** Build a generic, **lossless `MarkdownDocumentStore`** (preserving unknown YAML frontmatter keys and unknown `##` sections verbatim; restricting Tiptap section headings to `H3+`) + shared **`ContentService`** (enforcing `workflow.md`, content-scoped RBAC, per-repo Git async mutex, and optimistic concurrency via `baseRevision`) before adding Blog. Keep SQLite modules (`comments`, `inventory`, `tasks`, `calendar`) using typed SQLite repositories paired with `schema.json` for form rendering and Zod validation.
- **Implications:**
  - Recipes becomes a thin culinary enricher (ingredient parsing, yield/scaling) on top of `MarkdownDocumentStore`, and Blog/Plain Content Pages require minimal boilerplate.
  - Solves silent data loss on hand-edited Git files and multi-user edit/Git races before employees start editing concurrently.

### Q5. CSS Architecture & WCAG 2.1 AA Policy (C1, C2, C3)
- **Decision:** Refactor `src/styles/themes.css` to a pure **semantic token layer** (zero component selectors inside theme blocks), split `data-palette` (`neo` / `neo2` / `default`) from `data-scheme` (`light` / `dark` / `system`) so all palettes support Dark mode, and ensure the default theme passes **strict WCAG 2.1 AA `color-contrast`** (either defaulting to `Neo` or tuning `Neo2` text/button tokens to ≥4.5:1 so `axe-core` contrast checks run unconditionally on every theme).

### Q6. Frontend Consistency & Roadmap Sequencing
- **Decision:** Stay **100% native ESM + `ApiClient`** (zero HTMX) for future SQLite modules (`comments`, `inventory`, `tasks`, `calendar`) to keep one coherent, CSP-strict frontend stack.
- **Execution Order:** **Phase A** (Security, OIDC, & `ContentService` hardening) → **Phase B** (Production Deployment MVP) → **Phase C** (Blog & SQLite modules).

---

## 7. Prioritized Remediation & Execution Plan

### Phase A — Security, OIDC & Core Architecture Hardening (Launch Blockers)
1. **Fail-Closed Auth & Global Default-Deny (`S1`, `S8`, `S5`, `S11`, `S13`)**
   - Throw on startup in `APP_ENV=production` if `AUTH_ENABLED !== true`.
   - Add global `onBeforeHandle` requiring authentication on every route except an explicit allow-list (`/login`, `/login/local`, `/auth/oidc/*`, `/heartbeat`, `/static/*`), backed by an automated route-enumeration integration test.
   - Remove `_csrf` query-string acceptance; bind authenticated CSRF strictly to session token; add IP+identifier rate limiting with Map eviction; add `Secure` flag consistently in prod; sanitize production `500` error messages.
2. **Built-in Standard OIDC + Break-Glass Local Admin (`Q2`, `Q2b`, `S4`)**
   - Migration `003`: add `oidc_identities`, `users.allow_local_password`, `api_tokens` (hashed, user-bound, revocable), `audit_logs`, and clean up legacy `recipes:*` / `viewer`/`editor`/`admin` / `user_roles` / `group_roles`.
   - Implement Authorization Code + PKCE OIDC flow (compatible with Google, Apple, Clerk Hosted OIDC, or Authentik) with **strict pre-provisioned allow-list** (`is_active = 1`, zero auto-signup, zero auto-role).
3. **Shared `ContentService` & Lossless `MarkdownDocumentStore` (`S2`, `S3`, `S10`, `D1`, `D2`, `D3`, `W3`, `S6`, `D4`)**
   - Resolve Plone-Lite `scope_path` against logical content paths (fixing API, create, and dual-scope category moves) using unified `content:*` powers.
   - Filter `Draft`/`Archived` items for `Reader`s across Web, Search, and REST API; enforce `workflow.md` and per-field `readonlyIf` on both Web and REST mutations.
   - Implement lossless `MarkdownDocumentStore` (preserving unknown frontmatter keys & `##` sections; restricting Tiptap section headings to `H3+`), per-repo Git async mutex, and optimistic concurrency (`baseRevision`).
   - Validate `workflow.md` states & role names at startup; memoize `getConfig()` and move `mainApp` creation behind `import.meta.main` (`D5`).
4. **Sanitizer & Upload Hardening (`S9`, `S12`)**
   - Replace regex `sanitizeHtml()` in `src/content/markdown.ts` with a strict allowlist sanitizer built on **Bun's native `HTMLRewriter`**.
   - **Disallow `.gif` uploads** (remove `'gif'` from `allowedImageExtensions` alongside `.svg`) so 100% of uploads go through native `Bun.Image`.
5. **CSS Semantic Token Refactor & Unconditional WCAG AA (`C1`, `C2`, `C3`)**
   - Refactor `src/styles/themes.css` to semantic tokens, split `data-palette` + `data-scheme` (enabling Dark mode on Neo/Neo2), and enable `color-contrast` on the default theme in E2E.

### Phase B — Production Deployment MVP
- `Containerfile.prod` (non-root, minimal Bun image), `start-prod.fish`, Ansible playbooks, Nginx TLS with `/login` rate-limiting, `rs_tools backup-db` (SQLite online backup), and automated `recipes/` Git backups.

### Phase C — Multi-Module Expansion
- **Blog / Plain Content Pages** (reusing `MarkdownDocumentStore` + `ContentService`), followed by SQLite modules (**Comments**, **Inventory**, **Task Lists**, **Calendar**) using typed SQLite repos + `schema.json` + native ESM `ApiClient`.
