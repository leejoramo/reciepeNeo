# Phase C — Future CMS & Personal Hub Modules Plan

This document specifies the architecture, data models, RBAC scopes, and UI patterns for the 5 planned modules in **recipeNeo**.

### Shared Architectural Rules Across All Phase C Modules
- **Authorization:** Every module uses unified Plone-Lite `content:*` powers (`content:read|create|edit|publish|delete`) resolved through `ContentService` against logical `scopeFor(moduleId, ...)` paths.
- **Forms & Validation:** Every module declares a `schema.json` (and `workflow.md` where multi-stage publishing applies), rendering fields via `WIDGET_MANIFEST` + `renderSchemaFields()` and validating with shared jitless Zod (`schema-builder.ts`).
- **Frontend:** 100% **native ESM + `ApiClient`** (zero HTMX, zero inline `on*` handlers, strict nonce CSP).
- **Dates & Times:** All user-facing timestamps rendered in **Mountain Time (`America/Denver`)** via `src/utils/timeZone.ts`.
- **Accessibility:** Every module view must pass unconditional strict `@axe-core/playwright` WCAG 2.1 AA (including `color-contrast`) in `Neo`, `Neo Dark`, `Neo2`, and `Dark`.

---

## 1. Blog / Plain Content Pages (`app/src/modules/blog/`)

- **Storage Backend:** Markdown + Git Named Page-Bundles (`<blogDir>/<category>/<slug>/<slug>.md` + co-located photos) powered directly by the generic lossless **`MarkdownDocumentStore`** (`src/content/markdownStore.ts`) + **`withRepoLock()`** + **`ContentService`**.
- **RBAC Scope:** `/blog`, `/blog/<category>`, `/blog/<category>/<slug>`.
- **Schema (`schema.json`):**
  - `title` (`text`, `storage: "title"`)
  - `category` (`category-select`, `storage: "category"`, e.g. `announcements`, `kitchen-notes`, `guides`)
  - `publishedAt` (`date`, `storage: "frontmatter"`, `frontmatterKey: "published_at"`)
  - `tags` (`tag-chips`, `type: "string[]"`, `storage: "frontmatter"`)
  - `summary` (`textarea`, `storage: "frontmatter"`, `frontmatterKey: "summary"`)
  - `body` (`tiptap`, `storage: "section"`, `sectionHeading: "Body"`, `preset: "rich"`, `H3+` headings)
  - `images` (`image-gallery`, `storage: "attachment"`)
- **Workflow (`workflow.md`):** Same 3-state `Draft` → `Published` → `Archived` lifecycle as Recipes, validated at startup by `validateWorkflowDefinition()`.
- **Views:** Reuses `+contentCard`, `+contentHeader`, `+filterBar`, `+pagination`, `+imageGallery`, and `+workflowActions`. Sorted reverse-chronologically by `published_at` (with fallback to `updatedAt`).

---

## 2. Comments on Content (`app/src/modules/comments/`)

- **Storage Backend:** SQLite (`004_comments.sql`):
  ```sql
  CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    content_type TEXT NOT NULL,       -- e.g. 'recipes', 'blog'
    content_id TEXT NOT NULL,         -- e.g. 'dessert/creme-brulee'
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_comments_target ON comments (content_type, content_id, created_at);
  ```
- **Authorization:** Viewing comments requires `canReadContentItem()` on the parent document; posting requires `content:read` (authenticated employee); editing/deleting requires comment `Owner` or `Publisher` / `Super User` on the parent scope.
- **UI:** Reusable Pug component `+commentsSection(contentType, contentId, comments)` + native ESM controller (`src/client/comments.ts`) calling `POST/DELETE /api/comments` via `ApiClient` (sanitizing rendered Markdown comments with `renderMarkdownHtml()` / `HTMLRewriter`).

---

## 3. Simple Inventory System (`app/src/modules/inventory/`)

- **Storage Backend:** SQLite (`005_inventory.sql`):
  - `inventory_items (id, name, category, location, quantity, unit, min_threshold, notes, updated_by, updated_at)`
- **RBAC Scope:** `/inventory` (and `/inventory/<category>`).
- **UI & Interactions:**
  - Filterable table/grid with low-stock alert badge (`quantity <= min_threshold`).
  - Inline `+numberStepper` quick `− / +` quantity adjustments persisted via `PATCH /api/inventory/:id/quantity` using `ApiClient` (optimistic UI + rollback on error).
  - Full create/edit form driven by `src/modules/inventory/schema.json`.

---

## 4. Task Lists (`app/src/modules/tasks/`)

- **Storage Backend:** SQLite (`006_tasks.sql`):
  - `task_lists (id, name, scope_slug, description, created_by, created_at)`
  - `tasks (id, list_id, title, notes, status, due_date, assigned_user_id, created_by, completed_at, created_at)`
- **RBAC Scope:** `/tasks` and `/tasks/<scope_slug>`.
- **UI & Interactions:**
  - Instant completion checkbox toggle via `PATCH /api/tasks/:id/toggle` (`ApiClient`), due-date Mountain Time formatting, assignee filter, and overdue highlighting.

---

## 5. Calendar (`app/src/modules/calendar/`)

- **Storage Backend:** SQLite (`007_calendar.sql`):
  - `calendar_events (id, title, category, starts_at, ends_at, all_day, location, recipe_id, notes, created_by, created_at)`
- **RBAC Scope:** `/calendar`.
- **UI & Interactions:**
  - Monthly/agenda view rendered server-side in Mountain Time (`America/Denver`), optional link to a recipe (`recipe_id` for meal planning), and authenticated iCal (`.ics`) export endpoint (`GET /calendar/export.ics`).
