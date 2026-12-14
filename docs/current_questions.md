* what is the purpose of [[app/runtime_schemas/content-definition.schema.json]]? In our other project formMakerNeo, we used the `runtime_schemas` to keep the smartsheet ids in sync between running in Developement and Produciton, and to update any other changes. Do we need this in recipeNeo?

  > **Answer:** In `recipeNeo`, `app/runtime_schemas/content-definition.schema.json` has a **different** role than in `formMakerNeo`. It is a **JSON Schema** (generated from our Zod v4 types by `app/src/scripts/schema/generate-content-schema.ts`) referenced by `"$schema": "../../../runtime_schemas/content-definition.schema.json"` at the top of every `app/src/modules/*/schema.json` (`recipes`, `blog-entry`, `page`, `procedure`).
  > - It gives your editor (VS Code / Zed / Neovim) **autocomplete, hover docs, and real-time red-squiggly validation** whenever you edit a `schema.json` file.
  > - It does **not** hold environment-specific IDs or Smartsheet mappings, and the server does not read it at runtime.
  > - **Recommendation:** Keep it (it's tiny and genuinely useful for authoring content-type schemas), and optionally rename `runtime_schemas/` → `schemas/` later if the `runtime_` name feels misleading compared to `formMakerNeo`.

  > **ACTION ITEM:** rename to `schemas/`

* do we have any vendor provided client JS files under the [[public/]] directory stucture or else where? Should they be in a [[public/vendor/js]] directory?

  > **Answer:** **No** — there are currently **zero** vendor JS files under `app/public/`. The only vendor asset copied into `app/public/vendor/` is `public/vendor/css/blades.min.css` (synced automatically from `node_modules/@anyblades/blades` by `build-client.ts`).
  > - Third-party client JS libraries we do use (such as **Tiptap** and **Zod v4**) are installed via `package.json` and **bundled & tree-shaken** by `Bun.build --splitting` into `app/public/js/chunks/`.
  > - **Recommendation:** Keep bundling JS dependencies via `Bun.build` (smaller payloads, tree-shaking, shared chunks, and zero manual vendoring). Only add `public/vendor/js/` if we ever adopt a pre-minified standalone library that cannot be ESM-bundled cleanly.

* Are all of our own client side JS files compliled from Typescript? 

  > **Answer:** **Almost all — 17 of 18.** Every interactive client bundle in `app/public/js/` is compiled from TypeScript in `app/src/client/*.ts` by `bun run build:client`.
  > - The **one exception** is `app/public/sw.js` (our 13-line Service Worker), which is plain hand-written JavaScript because it has no imports and runs in the Service Worker scope at `/static/sw.js`.
  > - Everything else (`core.ts`, `apiClient.ts`, `client-validation.ts`, `comments.ts`, `global-search.ts`, `inventory.ts`, `recipe-editor.ts`, `recipe-inventory.ts`, `recipe-view.ts`, `stock-adjuster.ts`, `tiptap-editor.ts`, etc.) is strict TypeScript.

  > **ACTION ITEM:** what are we using the service worker for?

* Are we effectively using Zod authenticion with full server side and client side coverage without duplicating code?

  > **Answer:** *(Assuming "Zod validation" — let me know if you meant auth schemas too!)* **Partially — unified on Recipes, gap on the new CMS forms:**
  > - **What works great (zero duplication):** `app/src/shared/schema-builder.ts` (`validateSubmission()`, with `jitless: true` for strict CSP) is shared directly between the server and `app/src/client/client-validation.ts`. On `editor_recipe.pug`, the server embeds `<script id="form-schema-data" type="application/json">` and both browser blur/submit validation and server POST validation execute the **exact same Zod v4 schema**.
  > - **Current gap found in codebase:** The newly added generic CMS editor (`app/src/views/content_editor.pug`, used by `blog-entry`, `page`, and `procedure`) currently validates with Zod on the **server**, but does **not** yet embed `data-schema-form="true"`, `<script id="form-schema-data">`, or load `client-validation.js` (and line 6 references `/static/js/tag-chips.js` instead of `/static/js/tag-chips-editor.js`).
  > - **Recommendation:** Wire `content_editor.pug` into the exact same `getSchemaWidgetScripts()` + `form-schema-data` + `data-schema-form="true"` pattern used by `editor_recipe.pug` so **all** content types get identical client + server Zod coverage with zero duplicated rules.

> **ACTION ITEM:** wire `content_editor.pug` into the same schema widget pattern as `editor_recipe.pug`. We NEED to make this a project requirement for all content types and other forms.

# New Authentication Ideas

* If OICD fails, we redirect to offer a to our site. We offer to allow username/password authentication or offer to send a One-Time-Password via email. We will use a dedicated FastMail SMTP authentication code to send. Why would this be a good idea or bad?

  > **Answer:** Offering local fallback when OIDC fails is a **good idea for operational resilience** (especially for a small kitchen team of ≤ 8 users who can't be locked out of recipes during a shift if Google/Clerk/IdP has an outage), **with a few important security guardrails:**
  > - **Pros:**
  >   - Zero single-point-of-failure during OIDC outages or misconfigured redirects.
  >   - Email OTP (6-digit code or magic link) is much better than forcing staff to remember a separate local password they only use once a year.
  >   - Dedicated FastMail app-specific SMTP password is easy to rotate/revoke and has great deliverability.
  > - **Cons / Risks to mitigate:**
  >   - **Account takeover via email compromise:** If someone's email is compromised, email OTP grants access. Mitigate with short TTL (**10 minutes**), **single-use** hashed codes in SQLite (`SHA-256`, never plaintext), max **5 attempts** per code, and strict per-email + per-IP rate limiting (e.g., max 3 OTPs / 15 min).
  >   - **User enumeration:** Always return the same neutral message (*"If an active account matches that email, a code was sent"*) so attackers can't probe valid emails.
  >   - **Email-only for active, pre-provisioned users:** Never auto-create accounts from OTP — only allow users already active in SQLite (`is_active = 1`).
  >   - **Admin accounts:** Consider keeping break-glass username/password (or requiring stronger auth) for `Super User` accounts, or logging every OTP login loudly in `security_audit_log`.
  > - **Verdict:** **Good idea** if implemented as: OIDC primary → fallback page offering **Email OTP** (for any active user, strictly rate-limited & hashed) + **Username/Password** (for break-glass / local accounts).

  > **ACTION ITEM:** We are reconsidering using OIDC for authentication. Setting this aside for now.

* Unauthenticated RSS feeds secured by a token should be protected by the user having logged in during the last X days. (this will be configurable.) If they have not logged in, they should recieve a message in the feed to that they need to login. This should not harm the feeds GUIDs or other permananet ids.

  > **Answer:** **Strong, practical security control** — it automatically revokes stale RSS tokens for ex-staff or forgotten feed readers without requiring manual admin cleanup, while giving active users a gentle nudge to sign back in.
  > - **How to implement cleanly:**
  >   1. Track `last_login_at` on the `users` table (updated on every successful OIDC, local password, or OTP login).
  >   2. Add a configurable env/setting `FEED_MAX_INACTIVE_DAYS` (e.g. default `30`, `0` to disable).
  >   3. In `GET /feeds/notifications/:token.atom`, if `now - last_login_at > FEED_MAX_INACTIVE_DAYS`, return a valid `200 OK` Atom feed (never `401`/`403`, which causes many RSS readers to silently stop polling or delete the subscription) containing a **single synthetic notice `<entry>`**:
  >      - Title: `Action Required: Sign in to recipeNeo to resume your feed`
  >      - Link: `<origin><prefix>/login`
  >      - `<id>`: **Deterministic per-expiry-window URN** (e.g. `urn:recipeneo:feed-notice:reauth:${user.id}:${lastLoginIsoDate}`) so the reader shows the notice **once** instead of spamming a new unread item on every poll, and **never** collides with or mutates real notification/content GUIDs.
  >   4. Once the user logs back in, the next poll automatically resumes returning the real entries with their original permanent `<id>`s untouched.

  > **ACTION ITEM:** we will implement this. 

* we should also review RSS feeds for how we maintain GUIDs or other ID's so that we never reset them and resend messages as new.

  > **Answer:** Good timing — reviewing `renderAtomFeedXml()` in `app/src/modules/notifications/notificationService.ts` right now reveals **two real issues** to fix:
  > 1. **Feed-level `<id>` embeds the secret token (line 788):** Currently `<id>${feedSelfUrl}</id>`. If a user rotates their feed token, the feed `<id>` changes, which can cause RSS readers to treat it as a brand-new feed and mark all old items unread. **Fix:** Use a permanent, token-free URN: `urn:recipeneo:feed:notifications:${user.id}`.
  > 2. **Entry-level `<id>` uses SQLite integer `notification_events.id` (line 775):** `urn:recipeneo:notification:${item.id}` is stable during normal operation, *provided* the table is never truncated/rebuilt. If we add a `guid TEXT` (UUIDv4 or UUIDv7) column to `notification_events` (backfilled once on migration), entry `<id>` becomes `urn:uuid:<guid>` and is globally unique and safe across migrations/exports.
  > 3. **Keep `<updated>` immutable per event:** Currently `<updated>` uses `item.created_at` (good — never changes on subsequent polls). Keep it that way so readers don't re-surface old items as updated.
  > 4. **For future content feeds (e.g. Blog/Policies Atom feeds):** Using a permanent frontmatter `guid` (see Content section below) guarantees moving or renaming a file never changes its Atom `<id>`.

  > **ACTION ITEM:** we will implement this. We do not need to worry about backward compatibility at this time. We are in the early stages of development.

## Logging

* in the [[app/src/logger.ts]] should we be logging any of this to our database?

  > **Answer:** **No for general `DEBUG`/`INFO` request logs; Yes (selectively) for `WARN`/`ERROR` or structured security/operational events.**
  > - `app/src/logger.ts` currently writes to `stdout`/`stderr`, which in production (Podman + `systemd`) is automatically captured, indexed, and rotated by **`journald`** (`journalctl -u recipeneo`) with zero SQLite write contention.
  > - We **already** log security-sensitive events (`login_success`, `login_failed`, `login_rate_limited`, `content_deleted`, RBAC changes, etc.) into SQLite via `app/src/auth/auditService.ts`.
  > - **Recommendation:** Keep `DEBUG`/`INFO` in `stdout`/`journald` only. Optionally add a lightweight SQLite `app_error_logs` sink (or route `ERROR` events from `logger.ts` into a capped table) **only** if you want an in-app `/admin/logs` viewer for recent 500s/warnings without SSHing into the server.

* if we log messages to the database, how do we keep the database to reasonable sizes?

  > **Answer:** Combine **three simple safeguards** in SQLite:
  > 1. **Selective logging:** Only persist `WARN`/`ERROR` + audit events (never per-request `INFO` / static asset logs).
  > 2. **Time + row-count retention cap:** Run a lightweight periodic pruning job (e.g., daily or on startup + every 6 hours) that deletes rows older than `N` days (e.g., **30 days** for app errors, **90–180 days** for security audit logs) **and** enforces a hard row ceiling (e.g., keep at most the newest 10,000 rows).
  > 3. **SQLite `PRAGMA auto_vacuum = INCREMENTAL` + periodic `PRAGMA incremental_vacuum`:** In WAL mode, deleting rows frees pages internally without shrinking the file until vacuumed; `incremental_vacuum` reclaims disk space cleanly without locking the database (unlike full `VACUUM`).

  > **Action Item:** add the logging and database size management

## Server maintance and protections

* how can we have the application monitor itself for disk space, CPU, bandwidth usage?

  > **Answer:** On Linux (Fedora / AlmaLinux), Bun can read lightweight kernel metrics directly with **zero external daemons**:
  > - **Disk space:** `fs.statfsSync(path)` (built into Node/Bun `node:fs`) gives exact free blocks, total blocks, and free inodes for `/data/content`, `/data/sqlite`, and `/` in < 1 ms.
  > - **CPU & Memory:**
  >   - Process-level: `process.cpuUsage()` (delta over interval) and `process.memoryUsage()` (RSS / heap).
  >   - Host-level (Linux): `/proc/loadavg`, `/proc/meminfo`, and `/proc/pressure/{cpu,memory,io}` (Linux PSI — the same pattern used in `formMakerNeo`).
  > - **Bandwidth / Request Telemetry:** A tiny in-memory rolling ring buffer inside Elysia's `onAfterHandle` hook tracking request counts, status codes (`2xx`/`4xx`/`5xx`), and approximate `Content-Length` bytes in/out per minute (1h / 24h windows) with zero DB writes.
  > - **Surfacing & Alerts:** Expose a read-only `/admin/health` dashboard (and `/heartbeat` JSON summary) for `Super User`, and emit a single throttled Notification/alert if disk free drops below e.g. 15% or memory pressure spikes.

  > **Action Item:** add the health monitoring and alerting

* what guards should we add to prevent denial of service attacks?

  > **Answer:** Layer protections at **both Caddy (edge)** and **Elysia (app)**:
  > 1. **Reverse Proxy (Caddy — first line of defense):**
  >    - Request body size limit (`max_size 20MB` — already planned in `phase_b_production_deployment.md`).
  >    - Timeouts (`read_header_timeout`, `read_timeout`, `write_timeout`) to stop Slowloris attacks.
  >    - Optional edge rate-limiting module (`caddy-ratelimit`) or firewalld/nftables connection limits per IP.
  > 2. **Application-level guards (Elysia):**
  >    - **Per-IP sliding-window rate limiting** on expensive/unauthenticated endpoints: `/login` (already rate-limited!), `/auth/oidc/*`, future email OTP endpoints, `/feeds/notifications/*`, `/api/search/index`, `/export-all` (ZIP generation is CPU/memory-heavy!), and file/image uploads.

  > **Action Item:** just confirming that these are authenticated endpoints `/api/search/index`, `/export-all` (ZIP generation is CPU/memory-heavy!), and file/image uploads. They were listed due to CPU/memory usage concerns.

  >    - **Concurrency cap on heavy routes:** Guard `/export-all` and `/api/inventory/rescan` with an in-flight lock or semaphore so 20 simultaneous requests can't exhaust RAM.
  >    - **Strict input & upload bounds:** Enforce max payload size on JSON/Markdown bodies, max image dimensions before `Bun.Image` decoding (prevent decompression bombs), and max query length on search.
  >    - **Trusted proxy awareness:** Only trust `X-Forwarded-For` when coming from `127.0.0.1` (Caddy) so attackers cannot spoof IPs to bypass rate limits.

  > **Action Item:** implement these guards

## content

* should we have the all content *.md files include a GUID that will follow the file through moves. This could be useful on the database side for other purposes. Could it be the source of the RSS item ids?

  > **Answer:** **Yes — strongly recommended!** Adding an immutable `id` (or `guid`) UUID (e.g. UUIDv7 or UUIDv4, like `id: 01945a2b-8c3d-7e4f-9a1b-2c3d4e5f6a7b`) in every content file's YAML frontmatter solves **four** real problems at once:
  > 1. **Survives renames & folder moves:** Right now, SQLite tables (`recipe_ingredient_links`, `notification_events`, `notification_mutes`, future `tasks`/`calendar_events`) reference content by path (`breakfast/blueberry-pancakes`). If a file is moved or renamed, those links have to be manually updated or break. A permanent `guid` decouples DB relations from file paths!
  > 2. **Permanent RSS / Atom `<id>`:** `urn:uuid:<guid>` never changes even if the title, category, section, or URL changes — guaranteeing RSS readers never resend moved items as new.
  > 3. **Short/permalink redirects (optional future bonus):** Enables `/c/<short-guid>` permalinks that always resolve to the item's current location.
  > 4. **Zero friction:** Auto-generated on creation (and backfilled once for existing `.md` files via a quick `rs_tools` migration script), preserved automatically on edits/moves, and hidden from normal authors in the editor UI.

  > **Action Item:** implement the content GUIDs

  * in [[app/src/content/typeRegistry.ts]] we register content types like below. Is there a good reason why attributes like `id`, `label`,  `pluralLabel`,  `defaultView`,  `allowedViews`,  `editorTemplate` and maybe others are not defined in the schema file [[app/src/modules/procedure/schema.json]]

  ```
  registerContentType({
    id: 'recipe',
    label: 'Recipe',
    pluralLabel: 'Recipes',
    defaultView: 'recipe',
    allowedViews: ['recipe', 'slideshow'],
    editorTemplate: 'editor_recipe.pug',
    getSchema: () => loadSchemaContentType('recipes').definition,
    getWorkflow: () => loadSchemaContentType('recipes').workflow,
  })
  ```

  > **Answer:** **No good reason — moving them into `schema.json` is strictly cleaner!**
  > - In fact, `schema.json` *already* has `id` and `name` (singular label), so `typeRegistry.ts` is duplicating them today.
  > - Moving `pluralLabel`, `defaultView`, `allowedViews`, and `editorTemplate` into `schema.json` (under `metadata`, validated by `content-definition.schema.json`) makes each module's `schema.json` the **single source of truth** and allows `typeRegistry.ts` to auto-discover every module under `app/src/modules/*/schema.json` with zero boilerplate registration code!
  > - The only things that ever belong in TypeScript (`typeRegistry.ts` or optional `hooks.ts`) are executable **code hooks** (like `recipe`'s scaling renderer or inventory sync). All declarative metadata belongs in `schema.json`.

  > **Action Item:** make the `schema.json` the single source of truth

* Do our content types comply with the Dublin Core Standards? Where do we fall short? What metadata should we add or refactor? We do NOT need full compliance, but we should try to comply with field nameing conventions, and coverage as much as possible.

  > **Answer:** We are already **~60% aligned** with Dublin Core Metadata Initiative (DCMI) core elements (`dcterms`), with a few easy naming/coverage wins that require minimal refactoring:
  >
  > | Dublin Core Element | Current `recipeNeo` Field(s) | Status & Recommendation |
  > | :--- | :--- | :--- |
  > | `title` | `title` (`# H1`) | **Aligned.** |
  > | `description` | `summary` (blog/page/procedure), `description` (recipe) | **Split.** Standardize on `description` (DC name) *or* keep `summary` and map it to `dc:description` in exports/meta. (Note: `recipe` already uses `description`!) |
  > | `creator` | `author` (frontmatter) | **Close.** `author` is very human-friendly for kitchen staff; keep `author` in UI/frontmatter (or alias `creator` in DC/RSS/JSON-LD output). |
  > | `subject` | `tags` (`string[]`) + folder/category | **Aligned** conceptually (`tags` maps cleanly to `dc:subject`). |
  > | `identifier` | *(missing — currently path-based)* | **Gap.** Adding immutable frontmatter `id` / `guid` (UUID) fills `dc:identifier` cleanly! |
  > | `type` | `type` (derived from module/section, not always in frontmatter) | **Partial.** Writing `type: recipe \| blog-entry \| page \| procedure` explicitly in frontmatter makes files 100% self-describing outside the app. |
  > | `date` / `created` / `modified` / `issued` | `published_at` (blog), `effective_date` / `review_date` (page), Git mtime for modified | **Partial.** Add optional `created` and `modified` (or `published_at` / `issued`) consistently across all types (or derive `modified` from Git commit date and store `created` + `published_at` in frontmatter). |
  > | `contributor` | *(missing — only in Git commit history)* | **Optional gap.** Easily derived from Git authors for audit/exports without cluttering the form. |
  > | `language` | *(missing — hardcoded `en` in `layout.pug`)* | **Low priority.** Default to `en` globally unless multilingual recipes/policies are needed. |
  > | `rights` / `source` | *(missing)* | **Nice-to-have for Recipes/Policies:** Optional `source` field (e.g. cookbook/URL attribution for recipes, or regulatory reference for policies) maps directly to `dc:source`. |
  > | `format` / `relation` / `coverage` / `publisher` | Implicit (`text/markdown`, folder hierarchy, org name) | **Not needed in frontmatter** — derive automatically at export/API time. |
  >
  > **Practical recommendation (high value, low churn):**
  > 1. Add `guid` (`dc:identifier`) and explicit `type` (`dc:type`) to all content frontmatter.
  > 2. Add `created` (`dc:created`) alongside `published_at` (`dc:issued`), and derive `modified` (`dc:modified`) + `contributors` (`dc:contributor`) from Git.
  > 3. Optionally add a `source` (`dc:source`) field to Recipes & Policies for attribution.
  > 4. Keep human-friendly UI labels (`Author`, `Tags`, `Summary`/`Description`) and expose a clean Dublin Core mapping helper (e.g. `<meta name="DC.title">` / JSON-LD / Atom) if external tools ever consume it.

  > **Action Item:** do the above Dublin Core changes, with these exceptions we don't need "contributors", and standarize on description we don't need to use diffing field names for this in our content types.
